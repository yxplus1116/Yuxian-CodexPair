"""Isolated regression tests for the Codex Pair bridge and dashboard."""

import json
import multiprocessing
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

SERVER = Path(__file__).resolve().parent
BRIDGE = SERVER.parent / "skills" / "codex-pair" / "scripts" / "codex_bridge.py"
sys.path.insert(0, str(SERVER))
sys.path.insert(0, str(BRIDGE.parent))

import pair_store as store
import mcp_server
import git_diff
import codex_bridge
from codex_bridge import _extract_live_hint


BANNER = """OpenAI Codex v1.2.3
--------
workdir: /example
model: gpt-6.3-astra
reasoning effort: xhigh
session id: aabb-1234
--------
"""
BODY = """diff --git a/types.ts b/types.ts
 model: z.string().nullish(),
reasoning effort: low
session id: dead-beef
tokens used
15
tokens used

466,376
"""


class Sandbox(unittest.TestCase):
    """Keep CLI fixtures, Codex state, workspaces and all archives outside the user's home."""

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.dict(os.environ, HOME=str(self.root), CODEX_PAIR_DATA_DIR=str(self.root / "data")))
        self.cwd = self.root / "repo"
        self.cwd.mkdir()
        self.key, self.archive, _ = store.ensure_workspace(self.cwd)
        self.log = self.archive / "runs" / "example.log"

    def make_rollout(self, *totals):
        """Create a private Codex index and a rollout with cumulative counters."""
        index = self.root / ".codex"
        index.mkdir()
        self.rollout = index / "session.jsonl"
        self.rollout.write_text("".join(self.token_line(t) for t in totals))
        with closing(sqlite3.connect(index / "state_5.sqlite")) as db:
            db.execute("CREATE TABLE threads(id TEXT, rollout_path TEXT)")
            db.execute("INSERT INTO threads VALUES (?, ?)", ("aabb-1234", str(self.rollout)))
            db.commit()

    @staticmethod
    def token_line(totals):
        return json.dumps({"payload": {"type": "token_count", "info": {"total_token_usage": totals}}}) + "\n"

    def bridge(self, *args, code="", banner=BANNER, body=BODY):
        """Dispatch the actual bridge through an isolated CLI that never contacts Codex."""
        fake = self.root / "codex"
        fake.write_text(
            f"#!{sys.executable}\nimport sys, json\nfrom pathlib import Path\nsys.stdin.read()\n"
            "Path(__file__).with_name('args.json').write_text(json.dumps(sys.argv))\n"
            f"print({banner!r})\n{code}\nprint({body!r})\n"
        )
        fake.chmod(0o700)
        subprocess.run([sys.executable, BRIDGE, *args, "--cwd", self.cwd, "--prompt", "test"],
                       env=dict(os.environ, CODEX_BIN=str(fake)), capture_output=True, check=True)
        return store.load_tasks(self.key)[0]


def _append_events(cwd, barrier, worker, count):
    """Start independent writers together so they contend for the same task archive"""
    barrier.wait(timeout=15)
    for index in range(count):
        store.upsert_task_event(cwd=cwd, task_id="shared", event={
            "kind": "review", "detail": f"{worker}-{index}",
        })


class WorkspaceLockTests(Sandbox):
    """Exercise archive updates across real processes and on systems without flock"""

    @unittest.skipIf(store.fcntl is None, "Requires POSIX advisory locks")
    def test_concurrent_task_events(self):
        """Every dispatched event must arrive exactly once, including concurrent task creation"""
        ctx = multiprocessing.get_context("spawn")
        workers, count = 4, 12
        barrier = ctx.Barrier(workers)
        processes = [ctx.Process(target=_append_events, args=(self.cwd, barrier, i, count))
                     for i in range(workers)]
        try:
            for process in processes:
                process.start()
            for process in processes:
                process.join(timeout=25)
                self.assertEqual(process.exitcode, 0)
        finally:
            for process in processes:
                if process.is_alive():
                    process.kill()
                    process.join()
        task, = store.load_tasks(self.key)
        self.assertEqual(task["task_id"], "shared")
        self.assertCountEqual([event["detail"] for event in task["events"]],
                              [f"{i}-{j}" for i in range(workers) for j in range(count)])

    def test_lock_symlink_rejected(self):
        """Never lock a redirected file, even if its target is missing"""
        outside = self.root / "outside"
        (self.archive / ".lock").symlink_to(outside)
        with self.assertRaises(ValueError):
            store.upsert_task_event(cwd=self.cwd, event={"kind": "plan"})
        self.assertFalse(outside.exists())
        self.assertFalse((self.archive / "tasks.json").exists())

    def test_no_fcntl_fallback(self):
        """Single-process writes stay available without POSIX file locks"""
        with patch.object(store, "fcntl", None):
            store.upsert_task_event(cwd=self.cwd, event={"kind": "plan"})
        self.assertEqual(store.load_tasks(self.key)[0]["events"][0]["kind"], "plan")


class OutputTests(Sandbox):
    def test_banner_only_and_final_tokens(self):
        text = "\x1b[1m" + BANNER.replace("v1.2.3", "v1.2.3\x1b[0m") + BODY + BANNER.replace("astra", "wrong")
        self.log.write_text(text)
        header = {"model": "gpt-6.3-astra", "effort": "xhigh", "session_id": "aabb-1234"}
        output = store.CodexOutputParser()
        for line in text.splitlines():
            output.feed(line)
        self.assertEqual(output.header, header)
        self.assertEqual(output.billable_tokens, 466376)
        self.assertEqual(store.parse_log_header_and_tokens(str(self.log)), dict(header, billable_tokens=466376))

    def test_missing_late_or_incomplete_banner(self):
        for text in (BODY, "\n" * 40 + BANNER, BANNER.rstrip("-\n"), BANNER.split("\n", 1)[1]):
            with self.subTest(text=text):
                self.log.write_text(text + "\ntokens used\n0\n")
                self.assertEqual(store.parse_log_header_and_tokens(str(self.log)), {"billable_tokens": 0})

    def test_duration(self):
        for value, expected in [(0, "0s"), (28.5, "28.5s"), (60, "1m 0s"), (1402.7, "23m 23s"),
                                (3600, "1h 00m 00s"), (3665, "1h 01m 05s")]:
            self.assertEqual(store.format_duration(value), expected)


class LiveHintTests(unittest.TestCase):
    """Exercise the line translator without spawning a shell or reading an actual workspace."""

    def test_patch_target_basename(self):
        examples = {
            "diff --git a/old.ts b/src/TimelineOverview.tsx": "正在修改 TimelineOverview.tsx",
            'diff --git "a/old name" "b/新目录/new name.ts"': "正在修改 new name.ts",
            "*** Update File: /repo/ui/src/styles/app.css": "正在修改 app.css",
            "*** Add File: docs/使用说明.md": "正在新增 使用说明.md",
            "*** Delete File: old file.txt": "正在删除 old file.txt",
            "apply patch": "正在应用代码补丁",
            "apply_patch <<'PATCH'": "正在应用代码补丁",
        }
        for line, expected in examples.items():
            with self.subTest(line=line):
                self.assertEqual(_extract_live_hint(line), expected)

    def test_shell_wrappers_and_direct_commands(self):
        examples = {
            "正在运行 TypeScript 类型检查": ("npx tsc --noEmit", "npm run typecheck", "cd ui && npm run typecheck && npm run build"),
            "正在构建项目产物": ("npm run build", "esbuild index.ts", "vite build", "npx webpack", "node build.mjs"),
            "正在运行自动化测试": ("python3 -m unittest discover -s server", "pytest -q", "vitest run", "jest",
                               "npm test", "cargo test", "go test ./...", "PYTHONDONTWRITEBYTECODE=1 python3 -m unittest"),
            "正在运行代码规范检查": ("npx eslint src", "ruff check .", "flake8", "mypy server", "npm run lint"),
            "正在检查 Git 改动状态": ("git status --short", "git diff --stat", "git log -1", "git -C src status"),
            "正在查阅项目代码": ("rg hello ui/src", "grep -n title file", "find . -type f", "ls -la", "sed -n 1,4p file",
                            "nl -ba file", "head -5 file", "tail -n 10 file", "cat src/index.ts"),
            "正在执行验证脚本": ("python3 check.py", "node verify.js"),
        }
        for expected, commands in examples.items():
            for command in commands:
                for line in (command, f"/bin/zsh -lc '{command}' in /workspace", f'/bin/bash -lc "{command}"'):
                    with self.subTest(line=line):
                        self.assertEqual(_extract_live_hint(line), expected)
        self.assertEqual(_extract_live_hint("/bin/zsh -lc 'pwd'"), "正在执行终端命令")
        self.assertEqual(_extract_live_hint("/bin/date"), "正在执行终端命令")

    def test_terminal_noise_does_not_replace_progress(self):
        noise = (
            "", "   ", "--------", "codex", "exec", "user", "thinking", "tokens used", "succeeded in 1.2s:",
            "exited 1 in 32ms:", "123", "1,529,601", "| 文件 | 结果 |", "|---|---|", "---", "===",
            "@@ -1,3 +1,4 @@", "+++ b/index.ts", "--- a/index.ts", "+", "-", "+added", "-removed",
            "- const value = 1", "*** Begin Patch", "*** End Patch", "index 3ec9..23acf 100644", "```tsx",
            "{", "}", "[", "]", '{"key": 1}', "<p>raw</p>", "import os", "export default fn", "const foo = 1",
            "function run()", "return value", "def foo():", "class Example:", "set -euo pipefail",
            "cat > /tmp/example <<'EOF'", "EOF", "PY", "PATCH", "NODE", "ui/src/index.ts", "/workspace/file", "--version",
            "some-file.ts", "src/a.ts src/b.ts", "model: z.string().nullish(),", "token_count: 23",
            "-    removed_code()", "test_demo (server.Tests.test_demo) ... ok", "???", "检查" * 61, *BANNER.splitlines(),
        )
        for line in noise:
            with self.subTest(line=line):
                self.assertIsNone(_extract_live_hint(line))

    def test_commands_distinguish_tools_from_arguments(self):
        for line, expected in (
            ('/bin/zsh -lc "cd ui && rg \'npm test\' src" in /repo', "正在查阅项目代码"),
            ("cat build.mjs", "正在查阅项目代码"),
            ("git diff -- build.mjs", "正在检查 Git 改动状态"),
            ("exec /bin/zsh -lc 'pwd' in /workspace/node", "正在执行终端命令"),
            ("$ npm run build", "正在构建项目产物"),
            ("npm run typecheck && npm run build && git status", "正在运行 TypeScript 类型检查"),
            ("/bin/zsh -lc 'pwd; git log -1'", "正在检查 Git 改动状态"),
            ("/bin/bash -lc '/usr/bin/env python3 -m pytest'", "正在运行自动化测试"),
            ("/bin/bash -lc 'set -euo pipefail; node build.mjs'", "正在构建项目产物"),
            ("正在检查 git diff 的结果", "正在检查 git diff 的结果"),
        ):
            with self.subTest(line=line):
                self.assertEqual(_extract_live_hint(line), expected)

    def test_concise_prose_and_markdown(self):
        for line, expected in (
            (" 正在检查界面布局。 ", "正在检查界面布局。"),
            ("### **检查侧栏**", "检查侧栏"),
            ("- 已验证 __时间轴__ 跳转", "已验证 时间轴 跳转"),
            ("正在检查 `TimelineList.tsx` 里的排序逻辑", "正在检查 TimelineList.tsx 里的排序逻辑"),
            ("Reviewing the current implementation.", "Reviewing the current implementation."),
            ("进度" * 60, "进度" * 60),
        ):
            with self.subTest(line=line):
                self.assertEqual(_extract_live_hint(line), expected)


class OpenPairTests(Sandbox):
    def test_plan_author_while_awaiting_user_approval(self):
        """The plan belongs to its author while the next action belongs to the user"""
        result = mcp_server.TOOL_HANDLERS["open_codex_pair"]({
            "cwd": str(self.cwd), "phase": "awaiting_approval", "active_actor": "user",
            "event_kind": "plan", "event_title": "方案已整理",
        })
        task = result["structuredContent"]["active_task"]
        self.assertEqual(task["active_actor"], "user")
        self.assertEqual(task["events"][-1]["kind"], "plan")
        self.assertEqual(task["events"][-1]["actor"], "antigravity")

    def test_collaboration_schema_and_updates(self):
        """The advertised stages and modes must survive both full and mode-only tool calls"""
        spec = next(tool for tool in mcp_server.TOOLS_SPEC if tool["name"] == "open_codex_pair")
        props = spec["inputSchema"]["properties"]
        self.assertEqual(props["phase"]["enum"], [
            "planning", "consulting", "awaiting_approval", "codex_coding", "clarifying",
            "reviewing", "cross_reviewing", "codex_fixing", "done", "blocked",
        ])
        self.assertEqual(props["event_kind"]["enum"], [
            "plan", "consult", "approval", "dispatch", "clarify", "review", "cross_review",
            "review_fix", "completed", "blocked",
        ])
        self.assertEqual(props["collab_mode"]["enum"], ["standard", "council", "review"])
        open_pair = mcp_server.TOOL_HANDLERS["open_codex_pair"]
        args = {"cwd": str(self.cwd), "task_id": "debate"}
        open_pair(dict(args, collab_mode="council"))
        for phase, kind, actor in (("consulting", "consult", "antigravity"), ("clarifying", "clarify", "codex"),
                                   ("cross_reviewing", "cross_review", "codex")):
            result = open_pair(dict(args, phase=phase, event_kind=kind, active_actor=actor))
            state = result["structuredContent"]
            task = state["active_task"]
            event = task["events"][-1]
            self.assertEqual((task["phase"], state["live"]["phase"]), (phase, phase))
            self.assertEqual((event["kind"], event["actor"]), (kind, actor))
            self.assertEqual((task["collab_mode"], state["history"][0]["collab_mode"]), ("council", "council"))
        state = open_pair(dict(args, collab_mode="review"))["structuredContent"]
        self.assertEqual(state["active_task"]["collab_mode"], "review")
        self.assertEqual(state["history"][0]["event_count"], 3)
        self.assertEqual(store.load_tasks(self.key)[0]["collab_mode"], "review")
        task = open_pair(dict(args, active_actor="codex", event_kind="approval"))["structuredContent"]["active_task"]
        self.assertEqual(task["events"][-1]["actor"], "user")

    def test_structured_result_previews_and_archive_boundary(self):
        """Preserve structured results and preview only files inside the archive, without storing previews"""
        result = self.log.with_suffix(".result.json")
        result.write_text("prefix" + "审" * 16000)
        prompt = self.log.with_suffix(".prompt.md")
        prompt.write_text("brief")
        last = self.log.with_suffix(".last.md")
        last.write_text("report")
        outside = self.root / "outside.json"
        outside.write_text("private")
        link = self.log.with_suffix(".link.json")
        link.symlink_to(outside)
        fields = {"structured_status": "clarify", "structured_result": {"questions": ["scope?"]},
                  "result_file": str(result)}
        task = store.upsert_task_event(cwd=self.cwd, event={
            "kind": "codex_done", "prompt_file": str(prompt), "last_message_file": str(last), **fields,
        })
        for path in (last, outside, link):
            store.upsert_task_event(cwd=self.cwd, event={"kind": "clarify", "result_file": str(path)})
        response = mcp_server.TOOL_HANDLERS["codex_pair_get_task_detail"]({
            "workspace_key": self.key, "task_id": task["task_id"],
        })
        self.assertFalse(response["isError"])
        run, short, denied, redirected = response["structuredContent"]["task"]["events"]
        self.assertEqual({key: run[key] for key in fields}, fields)
        self.assertEqual((run["prompt_preview"], run["last_message_preview"]), ("brief", "report"))
        self.assertEqual((run["result_preview"], run["result_truncated"]), ("审" * 16000, True))
        self.assertEqual((short["result_preview"], short["result_truncated"]), ("report", False))
        for event in (denied, redirected):
            self.assertNotIn("result_preview", event)
            self.assertNotIn("result_truncated", event)
        self.assertNotIn("result_preview", store.load_tasks(self.key)[0]["events"][0])


class LiveRunTests(Sandbox):
    """Keep concurrent progress independent of the single legacy dashboard snapshot"""

    def test_legacy_status_without_run_id(self):
        """A legacy status remains a single file and dead-process repair stays in memory"""
        path = self.archive / "live.json"
        payload = {"running": True, "pid": 123, "active_actor": "codex"}
        now = "2026-12-19T02:00:00Z"
        with patch.object(store, "utc_now_iso", return_value=now):
            store.write_live_status(self.key, payload)
        saved = dict(payload, workspace_key=self.key, updated_at=now)
        with patch.object(store, "is_pid_alive", return_value=False):
            self.assertEqual(store.read_live_status(self.key),
                             dict(saved, running=False, active_actor="idle", stale_process_exited=True))
        self.assertEqual(json.loads(path.read_text()), saved)
        self.assertFalse((self.archive / "live_runs").exists())

    def test_run_order_updates_and_legacy_status(self):
        """Sort by start and update time, replace heartbeats, and finish only the named run"""
        live_file = self.archive / "live.json"
        runs = self.archive / "live_runs"
        for run_id, start, second in (("a", 2, 3), ("b", 2, 1), ("C.1_-", 1, 5)):
            payload = {"run_id": run_id, "running": True, "started_epoch": start, "pid": os.getpid()}
            now = f"2026-12-19T02:00:0{second}Z"
            with patch.object(store, "utc_now_iso", return_value=now):
                store.write_live_status(self.key, payload)
            expected = dict(payload, workspace_key=self.key, updated_at=now)
            self.assertEqual(json.loads(live_file.read_text()), expected)
            self.assertEqual(json.loads((runs / f"{run_id}.json").read_text()), expected)
        self.assertEqual([r["run_id"] for r in store.read_live_runs(self.key)], ["C.1_-", "b", "a"])
        store.write_live_status(self.key, {"run_id": "a", "running": True, "started_epoch": 3})
        store.write_live_status(self.key, {"run_id": "b", "running": False})
        self.assertFalse((runs / "b.json").exists())
        live = store.read_live_status(self.key)
        self.assertFalse(live["running"])
        self.assertTrue(store.list_workspaces()[0]["running"])
        self.assertEqual([(r["run_id"], r["started_epoch"]) for r in live["active_runs"]], [("C.1_-", 1), ("a", 3)])

        store.write_live_status(self.key, {"running": False, "phase": "reviewing"})
        self.assertNotIn("active_runs", json.loads(live_file.read_text()))
        self.assertEqual(store.read_live_status(self.key)["active_runs"], live["active_runs"])
        for run_id in ("a", "C.1_-", "missing"):
            store.write_live_status(self.key, {"run_id": run_id})
        self.assertNotIn("active_runs", store.read_live_status(self.key))
        self.assertFalse(store.list_workspaces()[0]["running"])

    def test_stale_and_malformed_snapshots(self):
        """One crashed process or malformed file cannot hide other active runs"""
        runs = self.archive / "live_runs"
        store.write_live_status(self.key, {"run_id": "alive", "running": True})
        store.write_live_status(self.key, {"run_id": "dead", "running": True, "pid": 123, "active_actor": "codex"})
        (runs / "stopped.json").write_text('{"running": false}')
        (runs / "broken.json").write_text("{")
        (runs / "list.json").write_text("[]")
        (runs / "bad.json").write_text('{"run_id":"bad","running":true,"started_epoch":[]}')
        with patch.object(store, "is_pid_alive", return_value=False):
            live = store.read_live_status(self.key)
        self.assertEqual((live["running"], live["stale_process_exited"], live["active_actor"]), (False, True, "idle"))
        self.assertEqual([r["run_id"] for r in live["active_runs"]], ["alive"])
        self.assertFalse((runs / "dead.json").exists())
        self.assertFalse((runs / "stopped.json").exists())
        (self.archive / "live.json").write_text("[]")
        self.assertEqual(store.read_live_status(self.key), {"active_runs": live["active_runs"]})

    def test_invalid_ids_and_redirects(self):
        """Reject unsafe writes before replacing either live file and skip links on read and reset"""
        store.write_live_status(self.key, {"running": False})
        live_file = self.archive / "live.json"
        before = live_file.read_bytes()
        runs = self.archive / "live_runs"
        self.assertFalse(runs.exists())
        for invalid in ("", ".", "..", "../outside", "a/b", "a\\b", "a b", "a\n", None, 42):
            with self.subTest(run_id=invalid), self.assertRaises(ValueError):
                store.write_live_status(self.key, {"run_id": invalid, "running": True})
        runs.symlink_to(self.root)
        for action in (store.read_live_runs, store.clear_live_runs, store.read_live_status):
            with self.assertRaises(ValueError):
                action(self.key)
        with self.assertRaises(ValueError):
            store.write_live_status(self.key, {"run_id": "outside", "running": True})
        runs.unlink()
        runs.mkdir()
        outside = self.root / "outside.json"
        content = '{"run_id":"linked","running":true}'
        outside.write_text(content)
        (runs / "linked.json").symlink_to(outside)
        for running in (True, False):
            with self.assertRaises(ValueError):
                store.write_live_status(self.key, {"run_id": "linked", "running": running})
        self.assertEqual(store.read_live_runs(self.key), [])
        store.clear_live_runs(self.key)
        self.assertEqual(outside.read_text(), content)
        self.assertEqual(live_file.read_bytes(), before)

    def test_reset_all_runs(self):
        """Manual reset clears every indicator and preserves the configured effort"""
        for run_id in ("first", "second"):
            store.write_live_status(self.key, {"run_id": run_id, "running": True, "effort_override": "high"})
        (self.archive / "live_runs" / "abandoned.tmp").write_text("{")
        result = mcp_server.TOOL_HANDLERS["codex_pair_reset_live"]({"workspace_key": self.key})
        live = result["structuredContent"]["live"]
        self.assertEqual((live["running"], live["active_actor"], live["effort_override"]), (False, "idle", "high"))
        self.assertNotIn("active_runs", live)
        self.assertEqual(list((self.archive / "live_runs").iterdir()), [])


class DashboardLogTests(Sandbox):
    """Keep dashboard previews and the full-log action tied to the same run"""

    def test_running_and_finished_log_windows(self):
        empty = store.build_dashboard_state(self.key)
        self.assertEqual((empty["live_log_file"], empty["live_log_tail"], empty["live_log_truncated"]), ("", "", False))

        lines = [f"line {n}" for n in range(350)]
        self.log.write_text("\n".join(lines) + "\n")
        current = self.log.with_name("running.log")
        current.write_text("\n".join(lines[:250]))
        task = store.upsert_task_event(cwd=self.cwd, event={"kind": "codex_done", "log_file": str(self.log)})
        task["events"].insert(0, {"kind": "codex_done", "log_file": str(current)})
        task["events"].append({"kind": "review"})
        store.save_tasks(self.key, [task])

        store.write_live_status(self.key, {"running": True, "log_file": str(current)})
        running = store.build_dashboard_state(self.key)
        self.assertEqual(running["live_log_file"], str(current))
        self.assertEqual(running["live_log_tail"].splitlines(), lines[50:250])
        self.assertIs(running["live_log_truncated"], True)

        store.write_live_status(self.key, {"running": False, "log_file": str(current)})
        finished = store.build_dashboard_state(self.key)
        self.assertEqual(finished["live_log_file"], str(self.log))
        self.assertEqual(finished["live_log_tail"].splitlines(), lines[-300:])
        self.assertIs(finished["live_log_truncated"], True)

        self.log.write_text("\n".join(lines[:300]) + "\n")
        exact = store.build_dashboard_state(self.key)
        self.assertEqual(exact["live_log_tail"].splitlines(), lines[:300])
        self.assertIs(exact["live_log_truncated"], False)

    def test_log_character_limits_and_archive_boundaries(self):
        store.upsert_task_event(cwd=self.cwd, event={"kind": "codex_done", "log_file": str(self.log)})
        for running, limit in ((True, 32000), (False, 48000)):
            with self.subTest(running=running):
                store.write_live_status(self.key, {"running": running, "log_file": str(self.log)})
                suffix = "字" * limit
                self.log.write_text("前" * limit + suffix + "\n")
                state = store.build_dashboard_state(self.key)
                self.assertEqual(state["live_log_tail"], suffix)
                self.assertIs(state["live_log_truncated"], True)
                self.log.write_text(suffix + "\r\n")
                self.assertIs(store.build_dashboard_state(self.key)["live_log_truncated"], False)

        self.assertEqual(store.read_tail_with_meta(str(self.log), 5, 3), ("字字字", True))
        self.assertEqual(store.read_tail_text(str(self.log), 5, 3), "字字字")
        outside = self.root / "outside.log"
        outside.write_text("private")
        for path in (None, str(outside), str(self.log.with_name("missing.log"))):
            self.assertEqual(store.read_tail_with_meta(path, 5, 3), ("", False))


class CollaborationTests(Sandbox):
    """Exercise consultation, clarification and independent review across task updates"""

    def test_mode_and_reopening_phases(self):
        """Only follow-up phases implicitly reopen a completed task, preserving its mode"""
        task = store.upsert_task_event(cwd=self.cwd, phase="consulting", collab_mode="council")
        tid = task["task_id"]
        for phase in ("reviewing", "cross_reviewing", "clarifying", "codex_fixing", "done"):
            with self.subTest(phase=phase):
                store.upsert_task_event(cwd=self.cwd, phase="done", task_id=tid)
                updated = store.upsert_task_event(cwd=self.cwd, phase=phase)
                self.assertEqual((updated["task_id"], updated["phase"], updated["collab_mode"]),
                                 (tid, phase, "council"))
                self.assertEqual(updated["finished_at"] is None, phase != "done")
        for phase in ("planning", "consulting", "awaiting_approval", "codex_coding"):
            with self.subTest(phase=phase):
                store.upsert_task_event(cwd=self.cwd, task_id=tid, phase="done")
                updated = store.upsert_task_event(cwd=self.cwd, task_id=tid, phase=phase)
                self.assertIsNone(updated["finished_at"])
        store.upsert_task_event(cwd=self.cwd, phase="done", collab_mode="review")
        self.assertEqual(store.load_tasks(self.key)[0]["collab_mode"], "review")
        fresh = store.upsert_task_event(cwd=self.cwd, phase="consulting")
        self.assertNotEqual(fresh["task_id"], tid)
        self.assertEqual(fresh["collab_mode"], "standard")
        store.upsert_task_event(cwd=self.cwd, task_id=tid, phase="clarifying")
        self.assertEqual([t["task_id"] for t in store.load_tasks(self.key)], [tid, fresh["task_id"]])
        with self.assertRaises(ValueError):
            store.upsert_task_event(cwd=self.cwd, collab_mode="unknown")

    def test_legacy_mode_is_read_only(self):
        """Existing archives gain a mode on cards and detail without a data migration"""
        task = store.upsert_task_event(cwd=self.cwd)
        del task["collab_mode"]
        store.save_tasks(self.key, [task])
        original = (self.archive / "tasks.json").read_bytes()
        state = store.build_dashboard_state(self.key)
        for view in (state["active_task"], state["history"][0], store.repair_and_enrich_task(task)):
            self.assertEqual(view["collab_mode"], "standard")
        self.assertNotIn("collab_mode", task)
        self.assertEqual((self.archive / "tasks.json").read_bytes(), original)

    def test_host_turns_exclude_codex_authors(self):
        """A question from Codex is not another host turn, even when it supplies token usage"""
        events = [{"kind": kind, "actor": "antigravity"} for kind in ("consult", "clarify", "cross_review")]
        events.extend([
            {"kind": "clarify", "actor": "codex", "token_usage": {"billable_tokens": 123}},
            {"kind": "cross_review", "actor": "codex"},
            {"kind": "completed", "actor": "idle"},
            {"kind": "blocked", "actor": "user"},
        ])
        usage, = store.compute_model_usage({"events": events})
        self.assertEqual((usage["actor"], usage["runs"], usage["tokens_available"]), ("antigravity", 5, False))

    def test_resume_fix_rounds_by_phase(self):
        """Only explicit fixes and pre-phase resumes affect first-pass statistics"""
        for phase in (None, "", "codex_fixing", "codex_coding", "consulting", "cross_reviewing", "clarifying"):
            with self.subTest(phase=phase):
                event = {"kind": "codex_done", "mode": "resume", "phase": phase}
                card = store.summarize_task_card({"events": [event, dict(event, mode="exec")]})
                self.assertEqual(card["fix_rounds"], 1 if phase in (None, "", "codex_fixing") else 0)

    def test_wall_time_uses_matching_active_run(self):
        """Time advances only for running Codex phases, including when another worker just finished"""
        task = store.upsert_task_event(cwd=self.cwd, phase="consulting")
        task.update(started_at="2026-12-19T02:00:00Z", updated_at="2026-12-19T02:01:00Z")
        store.write_live_status(self.key, {"running": True, "run_id": "first", "task_id": task["task_id"]})
        with patch.object(store, "utc_now_iso", return_value="2026-12-19T02:03:00Z"):
            self.assertEqual(store._wall_duration(task), 180)
            store.write_live_status(self.key, {"running": False, "run_id": "other", "task_id": "other"})
            for phase in ("consulting", "cross_reviewing"):
                self.assertEqual(store._wall_duration(dict(task, phase=phase)), 180)
            self.assertEqual(store._wall_duration(dict(task, task_id="other")), 60)
            self.assertEqual(store._wall_duration(dict(task, phase="clarifying")), 60)
            store.write_live_status(self.key, {"running": False, "run_id": "first"})
            self.assertEqual(store._wall_duration(task), 60)


class TaskTimingTests(Sandbox):
    """Check complete task timing independently of the thirty-event live window."""

    def test_wall_duration_and_coding_total(self):
        task = store.upsert_task_event(cwd=self.cwd, phase="done")
        task.update(started_at="2026-12-19T10:00:00+08:00", finished_at="2026-12-19T02:47:12Z",
                    updated_at="2026-12-19T04:00:00Z")
        task["events"] = [{"kind": "codex_done", "duration_sec": 20.5}] + [
            {"kind": "review", "duration_sec": 90} for _ in range(30)
        ] + [{"kind": "codex_done", "duration_sec": 60}]
        store.save_tasks(self.key, [task])
        state = store.build_dashboard_state(self.key)
        self.assertEqual(len(state["active_task"]["events"]), 30)
        for item in (state["active_task"], state["history"][0], store.repair_and_enrich_task(task),
                     store.summarize_task_card(task)):
            self.assertEqual((item["wall_duration_sec"], item["total_codex_sec"]), (2832, 80.5))
        self.assertNotIn("wall_duration_sec", store.load_tasks(self.key)[0])

    def test_unfinished_and_legacy_duration(self):
        task = store.upsert_task_event(cwd=self.cwd, phase="codex_coding")
        task.update(started_at="2026-12-19T02:00:00Z", updated_at="2026-12-19T02:01:00Z")
        self.assertEqual(store.summarize_task_card(task)["wall_duration_sec"], 60)
        store.write_live_status(self.key, {"running": True, "task_id": task["task_id"]})
        with patch.object(store, "utc_now_iso", return_value="2026-12-19T02:03:00Z"):
            self.assertEqual(store.summarize_task_card(task)["wall_duration_sec"], 180)
        task["finished_at"] = "2026-12-19T01:59:59Z"
        self.assertEqual(store.summarize_task_card(task)["wall_duration_sec"], 0)
        task["started_at"] = "unknown"
        self.assertIsNone(store.summarize_task_card(task)["wall_duration_sec"])

    def test_resume_phase_and_legacy_fix_counts(self):
        first = self.bridge("run")
        live_file = self.archive / "live.json"
        expected = f"assert json.loads(Path({str(live_file)!r}).read_text())['phase'] == 'codex_coding'"
        task = self.bridge("resume", "--last", "--phase", "codex_coding", code=expected)
        self.assertEqual(task["task_id"], first["task_id"])
        dispatch, done = task["events"][-2:]
        self.assertEqual((dispatch["kind"], dispatch["title"]), ("dispatch", "第 2 轮：向 Codex 续派任务 (resume)"))
        self.assertEqual((done["mode"], done["phase"]), ("resume", "codex_coding"))
        self.assertNotIn("--phase", json.loads((self.root / "args.json").read_text()))
        store.upsert_task_event(cwd=self.cwd, task_id=task["task_id"], phase="done")
        stats = store.build_dashboard_state(self.key)["stats"]
        self.assertEqual((stats["total_fix_rounds"], stats["first_pass_count"]), (0, 1))
        for args in ((), ("--phase", "codex_fixing")):
            task = self.bridge("resume", *args)
            self.assertEqual(task["events"][-2]["kind"], "review_fix")
            self.assertEqual(task["events"][-1]["phase"], "codex_fixing")
        del task["events"][-1]["phase"]
        self.assertEqual(store.summarize_task_card(task)["fix_rounds"], 2)


class UsageTests(Sandbox):
    BEFORE = dict(input_tokens=100, cached_input_tokens=70, output_tokens=15, total_tokens=115)
    AFTER = dict(input_tokens=300, cached_input_tokens=120, output_tokens=60, total_tokens=360,
                 reasoning_output_tokens=22, cache_write_input_tokens=5)

    def test_read_only_latest_rollout_and_missing_state(self):
        self.assertIsNone(store.read_rollout_token_totals("aabb-1234"))
        self.make_rollout(self.BEFORE, self.AFTER)
        with self.rollout.open("a") as f:
            f.write('{"payload":{"type":"token_count","info":null}}\n{"type":"token_count"')
        with patch.object(sqlite3, "connect", wraps=sqlite3.connect) as connect:
            self.assertEqual(store.read_rollout_token_totals("aabb-1234"), self.AFTER)
            connect.assert_called_once_with((self.root / ".codex/state_5.sqlite").as_uri() + "?mode=ro",
                                            uri=True, timeout=1.0)
        with patch.object(sqlite3, "connect", side_effect=sqlite3.OperationalError("locked")):
            self.assertIsNone(store.read_rollout_token_totals("aabb-1234"))
        self.assertIsNone(store.read_rollout_token_totals("unknown"))
        self.rollout.unlink()
        self.assertIsNone(store.read_rollout_token_totals("aabb-1234"))

    def test_real_bridge_resume_delta_and_stdout_priority(self):
        self.make_rollout(self.BEFORE)
        first = self.bridge("run", body="")["events"][-1]
        self.assertEqual(first["token_usage"]["billable_tokens"], 45)
        self.assertEqual(first["token_usage"]["source"], "rollout")
        code = f"with Path({str(self.rollout)!r}).open('a') as f: f.write({self.token_line(self.AFTER)!r})"
        task = self.bridge("resume", "--last", code=code)
        usage = task["events"][-1]["token_usage"]
        self.assertEqual(usage, dict(source="rollout+stdout", billable_tokens=466376, input_tokens=200,
                                     cached_input_tokens=50, uncached_input_tokens=150, output_tokens=45,
                                     reasoning_output_tokens=22, total_tokens=245, cache_write_input_tokens=5,
                                     cache_hit_rate=0.25))
        self.assertEqual(task["codex_model"], "gpt-6.3-astra")
        self.assertEqual(store.run_token_usage(None, self.BEFORE, self.AFTER)["billable_tokens"], 0)
        models = store.compute_model_usage(task)
        codex = next(m for m in models if m["actor"] == "codex")
        self.assertEqual((codex["runs"], codex["cache_hit_rate"]), (2, 0.4))
        host = next(m for m in models if m["actor"] == "antigravity")
        self.assertEqual((host["runs"], host["tokens_available"], host["note"]), (2, False, store.HOST_NOTE))

    def test_repair_is_a_view_and_stats_include_full_runs(self):
        self.make_rollout(self.BEFORE)
        self.log.write_text(BANNER + BODY)
        bad = "z.string().nullish(),"
        store.upsert_task_event(cwd=self.cwd, codex_model=bad, event={
            "kind": "codex_done", "model": bad, "log_file": str(self.log), "title": "完成(耗时 1402.7s)",
        })
        saved = (self.archive / "tasks.json").read_bytes()
        task = store.load_tasks(self.key)[0]
        view = store.repair_and_enrich_task(task)
        self.assertEqual(task["events"][0]["model"], bad)
        self.assertEqual(view["events"][0]["title"], "完成（23m 23s）")
        self.assertEqual(view["events"][0]["token_usage"]["input_tokens"], 100)
        state = store.build_dashboard_state()
        for item in (state["active_task"], state["history"][0], store.summarize_task_card(task)):
            self.assertEqual((item["codex_model"], item["codex_effort"]), ("gpt-6.3-astra", "xhigh"))
            self.assertEqual(item["total_billable_tokens"], 466376)
            self.assertEqual(item["model_usage"], state["stats"]["model_usage"])
        self.assertEqual((self.archive / "tasks.json").read_bytes(), saved)
        store.upsert_task_event(cwd=self.cwd, start_new_task=True, event={
            "kind": "codex_done", "model": "other", "token_usage": {"billable_tokens": 12},
        })
        stats = store.build_dashboard_state()["stats"]
        self.assertEqual(stats["total_billable_tokens"], 466388)
        self.assertEqual(len(stats["model_usage"]), 2)

    def test_shared_session_does_not_double_count(self):
        self.make_rollout(self.AFTER)
        self.log.write_text(BANNER + BODY)
        run = {"kind": "codex_done", "log_file": str(self.log)}
        view = store.repair_and_enrich_task({"events": [run, run]})
        self.assertEqual(view["model_usage"][0]["input_tokens"], 0)
        self.assertEqual(view["total_billable_tokens"], 2 * 466376)
        self.log.write_text(BANNER + "tokens used\n195\n")
        first = dict(run, log_file=None, session_id="aabb-1234", token_usage=store.run_token_usage(None, self.BEFORE))
        view = store.repair_and_enrich_task({"events": [first, run]})
        self.assertEqual(view["events"][1]["token_usage"]["input_tokens"], 200)
        self.assertEqual(view["total_billable_tokens"], 240)

    def test_cross_task_resume_keeps_stdout_only(self):
        self.make_rollout(self.AFTER)
        for mode, count in (("exec", 45), ("resume", 195)):
            self.log = self.log.with_name(mode + ".log")
            self.log.write_text(BANNER + f"tokens used\n{count}\n")
            store.upsert_task_event(cwd=self.cwd, start_new_task=True, event={
                "kind": "codex_done", "mode": mode, "session_id": "aabb-1234",
                "log_file": str(self.log), "title": "异常退出（exit 1，耗时 1402.7s）",
            })
        state = store.build_dashboard_state()
        self.assertEqual(state["stats"]["total_billable_tokens"], 240)
        self.assertEqual(state["stats"]["model_usage"][0]["input_tokens"], 0)
        self.assertEqual(state["active_task"]["events"][0]["title"], "异常退出（exit 1，23m 23s）")

    def test_historical_checkpoints_across_large_jsonl_and_explicit_host_usage(self):
        self.make_rollout(self.BEFORE)
        with self.rollout.open("a") as f:
            f.write(json.dumps({"message": "a" * 500000}) + "\n")
            f.write(self.token_line(self.AFTER))
            f.write(" " * (store.LOG_TAIL_BYTES - 30))
        runs = [
            {"kind": "codex_done", "session_id": "aabb-1234", "model": name,
             "token_usage": {"source": "stdout", "billable_tokens": amount}}
            for name, amount in [("first", 45), ("second", 195)]
        ]
        runs.append({"kind": "review", "token_usage": {"billable_tokens": 15}})
        task = store.repair_and_enrich_task({"events": runs})
        by_model = {row["model"]: row for row in task["model_usage"]}
        self.assertEqual(by_model["first"]["input_tokens"], 100)
        self.assertEqual(by_model["second"]["input_tokens"], 200)
        self.assertEqual(by_model["second"]["cache_hit_rate"], 0.25)
        self.assertTrue(by_model["Antigravity"]["tokens_available"])
        self.assertEqual(task["total_billable_tokens"], 255)


class EffortTests(Sandbox):
    def assert_dispatch(self, task, expected, *, local_default=None, node_repl=False):
        """Validate child-only config separately from the task's persisted effort preference."""
        argv = json.loads((self.root / "args.json").read_text())
        configs = [value for flag, value in zip(argv, argv[1:]) if flag == "--config"]
        level = expected or local_default
        options = [arg for arg in configs if arg.startswith("model_reasoning_effort=")]
        self.assertEqual(options, [f'model_reasoning_effort="{level}"'] if level else [])
        self.assertEqual([arg for arg in configs if arg.startswith("mcp_servers.")],
                         ["mcp_servers.node_repl.enabled=false"] if node_repl else [])
        for item in (task, task["events"][-1], store.read_live_status(self.key), store.summarize_task_card(task)):
            self.assertEqual(item["effort_override"], expected)
            self.assertEqual(item["effort_source"], "override" if expected else "default")

    def test_override_inherit_change_clear_and_default(self):
        config = self.root / ".codex" / "config.toml"
        config.parent.mkdir()
        original = 'model_reasoning_effort = "low"\n'
        config.write_text(original)
        self.assert_dispatch(self.bridge("run", banner=""), None)
        self.assert_dispatch(self.bridge("resume", "-e", "persistent"), "persistent")
        self.assert_dispatch(self.bridge("resume", "--last"), "persistent")
        self.assert_dispatch(self.bridge("resume", "--effort", "none"), "none")
        self.assert_dispatch(self.bridge("resume", "--effort", "default"), None, local_default="low")
        task = self.bridge("resume", banner="")
        self.assert_dispatch(task, None, local_default="low")
        self.assertEqual(task["codex_effort"], "low")
        self.assertEqual(config.read_text(), original)

    def test_resume_resets_cli_effort_and_scopes_node_repl_to_child(self):
        """Clearing max must reset the actual CLI command and later resumes without leaking MCP data."""
        config = self.root / ".codex" / "config.toml"
        config.parent.mkdir()
        original = ('model_reasoning_effort = "high"\n[mcp_servers.node_repl]\nenabled = true\n'
                    '[mcp_servers.node_repl.env]\nPRIVATE_FIXTURE = "redacted"\n[mcp_servers.other]\nenabled = true\n')
        config.write_text(original)
        with patch.object(codex_bridge, "CODEX_CONFIG_PATH", config):
            self.assertEqual(codex_bridge.read_codex_config_summary(), {
                "exists": True, "has_node_repl_mcp": True, "model_reasoning_effort": "high",
            })
        self.assert_dispatch(self.bridge("run", "--effort", "max"), "max", node_repl=True)
        self.assert_dispatch(self.bridge("resume", "--last"), "max", node_repl=True)
        for args in (("--effort", "default"), ()):
            task = self.bridge("resume", "--last", *args, banner="")
            self.assert_dispatch(task, None, local_default="high", node_repl=True)
            self.assertEqual(task["codex_effort"], "high")
        self.assertEqual(config.read_text(), original)

    def test_explicit_session_uses_own_task(self):
        first = self.bridge("run", "--effort", "future-level")
        self.assert_dispatch(first, "future-level")
        store.upsert_task_event(cwd=self.cwd, start_new_task=True, codex_session_id="other", effort_override="ultra")
        resumed = self.bridge("resume", "--session", "aabb-1234")
        self.assertEqual(resumed["task_id"], first["task_id"])
        self.assert_dispatch(resumed, "future-level")
        self.assertEqual(store.load_tasks(self.key)[1]["effort_override"], "ultra")

    def test_first_manual_resume_uses_planned_override(self):
        planned = store.upsert_task_event(cwd=self.cwd, phase="planning", effort_override="ultra")
        resumed = self.bridge("resume", "--session", "aabb-1234")
        self.assertEqual(resumed["task_id"], planned["task_id"])
        self.assert_dispatch(resumed, "ultra")


class GitTests(Sandbox):
    """Use local commits only, with no global Git identity or configuration."""

    def git(self, *args):
        return subprocess.check_output(["git", "-C", self.cwd, *args]).decode().strip()

    def setUp(self):
        super().setUp()
        self.enterContext(patch.dict(os.environ, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull))
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        self.file = self.cwd / "a.txt"
        self.file.write_text("alpha\nbeta\ngamma\n")
        (self.cwd / "other.txt").write_text("other\n")
        self.git("add", ".")
        self.git("commit", "-qm", "initial")
        self.head = self.git("rev-parse", "HEAD")
        self.diff = self.archive / "runs" / "sample.diff"

    def test_bridge_snapshot_merge_and_caps(self):
        self.file.write_text("changed\n")
        (self.cwd / "新增 文件").write_text("one\ntwo")
        (self.cwd / "image").write_bytes(b"\0binary")
        task = self.bridge("run")
        run = task["events"][-1]
        self.assertEqual((run["git_head_before"], run["git_head_after"]), (self.head, self.head))
        stats = {v["path"]: v for v in task["file_changes"]}
        self.assertEqual((stats["a.txt"]["added"], stats["a.txt"]["deleted"]), (1, 3))
        self.assertEqual(stats["新增 文件"]["added"], 2)
        self.assertTrue(stats["image"]["is_binary"])
        archive = Path(run["diff_file"]).read_text()
        self.assertIn("+changed\n", archive)
        self.assertIn("+one\n+two\n\\ No newline", archive)
        self.assertNotIn("\0", archive)
        self.file.write_text("x" * (git_diff.PATCH_LIMIT + 1))
        (self.cwd / "新增 文件").unlink()
        for n in range(12):
            (self.cwd / f"large{n}").write_bytes(b"y" * git_diff.NEW_FILE_LIMIT)
        second = self.bridge("resume")
        diff = Path(second["events"][-1]["diff_file"])
        self.assertIn("# diff omitted (>250 KiB)", diff.read_text())
        self.assertLessEqual(diff.stat().st_size, git_diff.ARCHIVE_LIMIT)
        self.assertIn("新增 文件", [c["path"] for c in second["file_changes"]])
        self.assertEqual([c["path"] for c in second["file_changes"]].count("a.txt"), 1)

    def test_snapshot_subdirectory_rename_and_staging(self):
        sub = self.cwd / "sub"
        sub.mkdir()
        (sub / "old").write_text("text\n")
        self.git("add", "sub")
        self.git("commit", "-qm", "create")
        self.git("mv", "sub/old", "sub/新 文件")
        self.file.write_text("outside\n")
        view = git_diff.snapshot(sub, self.diff)
        self.assertEqual(view["changed_files"], ["新 文件"])
        self.assertEqual(view["file_changes"][0]["status"], "R")
        self.assertIn("rename to 新 文件", self.diff.read_text())
        self.assertNotIn("outside", self.diff.read_text())

    def test_running_task_files_and_live_diff_override_archive(self):
        """Only the live view overlays current edits. Explicit rounds still replay the original patch."""
        self.file.write_text("archived\n")
        saved = git_diff.snapshot(self.cwd, self.diff)
        task = store.upsert_task_event(
            cwd=self.cwd, changed_files=saved["changed_files"], file_changes=saved["file_changes"],
            event=dict(saved, kind="codex_done", run_id="one"),
        )
        tid = task["task_id"]
        store.write_live_status(self.key, {"running": True, "task_id": tid})
        self.file.write_text("live\nsecond\n")
        (self.cwd / "other.txt").write_text("modified\n")
        (self.cwd / "新增 文件").write_text("first\nlast")
        state = store.build_dashboard_state(self.key)
        active = state["active_task"]
        self.assertEqual(active["changed_files"], ["a.txt", "other.txt", "新增 文件"])
        self.assertEqual(active["file_changes"], [
            {"path": "a.txt", "status": "M", "added": 2, "deleted": 3, "is_binary": False},
            {"path": "other.txt", "status": "M", "added": 1, "deleted": 1, "is_binary": False},
            {"path": "新增 文件", "status": "??", "added": 2, "deleted": 0, "is_binary": False},
        ])
        self.assertEqual(state["history"][0]["file_changes"], saved["file_changes"])
        self.assertEqual(store.load_tasks(self.key), [task])
        self.assertEqual(list(self.diff.parent.glob("*.diff")), [self.diff])
        self.file.write_text("even newer\n")
        for task_id in (tid, None):
            diff = store.extract_file_diff(self.key, "a.txt", task_id)
            self.assertEqual(diff["source"], "working_tree")
            self.assertIn("+even newer", diff["raw_diff"])
        self.assertEqual(store.extract_file_diff(self.key, "新增 文件", tid)["source"], "untracked")
        self.assertIn("+archived", store.extract_file_diff(self.key, "a.txt", tid, "one")["raw_diff"])
        store.write_live_status(self.key, {"running": True, "task_id": "another"})
        with patch.object(git_diff, "live_changes") as scan:
            self.assertEqual(store.build_dashboard_state()["active_task"]["changed_files"], ["a.txt"])
            scan.assert_not_called()
        self.assertEqual(store.extract_file_diff(self.key, "a.txt", tid)["source"], "archive")
        store.write_live_status(self.key, {"running": False, "task_id": tid})
        self.assertEqual(store.extract_file_diff(self.key, "a.txt", tid)["source"], "archive")

    def test_live_scan_cache_bounds_and_paths(self):
        """Repeated polls share counts but never mutable results, private content or symlink targets."""
        (self.cwd / "new").write_text("one\n")
        (self.cwd / "link").symlink_to(self.file)
        (self.cwd / ".env").write_text("private\n")
        (self.cwd / "binary").write_bytes(b"data\0")
        (self.cwd / "large").write_bytes(b"x\n" * (git_diff.COUNT_LIMIT // 2 + 1))
        with patch.object(git_diff, "time") as clock, patch.object(git_diff, "_status", wraps=git_diff._status) as scan:
            clock.monotonic.return_value = 8.1
            rows = {c["path"]: c for c in git_diff.live_changes(self.cwd)}
            self.assertEqual(rows["new"]["added"], 1)
            self.assertTrue(rows["binary"]["is_binary"])
            self.assertEqual(rows["large"]["added"], 0)
            self.assertEqual(rows["link"]["added"], 0)
            self.assertNotIn(".env", rows)
            rows["new"]["added"] = 99
            (self.cwd / "new").write_text("one\ntwo")
            clock.monotonic.return_value = 9.9
            self.assertEqual({c["path"]: c["added"] for c in git_diff.live_changes(self.cwd)}["new"], 1)
            self.assertEqual(scan.call_count, 1)
            clock.monotonic.return_value = 10
            self.assertEqual({c["path"]: c["added"] for c in git_diff.live_changes(self.cwd)}["new"], 2)
            self.assertEqual(scan.call_count, 2)
        self.assertEqual(git_diff.live_changes(self.root), [])
        self.assertFalse(self.diff.exists())

    def test_live_unborn_and_missing_workspace(self):
        """The index supplies initial staged changes. A failed live lookup leaves the view usable."""
        self.git("checkout", "--orphan", "fresh", "-q")
        self.assertEqual({c["path"]: c["added"] for c in git_diff.live_changes(self.cwd)},
                         {"a.txt": 3, "other.txt": 1})
        store.upsert_task_event(cwd=self.cwd, phase="codex_coding")
        store.write_live_status(self.key, {"running": True})
        self.assertEqual(store.build_dashboard_state()["active_task"]["changed_files"], ["a.txt", "other.txt"])
        self.assertIn("+alpha", store.extract_file_diff(self.key, "a.txt")["raw_diff"])
        with patch.object(git_diff, "live_changes", side_effect=OSError):
            self.assertEqual(store.build_dashboard_state()["active_task"]["changed_files"], [])

    def test_archive_wins_and_run_scope(self):
        self.file.write_text("archived\n")
        (self.cwd / "a.txt.extra").write_text("neighbor\n")
        (self.cwd / "other.txt").write_text("another file\n")
        first = git_diff.snapshot(self.cwd, self.diff)
        task = store.upsert_task_event(cwd=self.cwd, event=dict(first, kind="codex_done", run_id="one"))
        self.file.write_text("second\n")
        second = git_diff.snapshot(self.cwd, self.diff.with_name("second.diff"))
        store.upsert_task_event(cwd=self.cwd, event=dict(second, kind="codex_done", run_id="two"))
        self.file.write_text("live\n")
        data = store.extract_file_diff(self.key, "a.txt", run_id="one")
        self.assertEqual((data["source"], data["added"], data["deleted"]), ("archive", 1, 3))
        self.assertIn("+archived", data["raw_diff"])
        self.assertNotIn("another file", data["raw_diff"])
        self.assertNotIn("neighbor", data["raw_diff"])
        self.assertIn("+second", store.extract_file_diff(self.key, "a.txt", task["task_id"])["raw_diff"])
        self.assertEqual(store.extract_file_diff(self.key, "a.txt.extra")["source"], "archive")
        self.diff.with_name("second.diff").unlink()
        self.assertIn("+live", store.extract_file_diff(self.key, "a.txt", task["task_id"])["raw_diff"])

    def test_relative_archive_and_redirect_outside_runs(self):
        self.file.write_text("snapshot\n")
        git_diff.snapshot(self.cwd, self.diff)
        store.upsert_task_event(cwd=self.cwd, event={"kind": "codex_done", "diff_file": "runs/sample.diff"})
        self.file.write_text("live\n")
        self.assertEqual(store.extract_file_diff(self.key, "a.txt")["source"], "archive")
        outside = self.root / "outside.diff"
        self.diff.rename(outside)
        self.diff.symlink_to(outside)
        self.assertEqual(store.extract_file_diff(self.key, "a.txt")["source"], "working_tree")

    def test_deleted_directory_is_not_a_file(self):
        directory = self.cwd / "removed"
        directory.mkdir()
        child = directory / "child"
        child.write_text("child text\n")
        self.git("add", "removed")
        self.git("commit", "-qm", "directory")
        child.unlink()
        directory.rmdir()
        with self.assertRaises(FileNotFoundError):
            store.extract_file_diff(self.key, "removed")
        self.assertEqual(store.extract_file_diff(self.key, "removed/child")["status"], "D")

    def test_worktree_and_legacy_status(self):
        self.enterContext(patch.object(git_diff.time, "monotonic", return_value=30))
        self.file.write_text("alpha\n++changed\ngamma\n")
        data = store.extract_file_diff(self.key, "a.txt")
        self.assertEqual((data["source"], data["status"], data["added"], data["deleted"]),
                         ("working_tree", "M", 1, 1))
        hunk = data["hunks"][0]
        self.assertEqual(hunk["old_start"], 1)
        self.assertEqual(hunk["lines"][1], {"type": "del", "old_line": 2, "new_line": None, "text": "beta"})
        self.assertEqual(hunk["lines"][2], {"type": "add", "old_line": None, "new_line": 2, "text": "++changed"})
        self.assertEqual(hunk["lines"][3]["new_line"], 3)
        store.upsert_task_event(cwd=self.cwd, changed_files=["a.txt", "other.txt"],
                                event={"kind": "codex_done", "git_status": [" M a.txt", "A  other.txt"]})
        state = store.build_dashboard_state()
        changes = state["active_task"]["file_changes"]
        self.assertEqual(changes[0], dict(path="a.txt", status="M", added=1, deleted=1, is_binary=False))
        self.assertEqual(changes[1]["added"], 1)
        with patch.object(git_diff, "git", side_effect=AssertionError("per-poll git lookup")):
            self.assertEqual(store.build_dashboard_state()["history"][0]["file_changes"], changes)

    def test_untracked_binary_and_truncation(self):
        path = self.cwd / "新 文.txt"
        path.write_text("first\nsecond")
        data = store.extract_file_diff(self.key, path.name)
        self.assertEqual((data["source"], data["status"], data["added"]), ("untracked", "A", 2))
        self.assertEqual(data["hunks"][0]["lines"][-1]["type"], "meta")
        path.write_bytes(b"\x00\xffbinary")
        self.assertTrue(store.extract_file_diff(self.key, path.name)["is_binary"])
        self.file.write_bytes(b"\x00binary")
        binary = store.extract_file_diff(self.key, "a.txt")
        self.assertTrue(binary["is_binary"])
        self.assertEqual(binary["hunks"], [])
        for raw in (b"x\n" * 5000, b"y" * 500000):
            path.write_bytes(raw)
            data = store.extract_file_diff(self.key, path.name)
            self.assertTrue(data["truncated"])
            self.assertLessEqual(len(data["raw_diff"].splitlines()), 2500)
            self.assertLessEqual(len(data["raw_diff"].encode()), 280 * 1024)
        self.file.write_text("line\n" * 5000)
        live = store.extract_file_diff(self.key, self.file.name)
        self.assertTrue(live["truncated"])
        self.assertEqual(live["added"], 5000)
        self.git("commit", "-qam", "large tracked change")
        committed = store.extract_file_diff(self.key, self.file.name)
        self.assertTrue(committed["truncated"])
        self.assertEqual(committed["added"], 5000)

    def test_commit_and_specific_range(self):
        self.file.write_text("first commit\n")
        self.git("commit", "-qam", "first")
        after = self.git("rev-parse", "HEAD")
        self.file.write_text("latest commit\n")
        self.git("commit", "-qam", "latest")
        last = store.extract_file_diff(self.key, "a.txt")
        self.assertEqual(last["source"], "commit")
        self.assertIn("+latest commit", last["raw_diff"])
        store.upsert_task_event(cwd=self.cwd, event={
            "kind": "codex_done", "git_head_before": self.head, "git_head_after": after, "run_id": "first",
        })
        data = store.extract_file_diff(self.key, "a.txt", run_id="first")
        self.assertIn("+first commit", data["raw_diff"])
        self.assertTrue(after.startswith(data["commit_ref"]))

    def test_paths_and_private_files(self):
        (self.cwd / "escape").symlink_to(self.root)
        (self.cwd / ".gitignore").write_text("ignored\n")
        (self.cwd / "ignored").write_text("not public")
        for path in ("", ".", "../file", "../../etc/passwd", "sub/../a.txt", str(self.file), "/etc/passwd",
                     "escape/nope", "C:\\file", ".git/config", ".env", "auth.json", "a\0b"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                store.extract_file_diff(self.key, path)
        for path in ("ignored", "*.txt", ":(glob)*"):
            with self.subTest(path=path), self.assertRaises(FileNotFoundError):
                store.extract_file_diff(self.key, path)
        with self.assertRaises(ValueError):
            store.extract_file_diff("../../other", "a.txt")
        (self.archive / "meta.json").unlink()
        with self.assertRaises(ValueError):
            store.extract_file_diff(self.key, "a.txt")

    def test_snapshot_excludes_private_and_escaped_paths(self):
        private = self.cwd / ".env"
        private.write_text("private fixture\n")
        self.git("add", ".env")
        self.file.write_text("included\n")
        (self.cwd / "escape").symlink_to(self.root / "outside")
        with patch.dict(os.environ, GIT_DIR=str(self.root / "unknown"), GIT_WORK_TREE=str(self.root)):
            git_diff.snapshot(self.cwd, self.diff)
            live = store.extract_file_diff(self.key, self.file.name)
        self.assertIn("+included", live["raw_diff"])
        self.assertIn("+included", self.diff.read_text())
        self.assertNotIn("private fixture", self.diff.read_text())
        self.assertNotIn("escape", self.diff.read_text())

    def test_stdio_rpc_and_existing_endpoints(self):
        """Exercise the actual newline-delimited MCP transport, including rejected requests."""
        self.file.write_text("working tree\n")
        (self.cwd / "external").symlink_to(self.root)
        self.log.write_text(BANNER + BODY)
        store.upsert_task_event(cwd=self.cwd, task_id="test", event={
            "kind": "codex_done", "log_file": str(self.log), "model": "incorrect",
        })
        calls = [{"method": "initialize"}, {"method": "tools/list"}]
        def call(name, **arguments):
            calls.append({"method": "tools/call", "params": {"name": name, "arguments": arguments}})
        call("open_codex_pair", cwd=str(self.cwd), antigravity_model="Host", effort_override="max")
        call("open_codex_pair", cwd=str(self.cwd), event_kind="completed", active_actor="idle")
        call("codex_pair_get_state", workspace_key=self.key)
        call("codex_pair_get_task_detail", workspace_key=self.key, task_id="test")
        call("codex_pair_get_artifact", path=str(self.log))
        call("codex_pair_reset_live", workspace_key=self.key)
        call("codex_pair_get_file_diff", workspace_key=self.key, file_path="a.txt", task_id="test")
        for key, path in [(self.key, "../../etc/passwd"), (self.key, "external/out"), ("../bad", "a.txt"),
                          (self.key, str(self.file))]:
            call("codex_pair_get_file_diff", workspace_key=key, file_path=path)
        call("codex_pair_get_file_diff", workspace_key=self.key, file_path="a.txt", cwd=str(self.root))
        call("codex_pair_get_artifact", path=str(self.file))
        payload = "".join(json.dumps(dict(c, id=i, jsonrpc="2.0")) + "\n" for i, c in enumerate(calls))
        proc = subprocess.run([sys.executable, SERVER / "mcp_server.py"], input=payload, capture_output=True,
                              text=True, check=True, timeout=20)
        responses = [json.loads(line) for line in proc.stdout.splitlines()]
        self.assertEqual([r["id"] for r in responses], list(range(len(calls))))
        results = [r["result"] for r in responses]
        tools = {t["name"]: t for t in results[1]["tools"]}
        self.assertEqual(tools["codex_pair_get_file_diff"]["_meta"], {"ui": {"visibility": ["app"]}})
        self.assertTrue({"antigravity_model", "effort_override"} <= tools["open_codex_pair"]["inputSchema"]["properties"].keys())
        self.assertTrue(all(not r["isError"] for r in results[2:9]))
        self.assertTrue(all(r["isError"] for r in results[9:]))
        state = results[4]["structuredContent"]
        self.assertEqual(state["live"]["effort_override"], "max")
        self.assertEqual(state["active_task"]["antigravity_model"], "Host")
        detail = results[5]["structuredContent"]["task"]
        for key in ("wall_duration_sec", "total_codex_sec"):
            self.assertEqual(detail[key], state["active_task"][key])
        self.assertEqual(detail["events"][0]["model"], "gpt-6.3-astra")
        self.assertEqual(detail["total_billable_tokens"], 466376)
        host = next(m for m in detail["model_usage"] if m["actor"] == "antigravity")
        self.assertEqual((host["model"], host["runs"], host["tokens_available"]), ("Host", 1, False))
        self.assertEqual(results[6]["structuredContent"]["content"], BANNER + BODY)
        self.assertFalse(results[7]["structuredContent"]["live"]["running"])
        self.assertEqual(results[8]["structuredContent"]["source"], "working_tree")
