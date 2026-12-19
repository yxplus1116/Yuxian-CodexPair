#!/usr/bin/env python3
"""Zero-dependency live-telemetry bridge for Antigravity <-> local Codex CLI collaboration.

Features:
- Auto-discovers local Codex CLI (CODEX_BIN, PATH, ChatGPT.app bundle, IDE extensions).
- Preserves local ~/.codex/config.toml defaults (model & reasoning effort) unless explicitly overridden.
- Enforces non-interactive execution (`approval_policy="never"`) and explicit sandbox mode
  on BOTH `exec` and `exec resume`.
- Streams output live while updating real-time telemetry (`live.json`) and full historical
  task timelines (`tasks.json`) consumed by the Codex Pair MCP App dashboard.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import tomllib
from datetime import datetime
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
PLUGIN_ROOT = SCRIPT_DIR.parents[2]
sys.path.insert(0, str(PLUGIN_ROOT / "server"))

import pair_store  # noqa: E402


CODEX_CONFIG_PATH = Path.home() / ".codex" / "config.toml"
ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
SESSION_ID_RE = re.compile(r"^\s*session id:\s*([0-9a-fA-F-]+)\s*$", re.IGNORECASE)
MODEL_RE = re.compile(r"^\s*model:\s*(.+?)\s*$", re.IGNORECASE)
EFFORT_RE = re.compile(r"^\s*reasoning effort:\s*(.+?)\s*$", re.IGNORECASE)


def _version_sort_key(path: Path) -> tuple[int, ...]:
    nums = [int(x) for x in re.findall(r"\d+", str(path))]
    return tuple(nums)


def find_codex_binary() -> str | None:
    env_bin = os.environ.get("CODEX_BIN")
    if env_bin and os.path.isfile(env_bin) and os.access(env_bin, os.X_OK):
        return env_bin

    which_bin = shutil.which("codex")
    if which_bin:
        return which_bin

    app_bundle_bin = Path("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex")
    if app_bundle_bin.is_file() and os.access(app_bundle_bin, os.X_OK):
        return str(app_bundle_bin)

    ext_candidates: list[Path] = []
    for ext_root in (
        Path.home() / ".vscode" / "extensions",
        Path.home() / ".cursor" / "extensions",
        Path.home() / ".windsurf" / "extensions",
        Path.home() / ".antigravity" / "extensions",
    ):
        if ext_root.is_dir():
            for match in ext_root.glob("openai.chatgpt-*/bin/*/codex"):
                if match.is_file() and os.access(match, os.X_OK):
                    ext_candidates.append(match)
    if ext_candidates:
        ext_candidates.sort(key=_version_sort_key, reverse=True)
        return str(ext_candidates[0])
    return None


def read_codex_config_summary() -> dict[str, Any]:
    if not CODEX_CONFIG_PATH.is_file():
        return {"exists": False}
    try:
        with CODEX_CONFIG_PATH.open("rb") as fh:
            cfg = tomllib.load(fh)
    except Exception as exc:
        return {"exists": True, "parse_error": str(exc)}
    keys = (
        "model",
        "model_provider",
        "model_reasoning_effort",
        "approval_policy",
        "sandbox_mode",
    )
    summary: dict[str, Any] = {"exists": True}
    for k in keys:
        if k in cfg:
            summary[k] = cfg[k]
    return summary


def is_git_repo(cwd: Path) -> bool:
    res = subprocess.run(
        ["git", "-C", str(cwd), "rev-parse", "--is-inside-work-tree"],
        capture_output=True,
        text=True,
        check=False,
    )
    return res.returncode == 0 and res.stdout.strip() == "true"


def git_snapshot(cwd: Path) -> dict[str, Any]:
    if not is_git_repo(cwd):
        return {"is_git": False, "branch": "", "status_lines": [], "diff_stat": "", "changed_files": []}

    branch_res = subprocess.run(
        ["git", "-C", str(cwd), "symbolic-ref", "--short", "HEAD"],
        capture_output=True,
        text=True,
        check=False,
    )
    if branch_res.returncode == 0 and branch_res.stdout.strip():
        branch = branch_res.stdout.strip()
    else:
        branch = (
            subprocess.run(
                ["git", "-C", str(cwd), "rev-parse", "--short", "HEAD"],
                capture_output=True,
                text=True,
                check=False,
            ).stdout.strip()
            or "(unborn)"
        )

    status_raw = subprocess.run(
        ["git", "-C", str(cwd), "status", "--short"],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.rstrip()
    status_lines = [ln for ln in status_raw.splitlines() if ln.strip()]
    changed_files: list[str] = []
    for ln in status_lines:
        path_part = ln[3:].strip() if len(ln) > 3 else ln.strip()
        if " -> " in path_part:
            path_part = path_part.split(" -> ", 1)[1].strip()
        if path_part:
            changed_files.append(path_part)

    diff_stat = subprocess.run(
        ["git", "-C", str(cwd), "diff", "--stat"],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.rstrip()

    return {
        "is_git": True,
        "branch": branch,
        "status_lines": status_lines,
        "diff_stat": diff_stat,
        "changed_files": changed_files,
    }


def read_prompt(args: argparse.Namespace) -> str:
    if args.prompt_file:
        text = Path(args.prompt_file).read_text(encoding="utf-8")
    elif args.prompt is not None and args.prompt != "-":
        text = args.prompt
    elif args.prompt_stdin or args.prompt == "-" or not sys.stdin.isatty():
        text = sys.stdin.read()
    else:
        raise ValueError("No prompt provided. Use --prompt, --prompt-file, or --prompt-stdin.")
    text = text.strip()
    if not text:
        raise ValueError("Prompt is empty.")
    return text


def _extract_live_hint(clean_line: str) -> str | None:
    stripped = clean_line.strip()
    if not stripped:
        return None
    if stripped.startswith("/bin/") or stripped.startswith("apply patch"):
        return stripped[:140]
    if stripped.startswith("diff --git "):
        return f"Editing {stripped[11:120]}"
    if stripped.startswith("codex") or stripped.startswith("exec"):
        return None
    if len(stripped) <= 140 and not stripped.startswith(("{", "}", "[", "]", "|", "-", "+", " ")):
        return stripped
    return None


def cmd_check(args: argparse.Namespace) -> int:
    codex_bin = find_codex_binary()
    report: dict[str, Any] = {
        "codex_bin": codex_bin,
        "config": read_codex_config_summary(),
        "data_root": str(pair_store.get_data_root()),
    }
    if not codex_bin:
        report["ok"] = False
        report["error"] = "Codex CLI binary not found in PATH, ChatGPT.app, or IDE extensions."
        if args.json:
            print(json.dumps(report, indent=2, ensure_ascii=False))
        else:
            print(f"[ERROR] {report['error']}", file=sys.stderr)
        return 1

    ver = subprocess.run([codex_bin, "--version"], capture_output=True, text=True, check=False)
    login = subprocess.run([codex_bin, "login", "status"], capture_output=True, text=True, check=False)
    report["version"] = (ver.stdout or ver.stderr).strip()
    report["login_status"] = (login.stdout or login.stderr).strip()
    report["ok"] = ver.returncode == 0 and login.returncode == 0

    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        print(f"Codex Binary : {report['codex_bin']}")
        print(f"Version      : {report['version']}")
        print(f"Login Status : {report['login_status']}")
        cfg = report["config"]
        print(f"Default Model: {cfg.get('model', '(not set in config.toml)')}")
        print(f"Provider     : {cfg.get('model_provider', '(default)')}")
        print(f"Effort       : {cfg.get('model_reasoning_effort', '(default)')}")
        print(f"Approval     : {cfg.get('approval_policy', '(default)')} (overridden to never on dispatch)")
        print(f"Data Root    : {report['data_root']}")
    return 0 if report["ok"] else 1


def cmd_sessions(args: argparse.Namespace) -> int:
    cwd = Path(args.cwd).resolve()
    wkey, _, _ = pair_store.ensure_workspace(cwd)
    tasks = pair_store.load_tasks(wkey)[: args.limit]
    if args.json:
        print(json.dumps([pair_store.summarize_task_card(t) for t in tasks], indent=2, ensure_ascii=False))
        return 0
    if not tasks:
        print(f"No recorded Codex Pair tasks for {cwd}")
        return 0
    print(f"Recent Codex Pair tasks for {cwd}:")
    for idx, t in enumerate(tasks, 1):
        sid = t.get("codex_session_id") or "(none)"
        print(
            f"{idx}. [{t.get('updated_at', '?')}] task={t.get('task_id')} "
            f"phase={t.get('phase')} round={t.get('round_num', 0)}/{t.get('max_rounds', 3)} "
            f"session={sid}"
        )
        print(f"   title: {t.get('title')}")
    return 0


def _latest_session_id_for_workspace(wkey: str) -> str | None:
    for task in pair_store.load_tasks(wkey):
        if task.get("codex_session_id"):
            return str(task["codex_session_id"])
        for ev in reversed(task.get("events") or []):
            if ev.get("session_id"):
                return str(ev["session_id"])
    return None


def _run_codex_process(
    *,
    mode: str,
    cwd: Path,
    cmd: list[str],
    prompt: str,
    sandbox: str,
    task_id: str | None,
    task_title: str | None,
    milestone: str | None,
    fallback_session_id: str | None = None,
    summary_json_path: str | None = None,
) -> int:
    wkey, wdir, _meta = pair_store.ensure_workspace(cwd)
    cfg = read_codex_config_summary()
    git_before = git_snapshot(cwd)

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:19]
    run_id = f"{stamp}-p{os.getpid()}-{mode}"
    runs_dir = wdir / "runs"
    prompt_file = runs_dir / f"{run_id}.prompt.md"
    log_file = runs_dir / f"{run_id}.log"
    last_message_file = runs_dir / f"{run_id}.last.md"
    prompt_file.write_text(prompt + "\n", encoding="utf-8")

    # Inject -o path into cmd right before "-"
    final_cmd = list(cmd[:-1]) + ["-o", str(last_message_file), cmd[-1]]

    first_line = next((ln.strip().lstrip("# ").strip() for ln in prompt.splitlines() if ln.strip()), "")[:100]
    phase = "codex_fixing" if mode == "resume" else "codex_coding"

    # Determine round number from active task
    existing_tasks = pair_store.load_tasks(wkey)
    current_round = 1
    if existing_tasks:
        cand = next((t for t in existing_tasks if task_id and t.get("task_id") == task_id), existing_tasks[0])
        if cand and (task_id or cand.get("phase") != "done"):
            current_round = int(cand.get("round_num") or 0) + 1

    dispatch_title = (
        f"第 {current_round} 轮：向 Codex 派发返工修复指令 (resume)"
        if mode == "resume"
        else f"第 {current_round} 轮：向 Codex 派发施工单 (exec)"
    )

    task_rec = pair_store.upsert_task_event(
        cwd=cwd,
        task_id=task_id,
        title=task_title or first_line or "Codex Pair 编码任务",
        phase=phase,
        active_actor="codex",
        milestone=milestone,
        summary=f"Codex 正在执行（{mode} · {sandbox}）...",
        round_num=current_round,
        codex_session_id=fallback_session_id,
        codex_model=cfg.get("model"),
        codex_effort=cfg.get("model_reasoning_effort"),
        git_branch=git_before.get("branch") or None,
        event={
            "actor": "antigravity",
            "kind": "review_fix" if mode == "resume" else "dispatch",
            "title": dispatch_title,
            "detail": prompt[:1500] + ("\n... (展开查看完整派工单)" if len(prompt) > 1500 else ""),
            "run_id": run_id,
            "mode": mode,
            "session_id": fallback_session_id,
            "sandbox": sandbox,
            "prompt_file": str(prompt_file),
            "log_file": str(log_file),
        },
    )
    active_task_id = task_rec["task_id"]

    started_epoch = time.time()
    t0 = time.monotonic()
    session_id = fallback_session_id
    detected_model = cfg.get("model")
    detected_effort = cfg.get("model_reasoning_effort")
    last_action = "正在启动本机 Codex CLI..."

    def _publish_live(running: bool, action: str) -> None:
        pair_store.write_live_status(
            wkey,
            {
                "running": running,
                "pid": os.getpid() if running else None,
                "task_id": active_task_id,
                "run_id": run_id,
                "mode": mode,
                "phase": phase if running else "reviewing",
                "active_actor": "codex" if running else "antigravity",
                "started_epoch": started_epoch,
                "session_id": session_id,
                "model": detected_model,
                "effort": detected_effort,
                "sandbox": sandbox,
                "last_action": action,
                "log_file": str(log_file),
                "prompt_file": str(prompt_file),
                "last_message_file": str(last_message_file) if last_message_file.is_file() else None,
            },
        )

    _publish_live(True, last_action)

    env = os.environ.copy()
    env.setdefault("TERM", "xterm-256color")

    last_hb = time.monotonic()
    exit_code = 1
    try:
        with log_file.open("w", encoding="utf-8") as log_fh:
            proc = subprocess.Popen(
                final_cmd,
                cwd=str(cwd),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
                env=env,
            )
            assert proc.stdin is not None and proc.stdout is not None

            def _feed_stdin() -> None:
                assert proc.stdin is not None
                try:
                    proc.stdin.write(prompt)
                except BrokenPipeError:
                    pass
                finally:
                    try:
                        proc.stdin.close()
                    except OSError:
                        pass

            feeder = threading.Thread(target=_feed_stdin, daemon=True)
            feeder.start()

            for line in proc.stdout:
                sys.stdout.write(line)
                sys.stdout.flush()
                log_fh.write(line)
                log_fh.flush()
                clean_line = ANSI_RE.sub("", line)
                m_sid = SESSION_ID_RE.match(clean_line)
                if m_sid:
                    session_id = m_sid.group(1)
                m_mod = MODEL_RE.match(clean_line)
                if m_mod:
                    detected_model = m_mod.group(1).strip()
                m_eff = EFFORT_RE.match(clean_line)
                if m_eff:
                    detected_effort = m_eff.group(1).strip()

                hint = _extract_live_hint(clean_line)
                if hint:
                    last_action = hint

                now_mono = time.monotonic()
                if now_mono - last_hb >= 1.2:
                    _publish_live(True, last_action)
                    last_hb = now_mono

            feeder.join(timeout=5)
            exit_code = proc.wait()
    finally:
        duration_sec = round(time.monotonic() - t0, 1)
        git_after = git_snapshot(cwd)
        last_msg_text = ""
        if last_message_file.is_file():
            last_msg_text = last_message_file.read_text(encoding="utf-8", errors="replace").strip()

        next_phase = "reviewing" if exit_code == 0 else "blocked"
        next_actor = "antigravity"
        codex_title = (
            f"Codex 完成第 {current_round} 轮编码（耗时 {duration_sec}s）"
            if exit_code == 0
            else f"Codex 第 {current_round} 轮异常退出（exit {exit_code}，耗时 {duration_sec}s）"
        )

        pair_store.upsert_task_event(
            cwd=cwd,
            task_id=active_task_id,
            phase=next_phase,
            active_actor=next_actor,
            summary=(
                f"Codex 已完成第 {current_round} 轮执行，交由 Antigravity 独立审查 diff 与测试"
                if exit_code == 0
                else f"Codex 执行失败（exit {exit_code}），等待 Antigravity 诊断"
            ),
            codex_session_id=session_id,
            codex_model=detected_model,
            codex_effort=detected_effort,
            git_branch=git_after.get("branch") or None,
            changed_files=git_after.get("changed_files") or [],
            event={
                "actor": "codex",
                "kind": "codex_done",
                "title": codex_title,
                "detail": last_msg_text[:2000] + ("\n... (展开查看完整汇报)" if len(last_msg_text) > 2000 else ""),
                "run_id": run_id,
                "mode": mode,
                "session_id": session_id,
                "duration_sec": duration_sec,
                "exit_code": exit_code,
                "sandbox": sandbox,
                "model": detected_model,
                "effort": detected_effort,
                "git_status": (git_after.get("status_lines") or [])[:40],
                "diff_stat": git_after.get("diff_stat") or "",
                "prompt_file": str(prompt_file),
                "last_message_file": str(last_message_file) if last_message_file.is_file() else None,
                "log_file": str(log_file),
            },
        )
        _publish_live(False, codex_title)

    record = {
        "task_id": active_task_id,
        "workspace_key": wkey,
        "run_id": run_id,
        "mode": mode,
        "cwd": str(cwd),
        "sandbox": sandbox,
        "duration_sec": duration_sec,
        "exit_code": exit_code,
        "session_id": session_id,
        "model": detected_model,
        "effort": detected_effort,
        "prompt_file": str(prompt_file),
        "last_message_file": str(last_message_file) if last_message_file.is_file() else None,
        "log_file": str(log_file),
        "git_branch": git_after.get("branch"),
        "changed_files": git_after.get("changed_files") or [],
    }
    if summary_json_path:
        out_p = Path(summary_json_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")

    print("\n=== CODEX PAIR BRIDGE RESULT ===")
    print(f"status           : {'ok' if exit_code == 0 else 'failed'} (exit {exit_code})")
    print(f"task_id          : {active_task_id}")
    print(f"workspace_key    : {wkey}")
    print(f"mode             : {mode}")
    print(f"cwd              : {cwd}")
    print(f"sandbox          : {sandbox}")
    print(f"model / effort   : {detected_model or '?'} / {detected_effort or '?'}")
    print(f"duration_sec     : {duration_sec}")
    print(f"session_id       : {session_id or '(not captured)'}")
    print(f"last_message_file: {record['last_message_file'] or '(not written)'}")
    print(f"log_file         : {log_file}")
    if git_after.get("is_git"):
        print(f"git_branch       : {git_after.get('branch', '')}")
        if git_after.get("status_lines"):
            print("git_status_short :")
            for ln in git_after["status_lines"][:40]:
                print(f"  {ln}")
        else:
            print("git_status_short : (clean)")
        if git_after.get("diff_stat"):
            print("git_diff_stat    :")
            for ln in git_after["diff_stat"].splitlines()[:40]:
                print(f"  {ln}")
    print("================================")
    return exit_code


def cmd_run(args: argparse.Namespace) -> int:
    codex_bin = find_codex_binary()
    if not codex_bin:
        print("Error: Codex CLI binary not found.", file=sys.stderr)
        return 1
    cwd = Path(args.cwd).resolve()
    if not cwd.is_dir():
        print(f"Error: Working directory does not exist: {cwd}", file=sys.stderr)
        return 1
    try:
        prompt = read_prompt(args)
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    cmd = [
        codex_bin,
        "exec",
        "-C",
        str(cwd),
        "--config",
        'approval_policy="never"',
        "-s",
        args.sandbox,
        "--color",
        "never",
    ]
    # Respect ~/.codex/config.toml defaults unless explicitly overridden.
    if args.model:
        cmd.extend(["-m", args.model])
    if args.effort:
        cmd.extend(["--config", f'model_reasoning_effort="{args.effort}"'])
    if args.worktree:
        cmd.append("--worktree")
    if args.ephemeral:
        cmd.append("--ephemeral")
    if args.skip_git_repo_check or not is_git_repo(cwd):
        cmd.append("--skip-git-repo-check")
    for extra_dir in args.add_dir or []:
        cmd.extend(["--add-dir", str(Path(extra_dir).resolve())])
    for img in args.image or []:
        cmd.extend(["-i", str(Path(img).resolve())])
    cmd.append("-")

    return _run_codex_process(
        mode="exec",
        cwd=cwd,
        cmd=cmd,
        prompt=prompt,
        sandbox=args.sandbox,
        task_id=args.task_id,
        task_title=args.title,
        milestone=args.milestone,
        summary_json_path=args.json_summary,
    )


def cmd_resume(args: argparse.Namespace) -> int:
    codex_bin = find_codex_binary()
    if not codex_bin:
        print("Error: Codex CLI binary not found.", file=sys.stderr)
        return 1
    cwd = Path(args.cwd).resolve()
    if not cwd.is_dir():
        print(f"Error: Working directory does not exist: {cwd}", file=sys.stderr)
        return 1
    try:
        prompt = read_prompt(args)
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    wkey, _, _ = pair_store.ensure_workspace(cwd)
    target_session = args.session or _latest_session_id_for_workspace(wkey)

    cmd = [
        codex_bin,
        "exec",
        "resume",
        "--config",
        'approval_policy="never"',
        "--config",
        f'sandbox_mode="{args.sandbox}"',
    ]
    # Respect ~/.codex/config.toml defaults unless explicitly overridden.
    if args.model:
        cmd.extend(["-m", args.model])
    if args.effort:
        cmd.extend(["--config", f'model_reasoning_effort="{args.effort}"'])
    if args.skip_git_repo_check or not is_git_repo(cwd):
        cmd.append("--skip-git-repo-check")
    for img in args.image or []:
        cmd.extend(["-i", str(Path(img).resolve())])

    if target_session:
        cmd.extend([target_session, "-"])
    else:
        cmd.extend(["--last", "-"])

    return _run_codex_process(
        mode="resume",
        cwd=cwd,
        cmd=cmd,
        prompt=prompt,
        sandbox=args.sandbox,
        task_id=args.task_id,
        task_title=args.title,
        milestone=args.milestone,
        fallback_session_id=target_session,
        summary_json_path=args.json_summary,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="codex_bridge.py",
        description="Live-telemetry bridge for Antigravity <-> local Codex CLI collaboration.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_check = sub.add_parser("check", help="Verify local Codex CLI binary, login, and config defaults")
    p_check.add_argument("--json", action="store_true", help="Output JSON report")
    p_check.set_defaults(func=cmd_check)

    p_sess = sub.add_parser("sessions", help="List recent Codex Pair tasks/sessions for a workspace")
    p_sess.add_argument("--cwd", default=".", help="Workspace directory")
    p_sess.add_argument("--limit", type=int, default=10, help="Max tasks to display")
    p_sess.add_argument("--json", action="store_true", help="Output JSON")
    p_sess.set_defaults(func=cmd_sessions)

    def add_common_dispatch_args(p: argparse.ArgumentParser) -> None:
        p.add_argument("--cwd", default=".", help="Target workspace directory")
        p.add_argument("--prompt", help="Prompt text (use '-' for stdin)")
        p.add_argument("--prompt-file", help="Path to UTF-8 file containing the task brief")
        p.add_argument("--prompt-stdin", action="store_true", help="Read prompt from stdin")
        p.add_argument("--task-id", help="Optional existing Codex Pair task ID to attach this run to")
        p.add_argument("--title", help="Optional human-readable task title")
        p.add_argument("--milestone", help="Optional milestone label")
        p.add_argument(
            "--sandbox",
            choices=("workspace-write", "read-only"),
            default="workspace-write",
            help="Codex sandbox policy (default: workspace-write)",
        )
        p.add_argument("--model", help="Optional model override (omit to use ~/.codex/config.toml)")
        p.add_argument("--effort", help="Optional reasoning effort override (omit to use ~/.codex/config.toml)")
        p.add_argument("--image", action="append", help="Optional image file(s) to attach")
        p.add_argument("--skip-git-repo-check", action="store_true", help="Allow non-git directory")
        p.add_argument("--json-summary", help="Optional path to write JSON run metadata")

    p_run = sub.add_parser("run", help="Start a new non-interactive Codex implementation session")
    add_common_dispatch_args(p_run)
    p_run.add_argument("--worktree", action="store_true", help="Run inside a managed Git worktree")
    p_run.add_argument("--add-dir", action="append", help="Additional writable directory(ies)")
    p_run.add_argument("--ephemeral", action="store_true", help="Do not persist Codex session files")
    p_run.set_defaults(func=cmd_run)

    p_resume = sub.add_parser("resume", help="Resume an existing Codex session for review fixes or follow-up")
    add_common_dispatch_args(p_resume)
    p_resume.add_argument("--session", help="Explicit Codex session UUID (defaults to workspace's latest)")
    p_resume.add_argument("--last", action="store_true", help="Use latest recorded session for --cwd")
    p_resume.set_defaults(func=cmd_resume)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
