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

import git_diff  # noqa: E402
import pair_store  # noqa: E402


CODEX_CONFIG_PATH = Path.home() / ".codex" / "config.toml"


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
    """Expose only CLI defaults and the presence of node_repl, never MCP settings or credentials."""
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
    servers = cfg.get("mcp_servers")
    summary: dict[str, Any] = {
        "exists": True,
        "has_node_repl_mcp": isinstance(servers, dict) and "node_repl" in servers,
    }
    for k in keys:
        if isinstance(cfg.get(k), str):
            summary[k] = cfg[k]
    return summary


def is_git_repo(cwd: Path) -> bool:
    return git_diff.git(cwd, "rev-parse", "--is-inside-work-tree").strip() == "true"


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


_PATCH_VERBS = {"Update": "修改", "Add": "新增", "Delete": "删除"}
_SHELL = re.compile(r"^(?:exec\s+)?(?:/(?:usr/)?bin/)?(?:ba|z|da)?sh\s+-\w*c\s+['\"]?")
_COMMAND_PREFIX = re.compile(r"^(?:(?:\w+=\S+|(?:/usr/bin/)?env|exec|command|sudo)\s+)*(?:[\w./-]+/)?")
# Match the tool before inspecting its arguments: searching for 'npm test' is still a search
_COMMAND_HINTS = (
    (r"apply(?:_| )patch", "正在应用代码补丁"),
    (r"git\s+(?:-C\s+\S+\s+)?(?:status|diff|log)", "正在检查 Git 改动状态"),
    (r"rg|grep|find|ls|sed\s+-n|nl\s+-ba|head|tail|cat", "正在查阅项目代码"),
    (r"tsc|typecheck", "正在运行 TypeScript 类型检查"),
    (r"(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build|esbuild|vite\s+build|webpack|build\.mjs", "正在构建项目产物"),
    (r"unittest|pytest|vitest|jest|(?:npm|pnpm|yarn|bun|cargo|go)\s+(?:run\s+)?test", "正在运行自动化测试"),
    (r"eslint|ruff|flake8|mypy|lint", "正在运行代码规范检查"),
    (r"python3?|node", "正在执行验证脚本"),
)
_COMMAND_RULES = tuple(
    (re.compile(r"(?<![\w.-])(?:" + pattern + r")(?![\w.-])"), hint) for pattern, hint in _COMMAND_HINTS
)
_LAUNCHER = re.compile(r"^(?:npx|npm|pnpm|yarn|bun|node|python3?)\s")
_CLI_NOISE = re.compile(
    r"^(?:(?:codex|exec|user|thinking|EOF|PY|NODE|PATCH|file update)$|tokens?[_ ](?:used|count)\b|succeeded in\b|exited\b|"
    r"Success\. Updated the following files:|(?:patch|file) (?:applied|succeeded)\b|"
    r"OpenAI Codex v|(?:workdir|model|provider|approval|sandbox|reasoning effort|reasoning summaries|session id):|"
    r"mcp[: ]|index [0-9a-f]+\.\.|(?:new|deleted) file mode |rename (?:from|to) |"
    r"(?:M|A|D|R|\?\?)\s+\S+[/.]|(?:Ran \d+ tests?|OK|FAILED|PASS|FAIL)\b|"
    r"\d+ (?:files? changed|insertions?|deletions?)\b|test_\w+ .* \.\.\.)", re.IGNORECASE,
)
_CODE_LINE = re.compile(
    r"^(?:import|export|const|let|var|function|return|def|class|interface|async def|from \S+ import)\b"
    r"|[{}<>|;=]|^[/~.$\\'\"]|^\S+\.\w+$|^[\w.]+\(.*\)|\s--?\w|^\S+:\d+:|^\w+\s*:\s*\w+\."
)


def _command_hint(line: str) -> str | None:
    """Classify a command without running it or copying its arguments into the live card."""
    shell = _SHELL.match(line)
    if shell:
        line = re.split(r"""['"] in /""", line[shell.end():], maxsplit=1)[0]
    # Report the first recognizable action in a chain, skipping setup such as cd or set -e
    for part in re.split(r"&&|\|\||;", line):
        command = _COMMAND_PREFIX.sub("", part.strip(), count=1)
        if re.match(r"cat\s*>", command):
            return None
        # Interpreters and package runners can launch more specific tasks, e.g. python3 -m unittest
        launcher = _LAUNCHER.match(command)
        for pattern, hint in _COMMAND_RULES:
            if pattern.match(command) or (launcher and pattern.search(command)):
                return hint
    if line.startswith("set -"):
        return None
    if shell or line.startswith(("/bin/", "/usr/bin/")):
        return "正在执行终端命令"
    return None


def _extract_live_hint(clean_line: str) -> str | None:
    """Keep the latest readable action across CLI banners, patches, command output and token counts."""
    line = clean_line.strip()
    if not line or line.startswith(("{", "}", "[", "]", "<", "|", "@@", "+", "---", "===", "~~~", "```")):
        return None

    if line.startswith("***"):
        patch = re.fullmatch(r"\*\*\* (Update|Add|Delete) File:\s*(.+)", line)
        if not patch:
            return None
        name = Path(patch[2].strip('"')).name
        return f"正在{_PATCH_VERBS[patch[1]]} {name}" if name else None
    if line.startswith("diff --git"):
        diff = re.fullmatch(r'diff --git "?a/.+? "?b/(.+)', line)
        name = Path(diff[1].strip('"')).name if diff else ""
        return f"正在修改 {name}" if name else None
    if line.startswith("\\ No newline"):
        return None

    # Keep prose bullets, but never treat a raw deletion or flag as a command
    if line.startswith("-") and not re.match(r"- [^\s]", line):
        return None
    line = re.sub(r"^(?:#{1,6}|[-*$])\s+", "", line)
    if _CLI_NOISE.match(line):
        return None
    # Bound work on single-line generated files printed by cat or search tools
    hint = _command_hint(line[:4096])
    if hint:
        return hint

    text = line.replace("**", "").replace("__", "").replace("`", "").strip()
    if len(text) > 120 or not any(char.isalpha() for char in text):
        return None
    if _CODE_LINE.search(text) or re.match(r"(?:set -|cd |npm |npx |git |echo |printf |sed |nl )", text):
        return None
    if all("/" in word or word.startswith("-") for word in text.split()) and not re.search(r"[\u4e00-\u9fff]", text):
        return None
    return text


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
    # Some CLI versions include a masked key in the human-readable login message.
    login = subprocess.run([codex_bin, "login", "status"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    report["version"] = (ver.stdout or ver.stderr).strip()
    report["login_status"] = "Logged in" if login.returncode == 0 else "Login check failed"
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
    tasks = pair_store.load_tasks(wkey)
    shared = pair_store.shared_sessions(tasks)
    tasks = tasks[: args.limit]
    if args.json:
        print(json.dumps([pair_store.summarize_task_card(t, shared=shared) for t in tasks], indent=2, ensure_ascii=False))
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


def _resume_target(
    wkey: str, task_id: str | None, session_id: str | None,
) -> tuple[dict[str, Any], str | None]:
    """Resolve the session and preference from the same task, including older explicit sessions."""
    tasks = pair_store.load_tasks(wkey)
    for task in tasks:
        if task_id and task["task_id"] != task_id:
            continue
        sessions = [task.get("codex_session_id")]
        sessions.extend(e.get("session_id") for e in reversed(task.get("events") or []))
        if session_id and not task_id and session_id not in sessions:
            continue
        target = session_id or next((sid for sid in sessions if sid), None)
        if task_id or target:
            return task, target
    if tasks and not task_id:
        active = tasks[0]
        # An MCP planning record can precede the first recorded run of an external session.
        has_session = active.get("codex_session_id") or any(e.get("session_id") for e in active.get("events") or [])
        if not session_id or (not has_session and active.get("phase") != "done"):
            return active, session_id
    return {}, session_id


def _add_dispatch_options(
    cmd: list[str], model: str | None, effort: str | None, cfg: dict[str, Any],
) -> None:
    """Apply model options and disable the interactive REPL only for the headless child."""
    if model:
        cmd.extend(["-m", model])
    if effort and effort != "default":
        cmd.extend(["--config", f"model_reasoning_effort={json.dumps(effort)}"])
    if cfg.get("has_node_repl_mcp"):
        cmd.extend(["--config", "mcp_servers.node_repl.enabled=false"])


def _run_codex_process(
    *,
    mode: str,
    phase: str,
    cwd: Path,
    cmd: list[str],
    cfg: dict[str, Any],
    prompt: str,
    sandbox: str,
    task_id: str | None,
    task_title: str | None,
    milestone: str | None,
    effort: str | None = None,
    model: str | None = None,
    start_new_task: bool = False,
    fallback_session_id: str | None = None,
    summary_json_path: str | None = None,
) -> int:
    wkey, wdir, _meta = pair_store.ensure_workspace(cwd)
    settings = pair_store.effort_settings(effort)
    detected_effort = settings["effort_override"] or cfg.get("model_reasoning_effort")
    detected_model = model or cfg.get("model")
    git_head_before = git_diff.git_head(cwd)
    branch_before = git_diff.git(cwd, "symbolic-ref", "--short", "HEAD").strip() or git_head_before[:7]
    rollout_before = (
        pair_store.read_rollout_token_totals(fallback_session_id)
        if mode == "resume" and fallback_session_id else None
    )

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

    # Determine round number from active task
    existing_tasks = pair_store.load_tasks(wkey)
    current_round = 1
    if existing_tasks and not start_new_task:
        cand = next((t for t in existing_tasks if t.get("task_id") == task_id), None) if task_id else existing_tasks[0]
        if cand and (task_id or cand.get("phase") != "done"):
            current_round = int(cand.get("round_num") or 0) + 1

    # Resume chooses the conversation. Only the dispatch phase marks a review fix.
    action = "派发施工单"
    if mode == "resume":
        action = "派发返工修复指令" if phase == "codex_fixing" else "续派任务"

    task_rec = pair_store.upsert_task_event(
        cwd=cwd,
        task_id=task_id,
        start_new_task=start_new_task,
        title=task_title or first_line or "Codex Pair 编码任务",
        phase=phase,
        active_actor="codex",
        milestone=milestone,
        summary=f"Codex 正在执行（{mode} · {sandbox}）...",
        round_num=current_round,
        codex_session_id=fallback_session_id,
        codex_model=detected_model,
        codex_effort=detected_effort,
        effort_override=effort or "default",
        git_branch=branch_before or None,
        event={
            "actor": "antigravity",
            "kind": "review_fix" if phase == "codex_fixing" else "dispatch",
            "phase": phase,
            "title": f"第 {current_round} 轮：向 Codex {action} ({mode})",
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
                **settings,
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
    output = pair_store.CodexOutputParser()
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
                clean_line = output.feed(line)
                session_id = output.header.get("session_id", session_id)
                detected_model = output.header.get("model", detected_model)
                detected_effort = output.header.get("effort", detected_effort)

                hint = _extract_live_hint(clean_line)
                if hint:
                    last_action = hint

                now_mono = time.monotonic()
                if now_mono - last_hb >= 1.2:
                    _publish_live(True, last_action)
                    last_hb = now_mono

            feeder.join(timeout=5)
            proc.stdout.close()
            exit_code = proc.wait()
    finally:
        duration_sec = round(time.monotonic() - t0, 1)
        rollout_after = pair_store.read_rollout_token_totals(session_id) if session_id else None
        if mode == "resume" and (rollout_before is None or session_id != fallback_session_id):
            # A cumulative session total cannot stand in for a missing resume delta.
            rollout_after = None
        token_usage = pair_store.run_token_usage(output.billable_tokens, rollout_after, rollout_before)
        git_after = git_diff.snapshot(cwd, runs_dir / f"{run_id}.diff")
        snapshot_fields = {
            "git_head_before": git_head_before or None,
            "git_head_after": git_after["head"],
            "diff_file": git_after["diff_file"],
            "file_changes": git_after["file_changes"],
        }
        last_msg_text = ""
        if last_message_file.is_file():
            last_msg_text = last_message_file.read_text(encoding="utf-8", errors="replace").strip()

        next_phase = "reviewing" if exit_code == 0 else "blocked"
        next_actor = "antigravity"
        duration = pair_store.format_duration(duration_sec)
        codex_title = (
            f"Codex 完成第 {current_round} 轮编码（{duration}）"
            if exit_code == 0
            else f"Codex 第 {current_round} 轮异常退出（exit {exit_code}，{duration}）"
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
            effort_override=effort or "default",
            git_branch=git_after.get("branch") or None,
            changed_files=git_after["changed_files"],
            file_changes=git_after["file_changes"],
            event={
                "actor": "codex",
                "kind": "codex_done",
                "phase": phase,
                "title": codex_title,
                "detail": last_msg_text[:2000] + ("\n... (展开查看完整汇报)" if len(last_msg_text) > 2000 else ""),
                "run_id": run_id,
                "mode": mode,
                "session_id": session_id,
                "duration_sec": duration_sec,
                "token_usage": token_usage,
                "exit_code": exit_code,
                "sandbox": sandbox,
                "model": detected_model,
                "effort": detected_effort,
                **settings,
                **snapshot_fields,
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
        "phase": phase,
        "cwd": str(cwd),
        "sandbox": sandbox,
        "duration_sec": duration_sec,
        "token_usage": token_usage,
        "exit_code": exit_code,
        "session_id": session_id,
        "model": detected_model,
        "effort": detected_effort,
        **settings,
        "prompt_file": str(prompt_file),
        "last_message_file": str(last_message_file) if last_message_file.is_file() else None,
        "log_file": str(log_file),
        **snapshot_fields,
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
    cfg = read_codex_config_summary()
    _add_dispatch_options(cmd, args.model, args.effort, cfg)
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
        cfg=cfg,
        phase="codex_coding",
        model=args.model,
        effort=args.effort,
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
    task, target_session = _resume_target(wkey, args.task_id, args.session)
    effort = args.effort if args.effort is not None else task.get("effort_override")
    cfg = read_codex_config_summary()
    # A resumed CLI can retain the previous turn's level. Reset the child without creating a task override.
    cli_effort = effort
    if effort in (None, "default"):
        default_effort = cfg.get("model_reasoning_effort")
        if isinstance(default_effort, str) and default_effort.strip():
            cli_effort = default_effort

    cmd = [
        codex_bin,
        "exec",
        "resume",
        "--config",
        'approval_policy="never"',
        "--config",
        f'sandbox_mode="{args.sandbox}"',
    ]
    _add_dispatch_options(cmd, args.model, cli_effort, cfg)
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
        cfg=cfg,
        phase=args.phase,
        model=args.model,
        effort=effort,
        cwd=cwd,
        cmd=cmd,
        prompt=prompt,
        sandbox=args.sandbox,
        task_id=args.task_id or task.get("task_id"),
        start_new_task=bool(args.session and not args.task_id and not task),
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
        p.add_argument("--effort", "-e", help="Task reasoning effort; resume inherits it, 'default' clears it")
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
    p_resume.add_argument(
        "--phase", choices=("codex_coding", "codex_fixing"), default="codex_fixing",
        help="Use codex_coding for continued work or codex_fixing for review corrections (default)",
    )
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
