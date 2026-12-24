#!/usr/bin/env python3
"""Zero-dependency live-telemetry bridge for Antigravity <-> local Codex CLI collaboration.

Features:
- Auto-discovers local Codex CLI (CODEX_BIN, PATH, ChatGPT.app bundle, IDE extensions).
- Preserves local ~/.codex/config.toml defaults (model & reasoning effort) unless explicitly overridden.
- Enforces non-interactive execution (`approval_policy="never"`) and explicit sandbox mode
  on exec, resume and fork.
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
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
PLUGIN_ROOT = SCRIPT_DIR.parents[2]
sys.path.insert(0, str(PLUGIN_ROOT / "server"))

import git_diff  # noqa: E402
import live_bus  # noqa: E402
import pair_store  # noqa: E402
import worktree_mgr  # noqa: E402


CODEX_CONFIG_PATH = Path.home() / ".codex" / "config.toml"
SCHEMAS_DIR = SCRIPT_DIR.parent / "references" / "schemas"
STRUCTURED_RESULT_LIMIT = 12000
HANDOFF_STATUSES = ("need_clarification", "proposal_deviation", "need_external_help")
SESSION_UUID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")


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


def _json_object(text: str) -> dict[str, Any] | None:
    """Recognize JSON objects without rejecting ordinary CLI text or Markdown"""
    if not text.lstrip().startswith("{"):
        return None
    try:
        value = json.loads(text)
    except (ValueError, RecursionError):
        return None
    return value if isinstance(value, dict) else None


def _brief(value: object, limit: int = 180) -> str:
    """Keep command and message previews on one terminal line"""
    if not isinstance(value, str):
        return ""
    text = " ".join(pair_store.ANSI_RE.sub("", value).split())
    return text if len(text) <= limit else text[:limit - 1] + "…"


def _item_progress(item: dict[str, Any], completed: bool) -> tuple[str, str | None]:
    """Return a terminal message and safe live hint without logging tool payloads"""
    kind = item.get("type")
    state = "done" if completed else "start"
    if kind == "command_execution":
        command = _brief(item.get("command"), 320)
        code = item.get("exit_code")
        label = f"exit {code}" if isinstance(code, int) else state
        return f"[exec {label}] {command}", _command_hint(command) or "正在执行终端命令"
    if kind == "agent_message":
        text = _brief(item.get("text"), 480)
        if item.get("phase") == "commentary":
            return f"[commentary] {text}", _brief(text, 120) or None
        answer = _json_object(item["text"]) if isinstance(item.get("text"), str) else None
        if answer is not None:
            text = _brief(answer.get("summary")) or "结构化结果已生成"
        return f"[final] {text}", None
    if kind in ("file_change", "patch", "apply_patch"):
        changes = item.get("changes")
        first = changes[0] if isinstance(changes, list) and changes else None
        path = first.get("path") if isinstance(first, dict) else item.get("path")
        name = Path(path).name if isinstance(path, str) else ""
        hint = f"正在修改 {_brief(name, 80)}" if name else "正在应用代码补丁"
        return f"[patch {state}] {_brief(path)}", hint
    if kind in ("tool_call", "mcp_tool_call"):
        tool = _brief(item.get("tool") or item.get("name"), 80) or "工具"
        return f"[tool {state}] {tool}", f"正在调用 {tool}"
    if kind == "web_search":
        return f"[web search {state}] {_brief(item.get('query'))}", "正在搜索网页"
    if kind == "reasoning":
        return f"[reasoning {state}]", "正在分析任务"
    return "", None


class CodexStream:
    """Decode native events and legacy lines independently within the same process"""

    def __init__(self) -> None:
        self.plain = pair_store.CodexOutputParser()
        self.session_id: str | None = None
        self.final_answer = ""
        self.usage: dict[str, Any] | None = None

    def _turn_completed(self, raw: object) -> str:
        """Accumulate per-turn counters without adding cumulative session usage a second time"""
        if not isinstance(raw, dict) or ("input_tokens" not in raw and "output_tokens" not in raw):
            return "[turn completed]"
        counts = {key: raw.get(key, 0) for key in pair_store.TOKEN_FIELDS}
        if any(type(value) is not int or value < 0 for value in counts.values()):
            return "[turn completed] invalid usage"
        if "total_tokens" not in raw:
            counts["total_tokens"] = counts["input_tokens"] + counts["output_tokens"]
        totals = {key: (self.usage or {}).get(key, 0) + value for key, value in counts.items()}
        self.usage = pair_store.run_token_usage(None, totals)
        assert self.usage is not None
        self.usage["source"] = "stdout"
        return (f"[tokens] input={counts['input_tokens']} cached={counts['cached_input_tokens']} "
                f"output={counts['output_tokens']} billable_total={self.usage['billable_tokens']}")

    def feed(self, line: str) -> tuple[str, str | None]:
        """Keep plain output verbatim, replacing typed JSONL events with bounded log entries"""
        event = _json_object(line)
        if event is None or not isinstance(event.get("type"), str):
            clean = self.plain.feed(line)
            return line, _extract_live_hint(clean)
        return self.feed_event(event)

    def feed_event(self, event: dict[str, Any]) -> tuple[str, str | None]:
        """Accept normalized events from both the exec JSON and app-server transports"""
        kind = event["type"]
        message = ""
        hint = None
        if kind == "thread.started":
            thread_id = event.get("thread_id")
            if isinstance(thread_id, str) and thread_id:
                self.session_id = thread_id
                message = f"[session] {_brief(thread_id)}"
        elif kind == "turn.started":
            message = "[turn started]"
        elif kind == "turn.completed":
            message = self._turn_completed(event.get("usage"))
        elif kind in ("error", "turn.failed"):
            error = event.get("error")
            detail = error.get("message") if isinstance(error, dict) else error
            hint = _brief(detail or event.get("message")) or "Codex 执行异常"
            message = f"[{kind}] {hint}"
        elif kind in ("item.started", "item.completed") and isinstance(event.get("item"), dict):
            item = event["item"]
            if (kind == "item.completed" and item.get("type") == "agent_message"
                    and item.get("phase") == "final_answer" and isinstance(item.get("text"), str)):
                self.final_answer = item["text"]
            message, hint = _item_progress(item, kind == "item.completed")
        return message + "\n" if message else "", hint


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
        sessions.extend(e.get("session_id") for e in reversed(task.get("events") or [])
                        if not (e.get("worker_id") or e.get("worktree_path")))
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


def _dispatch_target(args: argparse.Namespace, wkey: str) -> tuple[dict[str, Any], str | None]:
    """Resolve a fork source or a continuation without borrowing a sibling conversation"""
    worker = getattr(args, "isolated_worker", None)
    if worker is not None and args.command == "resume":
        tasks = pair_store.load_tasks(wkey)
        matches = [(task, lane) for task in tasks if not args.task_id or task["task_id"] == args.task_id
                   for lane in task.get("workers") or [] if lane["worker_id"] == worker]
        if len(matches) > 1:
            raise ValueError("Multiple tasks contain this worker. Specify --task-id.")
        task, lane = matches[0] if matches else ({}, {})
        session = args.session or lane.get("session_id")
        if not session or not SESSION_UUID.fullmatch(session):
            raise ValueError("Isolated resume requires --session UUID or a recorded worker session")
        return task, session
    if args.command == "fork" and worker is not None and not args.session and not args.task_id:
        raise ValueError("Isolated fork requires --session or an explicit --task-id with a session")
    task, session = _resume_target(wkey, args.task_id, args.session)
    if args.command == "fork" and (not session or not SESSION_UUID.fullmatch(session)):
        raise ValueError("Fork requires --session UUID or a recorded task session for --last")
    return task, session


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


def _schema_path(args: argparse.Namespace) -> Path | None:
    """Resolve paths before switching the child process to the target workspace"""
    if args.no_schema:
        return None
    if args.output_schema:
        path = Path(args.output_schema).expanduser().resolve()
    elif args.schema:
        path = SCHEMAS_DIR / f"{args.schema}-output.schema.json"
    else:
        return None
    if not path.is_file():
        raise ValueError(f"Output schema not found: {path}")
    return path


_RESULT_SECTIONS = {
    "questions": ("待澄清问题", ("topic", "question", "recommended")),
    "capability_requests": ("外部协助", ("type", "query", "context")),
    "deviations": ("方案偏差", ("planned", "proposed_or_actual", "reason", "evidence", "requires_user_decision")),
    "risks": ("风险", ("severity", "area", "detail")),
    "open_questions": ("待确认问题", ("question", "recommended")),
    "counter_proposals": ("替代方案", ("topic", "proposal", "rationale")),
}


def _preview_field(value: object) -> str | bool | list[str]:
    """Bound structured fields while retaining evidence arrays and explicit decision flags"""
    if isinstance(value, str):
        return _brief(value, 100)
    if isinstance(value, bool):
        return value
    if isinstance(value, list):
        items = []
        for item in value:
            if text := _brief(item, 60):
                items.append(text)
                if len(items) == 3:
                    break
        return items
    return ""


def _result_field(value: object) -> str:
    """Render structured fields without inferring a decision from a missing legacy flag"""
    value = _preview_field(value)
    if isinstance(value, bool):
        return "需用户确认" if value else "技术调整"
    if isinstance(value, list):
        return ", ".join(value)
    return value


def _requires_decision(item: object) -> bool:
    """Only an explicit boolean marks a pending user decision"""
    return isinstance(item, dict) and item.get("requires_user_decision") is True


def _compact_deviation(item: object) -> dict[str, Any] | str:
    """Bound oversized deviation fields while retaining the evidence array and boolean flag"""
    if not isinstance(item, dict):
        return _brief(item)
    return {field: _preview_field(item[field]) for field in _RESULT_SECTIONS["deviations"][1] if field in item}


def _result_lines(result: dict[str, Any], key: str) -> list[str]:
    """Summarize actionable items while tolerating different custom schema shapes"""
    values = result.get(key)
    if not isinstance(values, list):
        return []
    fields = _RESULT_SECTIONS[key][1]
    lines = []
    for item in values[:3]:
        if isinstance(item, dict):
            parts = [_result_field(item.get(field)) for field in fields]
            text = " · ".join(part for part in parts if part)
        else:
            text = _brief(item)
        if text:
            lines.append(text)
    return lines


def _fits_result(result: dict[str, Any]) -> bool:
    """Measure serialized timeline data including JSON escaping and field names"""
    return len(json.dumps(result, ensure_ascii=False)) <= STRUCTURED_RESULT_LIMIT


def _bounded_result(result: dict[str, Any]) -> dict[str, Any]:
    """Keep small responses intact and prioritize handoff data in oversized timeline entries"""
    if _fits_result(result):
        return result
    preview: dict[str, Any] = {key: _brief(result[key], 600 if key == "summary" else 180)
                               for key in ("status", "verdict", "summary") if key in result}
    # Reserve space for the CLI decision indicator before questions can fill the preview
    for key in sorted(_RESULT_SECTIONS, key=lambda name: name != "deviations"):
        items = result.get(key)
        if not isinstance(items, list):
            continue
        if key == "deviations":
            # Stable sorting preserves archive order within each group, including legacy entries
            items = sorted(items, key=_requires_decision, reverse=True)[:5]
            if not _fits_result({**preview, key: items}):
                items = [_compact_deviation(item) for item in items]
        for item in items[:5]:
            candidate = [*preview.get(key, []), item]
            if not _fits_result({**preview, key: candidate}):
                break
            preview[key] = candidate
    return preview


def _archive_answer(last_file: Path, fallback: str) -> tuple[str, dict[str, Any]]:
    """Prefer the CLI output file, archiving full JSON separately from the timeline preview"""
    text = last_file.read_text(encoding="utf-8", errors="replace").strip() if last_file.is_file() else ""
    if not text and fallback:
        text = fallback.strip()
        last_file.write_text(text, encoding="utf-8")
    result = _json_object(text)
    if result is None or not ("status" in result or "verdict" in result):
        return text[:2000] + ("\n... (展开查看完整汇报)" if len(text) > 2000 else ""), {}

    result_file = last_file.with_name(last_file.name.removesuffix(".last.md") + ".result.json")
    pair_store.atomic_write_json(result_file, result)
    status = str(result.get("status") or result.get("verdict"))
    label = "状态" if "status" in result else "结论"
    sections = [f"**{label}** `{_brief(status)}`", _brief(result.get("summary"), 600)]
    deviations = result.get("deviations")
    if isinstance(deviations, list) and any(map(_requires_decision, deviations)):
        sections.append("**注意：方案偏差需用户确认**")
    for key, (heading, _) in _RESULT_SECTIONS.items():
        lines = _result_lines(result, key)
        if lines:
            sections.append(f"**{heading}**\n" + "\n".join(f"- {line}" for line in lines))
    detail = "\n\n".join(filter(None, sections))
    return detail[:2000], {
        "structured_status": status,
        "structured_result": _bounded_result(result),
        "result_file": str(result_file),
    }


def _handoff(
    phase: str, mode: str, round_num: int, exit_code: int, duration_sec: float, status: str | None,
    *, interrupted: bool = False,
) -> tuple[str, str, str]:
    """Return the next phase, timeline title and host action, giving process failures precedence"""
    if interrupted:
        return ("blocked", f"Codex 第 {round_num} 轮已中止", "Codex 本轮已中止，等待 Antigravity 跟进")
    if exit_code:
        return ("blocked", f"Codex 第 {round_num} 轮异常退出（exit {exit_code}）",
                f"Codex 执行失败（exit {exit_code}），等待 Antigravity 诊断")
    if mode in ("exec", "resume", "fork"):
        if status == "request_review":
            return ("reviewing", f"Codex 提交第 {round_num} 轮骨架，申请审查",
                    "Codex 请求提前审查关键骨架，等待 Antigravity 核查")
        if status in HANDOFF_STATUSES:
            return ("clarifying", f"Codex 第 {round_num} 轮请求确认",
                    "Codex 请求澄清或协助，等待 Antigravity 回复")
        if status == "blocked":
            return ("blocked", f"Codex 第 {round_num} 轮受阻，等待处理",
                    "Codex 报告任务受阻，等待 Antigravity 诊断")

    title = {
        "consulting": "Codex 反馈共议意见",
        "cross_reviewing": "Codex 反馈审查意见",
        "codex_fixing": "Codex 完成返工修复",
    }.get(phase, f"Codex 完成第 {round_num} 轮开发")
    if mode == "consult":
        return "planning", title, "Codex 已完成架构咨询，交由 Antigravity 完善方案"
    if mode == "review":
        return "reviewing", title, "Codex 已完成反向审查，交由 Antigravity 核实发现的问题"
    return "reviewing", title, f"Codex 已完成第 {round_num} 轮执行，交由 Antigravity 独立审查 diff 与测试"


def _stream_cli(
    cmd: list[str], cwd: Path, prompt: str | None, log_file: Path, output: CodexStream,
    publish: Callable[[str], None],
) -> int:
    """Feed stdin concurrently so a long brief cannot block the child's output pipe"""
    env = os.environ.copy()
    env.setdefault("TERM", "xterm-256color")
    last_action = "正在启动本机 Codex CLI..."
    last_hb = time.monotonic()
    publish(last_action)
    with log_file.open("w", encoding="utf-8") as log, subprocess.Popen(
        cmd, cwd=str(cwd), stdin=subprocess.PIPE if prompt is not None else subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace", bufsize=1, env=env,
    ) as proc:
        assert proc.stdout is not None

        def _feed_stdin() -> None:
            """The CLI can exit on argument errors before consuming the full prompt"""
            assert proc.stdin is not None and prompt is not None
            try:
                with proc.stdin:
                    proc.stdin.write(prompt)
            except BrokenPipeError:
                pass

        feeder = None
        if prompt is not None:
            feeder = threading.Thread(target=_feed_stdin, daemon=True)
            feeder.start()
        for line in proc.stdout:
            previous_session = output.session_id
            message, hint = output.feed(line)
            if message:
                sys.stdout.write(message)
                sys.stdout.flush()
                log.write(message)
                log.flush()
            changed = hint and hint != last_action
            last_action = hint or last_action
            now = time.monotonic()
            if output.session_id != previous_session or (output.session_id and changed) or now - last_hb >= 1.2:
                publish(last_action)
                last_hb = now
        if feeder:
            feeder.join(timeout=5)
        return proc.wait()


def _revision(cwd: Path) -> tuple[str, str]:
    """Read HEAD and branch without attributing any pending edits to a read-only operation"""
    head = git_diff.git_head(cwd)
    branch = git_diff.git(cwd, "symbolic-ref", "--short", "HEAD").strip() or head[:7]
    return head, branch


def _fork_for_live_turn(cmd: list[str], cwd: Path, sandbox: str, log: Path, publish: Callable[[str], None]) -> str:
    """Fork without a prompt, then let the existing live transport resume only the new thread"""
    source = cmd[-1]
    fork = [cmd[0], "exec", "-C", str(cwd), "fork", "--config", f'sandbox_mode="{sandbox}"',
            "--config", 'approval_policy="never"', "--json", source]
    stream = CodexStream()
    code = _stream_cli(fork, cwd, None, log, stream, publish)
    session = stream.session_id
    if code or not session or not SESSION_UUID.fullmatch(session) or session.lower() == source.lower():
        raise RuntimeError("Cannot verify a new fork session for live control")
    return session


def _run_codex_process(
    *,
    mode: str,
    phase: str,
    archive_cwd: Path,
    execution_cwd: Path,
    worker: dict[str, Any] | None,
    cmd: list[str],
    cfg: dict[str, Any],
    prompt: str,
    prompt_on_stdin: bool,
    sandbox: str,
    task_id: str | None,
    task_title: str | None,
    milestone: str | None,
    no_playbook: bool = False,
    collab_mode: str | None = None,
    collab_depth: str | None = None,
    effort: str | None = None,
    model: str | None = None,
    start_new_task: bool = False,
    resuming: bool = False,
    fallback_session_id: str | None = None,
    summary_json_path: str | None = None,
    live_options: live_bus.LiveOptions | None = None,
) -> int:
    """Archive one dispatch and publish its actual handoff after the CLI exits"""
    wkey, wdir, _meta = pair_store.ensure_workspace(archive_cwd)
    settings = pair_store.effort_settings(effort)
    detected_effort = settings["effort_override"] or cfg.get("model_reasoning_effort")
    detected_model = model or cfg.get("model")
    git_head_before, branch_before = _revision(execution_cwd)
    rollout_before = (
        pair_store.read_rollout_token_totals(fallback_session_id)
        if resuming and fallback_session_id else None
    )

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:19]
    run_id = f"{stamp}-p{os.getpid()}-{mode}"
    runs_dir = wdir.resolve() / "runs"
    prompt_file = runs_dir / f"{run_id}.prompt.md"
    log_file = runs_dir / f"{run_id}.log"
    last_message_file = runs_dir / f"{run_id}.last.md"
    prompt_file.write_text(prompt + "\n", encoding="utf-8")

    final_cmd = [*cmd, "-o", str(last_message_file)]
    stdin_prompt = None
    if prompt_on_stdin:
        final_cmd.append("-")
        # Keep the original brief in the dashboard, archive and implicit task title
        stdin_prompt = prompt
        playbook_block = "" if no_playbook else pair_store.format_playbook_prompt(wkey)
        if playbook_block:
            stdin_prompt += "\n\n" + playbook_block

    first_line = next((ln.strip().lstrip("# ").strip() for ln in prompt.splitlines() if ln.strip()), "")[:100]

    # Resume chooses the conversation. Only the dispatch phase marks a review fix.
    kind, action = {
        "codex_fixing": ("review_fix", "请 Codex 按审查意见返工"),
        "consulting": ("consult", "邀请 Codex 共议方案"),
        "cross_reviewing": ("cross_review", "邀请 Codex 反向审查"),
    }.get(phase, ("dispatch", "向 Codex 补充指令" if mode == "resume" else "向 Codex 下达开发任务"))
    run_fields = {
        "run_id": run_id, "mode": mode, "phase": phase, "sandbox": sandbox,
        "prompt_file": str(prompt_file), "log_file": str(log_file),
    }
    if worker:
        run_fields.update(worker_id=worker["worker_id"], worktree_path=worker["worktree_path"],
                          worktree_branch=worker["branch"], base_commit=worker["base_commit"],
                          base_ref=worker["base_ref"], archive_cwd=str(archive_cwd),
                          execution_cwd=str(execution_cwd))
        if worker.get("worker_label"):
            run_fields["worker_label"] = worker["worker_label"]
    if mode == "fork":
        # A fork creates a new session. Its source must never become the worker's resume target
        run_fields["source_session_id"] = cmd[-1]

    task_rec = pair_store.upsert_task_event(
        cwd=archive_cwd,
        task_id=task_id,
        start_new_task=start_new_task,
        title=task_title or first_line or "Codex Pair 编码任务",
        collab_mode=collab_mode,
        collab_depth=collab_depth,
        phase=phase,
        active_actor="codex",
        milestone=milestone,
        summary=f"Codex 正在执行（{mode} · {sandbox}）...",
        increment_round=True,
        codex_session_id=fallback_session_id,
        codex_model=detected_model,
        codex_effort=detected_effort,
        effort_override=effort if mode in ("consult", "review") else effort or "default",
        git_branch=branch_before or None,
        worker_update=dict(worker, run_id=run_id, status="running", pid=os.getpid(),
                           worktree_branch=worker["branch"], session_id=fallback_session_id) if worker else None,
        event={
            "actor": "antigravity",
            "kind": kind,
            **run_fields,
            "title": f"第 {{round_num}} 轮 · {action}",
            "detail": prompt[:1500] + ("\n... (展开查看完整派工单)" if len(prompt) > 1500 else ""),
            "session_id": fallback_session_id,
        },
    )
    active_task_id = task_rec["task_id"]
    current_round = task_rec["round_num"]

    started_epoch = time.time()
    t0 = time.monotonic()
    output = CodexStream()

    def _runtime_fields(running: bool = False) -> dict[str, Any]:
        """Use the same detected CLI identity for live state, history and the JSON summary"""
        return {
            **run_fields, **settings,
            **(turn.metadata(running) if turn else {}),
            "round_num": current_round,
            "session_id": output.session_id or output.plain.header.get("session_id") or fallback_session_id,
            "model": output.plain.header.get("model", detected_model),
            "effort": output.plain.header.get("effort", detected_effort),
            "last_message_file": str(last_message_file) if last_message_file.is_file() else None,
        }

    def _publish_live(running: bool, action: str, live_phase: str = phase) -> None:
        """Publish only the current run and remove its snapshot on handoff"""
        pair_store.write_live_status(wkey, {
            **_runtime_fields(running),
            "running": running, "pid": os.getpid() if running else None,
            "task_id": active_task_id, "phase": live_phase,
            "active_actor": "codex" if running else "antigravity",
            "started_epoch": started_epoch, "last_action": action,
        })

    def _live_event(event: dict[str, Any]) -> None:
        """Reuse exec's log and archive formats, publishing control only for an identified turn"""
        if event["type"] == "thread.started":
            for field in ("model", "effort"):
                if isinstance(event.get(field), str):
                    output.plain.header[field] = event[field]
        if event["type"] == "control":
            message, hint = event["message"] + "\n", event["hint"]
        else:
            message, hint = output.feed_event(event)
        if message:
            print(message, end="", flush=True)
            log.write(message)
            log.flush()
        if hint or event["type"] == "turn.started":
            _publish_live(True, hint or "Codex 正在执行本轮任务")

    turn = live_bus.LiveTurn(run_id, _live_event) if live_options else None
    exit_code = 1
    try:
        use_exec = turn is None
        if turn and live_options:
            assert stdin_prompt is not None
            if mode == "fork" and not live_options.worktree:
                fallback_session_id = _fork_for_live_turn(
                    cmd, execution_cwd, sandbox, log_file, lambda hint: _publish_live(True, hint))
                # A transport failure may retry the prompt, never the fork
                final_cmd[cmd.index("fork")] = "resume"
                final_cmd[len(cmd) - 1] = fallback_session_id
                rollout_before = pair_store.read_rollout_token_totals(fallback_session_id)
            _publish_live(True, "正在启动 Codex app-server...")
            try:
                with log_file.open("w", encoding="utf-8") as log:
                    exit_code = turn.run(cmd[0], execution_cwd, wkey, stdin_prompt, sandbox, live_options,
                                         fallback_session_id, rollout_before)
            except live_bus.PreDispatchTransportError as exc:
                print(f"Live control unavailable before dispatch ({exc}). Falling back to codex exec.",
                      file=sys.stderr)
                use_exec = True
        if use_exec:
            exit_code = _stream_cli(final_cmd, execution_cwd, stdin_prompt, log_file, output,
                                    lambda hint: _publish_live(True, hint))
    finally:
        duration_sec = round(time.monotonic() - t0, 1)
        detail, structured = _archive_answer(last_message_file, output.final_answer)
        runtime = _runtime_fields()
        session_id = runtime["session_id"]
        token_usage = output.usage
        if token_usage is None:
            # A cumulative session total cannot stand in for a missing resume delta.
            can_use_total = not resuming or (rollout_before is not None and session_id == fallback_session_id)
            rollout_after = pair_store.read_rollout_token_totals(session_id) if session_id and can_use_total else None
            token_usage = pair_store.run_token_usage(output.plain.billable_tokens, rollout_after, rollout_before)

        if worker:
            try:
                git_after = worktree_mgr.diff_worktree(execution_cwd, worker["base_commit"],
                                                       diff_file=runs_dir / f"{run_id}.diff")
            except (OSError, RuntimeError, ValueError) as exc:
                # Snapshot errors must not leave a phantom running worker or a falsely clean candidate
                exit_code = exit_code or 1
                runtime["snapshot_error"] = str(exc)
                print(f"Worker snapshot failed: {exc}", file=sys.stderr)
                git_after = {"head": None, "branch": worker["branch"], "commits_ahead": None, "dirty": None}
        elif mode in ("consult", "review") and sandbox == "read-only":
            head, branch = _revision(execution_cwd)
            git_after = {"head": head or None, "branch": branch}
        else:
            git_after = git_diff.snapshot(execution_cwd, runs_dir / f"{run_id}.diff")

        next_phase, codex_title, summary = _handoff(
            phase, mode, current_round, exit_code, duration_sec, structured.get("structured_status"),
            interrupted=bool(runtime.get("interrupted")),
        )
        next_actor = "antigravity"
        completed = {
            **runtime, **structured,
            "duration_sec": duration_sec, "token_usage": token_usage, "exit_code": exit_code,
            "git_head_before": git_head_before or None, "git_head_after": git_after["head"],
            "diff_file": git_after.get("diff_file"), "file_changes": git_after.get("file_changes", []),
        }
        worker_update = None
        if worker:
            status = "interrupted" if runtime.get("interrupted") else "failed" if exit_code else (
                structured.get("structured_status") or "completed")
            candidate = dict(status=status, changed_files=git_after.get("changed_files", []),
                             diff_stat=git_after.get("diff_stat", ""), commits_ahead=git_after["commits_ahead"],
                             dirty=git_after["dirty"], file_changes=completed["file_changes"],
                             diff_file=completed["diff_file"])
            completed.update(candidate)
            worker_update = dict(worker, **candidate, run_id=run_id, pid=None, session_id=session_id,
                                 head=git_after["head"], worktree_branch=worker["branch"])
            # Retire the snapshot before aggregation so simultaneous finishers cannot keep each other alive
            _publish_live(False, codex_title, next_phase)
        pair_store.upsert_task_event(
            cwd=archive_cwd, task_id=active_task_id, phase=next_phase, active_actor=next_actor, summary=summary,
            worker_update=worker_update,
            codex_session_id=session_id, codex_model=runtime["model"], codex_effort=runtime["effort"],
            git_branch=git_after.get("branch") or None,
            changed_files=git_after.get("changed_files"),
            file_changes=git_after.get("file_changes"),
            event={
                **completed,
                "actor": "codex", "kind": "codex_done", "title": codex_title, "detail": detail,
                "git_status": (git_after.get("status_lines") or [])[:40],
                "diff_stat": git_after.get("diff_stat") or "",
            },
        )
        if not worker:
            _publish_live(False, codex_title, next_phase)

    record = {
        **completed,
        "task_id": active_task_id, "workspace_key": wkey, "cwd": str(archive_cwd),
        "next_phase": next_phase, "next_actor": next_actor,
        "collab_mode": task_rec.get("collab_mode") or "standard",
        "git_branch": git_after.get("branch"),
        "changed_files": git_after.get("changed_files") or [],
    }
    if task_rec.get("collab_depth") in pair_store.COLLAB_DEPTHS:
        record["collab_depth"] = task_rec["collab_depth"]
    if summary_json_path:
        pair_store.atomic_write_json(Path(summary_json_path), record)
    _print_result(record, git_after)
    return exit_code


def _print_result(record: dict[str, Any], git_after: dict[str, Any]) -> None:
    """Report key artifact paths and actionable questions without dumping the raw result"""
    exit_code = record["exit_code"]
    print("\n=== CODEX PAIR BRIDGE RESULT ===")
    status = "interrupted" if record.get("interrupted") else "ok" if exit_code == 0 else "failed"
    print(f"status           : {status} (exit {exit_code})")
    for key in ("task_id", "workspace_key", "mode", "cwd", "sandbox"):
        print(f"{key:17}: {record[key]}")
    if record.get("worker_id"):
        for key in ("worker_id", "worker_label", "worktree_path", "base_commit", "commits_ahead", "dirty"):
            if key == "worker_label" and not record.get(key):
                continue
            print(f"{key:17}: {record[key]}")
    print(f"model / effort   : {record['model'] or '?'} / {record['effort'] or '?'}")
    print(f"duration_sec     : {record['duration_sec']}")
    print(f"session_id       : {record['session_id'] or '(not captured)'}")
    print(f"last_message_file: {record['last_message_file'] or '(not written)'}")
    print(f"log_file         : {record['log_file']}")
    print(f"next_phase       : {record['next_phase']}")
    if "structured_result" in record:
        result = record["structured_result"]
        print(f"structured_status: {_brief(record['structured_status'])}")
        print(f"result_file      : {record['result_file']}")
        if result.get("verdict"):
            print(f"verdict          : {_brief(result['verdict'])}")
        deviations = result.get("deviations")
        if isinstance(deviations, list) and deviations:
            decision = "需用户确认" if any(map(_requires_decision, deviations)) else "无待确认标记"
            print(f"deviations       : 预览 {len(deviations)} 项（{decision}）")
        for key in ("questions", "open_questions", "capability_requests"):
            for line in _result_lines(result, key):
                print(f"{key}: {line}")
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


def _review_request(args: argparse.Namespace) -> tuple[list[str], str]:
    """Return native scope flags or a scoped stdin prompt, never both"""
    explicit_prompt = args.prompt is not None or args.prompt_file is not None or args.prompt_stdin
    if args.base is not None:
        flags = ["--base", args.base]
        scope = f"Review changes against the base branch {args.base!r}."
    elif args.commit is not None:
        flags = ["--commit", args.commit]
        scope = f"Review only changes introduced by commit {args.commit!r}."
    elif args.uncommitted or not explicit_prompt:
        flags = ["--uncommitted"]
        scope = "Review uncommitted changes, including staged, unstaged and untracked files."
    else:
        return [], read_prompt(args)
    if explicit_prompt:
        return [], f"Review scope: {scope}\n\n{read_prompt(args)}"
    return flags, scope


def cmd_dispatch(args: argparse.Namespace) -> int:
    """Build a headless CLI invocation and preserve the selected task's resume preferences"""
    try:
        return _dispatch(args)
    except (OSError, RuntimeError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


def _dispatch(args: argparse.Namespace) -> int:
    """Resolve the archive identity and session before allocating a managed checkout"""
    codex_bin = find_codex_binary()
    if not codex_bin:
        print("Error: Codex CLI binary not found.", file=sys.stderr)
        return 1
    archive_cwd = Path(args.cwd).resolve()
    if not archive_cwd.is_dir():
        raise ValueError(f"Working directory does not exist: {archive_cwd}")
    review_flags: list[str] = []
    schema = None
    forking = args.command == "fork"
    if args.command == "review":
        review_flags, prompt = _review_request(args)
    else:
        schema = _schema_path(args)
        no_prompt = forking and args.prompt is None and not args.prompt_file and not args.prompt_stdin
        prompt = "" if no_prompt else read_prompt(args)

    cfg = read_codex_config_summary()
    task: dict[str, Any] = {}
    target_session = None
    effort = cli_effort = args.effort
    cmd = [codex_bin, "exec"]
    resuming = args.command == "resume" or (args.command == "consult" and (args.last or bool(args.session)))
    wkey = pair_store.workspace_key_for_cwd(archive_cwd)[0]
    worker_id = getattr(args, "isolated_worker", None)
    raw_label = getattr(args, "worker_label", None)
    if raw_label is not None and worker_id is None:
        raise ValueError("--worker-label requires --isolated-worker")
    worker_label = pair_store.normalize_worker_label(raw_label)
    if resuming or forking:
        task, target_session = _dispatch_target(args, wkey)
    task_id = args.task_id or task.get("task_id")
    worker = None
    execution_cwd = archive_cwd
    if worker_id is not None:
        if not task_id and not target_session:
            tasks = pair_store.load_tasks(wkey)
            if tasks and tasks[0].get("phase") != "done":
                task = tasks[0]
                task_id = task["task_id"]
        if worker_label is None and task_id:
            saved_task = task or next((t for t in pair_store.load_tasks(wkey) if t["task_id"] == task_id), {})
            worker_label = next((w.get("worker_label") for w in saved_task.get("workers") or []
                                 if w.get("worker_id") == worker_id), None)
        task_id = task_id or pair_store.new_task_id()
        worker = worktree_mgr.create_worktree(archive_cwd, wkey, task_id, worker_id, base_ref=args.base_ref)
        if worker_label:
            worker["worker_label"] = worker_label
        execution_cwd = Path(worker["worktree_path"])
    if args.command in ("run", "resume", "fork") or (args.command == "consult" and not resuming):
        cmd.extend(["-C", str(execution_cwd)])
    sandbox = "read-only" if resuming and args.command == "consult" else args.sandbox
    if args.command == "review":
        cmd.extend(["review", "--config", 'sandbox_mode="read-only"', *review_flags])
        if args.title:
            cmd.extend(["--title", args.title])
    elif resuming or forking:
        cmd.extend(["fork" if forking else "resume", "--config", f'sandbox_mode="{sandbox}"'])
        if args.command == "resume":
            effort = args.effort if args.effort is not None else task.get("effort_override")
            # Reset sticky session effort from the local config without persisting it as an override
            cli_effort = cfg.get("model_reasoning_effort") if effort in (None, "default") else effort
    else:
        cmd.extend(["-s", sandbox])
        if args.no_json:
            cmd.extend(["--color", "never"])

    cmd.extend(["--config", 'approval_policy="never"'])
    _add_dispatch_options(cmd, args.model, cli_effort, cfg)
    if schema:
        cmd.extend(["--output-schema", str(schema)])
    if not args.no_json:
        cmd.append("--json")
    if getattr(args, "worktree", False):
        cmd.append("--worktree")
    if getattr(args, "ephemeral", False):
        cmd.append("--ephemeral")
    if args.skip_git_repo_check or not is_git_repo(execution_cwd):
        cmd.append("--skip-git-repo-check")
    writable_roots = tuple(str(Path(d).resolve()) for d in getattr(args, "add_dir", None) or [])
    images = tuple(str(Path(img).resolve()) for img in getattr(args, "image", None) or [])
    for extra_dir in writable_roots:
        cmd.extend(["--add-dir", extra_dir])
    for img in images:
        cmd.extend(["-i", img])
    if resuming or forking:
        cmd.append(target_session or "--last")

    live_options = None
    live_mode = getattr(args, "live_control", False)
    if live_mode and prompt:
        has_uuid = isinstance(target_session, str) and bool(SESSION_UUID.fullmatch(target_session))
        if resuming and not has_uuid:
            if live_mode == "explicit":
                print("Error: resume --live-control requires a resolved session UUID. Provide --session.",
                      file=sys.stderr)
                return 1
        elif live_mode == "explicit" or (not args.no_json and not getattr(args, "worktree", False)):
            live_options = live_bus.LiveOptions(
                model=args.model, effort=pair_store.effort_settings(cli_effort)["effort_override"],
                schema=schema, images=images, writable_roots=writable_roots,
                ephemeral=getattr(args, "ephemeral", False), worktree=getattr(args, "worktree", False),
                disable_node_repl=bool(cfg.get("has_node_repl_mcp")),
            )

    return _run_codex_process(
        mode="exec" if args.command == "run" else args.command,
        cfg=cfg,
        phase=args.phase,
        model=args.model,
        effort=effort,
        archive_cwd=archive_cwd,
        execution_cwd=execution_cwd,
        worker=worker,
        cmd=cmd,
        prompt=prompt,
        prompt_on_stdin=bool(prompt) and not review_flags,
        no_playbook=args.no_playbook,
        sandbox=sandbox,
        task_id=task_id,
        start_new_task=bool(target_session and not args.task_id and not task),
        task_title=args.title,
        milestone=args.milestone,
        collab_mode=args.collab_mode,
        collab_depth=args.collab_depth,
        resuming=resuming,
        fallback_session_id=target_session if resuming else None,
        summary_json_path=args.json_summary,
        live_options=live_options,
    )


def _worktree_action(args: argparse.Namespace) -> list[dict[str, Any]] | dict[str, Any]:
    """Resolve a registered lane and update its state only after the Git operation succeeds"""
    repo = Path(args.cwd).resolve()
    key = pair_store.workspace_key_for_cwd(repo)[0]
    rows = worktree_mgr.list_worktrees(repo, key, task_id=args.task_id)
    if args.action == "list":
        return rows
    matches = [row for row in rows if row["worker_id"] == args.worker]
    if len(matches) != 1:
        raise ValueError("Unknown worker or ambiguous selection. Specify --worker and --task-id.")
    row = matches[0]
    path, branch = row["worktree_path"], row["branch"]

    def record(**fields: Any) -> str:
        worker = pair_store.update_worker_in_place(repo, row["task_id"], {
            "worker_id": args.worker, "dirty": False, **fields,
        })
        if worker is None:
            raise RuntimeError("Worker is no longer in the task archive")
        return worker["status"]

    if args.action == "diff":
        if not row["exists"]:
            raise ValueError("Worker diff unavailable")
        result = worktree_mgr.diff_worktree(Path(path), row["base_commit"])
    elif row["worktree_removed"]:
        raise ValueError("Worker checkout has already been removed")
    elif args.action == "merge":
        if args.cleanup and not row["exists"]:
            raise ValueError("Worker checkout unavailable for automatic cleanup")
        result = worktree_mgr.merge_worktree(repo, key, branch=branch, worktree_path=path,
                                             expected_target_head=args.expected_head, ff_only=args.ff_only,
                                             commit_message=args.message,
                                             expected_worker_head=row["head"] if args.cleanup else None)
        result["status"] = "merged"
        if args.cleanup:
            result.update(removed=False, branch_deleted=False)
        try:
            ahead = {"commits_ahead": row["commits_ahead"]} if row["commits_ahead"] is not None else {}
            record(status="merged", **ahead)
            if args.cleanup:
                result.update(worktree_mgr.cleanup_merged_worktree(
                    repo, key, worktree_path=path, branch=branch, expected_worker_head=row["head"]))
        except (OSError, RuntimeError, ValueError) as exc:
            result["cleanup_error" if args.cleanup else "error"] = str(exc)
    else:
        result = worktree_mgr.remove_worktree(repo, key, worktree_path=path, branch=branch,
                                              delete_branch=args.delete_branch, force=args.force)
    if result.get("removed"):
        try:
            status = "merged" if result.get("merged") else "removed"
            result["status"] = record(status=status, worktree_removed=True)
        except (OSError, RuntimeError, ValueError) as exc:
            result["error"] = str(exc)
    if row.get("worker_label"):
        result["worker_label"] = row["worker_label"]
    return {"worker_id": args.worker, "task_id": row["task_id"], **result}


def cmd_worktree(args: argparse.Namespace) -> int:
    """Keep scriptable output on stdout and surface failed safety checks with a nonzero exit"""
    try:
        result = _worktree_action(args)
    except (OSError, RuntimeError, ValueError) as exc:
        if args.json:
            print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        else:
            print(f"Error: {exc}", file=sys.stderr)
        return 1
    failed = isinstance(result, dict) and ("cleanup_error" in result or "error" in result)
    if args.json or failed:
        print(json.dumps(result, ensure_ascii=False))
        return int(failed)
    elif isinstance(result, list):
        for row in result:
            label = f" ({row['worker_label']})" if row.get("worker_label") else ""
            print(f"{row['task_id']}  {row['worker_id']}{label}  {row['status']}  {row['branch']}  "
                  f"exists={row['exists']} running={row['running']} dirty={row['dirty']} "
                  f"ahead={row['commits_ahead']}  {row['worktree_path']}")
    elif args.action == "diff":
        print(result["diff_stat"] or "No changes")
    else:
        print(f"{result['branch']} {result['status']}")
    return 0


def cmd_control(args: argparse.Namespace) -> int:
    """Address a verified live turn without falling back to process signals"""
    try:
        workspace_key, _, _ = pair_store.workspace_key_for_cwd(args.cwd)
        message = None
        if args.command == "steer":
            message = args.message
            if args.message_file is not None:
                with Path(args.message_file).expanduser().open(encoding="utf-8") as source:
                    message = source.read(live_bus.MESSAGE_LIMIT + 1)
        result = live_bus.control_run(workspace_key, "steer" if args.command == "steer" else "interrupt",
                                      run_id=args.run_id, message=message)
    except (ValueError, OSError, RuntimeError) as exc:
        result = {"ok": False, "accepted": False, "status": "error", "detail": str(exc), "run_id": args.run_id}
    success = result["ok"] and result["accepted"]
    if args.json:
        print(json.dumps(result, ensure_ascii=False))
    else:
        print(result["detail"], file=sys.stdout if success else sys.stderr)
    return 0 if success else 1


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

    worktree = sub.add_parser("worktree", help="Inspect, merge or remove registered worker checkouts")
    actions = worktree.add_subparsers(dest="action", required=True)
    for name in ("list", "diff", "merge", "cleanup"):
        action = actions.add_parser(name)
        action.add_argument("--cwd", default=".", help="Parent repository directory")
        action.add_argument("--task-id", help="Select a specific task")
        action.add_argument("--json", action="store_true", help="Return JSON")
        if name != "list":
            action.add_argument("--worker", required=True, help="Registered worker ID")
        if name == "merge":
            action.add_argument("--expected-head", help="Require this exact target HEAD before merging")
            action.add_argument("--ff-only", action="store_true", help="Allow only a fast-forward")
            action.add_argument("--message", help="Merge commit message")
            action.add_argument("--cleanup", action="store_true", help="Remove the merged checkout and branch")
        if name == "cleanup":
            action.add_argument("--delete-branch", action="store_true", help="Also delete the worker branch")
            action.add_argument("--force", action="store_true", help="Discard pending changes or unmerged branch")
        action.set_defaults(func=cmd_worktree)

    for name, help_text in (("steer", "Send guidance to a running turn"), ("stop", "Interrupt a running turn")):
        control = sub.add_parser(name, help=help_text)
        control.add_argument("--cwd", default=".", help="Registered workspace directory")
        control.add_argument("--run-id", help="Required when multiple runs are controllable")
        control.add_argument("--json", action="store_true", help="Output JSON acknowledgement")
        if name == "steer":
            source = control.add_mutually_exclusive_group(required=True)
            source.add_argument("--message", help="Additional instructions")
            source.add_argument("--message-file", help="Read additional instructions from a UTF-8 file")
        control.set_defaults(func=cmd_control)

    def add_common_dispatch_args(p: argparse.ArgumentParser) -> None:
        """Share only flags supported by both native review and prompt-driven execution"""
        p.add_argument("--cwd", default=".", help="Target workspace directory")
        p.add_argument("--prompt", help="Prompt text (use '-' for stdin)")
        p.add_argument("--prompt-file", help="Path to UTF-8 file containing the task brief")
        p.add_argument("--prompt-stdin", action="store_true", help="Read prompt from stdin")
        p.add_argument("--no-playbook", action="store_true", help="Skip approved workspace notes for this dispatch")
        p.add_argument("--task-id", help="Optional existing Codex Pair task ID to attach this run to")
        p.add_argument("--title", help="Optional human-readable task title")
        p.add_argument("--milestone", help="Optional milestone label")
        p.add_argument("--collab-mode", choices=pair_store.COLLAB_MODES, help="Collaboration mode for this task")
        p.add_argument("--collab-depth", choices=pair_store.COLLAB_DEPTHS, default=None,
                       help="Collaboration depth for this task (omit to preserve the current depth)")
        p.add_argument("--model", help="Optional model override (omit to use ~/.codex/config.toml)")
        p.add_argument("--effort", "-e", help="Task reasoning effort; resume inherits it, 'default' clears it")
        p.add_argument("--skip-git-repo-check", action="store_true", help="Allow non-git directory")
        p.add_argument("--json-summary", help="Optional path to write JSON run metadata")
        p.add_argument("--no-json", action="store_true", help="Request the legacy plain text CLI stream")

    def add_execution_args(p: argparse.ArgumentParser, *, sandbox: str = "workspace-write") -> None:
        """Allow response contracts and image inputs on exec and exec resume"""
        add_common_dispatch_args(p)
        schema = p.add_mutually_exclusive_group()
        schema.add_argument("--output-schema", help="Path to a custom JSON Schema for the final answer")
        schema.add_argument("--schema", choices=("consult", "run"), help="Select a built-in output contract")
        schema.add_argument("--no-schema", action="store_true", help="Disable the default output contract")
        p.add_argument(
            "--sandbox",
            choices=("workspace-write", "read-only"),
            default=sandbox,
            help="Codex sandbox policy (default: %(default)s)",
        )
        p.add_argument("--image", action="append", help="Optional image file(s) to attach")
        live_ctrl = p.add_mutually_exclusive_group()
        live_ctrl.add_argument(
            "--live-control", dest="live_control", action="store_const", const="explicit",
            help="Enable live steering or graceful interruption via app-server (default)",
        )
        live_ctrl.add_argument(
            "--no-live-control", dest="live_control", action="store_const", const=False,
            help="Disable live control and dispatch directly via codex exec",
        )
        p.set_defaults(live_control="auto")

    def add_worker_args(p: argparse.ArgumentParser) -> None:
        """Choose exactly one checkout owner for implementation commands"""
        add_execution_args(p)
        checkout = p.add_mutually_exclusive_group()
        checkout.add_argument("--worktree", action="store_true", help="Use Codex's native worktree")
        checkout.add_argument("--isolated-worker", metavar="WORKER_ID", help="Use a Codex Pair candidate worktree")
        p.add_argument("--worker-label", metavar="LABEL", help="Optional display label for the isolated worker")
        p.add_argument("--base-ref", default="HEAD", help="Base commit or ref for the isolated worker")

    p_run = sub.add_parser("run", help="Start a new non-interactive Codex implementation session")
    add_worker_args(p_run)
    p_run.add_argument("--add-dir", action="append", help="Additional writable directory(ies)")
    p_run.add_argument("--ephemeral", action="store_true", help="Do not persist Codex session files")
    p_run.set_defaults(func=cmd_dispatch, phase="codex_coding")

    p_resume = sub.add_parser("resume", help="Resume an existing Codex session for review fixes or follow-up")
    add_worker_args(p_resume)
    p_resume.add_argument(
        "--phase", choices=("codex_coding", "codex_fixing", "consulting", "cross_reviewing"), default="codex_fixing",
        help="Phase for this continuation (default: codex_fixing)",
    )
    p_resume.add_argument("--session", help="Explicit Codex session UUID (defaults to workspace's latest)")
    p_resume.add_argument("--last", action="store_true", help="Use latest recorded session for --cwd")
    p_resume.set_defaults(func=cmd_dispatch)

    p_fork = sub.add_parser("fork", help="Fork a Codex session and optionally start a new turn")
    add_worker_args(p_fork)
    source = p_fork.add_mutually_exclusive_group(required=True)
    source.add_argument("--session", help="Source Codex session UUID")
    source.add_argument("--last", action="store_true", help="Resolve the source from the selected task")
    p_fork.set_defaults(func=cmd_dispatch, phase="codex_coding")

    p_consult = sub.add_parser("consult", help="Challenge a plan before implementation",
                               description="Consult on a plan. Uses the consult schema by default. "
                                           "Resumed consultations always run read-only.")
    add_execution_args(p_consult, sandbox="read-only")
    session = p_consult.add_mutually_exclusive_group()
    session.add_argument("--session", help="Consult an existing Codex session")
    session.add_argument("--last", action="store_true", help="Consult the latest session for --cwd")
    p_consult.add_argument("--ephemeral", action="store_true", help="Do not persist Codex session files")
    p_consult.set_defaults(func=cmd_dispatch, phase="consulting", schema="consult")

    p_review = sub.add_parser("review", help="Run a read-only Codex review, defaulting to uncommitted changes")
    add_common_dispatch_args(p_review)
    scope = p_review.add_mutually_exclusive_group()
    scope.add_argument("--uncommitted", action="store_true", help="Review staged, unstaged and untracked changes")
    scope.add_argument("--base", metavar="BRANCH", help="Review changes against a base branch")
    scope.add_argument("--commit", metavar="SHA", help="Review changes introduced by a commit")
    p_review.add_argument("--worktree", action="store_true", help="Run inside a managed Git worktree")
    p_review.add_argument("--ephemeral", action="store_true", help="Do not persist Codex session files")
    p_review.set_defaults(func=cmd_dispatch, phase="cross_reviewing", sandbox="read-only")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
