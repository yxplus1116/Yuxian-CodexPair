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
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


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


def atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".tmp.{os.getpid()}.{uuid.uuid4().hex[:6]}")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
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


def workspace_dir(workspace_key: str) -> Path:
    d = get_data_root() / "workspaces" / workspace_key
    (d / "runs").mkdir(parents=True, exist_ok=True)
    return d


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
    except OSError:
        return False


def write_live_status(workspace_key: str, payload: dict[str, Any]) -> None:
    payload = dict(payload)
    payload["workspace_key"] = workspace_key
    payload["updated_at"] = utc_now_iso()
    atomic_write_json(workspace_dir(workspace_key) / "live.json", payload)


def read_live_status(workspace_key: str) -> dict[str, Any]:
    live = read_json(workspace_dir(workspace_key) / "live.json", {})
    if not isinstance(live, dict):
        return {}
    if live.get("running"):
        pid = live.get("pid")
        if pid is not None and not is_pid_alive(pid):
            live["running"] = False
            live["stale_process_exited"] = True
            live["active_actor"] = "idle"
    return live


def upsert_task_event(
    *,
    cwd: str | Path,
    task_id: str | None = None,
    title: str | None = None,
    track: str | None = None,
    phase: str | None = None,
    active_actor: str | None = None,
    milestone: str | None = None,
    summary: str | None = None,
    round_num: int | None = None,
    max_rounds: int | None = None,
    codex_session_id: str | None = None,
    codex_model: str | None = None,
    codex_effort: str | None = None,
    git_branch: str | None = None,
    changed_files: list[str] | None = None,
    event: dict[str, Any] | None = None,
    start_new_task: bool = False,
) -> dict[str, Any]:
    """Create or update a task record and optionally append a timeline event."""
    wkey, _wdir, meta = ensure_workspace(cwd)
    tasks = load_tasks(wkey)
    now = utc_now_iso()

    target: dict[str, Any] | None = None
    target_idx: int = -1

    if not start_new_task:
        if task_id:
            for idx, item in enumerate(tasks):
                if item.get("task_id") == task_id:
                    target = item
                    target_idx = idx
                    break
        elif tasks:
            # Reuse latest open task unless it's already done/blocked and we are starting fresh planning
            latest = tasks[0]
            latest_phase = latest.get("phase")
            if latest_phase not in ("done",) or phase in ("reviewing", "codex_fixing", "done"):
                target = latest
                target_idx = 0

    if target is None:
        new_id = task_id or f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}"
        target = {
            "task_id": new_id,
            "workspace_key": wkey,
            "workspace_name": meta["name"],
            "cwd": meta["cwd"],
            "title": title or "Codex Pair 协作任务",
            "track": track or "track_a",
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
            "changed_files": changed_files or [],
            "summary": summary or "",
            "events": [],
        }
        tasks.insert(0, target)
        target_idx = 0
    else:
        if title:
            target["title"] = title
        if track:
            target["track"] = track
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
        if changed_files is not None:
            # Merge preserving order
            merged = list(dict.fromkeys(list(target.get("changed_files") or []) + list(changed_files)))
            target["changed_files"] = merged
        target["updated_at"] = now
        if phase == "done":
            target["finished_at"] = now
        elif phase in ("planning", "awaiting_approval", "codex_coding", "reviewing", "codex_fixing"):
            target["finished_at"] = None
        # Move updated task to top
        if target_idx > 0:
            tasks.pop(target_idx)
            tasks.insert(0, target)

    if event:
        ev = dict(event)
        ev.setdefault("event_id", f"ev-{uuid.uuid4().hex[:8]}")
        ev.setdefault("timestamp", now)
        target.setdefault("events", []).append(ev)

    save_tasks(wkey, tasks)
    set_global_active(wkey, target["task_id"], meta["cwd"])
    return target


def list_workspaces() -> list[dict[str, Any]]:
    ws_root = get_data_root() / "workspaces"
    if not ws_root.is_dir():
        return []
    result: list[dict[str, Any]] = []
    for child in ws_root.iterdir():
        if not child.is_dir():
            continue
        meta = read_json(child / "meta.json", {})
        if not meta.get("workspace_key"):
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
                "running": bool(live.get("running")),
            }
        )
    result.sort(key=lambda item: (not item["running"], item.get("updated_at") or ""), reverse=False)
    # Sort running first, then newest updated_at descending
    result.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
    result.sort(key=lambda item: 0 if item["running"] else 1)
    return result


def read_tail_text(path_str: str | None, max_lines: int = 45, max_chars: int = 12000) -> str:
    if not path_str:
        return ""
    p = Path(path_str)
    if not p.is_file():
        return ""
    try:
        raw = p.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return ""
    lines = raw.splitlines()
    tail = "\n".join(lines[-max_lines:])
    if len(tail) > max_chars:
        tail = tail[-max_chars:]
    return tail


def safe_read_artifact(file_path: str, max_chars: int = 120000) -> tuple[bool, str, bool]:
    """Safely read a file strictly inside the codex-bridge data directory."""
    root = get_data_root().resolve()
    try:
        target = Path(file_path).expanduser().resolve()
    except Exception:
        return False, "Invalid path", False
    if root not in target.parents and target != root:
        return False, "Access denied: path is outside Codex Pair archive directory", False
    if not target.is_file():
        return False, "Artifact file not found", False
    text = target.read_text(encoding="utf-8", errors="replace")
    truncated = len(text) > max_chars
    if truncated:
        text = text[-max_chars:]
    return True, text, truncated


def summarize_task_card(task: dict[str, Any]) -> dict[str, Any]:
    events = task.get("events") or []
    dispatch_count = sum(1 for e in events if e.get("kind") in ("codex_done", "dispatch"))
    codex_runs = [e for e in events if e.get("kind") == "codex_done"]
    total_codex_sec = round(sum(float(e.get("duration_sec") or 0) for e in codex_runs), 1)
    fix_rounds = sum(1 for e in codex_runs if e.get("mode") == "resume")
    return {
        "task_id": task.get("task_id"),
        "workspace_key": task.get("workspace_key"),
        "workspace_name": task.get("workspace_name"),
        "cwd": task.get("cwd"),
        "title": task.get("title"),
        "track": task.get("track"),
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
        "git_branch": task.get("git_branch"),
        "changed_files": (task.get("changed_files") or [])[:25],
        "summary": task.get("summary") or "",
        "event_count": len(events),
        "codex_run_count": len(codex_runs),
        "dispatch_count": dispatch_count,
        "fix_rounds": fix_rounds,
        "total_codex_sec": total_codex_sec,
    }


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
    active_task: dict[str, Any] | None = None
    live_log_tail = ""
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
            live_log_tail = read_tail_text(live.get("log_file"), max_lines=50, max_chars=9000)
            live_prompt_preview = read_tail_text(live.get("prompt_file"), max_lines=80, max_chars=4000)
        elif active_task:
            # Show latest run preview if available
            for ev in reversed(active_task.get("events") or []):
                if ev.get("log_file"):
                    live_log_tail = read_tail_text(ev.get("log_file"), max_lines=40, max_chars=6000)
                    live_prompt_preview = read_tail_text(ev.get("prompt_file"), max_lines=80, max_chars=4000)
                    break

    # Collect history task cards across filtered or all workspaces
    history_cards: list[dict[str, Any]] = []
    target_ws_list = (
        [w for w in workspaces if w["workspace_key"] == filter_workspace_key]
        if filter_workspace_key
        else workspaces
    )
    for ws in target_ws_list:
        for task in load_tasks(ws["workspace_key"]):
            history_cards.append(summarize_task_card(task))
    history_cards.sort(key=lambda c: c.get("updated_at") or "", reverse=True)
    history_cards = history_cards[:50]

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
    if active_task:
        active_task_view = dict(active_task)
        trimmed_events = []
        for ev in (active_task.get("events") or [])[-30:]:
            ev_copy = dict(ev)
            if isinstance(ev_copy.get("detail"), str) and len(ev_copy["detail"]) > 2500:
                ev_copy["detail"] = ev_copy["detail"][:2500] + "\n... (点击查看完整内容)"
            trimmed_events.append(ev_copy)
        active_task_view["events"] = trimmed_events

    return {
        "server_time": utc_now_iso(),
        "data_root": str(get_data_root()),
        "active_workspace_key": active_wkey,
        "workspaces": workspaces,
        "live": live,
        "live_log_tail": live_log_tail,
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
        },
    }
