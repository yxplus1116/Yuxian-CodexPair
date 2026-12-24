"""Manage external candidate checkouts. Only explicit lifecycle commands inspect Git state."""

from __future__ import annotations

import hashlib
import re
import subprocess
from contextlib import contextmanager, nullcontext
from pathlib import Path
from typing import Any, Iterator

if __package__:
    from . import git_diff, pair_store
else:
    import git_diff
    import pair_store


def _run_git(cwd: Path, *args: str, timeout: float = 30.0) -> str:
    """Keep Git failures distinct from a successful empty status, including timeouts"""
    try:
        result = subprocess.run(git_diff._command(cwd, *args), env=git_diff._git_env(),
                                capture_output=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(f"git {args[0]} failed: {exc}") from exc
    if result.returncode:
        detail = (result.stderr or result.stdout).decode("utf-8", "replace").strip()
        raise RuntimeError(f"git {args[0]} failed ({result.returncode}): {detail}")
    return result.stdout.decode("utf-8", "replace")


def _worker_root(workspace_key: str) -> Path:
    """Reject redirected workspace parents before creating directories or trusting archive paths"""
    if not pair_store._valid_archive_key(workspace_key):
        raise ValueError("Invalid workspace_key")
    root = pair_store.get_data_root().resolve() / "worktrees" / workspace_key
    if root.parent.is_symlink() or root.is_symlink():
        raise ValueError("Invalid managed worktree root")
    return root


def _check_path(key: str, path: Path) -> None:
    """Allow exactly one real worker directory below the canonical workspace root"""
    root = _worker_root(key)
    if (path.parent != root or not pair_store._valid_archive_key(path.name) or len(path.name) > 40
            or path.is_symlink() or path.resolve() != path):
        raise ValueError("Invalid managed worktree path")


def _managed_path(repo: Path, key: str, path: Path) -> Path:
    """Reject nesting under the source even for a workspace opened in a subdirectory"""
    _check_path(key, path)
    top = Path(_run_git(repo, "rev-parse", "--show-toplevel").rstrip("\n")).resolve()
    if path.is_relative_to(top):
        raise ValueError("Managed worktree must be outside the source repository")
    return path


_AUTO_TASK_ID_RE = re.compile(r"^\d{8}-\d{6}-([0-9a-fA-F]{6,})$")
_SHORT_TASK_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,12}$")


def _validate_branch_parts(task_id: str, worker_id: str) -> None:
    """Validate task and worker identifiers before formatting any managed branch name"""
    if not pair_store._valid_archive_key(worker_id) or len(worker_id) > 40:
        raise ValueError("Invalid worker_id")
    if not isinstance(task_id, str) or not task_id.strip():
        raise ValueError("Invalid task_id")


def _legacy_worker_branch(task_id: str, worker_id: str) -> str:
    """Retain the historical codex-pair/{slug}/{worker_id} naming for existing checkouts"""
    _validate_branch_parts(task_id, worker_id)
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", task_id).strip("-")[:80]
    if slug != task_id:
        slug = f"{slug or 'task'}-{hashlib.sha256(task_id.encode()).hexdigest()[:10]}"
    return f"codex-pair/{slug}/{worker_id}"


def worker_branch(task_id: str, worker_id: str) -> str:
    """Generate concise, collision-safe managed branches under cp/"""
    _validate_branch_parts(task_id, worker_id)
    if match := _AUTO_TASK_ID_RE.fullmatch(task_id):
        tag = match.group(1)
    elif _SHORT_TASK_ID_RE.fullmatch(task_id):
        tag = task_id
    else:
        clean = re.sub(r"[^A-Za-z0-9_-]+", "-", task_id).strip("-")[:8].rstrip("-")
        tag = f"{clean or 't'}-{hashlib.sha256(task_id.encode()).hexdigest()[:6]}"
    return f"cp/{tag}/{worker_id}"


def _allowed_worker_branches(task_id: str, worker_id: str) -> tuple[str, ...]:
    """Accept both new concise cp/ branches and legacy codex-pair/ branches for one lane"""
    return (worker_branch(task_id, worker_id), _legacy_worker_branch(task_id, worker_id))


def _check_branch(repo: Path, branch: str) -> None:
    """Reject special branch expressions such as Git's previous checkout shorthand"""
    if _run_git(repo, "check-ref-format", "--branch", branch).rstrip("\n") != branch:
        raise ValueError("Invalid branch")


def _branch_head(repo: Path, branch: str) -> str:
    return _run_git(repo, "show-ref", "--verify", "--hash", f"refs/heads/{branch}").strip()


def _registered(repo: Path) -> dict[Path, str]:
    """Read literal registered paths, keeping detached checkouts distinct from missing ones"""
    records = _run_git(repo, "worktree", "list", "--porcelain", "-z")
    result = {}
    for record in records.split("\0\0"):
        fields = dict(line.partition(" ")[::2] for line in record.split("\0"))
        if "worktree" in fields:
            result[Path(fields["worktree"])] = fields.get("branch", "").removeprefix("refs/heads/")
    return result


def _verify_checkout(repo: Path, path: Path, branch: str, registered: dict[Path, str]) -> None:
    """A directory or a similarly named branch in another repository cannot claim a worker"""
    if not branch or registered.get(path) != branch or not path.is_dir():
        raise RuntimeError("Worktree is not registered on the expected branch")
    if ((path / ".git").is_symlink() or not (path / ".git").is_file()
            or _run_git(path, "symbolic-ref", "HEAD").strip() != f"refs/heads/{branch}"
            or _run_git(path, "rev-parse", "--path-format=absolute", "--git-common-dir")
            != _run_git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir")):
        raise RuntimeError("Worktree repository or branch mismatch")


def _running(runs: list[dict[str, Any]], path: Path, branch: str) -> bool:
    """Match live dispatches even when a caller only supplies a worker ID or branch"""
    return any(run.get("worktree_path") == str(path) or run.get("execution_cwd") == str(path)
               or run.get("worker_id") == path.name or run.get("worktree_branch") == branch for run in runs)


@contextmanager
def _idle_worker(key: str, path: Path, branch: str) -> Iterator[None]:
    """Exclude new dispatches between the final live check and merge or removal"""
    with pair_store._workspace_lock(key):
        runs = pair_store._read_live_runs_locked(pair_store.workspace_dir(key) / "live_runs")
        # A dispatch may already own the lane before its first heartbeat
        reserved = any(w.get("worktree_path") == str(path) and w.get("status") == "running"
                       and pair_store.is_pid_alive(w.get("pid"))
                       for task in pair_store.load_tasks(key) for w in task.get("workers") or [])
        if reserved or _running(runs, path, branch):
            raise RuntimeError("Worker is running")
        yield


def create_worktree(repo_cwd: Path, workspace_key: str, task_id: str, worker_id: str, *,
                    base_ref: str = "HEAD") -> dict[str, Any]:
    """Create a branch at the requested commit or reuse its exact checkout without resetting it"""
    branch = worker_branch(task_id, worker_id)
    legacy = _legacy_worker_branch(task_id, worker_id)
    path = _managed_path(repo_cwd, workspace_key, _worker_root(workspace_key) / worker_id)
    _check_branch(repo_cwd, branch)
    if not base_ref or base_ref.startswith("-"):
        raise ValueError("Invalid base_ref")
    base = _run_git(repo_cwd, "rev-parse", "--verify", f"{base_ref}^{{commit}}").strip()
    with _idle_worker(workspace_key, path, branch):
        if path.exists():
            registered = _registered(repo_cwd)
            if registered.get(path) == legacy:
                branch = legacy
                _check_branch(repo_cwd, branch)
            _verify_checkout(repo_cwd, path, branch, registered)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            _run_git(repo_cwd, "worktree", "add", "-b", branch, str(path), base)
    return {"worker_id": worker_id, "task_id": task_id, "workspace_key": workspace_key,
            "branch": branch, "worktree_path": str(path), "base_ref": base_ref,
            "base_commit": base, "created_at": pair_store.utc_now_iso()}


def _status(path: Path) -> str:
    """Include untracked files and submodule changes even if local status defaults hide them"""
    return _run_git(path, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")


def _revisions(path: Path, base: str) -> dict[str, Any]:
    """Measure only the branch tip and distance needed by explicit list and diff requests"""
    if not re.fullmatch(r"[0-9a-fA-F]{7,64}", base):
        raise ValueError("Invalid base commit")
    return {"head": _run_git(path, "rev-parse", "--verify", "HEAD").strip(),
            "commits_ahead": int(_run_git(path, "rev-list", "--count", f"{base}..HEAD"))}


def diff_worktree(wt_path: Path, base_commit: str, *, diff_file: Path | None = None) -> dict[str, Any]:
    """Compare the original base directly to disk, including edits made after worker commits"""
    _check_path(wt_path.parent.name, wt_path)
    if (wt_path / ".git").is_symlink() or not (wt_path / ".git").is_file():
        raise ValueError("Invalid worker checkout")
    revisions = _revisions(wt_path, base_commit)
    branch = _run_git(wt_path, "symbolic-ref", "--short", "HEAD").strip()
    status = _status(wt_path)
    options = ("diff", *git_diff.DIFF_OPTIONS)
    stats = git_diff._numstat(_run_git(wt_path, *options, "--numstat", "-z", base_commit, "--"))
    stat = _run_git(wt_path, *options, "--stat", base_commit, "--").rstrip()
    names = _run_git(wt_path, *options, "--name-status", "-z", base_commit, "--")
    entries = iter(names.split("\0"))
    changes = []
    tracked = []
    for code in entries:
        if not code:
            continue
        old = next(entries) if code[0] in "RC" else ""
        name = next(entries)
        try:
            git_diff.checked_path(wt_path, name)
            if old:
                git_diff.checked_path(wt_path, old)
        except ValueError:
            continue
        if name not in stats:
            raise RuntimeError("Worker changed during diff capture")
        tracked.append((name, old))
        changes.append({"path": name, "status": code[0], **stats[name]})

    others = _run_git(wt_path, "ls-files", "--others", "--exclude-standard", "-z")
    with diff_file.open("wb") if diff_file else nullcontext() as archive:
        if archive and tracked:
            git_diff._archive_tracked(wt_path, [base_commit], tracked, archive)
        for name in others.split("\0"):
            if not name:
                continue
            try:
                info, section = git_diff._new_file(wt_path, name, git_diff.NEW_FILE_LIMIT if archive else 0)
            except (ValueError, FileNotFoundError):
                continue  # Private or removed since ls-files
            changes.append({"path": name, "status": "??", **info})
            stat += f"\n {git_diff._quoted(name)} | untracked"
            if archive and archive.tell() + len(section) <= git_diff.ARCHIVE_LIMIT:
                archive.write(section)
    return {**revisions, "is_git": True, "branch": branch, "base_commit": base_commit,
            "dirty": bool(status), "status_lines": status.splitlines(), "diff_stat": stat.lstrip("\n"),
            "changed_files": [change["path"] for change in changes], "file_changes": changes,
            "diff_file": str(diff_file) if diff_file else None}


def list_worktrees(repo_cwd: Path, workspace_key: str, *, task_id: str | None = None) -> list[dict[str, Any]]:
    """Cross-check saved lanes on demand, retaining removed workers for history"""
    registered = _registered(repo_cwd)
    runs = pair_store.read_live_runs(workspace_key)
    result = []
    for task in pair_store.load_tasks(workspace_key):
        tid = task["task_id"]
        if task_id is not None and tid != task_id:
            continue
        for worker in task.get("workers") or []:
            wid = worker["worker_id"]
            allowed = _allowed_worker_branches(tid, wid)
            saved = worker.get("branch") or worker.get("worktree_branch") or allowed[0]
            path = _managed_path(repo_cwd, workspace_key, Path(worker["worktree_path"]))
            if (path.name != wid or saved not in allowed
                    or worker.get("branch", saved) != saved
                    or worker.get("worktree_branch", saved) != saved):
                raise ValueError("Worker registration mismatch")
            branch = saved
            removed = bool(worker.get("worktree_removed") or worker.get("status") == "removed")
            exists = not removed and path.is_dir() and registered.get(path) == branch
            row = {"worker_id": wid, "task_id": tid, "status": worker.get("status"),
                   "worker_label": worker.get("worker_label"),
                   "branch": branch, "worktree_path": str(path), "base_commit": worker["base_commit"],
                   "running": not removed and _running(runs, path, branch), "exists": exists,
                   "worktree_removed": removed,
                   "dirty": None, "commits_ahead": None, "head": None}
            if exists:
                _verify_checkout(repo_cwd, path, branch, registered)
                row.update(_revisions(path, worker["base_commit"]), dirty=bool(_status(path)))
            result.append(row)
    return result


def merge_worktree(repo_cwd: Path, workspace_key: str, *, branch: str, worktree_path: str | None = None,
                   expected_target_head: str | None = None, ff_only: bool = False,
                   commit_message: str | None = None, expected_worker_head: str | None = None) -> dict[str, Any]:
    """Merge a committed candidate only after checking the target and all worker state"""
    _check_branch(repo_cwd, branch)
    ref = f"refs/heads/{branch}"
    registered = _registered(repo_cwd)
    actual = next((path for path, name in registered.items() if name == branch), None)
    path = Path(worktree_path) if worktree_path else actual or _worker_root(workspace_key) / branch.split("/")[-1]
    _managed_path(repo_cwd, workspace_key, path)
    if actual is not None and path != actual:
        raise ValueError("Worktree path does not match the branch")
    with _idle_worker(workspace_key, path, branch):
        worker_head = _branch_head(repo_cwd, branch)
        if expected_worker_head is not None and worker_head != expected_worker_head:
            raise RuntimeError("Worker HEAD does not match expected HEAD")
        if _status(repo_cwd):
            raise RuntimeError("Target working tree is dirty")
        head = _run_git(repo_cwd, "rev-parse", "--verify", "HEAD").strip()
        if expected_target_head is not None and head != expected_target_head:
            raise RuntimeError("Target HEAD does not match expected HEAD")
        target = _run_git(repo_cwd, "symbolic-ref", "--short", "HEAD").strip()
        if expected_worker_head is not None or path.exists():
            _verify_checkout(repo_cwd, path, branch, registered)
            if _status(path):
                raise RuntimeError("Worker is dirty; commit all changes before merging")
        # Never abort a merge started outside this operation, even if its index looks clean
        merge_head = Path(_run_git(repo_cwd, "rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD").strip())
        if merge_head.exists():
            raise RuntimeError("Target already has a merge in progress")
        flags = ["--ff-only"] if ff_only else ["--no-ff", "--no-edit"]
        if commit_message and not ff_only:
            flags.extend(["-m", commit_message])
        try:
            _run_git(repo_cwd, "merge", *flags, expected_worker_head or ref)
        except RuntimeError as exc:
            try:
                _run_git(repo_cwd, "merge", "--abort")
            except RuntimeError as abort:
                if merge_head.exists() or _status(repo_cwd):
                    raise RuntimeError(f"Merge failed ({exc}); abort failed: {abort}") from exc
            raise RuntimeError(f"Merge failed or conflicted: {exc}") from exc
        return {"merged": True, "branch": branch, "target_branch": target,
                "merged_head": _run_git(repo_cwd, "rev-parse", "--verify", "HEAD").strip()}


def cleanup_merged_worktree(repo_cwd: Path, workspace_key: str, *, worktree_path: str, branch: str,
                            expected_worker_head: str | None = None) -> dict[str, Any]:
    """Pin the worker commit, which can differ from the target's merge commit."""
    if expected_worker_head is None:
        expected_worker_head = _branch_head(repo_cwd, branch)
    return remove_worktree(repo_cwd, workspace_key, worktree_path=worktree_path, branch=branch,
                           delete_branch=True, force=False, expected_worker_head=expected_worker_head)


def remove_worktree(repo_cwd: Path, workspace_key: str, *, worktree_path: str, branch: str | None = None,
                    delete_branch: bool = False, force: bool = False,
                    expected_worker_head: str | None = None) -> dict[str, Any]:
    """Remove only the registered worker, requiring explicit force for pending changes"""
    path = _managed_path(repo_cwd, workspace_key, Path(worktree_path))
    expected = branch or _registered(repo_cwd).get(path, "")
    if (not expected.startswith(("cp/", "codex-pair/"))
            or expected.count("/") < 2 or expected.split("/")[-1] != path.name):
        raise ValueError("Invalid managed worker branch")
    _check_branch(repo_cwd, expected)
    with _idle_worker(workspace_key, path, expected):
        _verify_checkout(repo_cwd, path, expected, _registered(repo_cwd))
        if _status(path) and not force:
            raise RuntimeError("Worker is dirty; commit changes or use --force")
        if expected_worker_head is not None:
            if force:
                raise ValueError("Merged worktree cleanup cannot be forced")
            tip = _branch_head(repo_cwd, expected)
            if tip != expected_worker_head:
                raise RuntimeError("Worker HEAD changed after merge")
            try:
                _run_git(repo_cwd, "merge-base", "--is-ancestor", tip, "HEAD")
            except RuntimeError as exc:
                raise RuntimeError(f"Cannot verify worker HEAD is an ancestor of target HEAD: {exc}") from exc
        _run_git(repo_cwd, "worktree", "remove", *(["--force"] if force else []), str(path))
        result = {"removed": True, "worktree_path": str(path), "branch": expected, "branch_deleted": False}
        if delete_branch and branch:
            try:
                if expected_worker_head is not None and _branch_head(repo_cwd, expected) != expected_worker_head:
                    raise RuntimeError("Worker HEAD changed during removal")
                _run_git(repo_cwd, "branch", "-D" if force else "-d", expected)
                result["branch_deleted"] = True
            except RuntimeError as exc:
                result["cleanup_error"] = str(exc)
        return result


def worker_file_diff(repo: Path, key: str, task: dict[str, Any], run: dict[str, Any],
                     name: str) -> dict[str, Any]:
    """Fall back only to this lane's registered checkout, never to the file's older history"""
    try:
        worker = next((w for w in task.get("workers") or []
                       if (not run.get("worker_id") or run["worker_id"] == w.get("worker_id"))
                       and (not run.get("worktree_path") or run["worktree_path"] == w.get("worktree_path"))), None)
        if (not worker or worker.get("worktree_removed") or worker.get("status") == "removed"
                or (run.get("run_id") and worker.get("run_id") and run["run_id"] != worker["run_id"])):
            raise ValueError("No live checkout for this run")
        path = Path(worker["worktree_path"])
        if not path.is_dir():
            raise ValueError("Missing worker checkout")
        _managed_path(repo, key, path)
        allowed = _allowed_worker_branches(task["task_id"], worker["worker_id"])
        branch = worker.get("branch") or worker.get("worktree_branch") or allowed[0]
        if (path.name != worker["worker_id"] or branch not in allowed
                or worker.get("branch", branch) != branch
                or worker.get("worktree_branch", branch) != branch
                or run.get("worktree_branch", branch) != branch):
            raise ValueError("Worker registration mismatch")
        _verify_checkout(repo, path, branch, _registered(repo))
        git_diff.checked_path(path, name)
        base = run.get("base_commit") or worker["base_commit"]
        if not re.fullmatch(r"[0-9a-fA-F]{7,64}", base):
            raise ValueError("Invalid base commit")
        if view := git_diff._git_view(path, name, "diff", base):
            return view
        if _run_git(path, "ls-files", "--others", "--exclude-standard", "-z", "--", name) == name + "\0":
            info, section = git_diff._new_file(path, name, git_diff.VIEW_LIMIT)
            if section:
                return git_diff.parse_patch(name, section, "untracked", change=info)
    except (KeyError, OSError, RuntimeError, TypeError, ValueError) as exc:
        raise FileNotFoundError("Worker diff unavailable") from exc
    raise FileNotFoundError("Worker diff unavailable")
