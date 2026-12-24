#!/usr/bin/env python3
"""Shared local persistence store for Codex Pair live status and full task history.

Stored outside project repositories under:
  $CODEX_PAIR_DATA_DIR or ~/.cache/antigravity-codex-bridge/
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import stat
import time
import uuid
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from itertools import accumulate
from pathlib import Path
from typing import Any, Iterator

try:
    import fcntl
except ImportError:
    fcntl = None

if __package__:
    from . import git_diff
else:
    import git_diff


ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
BANNER_LINES = 40
LOG_TAIL_BYTES = 128 * 1024
LEGACY_DURATION = re.compile(r"[（(]((?:exit -?\d+[，,]\s*)?)耗时\s*(\d{1,12}(?:\.\d+)?)s[）)]")
TOKEN_FIELDS = (
    "input_tokens", "cached_input_tokens", "cache_write_input_tokens",
    "output_tokens", "reasoning_output_tokens", "total_tokens",
)
USAGE_FIELDS = TOKEN_FIELDS + ("uncached_input_tokens", "billable_tokens")
COLLAB_MODES = ("standard", "council", "review")
COLLAB_DEPTHS = ("fast", "pair", "deep", "critical")
PLAYBOOK_CATEGORIES = ("convention", "command", "pitfall", "boundary")
PLAYBOOK_STATUSES = ("pending", "enabled")
PLAYBOOK_MAX_ITEMS = 30
PLAYBOOK_MAX_BYTES = 16 * 1024
PLAYBOOK_RULE_MAX_CHARS = 500
WORKER_LABEL_MAX_CHARS = 32
CODEX_RUNNING_PHASES = ("consulting", "codex_coding", "cross_reviewing", "codex_fixing")
OPEN_PHASES = (
    "planning", "consulting", "awaiting_approval", "codex_coding",
    "clarifying", "reviewing", "cross_reviewing", "codex_fixing",
)
HOST_TURNS = {
    "plan", "consult", "dispatch", "clarify", "review", "cross_review", "review_fix", "completed", "blocked",
}
HOST_NOTE = "宿主未向插件开放精确 Token 计量（展示协作轮次）"
_index_busy_until = 0.0


def format_duration(seconds: float | int) -> str:
    """Keep sub-minute precision and round longer runs to the nearest second."""
    if seconds < 60:
        return f"{seconds:g}s"
    minutes, sec = divmod(round(seconds), 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours}h {minutes:02d}m {sec:02d}s"
    return f"{minutes}m {sec}s"


class CodexOutputParser:
    """Share the same bounded startup banner and final token counter across live and saved runs."""

    def __init__(self) -> None:
        self.header: dict[str, str] = {}
        self.billable_tokens: int | None = None
        self._pending: dict[str, str] = {}
        self._state = "version"
        self._lines = 0
        self._awaiting_count = False

    def feed(self, line: str) -> str:
        """Consume one output line, returning its ANSI-free text for live hints."""
        clean = ANSI_RE.sub("", line)
        text = clean.strip()
        self._lines += 1
        if self._lines <= BANNER_LINES and self._state != "done":
            if self._state == "version":
                if text.startswith("OpenAI Codex v"):
                    self._state = "opening"
            elif text == "--------":
                if self._state == "opening":
                    self._state = "fields"
                else:
                    self.header = self._pending
                    self._state = "done"
            elif self._state == "fields":
                key, _, value = text.partition(":")
                field = {"model": "model", "reasoning effort": "effort", "session id": "session_id"}.get(key.lower())
                if field and value.strip():
                    self._pending[field] = value.strip()
        self.feed_count(text)
        return clean

    def feed_count(self, text: str) -> None:
        """Only the next non-empty line may supply a count; the final valid count wins."""
        if not text:
            return
        if self._awaiting_count and len(text) <= 30 and re.fullmatch(r"[0-9]+(?:,[0-9]{3})*", text):
            self.billable_tokens = int(text.replace(",", ""))
        self._awaiting_count = text == "tokens used"


@lru_cache(maxsize=256)
def _log_snapshot(path: Path, mtime_ns: int, size: int) -> dict[str, Any]:
    """Cache just the parsed values until this log changes, even for multi-MiB runs."""
    parser = CodexOutputParser()
    with path.open("rb") as log:
        for _ in range(BANNER_LINES):
            line = log.readline(8192)
            if not line or len(line) == 8192:
                break
            parser.feed(line.decode("utf-8", "replace"))
            if parser.header:
                break
        counts = CodexOutputParser()
        log.seek(max(0, size - LOG_TAIL_BYTES - 1))
        if size > LOG_TAIL_BYTES:
            log.readline(LOG_TAIL_BYTES)
        for line in log.read(LOG_TAIL_BYTES).decode("utf-8", "replace").splitlines():
            counts.feed_count(ANSI_RE.sub("", line).strip())
    result: dict[str, Any] = dict(parser.header)
    if counts.billable_tokens is not None:
        result["billable_tokens"] = counts.billable_tokens
    return result


def parse_log_header_and_tokens(log_file: str) -> dict[str, Any]:
    """Recover only banner fields and the last CLI count from an available log."""
    try:
        path = Path(log_file).resolve()
        if path.suffix != ".log":
            return {}
        stat = path.stat()
        if path.is_file():
            return dict(_log_snapshot(path, stat.st_mtime_ns, stat.st_size))
    except (OSError, RuntimeError, ValueError, TypeError):
        pass
    return {}


def _rollout_lines(path: Path, size: int) -> Iterator[bytes]:
    """Scan backwards in blocks, skipping oversized message bodies and stopping at recent counters."""
    remainder = b""
    with path.open("rb") as stream:
        while size:
            count = min(size, LOG_TAIL_BYTES)
            size -= count
            stream.seek(size)
            parts = (stream.read(count) + remainder).split(b"\n")
            yield from reversed(parts[1:])
            remainder = parts[0][:LOG_TAIL_BYTES]
        yield remainder


@lru_cache(maxsize=128)
def _rollout_snapshot(
    path: Path, mtime_ns: int, size: int, marks: tuple[int, ...],
) -> list[dict[str, int]]:
    """Read the latest counters or exact cumulative billable checkpoints for archived turns."""
    matches = []
    for line in _rollout_lines(path, size):
        if b'"token_count"' not in line:
            continue
        try:
            payload = json.loads(line)["payload"]
            if payload["type"] != "token_count":
                continue
            usage = payload["info"]["total_token_usage"]
            if not isinstance(usage, dict) or not any(usage.get(k) is not None for k in TOKEN_FIELDS):
                continue
            totals = {key: int(usage.get(key) or 0) for key in TOKEN_FIELDS}
        except (KeyError, TypeError, ValueError, OverflowError, RecursionError):
            continue
        if min(totals.values()) < 0:
            continue
        if not marks:
            return [totals]
        billable = max(0, totals["input_tokens"] - totals["cached_input_tokens"]) + totals["output_tokens"]
        if billable == marks[-1 - len(matches)]:
            matches.append(totals)
            if len(matches) == len(marks):
                return matches[::-1]
        elif not matches:
            break  # A later, unaccounted-for turn makes the attribution ambiguous.
    return []


def _session_snapshots(session_id: str, marks: tuple[int, ...] = ()) -> list[dict[str, int]]:
    """Resolve one session via Codex's read-only index; missing or busy state is optional."""
    global _index_busy_until
    if not session_id or time.monotonic() < _index_busy_until:
        return []
    database = Path.home() / ".codex" / "state_5.sqlite"
    try:
        if not database.is_file():
            return []
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=1.0)) as db:
            row = db.execute("SELECT rollout_path FROM threads WHERE id = ?", (session_id,)).fetchone()
        if not row or not row[0]:
            return []
        path = Path(row[0]).expanduser().resolve()
        if path.suffix != ".jsonl" or not path.is_file():
            return []
        stat = path.stat()
        return _rollout_snapshot(path, stat.st_mtime_ns, stat.st_size, marks)
    except sqlite3.OperationalError as exc:
        # A locked index should cost one timeout per poll, not one per history card.
        if getattr(exc, "sqlite_errorcode", None) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
            _index_busy_until = time.monotonic() + 1
        return []
    except (sqlite3.Error, OSError, RuntimeError, TypeError, ValueError):
        return []


def read_rollout_token_totals(session_id: str) -> dict[str, int] | None:
    """Return the last complete token_count without exposing any cached mutable state."""
    snapshots = _session_snapshots(session_id)
    return dict(snapshots[0]) if snapshots else None


def _cache_hit_rate(usage: dict[str, Any]) -> float:
    """Compute a weighted rate from input counters, including the zero-input case."""
    inputs = usage.get("input_tokens", 0)
    return round(usage.get("cached_input_tokens", 0) / inputs, 4) if inputs > 0 else 0.0


def consumed_tokens(usage: dict[str, Any] | None) -> int:
    """Return total consumed tokens (including cached inputs), falling back to billable_tokens for stdout-only runs."""
    if not usage:
        return 0
    total = int(usage.get("total_tokens") or 0)
    if total > 0:
        return total
    inputs = int(usage.get("input_tokens") or 0)
    if inputs > 0:
        return inputs + int(usage.get("output_tokens") or 0)
    return int(usage.get("billable_tokens") or 0)


def run_token_usage(
    stdout_tokens: int | None, after: dict[str, int] | None, before: dict[str, int] | None = None,
) -> dict[str, Any] | None:
    """Convert cumulative counters to one run. Only a new session may use a zero baseline."""
    if after is None:
        return {"source": "stdout", "billable_tokens": stdout_tokens} if stdout_tokens is not None else None
    usage: dict[str, Any] = {k: max(0, after.get(k, 0) - (before or {}).get(k, 0)) for k in TOKEN_FIELDS}
    uncached = max(0, usage["input_tokens"] - usage["cached_input_tokens"])
    usage["uncached_input_tokens"] = uncached
    usage["cache_hit_rate"] = _cache_hit_rate(usage)
    usage["billable_tokens"] = stdout_tokens if stdout_tokens is not None else uncached + usage["output_tokens"]
    usage["source"] = "rollout+stdout" if stdout_tokens is not None else "rollout"
    return usage


def get_data_root() -> Path:
    override = os.environ.get("CODEX_PAIR_DATA_DIR")
    if override:
        root = Path(override).expanduser()
    else:
        root = Path.home() / ".cache" / "antigravity-codex-bridge"
    (root / "workspaces").mkdir(parents=True, exist_ok=True)
    return root


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _wall_duration(task: dict[str, Any]) -> float | None:
    """Use elapsed time for a live run and the last known interval for inactive archives."""
    end = task.get("finished_at")
    if not end:
        end = task.get("updated_at")
        if task.get("phase") in CODEX_RUNNING_PHASES and task.get("workspace_key"):
            try:
                live = read_live_status(task["workspace_key"])
            except (OSError, ValueError):
                live = {}  # The archived update time is still usable.
            # A later update from a different worker may have replaced the legacy live status
            if any(run.get("running") and run.get("task_id") == task.get("task_id")
                   for run in (live, *live.get("active_runs", []))):
                end = utc_now_iso()
    try:
        start = datetime.fromisoformat(task.get("started_at") or "")
        stop = datetime.fromisoformat(end or utc_now_iso())
        return max(0.0, round((stop - start).total_seconds(), 1))
    except (TypeError, ValueError, OverflowError):
        return None  # Incomplete legacy timestamps cannot provide a trustworthy duration.


def atomic_write_json(path: Path, data: Any, *, max_bytes: int | None = None) -> None:
    """Check bounded archives against the exact UTF-8 representation before creating a file"""
    text = json.dumps(data, indent=2, ensure_ascii=False)
    if max_bytes is not None and len(text.encode("utf-8")) > max_bytes:
        raise ValueError(f"{path.name} exceeds {max_bytes} bytes")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".tmp.{os.getpid()}.{uuid.uuid4().hex[:6]}")
    tmp.write_text(text, encoding="utf-8", newline="\n" if max_bytes is not None else None)
    os.replace(tmp, path)


def read_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def workspace_key_for_cwd(cwd: str | Path) -> tuple[str, str, str]:
    resolved = Path(cwd).expanduser().resolve()
    name = resolved.name or "workspace"
    slug = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("_") or "workspace"
    digest = hashlib.sha256(str(resolved).encode("utf-8")).hexdigest()[:10]
    return f"{slug}-{digest}", name, str(resolved)


def _valid_archive_key(value: object) -> bool:
    """Require a single safe path component for a workspace or run identifier"""
    return (isinstance(value, str) and value not in (".", "..")
            and re.fullmatch(r"[A-Za-z0-9._-]+", value) is not None)


def _workspace_location(workspace_key: str) -> Path:
    """Reject traversal or symlink redirects before creating or reading workspace data."""
    if not _valid_archive_key(workspace_key):
        raise ValueError("Invalid workspace_key")
    d = get_data_root() / "workspaces" / workspace_key
    if any(p.is_symlink() for p in (
        d.parent, d, d / "meta.json", d / "tasks.json", d / "playbook.json",
        d / "runs", d / ".lock", d / "live.json", d / "live_runs",
    )):
        raise ValueError("Invalid workspace archive")
    return d


def workspace_dir(workspace_key: str) -> Path:
    d = _workspace_location(workspace_key)
    (d / "runs").mkdir(parents=True, exist_ok=True)
    return d


@contextmanager
def _workspace_lock(workspace_key: str) -> Iterator[None]:
    """Lock a stable inode across archive replacements, yielding unlocked on non-POSIX hosts"""
    if fcntl is None:
        yield
        return
    path = workspace_dir(workspace_key) / ".lock"
    fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)  # Closing releases the lock even if a write failed


def _workspace_cwd(workspace_key: str) -> Path:
    """Trust the registered workspace metadata only, never paths from a task or tool argument."""
    meta = read_json(_workspace_location(workspace_key) / "meta.json", {})
    if (not isinstance(meta, dict) or meta.get("workspace_key") != workspace_key
            or not isinstance(meta.get("cwd"), str) or not Path(meta["cwd"]).is_absolute()):
        raise ValueError("Unknown workspace or missing workspace metadata")
    cwd = Path(meta["cwd"]).resolve()
    if workspace_key_for_cwd(cwd)[0] != workspace_key:
        raise ValueError("Workspace path does not match its registered key")
    return cwd


def ensure_workspace(cwd: str | Path) -> tuple[str, Path, dict[str, Any]]:
    wkey, name, resolved = workspace_key_for_cwd(cwd)
    wdir = workspace_dir(wkey)
    meta_path = wdir / "meta.json"
    meta = read_json(meta_path, {})
    meta.update(
        {
            "workspace_key": wkey,
            "name": name,
            "cwd": resolved,
            "updated_at": utc_now_iso(),
        }
    )
    atomic_write_json(meta_path, meta)
    return wkey, wdir, meta


def load_tasks(workspace_key: str) -> list[dict[str, Any]]:
    data = read_json(workspace_dir(workspace_key) / "tasks.json", [])
    return data if isinstance(data, list) else []


def _validate_playbook_fields(
    category: str, rule: str, status: str, provenance: str, source_task_id: str | None,
) -> str:
    """Validate editable fields and strip control characters while preserving tabs and line breaks"""
    if category not in PLAYBOOK_CATEGORIES:
        raise ValueError("Invalid playbook category")
    if status not in PLAYBOOK_STATUSES:
        raise ValueError("Invalid playbook status")
    if provenance not in ("user", "model"):
        raise ValueError("Invalid playbook provenance")
    if source_task_id is not None and (
        not isinstance(source_task_id, str) or re.search(r"[\ud800-\udfff]", source_task_id)
    ):
        raise ValueError("Invalid source_task_id")
    if not isinstance(rule, str) or re.search(r"[\ud800-\udfff]", rule):
        raise ValueError("Playbook rule must be a valid UTF-8 string")
    rule = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", rule).strip()
    if not rule or len(rule) > PLAYBOOK_RULE_MAX_CHARS:
        raise ValueError(f"Playbook rule must contain 1 to {PLAYBOOK_RULE_MAX_CHARS} characters")
    return rule


def _validate_playbook_item(item: dict[str, Any]) -> None:
    """Fail closed on corrupt records, especially conflicting approval and provenance fields"""
    if not isinstance(item, dict) or not _valid_archive_key(item.get("id")):
        raise ValueError("Invalid playbook item")
    rule = _validate_playbook_fields(
        item.get("category"), item.get("rule"), item.get("status"), item.get("provenance"),
        item.get("source_task_id"),
    )
    enabled = item["status"] == "enabled"
    if (rule != item["rule"] or item.get("enabled") is not enabled
            or (enabled and item["provenance"] != "user")):
        raise ValueError("Invalid playbook rule or approval")
    for key in ("created_at", "updated_at"):
        stamp = item.get(key)
        if not isinstance(stamp, str) or datetime.fromisoformat(stamp).utcoffset() != timedelta(0):
            raise ValueError(f"Invalid playbook {key}")


def _read_playbook(path: Path) -> list[dict[str, Any]]:
    """Treat only a missing file as empty for writers, so a proposal cannot replace a damaged archive"""
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    except FileNotFoundError:
        return []
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > PLAYBOOK_MAX_BYTES:
            raise ValueError("Invalid or oversized playbook.json")
        raw = stream.read(PLAYBOOK_MAX_BYTES + 1)
    if len(raw) > PLAYBOOK_MAX_BYTES:
        raise ValueError("Oversized playbook.json")
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError, RecursionError) as exc:
        raise ValueError("Malformed playbook.json") from exc
    if (not isinstance(data, dict) or type(data.get("version")) is not int or data["version"] != 1
            or not isinstance(data.get("items"), list) or len(data["items"]) > PLAYBOOK_MAX_ITEMS):
        raise ValueError("Invalid playbook.json structure")
    items = data["items"]
    seen: set[str] = set()
    for item in items:
        _validate_playbook_item(item)
        if item["id"] in seen:
            raise ValueError("Duplicate playbook item_id")
        seen.add(item["id"])
    return items


def load_playbook(workspace_key: str) -> list[dict[str, Any]]:
    """Keep advisory reads optional while still rejecting unsafe workspace paths"""
    path = _workspace_location(workspace_key) / "playbook.json"
    try:
        return _read_playbook(path)
    except (OSError, ValueError):
        return []


def _save_playbook(path: Path, items: list[dict[str, Any]]) -> None:
    """Persist the whole locked snapshot without evicting older approved notes"""
    if len(items) > PLAYBOOK_MAX_ITEMS:
        raise ValueError(f"Playbook cannot exceed {PLAYBOOK_MAX_ITEMS} items")
    atomic_write_json(path, {"version": 1, "items": items}, max_bytes=PLAYBOOK_MAX_BYTES)


def upsert_playbook_item(
    workspace_key: str, *, item_id: str | None = None, category: str = "convention",
    rule: str, status: str = "pending", provenance: str = "user", source_task_id: str | None = None,
) -> dict[str, Any]:
    """Save a user edit or queue a model proposal without altering any matching approved rule"""
    rule = _validate_playbook_fields(category, rule, status, provenance, source_task_id)
    if item_id is not None and not _valid_archive_key(item_id):
        raise ValueError("Invalid playbook item_id")
    with _workspace_lock(workspace_key):
        path = workspace_dir(workspace_key) / "playbook.json"
        items = _read_playbook(path)
        existing = next((item for item in items if item["id"] == item_id), None)
        if provenance == "model":
            status = "pending"
            normalized = " ".join(rule.split()).casefold()
            for item in items:
                if " ".join(item["rule"].split()).casefold() == normalized:
                    return item
            if existing and existing["enabled"]:
                raise ValueError("Model proposals cannot overwrite enabled playbook rules")
        if item_id is not None and existing is None:
            raise ValueError("Unknown playbook item_id")

        now = utc_now_iso()
        if existing is None:
            existing = {"id": f"pb-{uuid.uuid4().hex[:8]}", "created_at": now}
            if any(item["id"] == existing["id"] for item in items):
                raise ValueError("Playbook item_id collision, please retry")
            items.append(existing)
        existing.update(
            category=category, rule=rule, status=status, enabled=status == "enabled",
            provenance=provenance, updated_at=now,
        )
        if source_task_id is not None or "source_task_id" not in existing:
            existing["source_task_id"] = source_task_id
        _save_playbook(path, items)
        return existing


def delete_playbook_item(workspace_key: str, item_id: str) -> bool:
    """Remove only the requested item and report whether it was present"""
    if not _valid_archive_key(item_id):
        raise ValueError("Invalid playbook item_id")
    with _workspace_lock(workspace_key):
        path = workspace_dir(workspace_key) / "playbook.json"
        items = _read_playbook(path)
        remaining = [item for item in items if item["id"] != item_id]
        if len(remaining) == len(items):
            return False
        _save_playbook(path, remaining)
        return True


def playbook_counts(items: list[dict[str, Any]]) -> dict[str, int]:
    """Count approvals from the same snapshot returned to the caller"""
    enabled = sum(item["status"] == "enabled" for item in items)
    return {"enabled_count": enabled, "pending_count": len(items) - enabled, "total_count": len(items)}


def summarize_playbook(workspace_key: str) -> dict[str, int]:
    """Expose only workspace-level counts to dashboard readers"""
    return playbook_counts(load_playbook(workspace_key))


def format_playbook_bullet(item: dict[str, Any]) -> str:
    """Keep a multiline note within one bullet in both MCP listings and dispatched prompts"""
    rule = " ".join(item["rule"].splitlines())
    return f"- [{item['category']}] {rule}"


def format_playbook_prompt(workspace_key: str, *, max_chars: int = 3000) -> str:
    """Append only whole approved notes, keeping each within its own advisory bullet"""
    header = (
        "## Workspace Playbook (Advisory Project Conventions)\n"
        "The following user-approved workspace notes are advisory context. "
        "Explicit task guardrails and verified repository facts always take precedence."
    )
    block = header
    for item in load_playbook(workspace_key):
        if item["status"] != "enabled":
            continue
        bullet = "\n" + format_playbook_bullet(item)
        if len(block) + len(bullet) > max_chars:
            break
        block += bullet
    return block if block != header else ""


def _archived_diff(runs_dir: Path, location: str, name: str,
                   change: dict[str, Any] | None) -> dict[str, Any] | None:
    """Read one bounded archive section, including relative paths from older bridges"""
    try:
        candidate = Path(location)
        if not candidate.is_absolute():
            candidate = (runs_dir if candidate.parent == Path(".") else runs_dir.parent) / candidate
        archive = candidate.resolve()
        if archive.parent == runs_dir and archive.suffix == ".diff" and archive.is_file():
            section = git_diff.archived_section(archive, name)
            if section:
                return git_diff.parse_patch(name, section, "archive", change=change)
    except (OSError, RuntimeError, TypeError, ValueError):
        return None  # The caller may still have a validated checkout
    return None


def extract_file_diff(
    workspace_key: str, file_path: str, task_id: str | None = None, run_id: str | None = None,
) -> dict[str, Any]:
    """Replay explicit worker runs only from their archive or their own registered checkout"""
    cwd = _workspace_cwd(workspace_key)
    runs_dir = (_workspace_location(workspace_key) / "runs").resolve()
    if run_id is None:
        git_diff.checked_path(cwd, file_path)
        live = read_live_status(workspace_key)
        if (live.get("running") and not live.get("worker_id")
                and (task_id is None or task_id == live.get("task_id"))):
            return git_diff.current_or_committed(cwd, file_path, {})
    fallback = None
    committed = None
    for task in load_tasks(workspace_key):
        if task_id is not None and task.get("task_id") != task_id:
            continue
        for run in reversed(task.get("events") or []):
            if run_id is not None and run.get("run_id") != run_id:
                continue
            isolated = bool(run.get("worker_id") or run.get("worktree_path"))
            if (isolated and run_id is None) or (not isolated and run.get("kind") != "codex_done"):
                continue
            # Worker archives remain readable even if the parent path has since changed type
            if run_id is not None:
                git_diff.checked_path(runs_dir if isolated else cwd, file_path)
            changes = run.get("file_changes") or []
            change = next((c for c in changes if c.get("path") == file_path), None)
            if run.get("diff_file") and (isolated or not changes or change):
                view = _archived_diff(runs_dir, run["diff_file"], file_path, change)
                if view:
                    return view
                if change and not isolated:
                    # Never substitute an older patch for a snapshot that hit its budget
                    return git_diff.current_or_committed(cwd, file_path, run)
            if isolated:
                # The manager also uses this module's workspace registry
                if __package__:
                    from . import worktree_mgr
                else:
                    import worktree_mgr
                return worktree_mgr.worker_file_diff(cwd, workspace_key, task, run, file_path)
            if fallback is None and (run_id or change):
                fallback = run
            if committed is None and run.get("git_head_before") != run.get("git_head_after"):
                committed = run
    if run_id is not None:
        git_diff.checked_path(cwd, file_path)
    return git_diff.current_or_committed(cwd, file_path, fallback or committed or {})


def save_tasks(workspace_key: str, tasks: list[dict[str, Any]]) -> None:
    atomic_write_json(workspace_dir(workspace_key) / "tasks.json", tasks[:60])


def set_global_active(workspace_key: str, task_id: str | None, cwd: str | None = None) -> None:
    atomic_write_json(
        get_data_root() / "global_active.json",
        {
            "workspace_key": workspace_key,
            "task_id": task_id,
            "cwd": cwd,
            "updated_at": utc_now_iso(),
        },
    )


def get_global_active() -> dict[str, Any]:
    return read_json(get_data_root() / "global_active.json", {})


def is_pid_alive(pid: int | None) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except (OSError, OverflowError):
        return False


def write_live_status(workspace_key: str, payload: dict[str, Any]) -> None:
    """Keep the latest update for legacy readers and maintain only the named run's snapshot"""
    payload = dict(payload)
    if "run_id" in payload and not _valid_archive_key(payload["run_id"]):
        raise ValueError("Invalid run_id")
    payload.pop("active_runs", None)  # Derived from files, never persist a previous poll
    payload["workspace_key"] = workspace_key
    with _workspace_lock(workspace_key):
        directory = workspace_dir(workspace_key)
        payload["updated_at"] = utc_now_iso()
        if "run_id" in payload:
            snapshot = directory / "live_runs" / f"{payload['run_id']}.json"
            if snapshot.is_symlink():
                raise ValueError("Invalid live run archive")
            if payload.get("running"):
                atomic_write_json(snapshot, payload)
            else:
                snapshot.unlink(missing_ok=True)
        atomic_write_json(directory / "live.json", payload)


def read_live_runs(workspace_key: str) -> list[dict[str, Any]]:
    """List active runs chronologically, pruning stale snapshots under the writer lock"""
    directory = _workspace_location(workspace_key) / "live_runs"
    if not directory.is_dir():
        return []
    with _workspace_lock(workspace_key):
        return _read_live_runs_locked(directory)


def _read_live_runs_locked(directory: Path) -> list[dict[str, Any]]:
    """Share live-run checks with task completion under the same workspace lock"""
    runs = []
    for path in directory.glob("*.json"):
        if path.is_symlink() or not _valid_archive_key(path.stem):
            continue
        run = read_json(path, None)
        if not isinstance(run, dict):
            continue
        pid = run.get("pid")
        if not run.get("running") or (pid is not None and not is_pid_alive(pid)):
            path.unlink(missing_ok=True)
            continue
        if (run.get("run_id") != path.stem or not isinstance(run.get("started_epoch", 0), (int, float))
                or not isinstance(run.get("updated_at", ""), str)):
            continue
        runs.append(run)
    return sorted(runs, key=lambda run: (run.get("started_epoch", 0), run.get("updated_at", "")))


def clear_live_runs(workspace_key: str) -> None:
    """Remove local snapshots on manual reset without following links or entering subdirectories"""
    directory = _workspace_location(workspace_key) / "live_runs"
    if not directory.is_dir():
        return
    with _workspace_lock(workspace_key):
        for path in directory.iterdir():
            if not path.is_symlink() and path.is_file():
                path.unlink(missing_ok=True)


def read_live_status(workspace_key: str) -> dict[str, Any]:
    """Enrich the latest status without changing the running flag of a different run"""
    live = read_json(_workspace_location(workspace_key) / "live.json", {})
    if not isinstance(live, dict):
        live = {}
    live.pop("active_runs", None)
    if live.get("running"):
        pid = live.get("pid")
        if pid is not None and not is_pid_alive(pid):
            live["running"] = False
            live["stale_process_exited"] = True
            live["active_actor"] = "idle"
    if not live.get("running") and "control_available" in live:
        # A crashed bridge cannot clear its own last published control endpoint
        live["control_available"] = False
        live.pop("control_socket", None)
    active_runs = read_live_runs(workspace_key)
    if active_runs:
        live["active_runs"] = active_runs
    return live


def effort_settings(level: str | None) -> dict[str, str | None]:
    """Represent config inheritance separately from an explicit level, including 'none'."""
    override = None if level in (None, "default") else level
    return {"effort_override": override, "effort_source": "override" if override else "default"}


def _merge_file_changes(
    task: dict[str, Any], paths: list[str] | None, changes: list[dict[str, Any]] | None,
) -> None:
    """Keep first-seen path order and replace HEAD-relative totals without summing rounds."""
    if paths is not None:
        task["changed_files"] = list(dict.fromkeys([*(task.get("changed_files") or []), *paths]))
    if changes is not None:
        by_path = {c["path"]: c for c in task.get("file_changes") or []}
        by_path.update((c["path"], c) for c in changes)
        task["file_changes"] = list(by_path.values())


def new_task_id() -> str:
    """Allocate the task identity before creating a branch or writing its first event"""
    return f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}"


def normalize_worker_label(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or re.search(r"[\ud800-\udfff]", value):
        raise ValueError("Invalid worker_label")
    label = " ".join(re.sub(r"[\x00-\x1f\x7f]", " ", value).split())
    if not label or len(label) > WORKER_LABEL_MAX_CHARS:
        raise ValueError(f"worker_label must contain 1 to {WORKER_LABEL_MAX_CHARS} characters")
    return label


def _update_worker(task: dict[str, Any], update: dict[str, Any], event: dict[str, Any] | None,
                   directory: Path) -> None:
    """Merge one lane under the task lock and let the last finishing run hand off the task"""
    wid = update.get("worker_id")
    if not _valid_archive_key(wid) or len(wid) > 40:
        raise ValueError("Invalid worker_id")
    update = dict(update)
    if "worker_label" in update:
        label = normalize_worker_label(update.pop("worker_label"))
        if label is not None:
            update["worker_label"] = label
    workers = task.setdefault("workers", [])
    worker = next((w for w in workers if w["worker_id"] == wid), None)
    if worker is None:
        worker = {"worker_id": wid}
        workers.append(worker)
    elif (update.get("status") == "running" and worker.get("status") == "running"
          and worker.get("run_id") != update.get("run_id") and is_pid_alive(worker.get("pid"))):
        raise RuntimeError("Worker is already running")
    if update.get("worktree_path") and update.get("status") not in (None, "removed", "merged"):
        update.setdefault("worktree_removed", False)
    worker.update(update)
    if worker.get("status") == "running":
        return
    run_id = (event or {}).get("run_id") or worker.get("run_id")
    if (any(other is not worker and other.get("status") == "running" for other in workers)
            or any(run.get("task_id") == task["task_id"] and run["run_id"] != run_id
                   for run in _read_live_runs_locked(directory / "live_runs"))):
        task.update(phase="codex_coding", active_actor="codex", finished_at=None)


def update_worker_in_place(cwd: Path | str, task_id: str,
                           worker_update: dict[str, Any]) -> dict[str, Any] | None:
    """Maintain an existing worker without reopening, promoting or activating its task."""
    wkey = workspace_key_for_cwd(cwd)[0]
    with _workspace_lock(wkey):
        tasks = load_tasks(wkey)
        task = next((t for t in tasks if t.get("task_id") == task_id), None)
        if task is None:
            return None
        worker = next((w for w in task.get("workers") or []
                       if w.get("worker_id") == worker_update["worker_id"]), None)
        if worker is None:
            return None
        # A new dispatch can reserve the checkout after the Git operation releases its lock.
        if worker.get("status") == "running" and is_pid_alive(worker.get("pid")):
            raise RuntimeError("Worker is running")
        if worker.get("status") == "merged" and worker_update.get("status") == "removed":
            worker_update = dict(worker_update, status="merged")
        worker.update(worker_update)
        # Maintenance must not apply the new-event retention limit to a legacy archive.
        atomic_write_json(workspace_dir(wkey) / "tasks.json", tasks)
        return worker


def upsert_task_event(
    *,
    cwd: str | Path,
    task_id: str | None = None,
    title: str | None = None,
    track: str | None = None,
    collab_mode: str | None = None,
    collab_depth: str | None = None,
    phase: str | None = None,
    active_actor: str | None = None,
    milestone: str | None = None,
    summary: str | None = None,
    round_num: int | None = None,
    increment_round: bool = False,
    max_rounds: int | None = None,
    codex_session_id: str | None = None,
    codex_model: str | None = None,
    codex_effort: str | None = None,
    antigravity_model: str | None = None,
    effort_override: str | None = None,
    git_branch: str | None = None,
    changed_files: list[str] | None = None,
    file_changes: list[dict[str, Any]] | None = None,
    event: dict[str, Any] | None = None,
    worker_update: dict[str, Any] | None = None,
    start_new_task: bool = False,
) -> dict[str, Any]:
    """Create or update a task record and optionally append a timeline event."""
    if collab_mode is not None and collab_mode not in COLLAB_MODES:
        raise ValueError("Invalid collab_mode")
    if collab_depth is not None and collab_depth not in COLLAB_DEPTHS:
        raise ValueError("Invalid collab_depth")
    if worker_update is not None:
        # A candidate is not the parent checkout or its continuation session
        codex_session_id = git_branch = None
    wkey, wdir, meta = ensure_workspace(cwd)
    with _workspace_lock(wkey):
        tasks = load_tasks(wkey)
        now = utc_now_iso()

        target: dict[str, Any] | None = None
        if not start_new_task and tasks:
            if task_id:
                for idx, item in enumerate(tasks):
                    if item.get("task_id") == task_id:
                        target = tasks.pop(idx)
                        break
            elif tasks[0].get("phase") != "done" or phase in (
                "reviewing", "cross_reviewing", "clarifying", "codex_fixing", "done",
            ):
                # Follow-up review and clarification can reopen the most recently completed task
                target = tasks.pop(0)

        if target is None:
            new_id = task_id or new_task_id()
            target = {
                "task_id": new_id,
                "workspace_key": wkey,
                "workspace_name": meta["name"],
                "cwd": meta["cwd"],
                "title": title or "Codex Pair 协作任务",
                "track": track or "track_a",
                "collab_mode": collab_mode or "standard",
                "phase": phase or "planning",
                "active_actor": active_actor or "antigravity",
                "milestone": milestone or "",
                "round_num": round_num if round_num is not None else 0,
                "max_rounds": max_rounds if max_rounds is not None else 3,
                "started_at": now,
                "updated_at": now,
                "finished_at": None,
                "codex_session_id": codex_session_id,
                "codex_model": codex_model,
                "codex_effort": codex_effort,
                "git_branch": git_branch,
                "changed_files": [],
                "summary": summary or "",
                "events": [],
            }
        else:
            if title:
                target["title"] = title
            if track:
                target["track"] = track
            if collab_mode is not None:
                target["collab_mode"] = collab_mode
            if phase:
                target["phase"] = phase
            if active_actor:
                target["active_actor"] = active_actor
            if milestone is not None:
                target["milestone"] = milestone
            if summary is not None:
                target["summary"] = summary
            if round_num is not None:
                target["round_num"] = round_num
            if max_rounds is not None:
                target["max_rounds"] = max_rounds
            if codex_session_id:
                target["codex_session_id"] = codex_session_id
            if codex_model:
                target["codex_model"] = codex_model
            if codex_effort:
                target["codex_effort"] = codex_effort
            if git_branch:
                target["git_branch"] = git_branch
            target["updated_at"] = now
            if phase == "done":
                target["finished_at"] = now
            elif phase in OPEN_PHASES:
                target["finished_at"] = None

        # Only an explicit depth changes the task, including on resume or worker completion
        if collab_depth is not None:
            target["collab_depth"] = collab_depth
        # Allocate the dispatch number and its event in the same locked write
        if increment_round and round_num is None:
            target["round_num"] = int(target.get("round_num") or 0) + 1
        if antigravity_model:
            target["antigravity_model"] = antigravity_model
        # Omitted dashboard updates preserve an existing preference; "default" clears it.
        level = target.get("effort_override") if effort_override is None else effort_override
        target.update(effort_settings(level))
        if worker_update is None:
            _merge_file_changes(target, changed_files, file_changes)
        else:
            _update_worker(target, worker_update, event, wdir)
        if event:
            ev = dict(event)
            if worker_update is not None:
                ev.setdefault("worker_id", worker_update["worker_id"])
                saved_worker = next((w for w in target.get("workers") or []
                                     if w.get("worker_id") == ev["worker_id"]), {})
                if saved_worker.get("worker_label"):
                    ev.setdefault("worker_label", saved_worker["worker_label"])
            if increment_round:
                ev["round_num"] = target["round_num"]
                if isinstance(ev.get("title"), str):
                    ev["title"] = ev["title"].replace("{round_num}", str(target["round_num"]))
            ev.setdefault("event_id", f"ev-{uuid.uuid4().hex[:8]}")
            ev.setdefault("timestamp", now)
            target.setdefault("events", []).append(ev)

        tasks.insert(0, target)
        save_tasks(wkey, tasks)
        set_global_active(wkey, target["task_id"], meta["cwd"])
        return target


def list_workspaces() -> list[dict[str, Any]]:
    ws_root = get_data_root() / "workspaces"
    if not ws_root.is_dir():
        return []
    result: list[dict[str, Any]] = []
    for child in ws_root.iterdir():
        if child.is_symlink() or not child.is_dir():
            continue
        meta = read_json(child / "meta.json", {})
        if meta.get("workspace_key") != child.name:
            continue
        tasks = load_tasks(meta["workspace_key"])
        live = read_live_status(meta["workspace_key"])
        result.append(
            {
                "workspace_key": meta["workspace_key"],
                "name": meta.get("name") or child.name,
                "cwd": meta.get("cwd") or "",
                "updated_at": meta.get("updated_at") or "",
                "task_count": len(tasks),
                "running": bool(live.get("running") or live.get("active_runs")),
            }
        )
    result.sort(key=lambda item: (not item["running"], item.get("updated_at") or ""), reverse=False)
    # Sort running first, then newest updated_at descending
    result.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
    result.sort(key=lambda item: 0 if item["running"] else 1)
    return result


def read_tail_with_meta(path_str: str | None, max_lines: int, max_chars: int) -> tuple[str, bool]:
    """Read a bounded archive suffix and report omitted content, ignoring a final line ending"""
    if not path_str:
        return "", False
    try:
        p = Path(path_str).resolve()
        if not p.is_relative_to(get_data_root().resolve()) or not p.is_file():
            return "", False
        with p.open("rb") as stream:
            size = stream.seek(0, os.SEEK_END)
            if max_lines <= 0 or max_chars <= 0:
                return "", size > 0
            # Allow four bytes per UTF-8 character plus an optional trailing CRLF
            offset = max(0, size - (4 * max_chars + 2))
            stream.seek(offset)
            raw = stream.read(size - offset).decode("utf-8", "replace")
    except (OSError, RuntimeError, TypeError, ValueError):
        return "", False
    lines = raw.splitlines()
    tail = "\n".join(lines[-max_lines:])
    truncated = offset > 0 or len(lines) > max_lines or len(tail) > max_chars
    return tail[-max_chars:], truncated


def read_tail_text(path_str: str | None, max_lines: int = 45, max_chars: int = 12000) -> str:
    """Keep text-only previews compatible with existing prompt readers"""
    return read_tail_with_meta(path_str, max_lines, max_chars)[0]


def safe_read_artifact(file_path: str, max_chars: int = 120000) -> tuple[bool, str, bool]:
    """Safely read a file strictly inside the codex-bridge data directory."""
    root = get_data_root().resolve()
    try:
        target = Path(file_path).expanduser().resolve()
    except Exception:
        return False, "Invalid path", False
    if root not in target.parents and target != root:
        return False, "Access denied: path is outside Codex Pair archive directory", False
    if target.is_relative_to(root / "worktrees"):
        return False, "Access denied: worker files are not archives", False
    if not target.is_file():
        return False, "Artifact file not found", False
    text = target.read_text(encoding="utf-8", errors="replace")
    truncated = len(text) > max_chars
    if truncated:
        text = text[-max_chars:]
    return True, text, truncated


def _recover_session_usage(runs: list[dict[str, Any]]) -> None:
    """Recover full totals for a single exec, otherwise require a verifiable per-turn delta."""
    missing = [run for run in runs if "input_tokens" not in (run.get("token_usage") or {})]
    if not missing:
        return
    if len(missing) > 1:
        amounts = [(run.get("token_usage") or {}).get("billable_tokens") for run in runs]
        if runs[0].get("mode") == "resume" or not all(isinstance(n, int) and n > 0 for n in amounts):
            return
        snapshots = _session_snapshots(runs[0]["session_id"], tuple(accumulate(amounts)))
        for index, totals in enumerate(snapshots):
            if "input_tokens" not in runs[index]["token_usage"]:
                baseline = snapshots[index - 1] if index else None
                runs[index]["token_usage"] = run_token_usage(amounts[index], totals, baseline)
        return
    run = missing[0]
    billable = (run.get("token_usage") or {}).get("billable_tokens")
    single_exec = len(runs) == 1 and run.get("mode") != "resume"
    if not single_exec and billable is None:
        return
    totals = read_rollout_token_totals(run["session_id"])
    if not totals:
        return
    known = [e["token_usage"] for e in runs if e is not run]
    baseline = {k: sum(u.get(k, 0) for u in known) for k in TOKEN_FIELDS}
    delta = run_token_usage(None, totals, baseline)
    if single_exec or (delta and delta["billable_tokens"] == billable):
        run["token_usage"] = run_token_usage(billable, totals, baseline)


def _aggregate_usage(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Merge individual runs or task summaries by actor and model, weighting by input tokens."""
    groups: dict[tuple[str, str], dict[str, Any]] = {}
    for row in rows:
        actor, model = row["actor"], row["model"]
        group = groups.setdefault((actor, model), {
            "actor": actor, "model": model, "runs": 0, "tokens_available": False,
        })
        group["runs"] += row.get("runs", 1)
        if actor == "codex":
            group.setdefault("effort", row.get("effort"))
            group["duration_sec"] = round(group.get("duration_sec", 0) + float(row.get("duration_sec") or 0), 1)
        if row.get("tokens_available"):
            group["tokens_available"] = True
        if actor == "codex" or row.get("tokens_available"):
            for key in USAGE_FIELDS:
                group[key] = group.get(key, 0) + int(row.get(key) or 0)
            group["cache_hit_rate"] = _cache_hit_rate(group)
    for group in groups.values():
        if group["actor"] == "antigravity" and not group["tokens_available"]:
            group["note"] = HOST_NOTE
    return list(groups.values())


def compute_model_usage(task: dict[str, Any]) -> list[dict[str, Any]]:
    """Count completed Codex runs and host turns, including idle/user completion notifications."""
    rows = []
    for event in reversed(task.get("events") or []):
        kind = event.get("kind")
        usage = event.get("token_usage") or {}
        if kind == "codex_done":
            rows.append({
                **usage, "actor": "codex", "model": event.get("model") or task.get("codex_model") or "Codex",
                "effort": event.get("effort") or task.get("codex_effort"),
                "duration_sec": event.get("duration_sec"), "tokens_available": bool(usage),
            })
        elif kind in HOST_TURNS and event.get("actor") != "codex":
            rows.append({
                **usage, "actor": "antigravity", "model": task.get("antigravity_model") or "Antigravity",
                "tokens_available": bool(usage),
            })
    return _aggregate_usage(rows)


def shared_sessions(tasks: list[dict[str, Any]]) -> set[str]:
    """A session resumed in another task cannot safely supply totals for either task."""
    seen: set[str] = set()
    shared: set[str] = set()
    for task in tasks:
        ids = {e["session_id"] for e in task.get("events") or [] if e.get("session_id")}
        if task.get("codex_session_id"):
            ids.add(task["codex_session_id"])
        shared.update(seen & ids)
        seen.update(ids)
    return shared


def repair_and_enrich_task(
    task: dict[str, Any], *, shared: set[str] | None = None,
) -> dict[str, Any]:
    """Build a repaired read view without rewriting old tasks or their nested events."""
    events = [dict(event) for event in task.get("events") or []]
    view = dict(task, events=events, workers=[dict(w) for w in task.get("workers") or []])
    labels = {w["worker_id"]: w["worker_label"] for w in view["workers"]
              if w.get("worker_id") and w.get("worker_label")}
    view["collab_mode"] = task.get("collab_mode") or "standard"
    depth = task.get("collab_depth")
    view["collab_depth"] = depth if depth in COLLAB_DEPTHS else None
    view.update(effort_settings(task.get("effort_override")))
    sessions: dict[str, list[dict[str, Any]]] = {}
    for run in events:
        wid = run.get("worker_id")
        if wid in labels:
            run.setdefault("worker_label", labels[wid])
        if run.get("kind") != "codex_done":
            continue
        if run.get("title"):
            run["title"] = LEGACY_DURATION.sub(
                lambda m: f"（{m[1]}{format_duration(float(m[2]))}）", run["title"]
            )
        log = parse_log_header_and_tokens(run["log_file"]) if run.get("log_file") else {}
        for key in ("model", "effort", "session_id"):
            if key in log:
                run[key] = log[key]
            if run.get(key) and not (run.get("worker_id") or run.get("worktree_path")):
                view["codex_" + key] = run[key]
        usage = run.get("token_usage") or {}
        if "billable_tokens" in log and usage.get("billable_tokens") != log["billable_tokens"]:
            source = "rollout+stdout" if "input_tokens" in usage else "stdout"
            run["token_usage"] = dict(usage, billable_tokens=log["billable_tokens"], source=source)
        if run.get("session_id"):
            sessions.setdefault(run["session_id"], []).append(run)
    for sid, runs in sessions.items():
        if not shared or sid not in shared:
            _recover_session_usage(runs)
    cwd = None
    if task.get("changed_files") and task.get("workspace_key"):
        try:
            cwd = _workspace_cwd(task["workspace_key"])
        except (OSError, RuntimeError, ValueError):
            pass  # Keep archived status data even if the workspace has moved.
    parent_events = [e for e in events if not (e.get("worker_id") or e.get("worktree_path"))]
    view["file_changes"] = git_diff.legacy_changes(dict(view, events=parent_events), cwd)
    view["model_usage"] = compute_model_usage(view)
    view["total_billable_tokens"] = sum(row.get("billable_tokens", 0) for row in view["model_usage"])
    view["total_tokens"] = sum(consumed_tokens(row) for row in view["model_usage"])
    view["wall_duration_sec"] = _wall_duration(view)
    view["total_codex_sec"] = round(sum(
        float(event.get("duration_sec") or 0) for event in events if event.get("kind") == "codex_done"
    ), 1)
    return view


def summarize_task_card(task: dict[str, Any], *, shared: set[str] | None = None) -> dict[str, Any]:
    """Summarize a complete task history, before trimming events for the dashboard."""
    return _task_card(repair_and_enrich_task(task, shared=shared))


def _task_card(task: dict[str, Any]) -> dict[str, Any]:
    """Reuse an already repaired view when an active task also appears in history."""
    depth = task.get("collab_depth")
    events = task.get("events") or []
    dispatch_count = sum(1 for e in events if e.get("kind") in ("codex_done", "dispatch"))
    codex_runs = [e for e in events if e.get("kind") == "codex_done"]
    latest_done_by_wid = {e["worker_id"]: e for e in codex_runs if e.get("worker_id")}
    sources = {}
    for worker in task["workers"]:
        wid = worker.get("worker_id")
        if wid:
            source = worker if worker.get("file_changes") or worker.get("changed_files") else latest_done_by_wid.get(wid)
            sources.setdefault(wid, source)
    for wid, event in latest_done_by_wid.items():
        sources.setdefault(wid, event)

    paths = []
    changes_by_path = {}
    parent_paths = set()
    for source in (task, *sources.values()):
        if not source:
            continue
        paths.extend(source.get("changed_files") or [])
        for change in source.get("file_changes") or []:
            if not isinstance(change, dict) or not change.get("path"):
                continue
            path = change["path"]
            paths.append(path)
            if path not in parent_paths:
                changes_by_path[path] = change
            if source is task:
                parent_paths.add(path)
    card_paths = list(dict.fromkeys(paths))
    card_changes = list(changes_by_path.values())

    # Older bridges only used resume to mark a review fix and did not record phase.
    fix_rounds = sum(
        1 for e in codex_runs if e.get("mode") == "resume" and e.get("phase") in (None, "", "codex_fixing")
    )
    return {
        "task_id": task.get("task_id"),
        "workspace_key": task.get("workspace_key"),
        "workspace_name": task.get("workspace_name"),
        "cwd": task.get("cwd"),
        "title": task.get("title"),
        "track": task.get("track"),
        "collab_mode": task.get("collab_mode") or "standard",
        "collab_depth": depth if depth in COLLAB_DEPTHS else None,
        "phase": task.get("phase"),
        "active_actor": task.get("active_actor"),
        "milestone": task.get("milestone"),
        "round_num": task.get("round_num", 0),
        "max_rounds": task.get("max_rounds", 3),
        "started_at": task.get("started_at"),
        "updated_at": task.get("updated_at"),
        "finished_at": task.get("finished_at"),
        "codex_session_id": task.get("codex_session_id"),
        "codex_model": task.get("codex_model"),
        "codex_effort": task.get("codex_effort"),
        "antigravity_model": task.get("antigravity_model"),
        "effort_override": task["effort_override"],
        "effort_source": task["effort_source"],
        "model_usage": task["model_usage"],
        "total_billable_tokens": task["total_billable_tokens"],
        "total_tokens": task["total_tokens"],
        "git_branch": task.get("git_branch"),
        "changed_files": card_paths[:25],
        "file_changes": card_changes[:25],
        "summary": task.get("summary") or "",
        "worker_count": len(task["workers"]),
        "workers": [{k: w[k] for k in ("worker_id", "worker_label", "run_id", "session_id", "status", "branch",
                                       "worktree_branch", "worktree_path", "worktree_removed", "base_commit", "base_ref",
                                       "commits_ahead", "dirty") if k in w}
                    for w in task["workers"]],
        "event_count": len(events),
        "codex_run_count": len(codex_runs),
        "dispatch_count": dispatch_count,
        "fix_rounds": fix_rounds,
        "wall_duration_sec": task["wall_duration_sec"],
        "total_codex_sec": task["total_codex_sec"],
    }


def _overlay_live_workers(view: dict[str, Any], live: dict[str, Any]) -> None:
    """Only live runs warrant Git reads. Archived worker status can outlast a process."""
    runs = {}
    for run in [*(live.get("active_runs") or []), live]:
        if (run.get("running") and run.get("worker_id")
                and (not run.get("task_id") or run["task_id"] == view.get("task_id"))):
            runs.setdefault(run["worker_id"], run)
    if not runs:
        return

    if __package__:
        from . import worktree_mgr
    else:
        import worktree_mgr

    workers = [dict(w) for w in view.get("workers") or []]
    for wid, run in runs.items():
        worker = next((w for w in workers if w.get("worker_id") == wid), None)
        wt_path = (worker or {}).get("worktree_path") or run.get("worktree_path")
        base_commit = (worker or {}).get("base_commit") or run.get("base_commit")
        if not wt_path or not base_commit:
            continue
        try:
            snap = worktree_mgr.diff_worktree(Path(wt_path), base_commit)
        except (OSError, RuntimeError, ValueError, TypeError):
            continue
        if worker is None:
            worker = {k: run[k] for k in ("worker_id", "worker_label", "run_id", "session_id",
                                          "worktree_path", "worktree_branch", "base_commit", "base_ref") if k in run}
            workers.append(worker)
        worker.update({k: snap[k] for k in ("changed_files", "file_changes", "diff_stat", "dirty",
                                            "commits_ahead", "head")})
        worker["status"] = "running"
        if run.get("run_id"):
            worker["run_id"] = run["run_id"]
    view["workers"] = workers


def build_dashboard_state(filter_workspace_key: str | None = None) -> dict[str, Any]:
    """Build a compact state payload (<1 MiB) for the Live + History MCP App UI."""
    workspaces = list_workspaces()
    global_active = get_global_active()

    # Pick active workspace: explicit filter -> running workspace -> global active -> newest
    active_wkey = filter_workspace_key
    if not active_wkey:
        running_ws = next((w["workspace_key"] for w in workspaces if w["running"]), None)
        active_wkey = running_ws or global_active.get("workspace_key")
        if not active_wkey and workspaces:
            active_wkey = workspaces[0]["workspace_key"]

    live: dict[str, Any] = {}
    ws_tasks: list[dict[str, Any]] = []
    active_task: dict[str, Any] | None = None
    live_log_tail = ""
    live_log_file = ""
    live_log_truncated = False
    live_prompt_preview = ""

    if active_wkey:
        live = read_live_status(active_wkey)
        ws_tasks = load_tasks(active_wkey)
        target_tid = live.get("task_id") or (
            global_active.get("task_id") if global_active.get("workspace_key") == active_wkey else None
        )
        if target_tid:
            active_task = next((t for t in ws_tasks if t.get("task_id") == target_tid), None)
        if active_task is None and ws_tasks:
            active_task = ws_tasks[0]

        if live.get("running"):
            live["elapsed_sec"] = round(max(0.0, time.time() - float(live.get("started_epoch") or time.time())), 1)
            live_log_file = live.get("log_file") or ""
            live_log_tail, live_log_truncated = read_tail_with_meta(live_log_file, max_lines=200, max_chars=32000)
            live_prompt_preview = read_tail_text(live.get("prompt_file"), max_lines=80, max_chars=4000)
        elif active_task:
            # Show latest run preview if available
            for ev in reversed(active_task.get("events") or []):
                if ev.get("log_file"):
                    live_log_file = ev["log_file"]
                    live_log_tail, live_log_truncated = read_tail_with_meta(live_log_file, max_lines=300, max_chars=48000)
                    live_prompt_preview = read_tail_text(ev.get("prompt_file"), max_lines=80, max_chars=4000)
                    break

    # Collect history task cards across filtered or all workspaces
    history: list[dict[str, Any]] = []
    target_ws_list = (
        [w for w in workspaces if w["workspace_key"] == filter_workspace_key]
        if filter_workspace_key
        else workspaces
    )
    for ws in target_ws_list:
        history.extend(ws_tasks if ws["workspace_key"] == active_wkey else load_tasks(ws["workspace_key"]))
    history.sort(key=lambda c: c.get("updated_at") or "", reverse=True)
    shared = shared_sessions(history)
    active_view = repair_and_enrich_task(active_task, shared=shared) if active_task else None
    history_cards = [
        _task_card(active_view) if task is active_task and active_view else summarize_task_card(task, shared=shared)
        for task in history[:50]
    ]

    # Compute KPI stats
    total_tasks = len(history_cards)
    done_tasks = [c for c in history_cards if c.get("phase") == "done"]
    first_pass = sum(1 for c in done_tasks if c.get("fix_rounds", 0) == 0 and c.get("codex_run_count", 0) > 0)
    total_runs = sum(c.get("codex_run_count", 0) for c in history_cards)
    total_fix_rounds = sum(c.get("fix_rounds", 0) for c in history_cards)
    run_durations = [c.get("total_codex_sec", 0) for c in history_cards if c.get("total_codex_sec", 0) > 0]
    avg_sec = round(sum(run_durations) / len(run_durations), 1) if run_durations else 0.0

    # Trim active_task events slightly for live payload while keeping recent details
    active_task_view = None
    if active_view:
        active_task_view = dict(active_view)
        _overlay_live_workers(active_task_view, live)
        if (active_wkey and live.get("running") and not live.get("worker_id")
                and (not live.get("task_id") or live["task_id"] == active_view.get("task_id"))):
            try:
                changes = git_diff.live_changes(_workspace_cwd(active_wkey))
            except (OSError, ValueError):
                changes = []  # Keep the archived view if the workspace is temporarily unavailable.
            if changes:
                _merge_file_changes(active_task_view, [c["path"] for c in changes], changes)
        if not live.get("running") and not live.get("worker_id") and live.get("task_id") == active_view.get("task_id"):
            for key in ("model", "effort", "session_id"):
                if key in live and active_view.get("codex_" + key):
                    live[key] = active_view["codex_" + key]
        trimmed_events = []
        for ev in active_view["events"][-30:]:
            ev_copy = dict(ev)
            if isinstance(ev_copy.get("detail"), str) and len(ev_copy["detail"]) > 2500:
                ev_copy["detail"] = ev_copy["detail"][:2500] + "\n... (点击查看完整内容)"
            trimmed_events.append(ev_copy)
        active_task_view["events"] = trimmed_events

    return {
        "server_time": utc_now_iso(),
        "data_root": str(get_data_root()),
        "active_workspace_key": active_wkey,
        "playbook_summary": summarize_playbook(active_wkey) if active_wkey else playbook_counts([]),
        "workspaces": workspaces,
        "live": live,
        "live_log_tail": live_log_tail,
        "live_log_file": live_log_file,
        "live_log_truncated": live_log_truncated,
        "live_prompt_preview": live_prompt_preview,
        "active_task": active_task_view,
        "history": history_cards,
        "stats": {
            "total_tasks": total_tasks,
            "done_tasks": len(done_tasks),
            "first_pass_count": first_pass,
            "total_runs": total_runs,
            "total_fix_rounds": total_fix_rounds,
            "avg_codex_sec": avg_sec,
            "total_billable_tokens": sum(c["total_billable_tokens"] for c in history_cards),
            "total_tokens": sum(c["total_tokens"] for c in history_cards),
            "model_usage": _aggregate_usage([row for c in history_cards for row in c["model_usage"]]),
        },
    }
