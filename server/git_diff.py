"""Workspace-relative Git snapshots and bounded unified diffs shared by the CLI and MCP."""

from __future__ import annotations

import io
import json
import os
import re
import stat
import subprocess
import time
from contextlib import ExitStack
from functools import lru_cache
from pathlib import Path, PureWindowsPath
from typing import Any, BinaryIO, Iterator

COUNT_LIMIT = 2 * 1024 * 1024
BINARY_PROBE = 8192
NEW_FILE_LIMIT = 150 * 1024
PATCH_LIMIT = 250 * 1024
ARCHIVE_LIMIT = 1536 * 1024
VIEW_LIMIT = 280 * 1024
LINE_LIMIT = 2500
PATH_BATCH_BYTES = 64 * 1024
DIFF_OPTIONS = ("--no-color", "--no-ext-diff", "--no-textconv", "--relative")
PATCH_OPTIONS = (*DIFF_OPTIONS, "--unified=3", "--src-prefix=a/", "--dst-prefix=b/")
PRIVATE_FILES = {".netrc", ".npmrc", ".pypirc", "auth.json", "credentials.json", "id_rsa", "id_ed25519"}


def checked_path(cwd: Path, name: str) -> Path:
    """Validate a literal file path before archive lookup, Git access or reading untracked text."""
    if not isinstance(name, str) or not name.strip() or "\0" in name:
        raise ValueError("A non-empty relative file_path is required")
    path = Path(name)
    windows = PureWindowsPath(name)
    if windows.anchor or ".." in windows.parts or not path.parts or path.as_posix() != name:
        raise ValueError("Invalid relative file_path")
    lower = path.name.lower()
    if (".git" in (p.lower() for p in path.parts) or lower in PRIVATE_FILES
            or lower == ".env" or lower.startswith(".env.") or lower.endswith((".pem", ".key"))):
        raise ValueError("Private files are not available for diff")
    target = cwd / path
    try:
        if not target.resolve().is_relative_to(cwd) or target.is_dir():
            raise ValueError("Path must refer to a file inside the workspace")
    except (OSError, RuntimeError) as exc:
        raise ValueError("Cannot resolve workspace file") from exc
    return target


def _command(cwd: Path, *args: str) -> list[str]:
    """Prevent Git pathspec magic, optional index writes, and quoted UTF-8 names."""
    return ["git", "--no-optional-locks", "--literal-pathspecs", "-C", str(cwd), "-c", "core.quotePath=false", *args]


def _git_env() -> dict[str, str]:
    """Keep an invoking hook's repository and index from overriding the registered workspace."""
    env = os.environ.copy()
    for key in ("GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"):
        env.pop(key, None)
    return env


def git(cwd: Path, *args: str) -> str:
    """Return Git metadata, allowing the bridge to run without Git or an initial commit."""
    try:
        result = subprocess.run(_command(cwd, *args), capture_output=True, timeout=10, env=_git_env())
        return result.stdout.decode("utf-8", "replace") if result.returncode == 0 else ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def git_head(cwd: Path) -> str:
    """Return the exact revision before or after a run, empty on an unborn branch."""
    return git(cwd, "rev-parse", "--verify", "HEAD").strip()


def _numstat(output: str) -> dict[str, dict[str, Any]]:
    """Parse NUL-delimited stats, including the old/new pair emitted for renames."""
    stats = {}
    entries = iter(output.split("\0"))
    for entry in entries:
        if not entry:
            continue
        fields = entry.split("\t", 2)
        if len(fields) != 3:
            continue
        added, deleted, name = fields
        if not name:
            next(entries, None)  # old name
            name = next(entries, "")
        binary = added == "-" or deleted == "-"
        if not name or (not binary and not (added.isdecimal() and deleted.isdecimal())):
            continue
        stats[name] = {"added": 0 if binary else int(added), "deleted": 0 if binary else int(deleted),
                       "is_binary": binary}
    return stats


def _status(cwd: Path) -> Iterator[tuple[str, str, str]]:
    """Yield short status, workspace-relative destination and optional rename source."""
    prefix = git(cwd, "rev-parse", "--show-prefix").rstrip("\n")
    output = git(cwd, "status", "--short", "-z", "--untracked-files=all", "--", ".")
    entries = iter(output.split("\0"))
    for entry in entries:
        if not entry:
            continue
        status, path = entry[:2], entry[3:].removeprefix(prefix)
        old = next(entries).removeprefix(prefix) if status[0] in "RC" else ""
        yield status, path, old


def _quoted(name: str) -> str:
    """Escape unusual Git names without quoting ordinary spaces or non-ASCII filenames."""
    return json.dumps(name, ensure_ascii=False) if re.search(r'["\\\x00-\x1f]', name) else name


def _new_file(cwd: Path, name: str, limit: int) -> tuple[dict[str, Any], bytes]:
    """Count bounded text without following symlinks. A zero preview limit skips patch generation."""
    path = checked_path(cwd, name)
    stats = {"added": 0, "deleted": 0, "is_binary": False}
    if path.is_symlink() or not path.is_file():
        return stats, b""
    # A running editor can swap an ancestor or file after validation. Pin each directory on open.
    with ExitStack() as stack:
        directory = os.open(cwd, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, directory)
        for part in Path(name).parts[:-1]:
            directory = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            stack.callback(os.close, directory)
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        stream = stack.enter_context(os.fdopen(fd, "rb"))
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            return stats, b""
        size = info.st_size
        raw = stream.read(COUNT_LIMIT + 1 if size <= COUNT_LIMIT else max(BINARY_PROBE, limit + 1))
    stats["is_binary"] = b"\0" in raw[:BINARY_PROBE]
    count = raw.count(b"\n") + int(bool(raw) and not raw.endswith(b"\n"))
    if not stats["is_binary"] and size <= COUNT_LIMIT:
        stats["added"] = count
    if not limit:
        return stats, b""
    a, b = _quoted("a/" + name), _quoted("b/" + name)
    mode = "100755" if info.st_mode & stat.S_IXUSR else "100644"
    header = f"diff --git {a} {b}\nnew file mode {mode}\n".encode()
    if stats["is_binary"]:
        return stats, header + f"Binary files /dev/null and {b} differ\n".encode()
    if size > limit and limit == NEW_FILE_LIMIT:
        return stats, header + b"# diff omitted (>150 KiB)\n"
    if not count:
        return stats, header
    header += f"--- /dev/null\n+++ {b}\n@@ -0,0 +1,{count} @@\n".encode()
    body = b"+" + raw[:limit].replace(b"\n", b"\n+")
    body = body[:-1] if raw.endswith(b"\n") else body + b"\n\\ No newline at end of file\n"
    return stats, header + body


def _sections(stream: BinaryIO, limit: int = PATCH_LIMIT) -> Iterator[tuple[bytes, bytes]]:
    """Stream complete file sections, discarding oversized bodies even for a single huge line."""
    header = b""
    section = bytearray()
    start = True
    while chunk := stream.readline(64 * 1024):
        if start and chunk.startswith(b"diff --git "):
            if header:
                yield header, bytes(section)
            header = chunk
            section.clear()
        start = chunk.endswith(b"\n")
        if len(section) <= limit:
            section.extend(chunk)
    if header:
        yield header, bytes(section)


def _path_batches(files: list[tuple[str, str]]) -> Iterator[list[str]]:
    """Limit Git argument size without splitting the two sides of a rename."""
    paths = []
    size = 0
    for path, old in files:
        length = len(path.encode()) + len(old.encode()) + 2
        if paths and size + length > PATH_BATCH_BYTES:
            yield paths
            paths = []
            size = 0
        paths.append(path)
        if old:
            paths.append(old)
        size += length
    if paths:
        yield paths


def _archive_tracked(cwd: Path, revision: list[str], files: list[tuple[str, str]], archive: BinaryIO) -> None:
    """Stream only validated tracked paths, stopping at complete file boundaries."""
    for paths in _path_batches(files):
        cmd = _command(cwd, "diff", *PATCH_OPTIONS, *revision, "--", *paths)
        with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=_git_env()) as proc:
            assert proc.stdout is not None
            for header, section in _sections(proc.stdout):
                if len(section) > PATCH_LIMIT:
                    section = header + b"# diff omitted (>250 KiB)\n"
                if archive.tell() + len(section) > ARCHIVE_LIMIT:
                    proc.terminate()
                    return
                archive.write(section)


@lru_cache(maxsize=16)
def _live_changes(cwd: Path, interval: int) -> list[dict[str, Any]]:
    """Scan once per workspace and time bucket, without opening an archive or refreshing the index."""
    entries = list(_status(cwd))
    if not entries:  # Includes clean workspaces and non-Git directories.
        return []
    revision = "HEAD" if git_head(cwd) else "--cached"
    stats = _numstat(git(cwd, "diff", *DIFF_OPTIONS, "--numstat", "-z", revision, "--", "."))
    changes = []
    for status, path, _ in entries:
        info = stats.get(path, {"added": 0, "deleted": 0, "is_binary": False})
        if status == "??":
            try:
                info, _ = _new_file(cwd, path, limit=0)
            except (OSError, ValueError):
                continue  # Private, outside the workspace or replaced during the scan.
        changes.append({"path": path, "status": status.strip(), **info})
    return changes


def live_changes(cwd: Path) -> list[dict[str, Any]]:
    """Return independent dashboard rows from the current two-second Git snapshot."""
    return [dict(row) for row in _live_changes(cwd, int(time.monotonic() // 2))]


def snapshot(cwd: Path, diff_file: Path) -> dict[str, Any]:
    """Collect one HEAD-relative worktree snapshot and the compatible legacy status fields."""
    head = git_head(cwd)
    branch = git(cwd, "symbolic-ref", "--short", "HEAD").strip() or head[:7]
    is_git = git(cwd, "rev-parse", "--is-inside-work-tree").strip() == "true"
    result: dict[str, Any] = {
        "is_git": is_git, "head": head or None, "branch": branch, "diff_stat": "",
        "status_lines": [], "changed_files": [], "file_changes": [], "diff_file": None,
    }
    if not is_git:
        return result
    # On an unborn branch the index is the only tracked snapshot available.
    revision = ["HEAD"] if head else ["--cached"]
    stats = _numstat(git(cwd, "diff", *DIFF_OPTIONS, "--numstat", "-z", *revision, "--", "."))
    result["diff_stat"] = git(cwd, "diff", *DIFF_OPTIONS, "--stat", *revision, "--", ".").rstrip()
    tracked = []
    untracked = []
    for status, path, old in _status(cwd):
        label = f"{_quoted(old)} -> {_quoted(path)}" if old else _quoted(path)
        result["status_lines"].append(f"{status} {label}")
        result["changed_files"].append(path)
        info = stats.get(path, {"added": 0, "deleted": 0, "is_binary": False})
        change = {"path": path, "status": status.strip(), **info}
        result["file_changes"].append(change)
        try:
            checked_path(cwd, path)
            if old:
                checked_path(cwd, old)
        except ValueError:
            continue
        if status == "??":
            untracked.append(change)
        else:
            tracked.append((path, old))
    try:
        with diff_file.open("wb") as archive:
            if tracked:
                _archive_tracked(cwd, revision, tracked, archive)
            for change in untracked:
                try:
                    info, section = _new_file(cwd, change["path"], NEW_FILE_LIMIT)
                except (OSError, ValueError):
                    continue  # The worktree can change during capture.
                change.update(info)
                if archive.tell() + len(section) <= ARCHIVE_LIMIT:
                    archive.write(section)
        result["diff_file"] = str(diff_file)
    except OSError:
        # A missing archive must not suppress the Codex completion event.
        pass
    return result


def _unquote(name: str) -> str:
    """Decode Git's C-style quoting, including octal UTF-8 from older status lines."""
    if not name.startswith('"') or not name.endswith('"'):
        return name
    escapes = {"n": "\n", "r": "\r", "t": "\t", "a": "\a", "b": "\b", "v": "\v", "f": "\f"}
    def decode(match: re.Match[str]) -> str:
        text = match[0]
        if len(text) == 2:
            return escapes.get(text[1], text[1])
        return bytes(int(octal, 8) for octal in text.split("\\")[1:]).decode("utf-8", "replace")
    return re.sub(r"(?:\\[0-7]{3})+|\\.", decode, name[1:-1])


@lru_cache(maxsize=32)
def _legacy_stats(cwd: Path, interval: int) -> dict[str, dict[str, Any]]:
    """Share two batched, short-lived lookups across polling cards in the same workspace."""
    last = git(cwd, "log", "-1", "--format=", *DIFF_OPTIONS, "--numstat", "-z", "--", ".")
    live = git(cwd, "diff", *DIFF_OPTIONS, "--numstat", "-z", "HEAD", "--", ".")
    return {**_numstat(last), **_numstat(live)}


def legacy_changes(task: dict[str, Any], cwd: Path | None) -> list[dict[str, Any]]:
    """Backfill missing structured entries while giving archived measurements precedence."""
    changes = {c["path"]: c for c in task.get("file_changes") or []}
    missing = [p for p in task.get("changed_files") or [] if p not in changes]
    if not missing:
        return list(changes.values())
    statuses = {}
    for event in task.get("events") or []:
        for line in event.get("git_status") or []:
            match = re.match(r"^([ MADRCUT?!]{2}|[MADRCUT]) (.*)$", line)
            if match:
                status = match[1].strip()
                name = match[2].split(" -> ", 1)[-1] if status.startswith(("R", "C")) else match[2]
                statuses[_unquote(name)] = status
    stats = _legacy_stats(cwd, int(time.monotonic() // 15)) if cwd else {}
    for raw in missing:
        path = _unquote(raw)
        if path not in changes:
            changes[path] = {"path": path, "status": statuses.get(path, ""),
                             "added": 0, "deleted": 0, "is_binary": False, **stats.get(path, {})}
    return list(changes.values())


def archived_section(archive: Path, name: str) -> bytes:
    """Return a single matching patch, never neighboring paths with similar prefixes."""
    with archive.open("rb") as stream:
        data = stream.read(ARCHIVE_LIMIT)
    expected = f"diff --git {_quoted('a/' + name)} {_quoted('b/' + name)}"
    for header, section in _sections(io.BytesIO(data), VIEW_LIMIT):
        if header.decode("utf-8", "replace").rstrip("\n") == expected:
            return section
        for line in section.split(b"\n", 10)[:10]:
            if line.startswith((b"rename to ", b"copy to ")):
                if _unquote(line.split(b" to ", 1)[1].decode("utf-8", "replace")) == name:
                    return section
    return b""


HUNK = re.compile(r"^@@ -([0-9]{1,12})(?:,([0-9]{1,12}))? \+([0-9]{1,12})(?:,([0-9]{1,12}))? @@")


def parse_patch(
    name: str, raw: bytes, source: str, *, commit_ref: str | None = None, change: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Bound the encoded preview and assign independent original/new line numbers per hunk."""
    utf8 = raw[:VIEW_LIMIT].decode("utf-8", "replace").encode()
    text = utf8[:VIEW_LIMIT].decode("utf-8", "ignore")
    lines = text.split("\n", LINE_LIMIT)
    truncated = max(len(raw), len(utf8)) > VIEW_LIMIT or (len(lines) > LINE_LIMIT and bool(lines[-1]))
    if len(lines) > LINE_LIMIT:
        text = "\n".join(lines[:LINE_LIMIT]) + "\n"
    status = "M"
    added = deleted = 0
    binary = False
    hunks: list[dict[str, Any]] = []
    old = new = 0
    for line in lines[:LINE_LIMIT]:
        if match := HUNK.match(line):
            old, new = int(match[1]), int(match[3])
            hunks.append({"header": line, "old_start": old, "old_count": int(match[2] or 1),
                          "new_start": new, "new_count": int(match[4] or 1), "lines": []})
        elif not hunks:
            if line.startswith(("new file mode", "--- /dev/null")):
                status = "A"
            elif line.startswith(("deleted file mode", "+++ /dev/null")):
                status = "D"
            elif line.startswith("rename to "):
                status = "R"
            elif line.startswith(("Binary files ", "GIT binary patch")):
                binary = True
            elif line.startswith("# diff omitted"):
                truncated = True
        elif line:
            kind = {"+": "add", "-": "del", " ": "context"}.get(line[0], "meta")
            has_old, has_new = kind in ("del", "context"), kind in ("add", "context")
            hunks[-1]["lines"].append({
                "type": kind, "old_line": old if has_old else None, "new_line": new if has_new else None,
                "text": line if kind == "meta" else line[1:],
            })
            old += has_old
            new += has_new
            added += kind == "add"
            deleted += kind == "del"
    result = {
        "file_path": name, "status": (change or {}).get("status") or status, "source": source,
        "added": added, "deleted": deleted, "is_binary": binary,
        "truncated": truncated, "hunks": hunks, "raw_diff": text,
    }
    if commit_ref:
        result["commit_ref"] = commit_ref[:12]
    if truncated and change:
        for key in ("added", "deleted", "is_binary"):
            if key in change:
                result[key] = change[key]
    return result


def _patch(cwd: Path, name: str, *args: str) -> bytes:
    """Read at most one extra byte from Git so truncation is visible to the app."""
    cmd = _command(cwd, *args, *PATCH_OPTIONS, "--no-renames", "--", name)
    try:
        with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=_git_env()) as proc:
            assert proc.stdout is not None
            raw = proc.stdout.read(VIEW_LIMIT + 1)
            if len(raw) > VIEW_LIMIT:
                proc.terminate()
            # Even a literal pathspec can match descendants of a now-deleted directory.
            expected = f"diff --git {_quoted('a/' + name)} {_quoted('b/' + name)}\n".encode()
            return raw if raw.startswith(expected) else b""
    except OSError:
        return b""


def _git_view(cwd: Path, name: str, *args: str, commit: str | None = None) -> dict[str, Any] | None:
    """Resolve exact file totals separately when the patch preview had to be cut short."""
    raw = _patch(cwd, name, *args)
    if not raw:
        return None
    view = parse_patch(name, raw, "commit" if commit else "working_tree", commit_ref=commit)
    if view["truncated"]:
        output = git(cwd, *args, *DIFF_OPTIONS, "--no-renames", "--numstat", "-z", "--", name)
        view.update(_numstat(output).get(name, {}))
    return view


def current_or_committed(cwd: Path, name: str, run: dict[str, Any]) -> dict[str, Any]:
    """Prefer working changes, then the run's revision range or the last commit touching this file."""
    if view := _git_view(cwd, name, "diff", "HEAD"):
        return view
    if not git_head(cwd) and (view := _git_view(cwd, name, "diff", "--cached")):
        return view
    if git(cwd, "ls-files", "--others", "--exclude-standard", "-z", "--", name) == name + "\0":
        change, raw = _new_file(cwd, name, VIEW_LIMIT)
        if raw:
            return parse_patch(name, raw, "untracked", change=change)
    before, after = run.get("git_head_before"), run.get("git_head_after")
    if before != after and all(re.fullmatch(r"[a-fA-F0-9]{7,64}", sha or "") for sha in (before, after)):
        if view := _git_view(cwd, name, "diff", f"{before}..{after}", commit=after):
            return view
    sha = git(cwd, "log", "-n", "1", "--format=%H", "--", name).strip()
    if re.fullmatch(r"[a-f0-9]{40,64}", sha):
        if view := _git_view(cwd, name, "show", "--format=", sha, commit=sha):
            return view
    raise FileNotFoundError("No diff available for this file")
