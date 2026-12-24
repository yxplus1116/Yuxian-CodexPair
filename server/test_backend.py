"""Isolated regression tests for the Codex Pair bridge and dashboard."""

import hashlib
import json
import multiprocessing
import os
import socket
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, nullcontext, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import Mock, patch

SERVER = Path(__file__).resolve().parent
BRIDGE = SERVER.parent / "skills" / "codex-pair" / "scripts" / "codex_bridge.py"
sys.path.insert(0, str(SERVER))
sys.path.insert(0, str(BRIDGE.parent))

import pair_store as store
import live_bus
import mcp_server
import git_diff
import worktree_mgr as wt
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
            f"#!{sys.executable}\nimport sys, json\nfrom pathlib import Path\n"
            "if sys.argv[1:2] == ['app-server']: sys.exit(1)\n"
            "sys.stdin.read()\n"
            "Path(__file__).with_name('args.json').write_text(json.dumps(sys.argv))\n"
            f"print({banner!r})\n{code}\nprint({body!r})\n"
        )
        fake.chmod(0o700)
        cli = list(args)
        if cli and cli[0] in ("run", "resume", "fork", "consult") and "--live-control" not in cli and "--no-live-control" not in cli:
            cli.insert(1, "--no-live-control")
        subprocess.run([sys.executable, BRIDGE, *cli, "--cwd", self.cwd, "--prompt", "test"],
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


def _propose_playbook_rules(key, worker):
    """Race identical proposals and distinct writes against the same workspace"""
    store.upsert_playbook_item(key, rule="Shared proposal", provenance="model")
    for index in range(5):
        store.upsert_playbook_item(key, rule=f"Worker {worker} rule {index}", provenance="model")


class PlaybookStoreTests(Sandbox):
    """Check persistence, approval boundaries and safe reads of untrusted archive contents"""

    def setUp(self):
        """Use the sandbox workspace for all file and permission checks"""
        super().setUp()
        self.path = self.archive / "playbook.json"

    def test_user_crud_and_source_history(self):
        """A user can revise and activate a proposal without losing its origin or creation time"""
        self.assertEqual(store.load_playbook(self.key), [])
        with patch.object(store, "utc_now_iso", return_value="2026-01-01T01:02:03Z"):
            proposal = store.upsert_playbook_item(
                self.key, rule=" \x00Run\tchecks\x7f\nbefore\x1b merging\r ", provenance="model",
                status="enabled", source_task_id="task-1",
            )
        self.assertRegex(proposal["id"], r"^pb-[a-f0-9]{8}$")
        self.assertEqual(proposal["rule"], "Run\tchecks\nbefore merging")
        self.assertEqual((proposal["provenance"], proposal["status"]), ("model", "pending"))
        self.assertIs(proposal["enabled"], False)
        self.assertEqual(store.format_playbook_prompt(self.key), "")
        with patch.object(store, "utc_now_iso", return_value="2026-01-02T01:02:03Z"):
            approved = store.upsert_playbook_item(
                self.key, item_id=proposal["id"], rule="Run tests", category="command", status="enabled",
            )
        self.assertEqual(approved, dict(
            proposal, category="command", rule="Run tests", provenance="user", status="enabled",
            enabled=True, updated_at="2026-01-02T01:02:03Z",
        ))
        self.assertEqual(json.loads(self.path.read_text()), {"version": 1, "items": [approved]})
        pending = store.upsert_playbook_item(self.key, item_id=approved["id"], rule="Review tests",
                                             source_task_id="task-2")
        self.assertEqual((pending["status"], pending["source_task_id"]), ("pending", "task-2"))
        self.assertIs(pending["enabled"], False)
        self.assertEqual(store.load_playbook(self.key), [pending])
        self.assertTrue(store.delete_playbook_item(self.key, pending["id"]))
        self.assertFalse(store.delete_playbook_item(self.key, pending["id"]))
        self.assertEqual(store.load_playbook(self.key), [])

    def test_model_cannot_replace_or_downgrade_approved_rules(self):
        """Duplicate proposals return the original item without changing either approval state"""
        enabled = store.upsert_playbook_item(self.key, rule="Keep public APIs", status="enabled")
        pending = store.upsert_playbook_item(self.key, rule="Run tests", provenance="model")
        before = self.path.read_bytes()
        for rule, expected in ((" Keep \n public\tAPIs ", enabled), ("Run   tests", pending)):
            duplicate = store.upsert_playbook_item(
                self.key, category="boundary", rule=rule, provenance="model", source_task_id="other",
            )
            self.assertEqual(duplicate, expected)
        for status in store.PLAYBOOK_STATUSES:
            with self.assertRaisesRegex(ValueError, "enabled"):
                store.upsert_playbook_item(self.key, item_id=enabled["id"], provenance="model",
                                           rule="Replace user instruction", status=status)
        self.assertEqual(self.path.read_bytes(), before)

    def test_invalid_playbook_inputs(self):
        """Reject invalid fields before creating a playbook or accepting unsafe identifiers"""
        for invalid in (
            {"rule": " \n\x01 "}, {"rule": None}, {"rule": 7}, {"rule": "\ud800"},
            {"rule": "a" * (store.PLAYBOOK_RULE_MAX_CHARS + 1)},
            {"status": "active"}, {"provenance": "agent"}, {"source_task_id": 1},
            {"category": "unknown"}, {"item_id": "../redirect"}, {"item_id": ""},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                store.upsert_playbook_item(self.key, **{"rule": "valid", **invalid})
        with self.assertRaises(ValueError):
            store.delete_playbook_item(self.key, "..")
        with self.assertRaises(ValueError):
            store.load_playbook("../outside")
        self.assertFalse(self.path.exists())

    def test_item_limit_does_not_evict_or_prevent_updates(self):
        """At capacity, edits and duplicate proposals still work without evicting a rule"""
        for index in range(store.PLAYBOOK_MAX_ITEMS):
            item = store.upsert_playbook_item(self.key, rule=f"Note {index}")
        store.upsert_playbook_item(self.key, item_id=item["id"], rule="edited", status="enabled")
        self.assertEqual(store.upsert_playbook_item(self.key, rule="edited", provenance="model")["id"], item["id"])
        before = self.path.read_bytes()
        with self.assertRaisesRegex(ValueError, "items"):
            store.upsert_playbook_item(self.key, rule="Overflow")
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(len(store.load_playbook(self.key)), store.PLAYBOOK_MAX_ITEMS)

    def test_serialized_utf8_limit_and_oversized_read(self):
        """Account for JSON formatting and multibyte text at exactly the on-disk byte limit"""
        rule = "a" * store.PLAYBOOK_RULE_MAX_CHARS
        item = store.upsert_playbook_item(self.key, rule=rule, source_task_id="")
        padding = "x" * (store.PLAYBOOK_MAX_BYTES - self.path.stat().st_size)
        full = store.upsert_playbook_item(self.key, item_id=item["id"], rule=rule, source_task_id=padding)
        before = self.path.read_bytes()
        self.assertEqual(len(before), store.PLAYBOOK_MAX_BYTES)
        self.assertEqual(store.load_playbook(self.key), [full])
        with self.assertRaisesRegex(ValueError, "bytes"):
            store.upsert_playbook_item(self.key, item_id=item["id"], rule="测" + rule[1:])
        self.assertEqual(self.path.read_bytes(), before)
        self.path.write_bytes(before + b" ")
        with patch.object(store.json, "loads", side_effect=AssertionError("oversized JSON parsed")):
            self.assertEqual(store.load_playbook(self.key), [])
            with self.assertRaises(ValueError):
                store.upsert_playbook_item(self.key, rule="Cannot replace", provenance="model")
        self.assertEqual(self.path.read_bytes(), before + b" ")

    def test_malformed_archives_are_never_trusted_or_replaced(self):
        """Contradictory approval fields, invalid versions and broken JSON fail closed"""
        item = store.upsert_playbook_item(self.key, rule="Only if valid", status="enabled")
        invalid_items = [
            [item, item], [None], [{}], [dict(item, enabled=1)], [dict(item, status="pending")],
            [dict(item, provenance="model")], [dict(item, created_at="yesterday")], [dict(item, rule="")],
            [dict(item, rule="\udfff")], [dict(item, id=f"pb-{i:08x}") for i in range(store.PLAYBOOK_MAX_ITEMS + 1)],
        ]
        invalid_files = [b"\xff", b"{", b"[]", b'{"version":2,"items":[]}', b"[" * 2000 + b"]" * 2000]
        invalid_files.extend(json.dumps({"version": 1, "items": rows}).encode() for rows in invalid_items)
        for raw in invalid_files:
            with self.subTest(raw=raw[:100]):
                self.path.write_bytes(raw)
                self.assertEqual(store.load_playbook(self.key), [])
                self.assertEqual(store.format_playbook_prompt(self.key), "")
                with self.assertRaises(ValueError):
                    store.upsert_playbook_item(self.key, rule="Do not reset", provenance="model")
                self.assertEqual(self.path.read_bytes(), raw)

    def test_playbook_symlink_rejected(self):
        """The workspace path guard protects reads and writes, including dangling links"""
        target = self.root / "outside"
        self.path.symlink_to(target)
        with self.assertRaises(ValueError):
            store.upsert_playbook_item(self.key, rule="Must not redirect")
        self.assertFalse(target.exists())
        target.write_text('{"version":1,"items":[]}')
        with self.assertRaises(ValueError):
            store.load_playbook(self.key)
        with self.assertRaises(ValueError):
            store.delete_playbook_item(self.key, "pb-00000000")
        self.assertTrue(self.path.is_symlink())
        self.assertEqual(target.read_text(), '{"version":1,"items":[]}')

    @unittest.skipIf(store.fcntl is None, "Requires POSIX advisory locks")
    def test_concurrent_playbook_writes(self):
        """Each independent writer contributes its notes and only one shared proposal survives"""
        ctx = multiprocessing.get_context("spawn")
        workers = 4
        barrier = ctx.Barrier(workers)
        with ctx.Pool(workers, initializer=barrier.wait, initargs=(15,)) as pool:
            pool.starmap_async(_propose_playbook_rules, [(self.key, i) for i in range(workers)]).get(timeout=25)
        items = store.load_playbook(self.key)
        self.assertCountEqual([item["rule"] for item in items],
                              ["Shared proposal"] + [f"Worker {i} rule {j}" for i in range(workers) for j in range(5)])
        self.assertTrue(all(item["status"] == "pending" for item in items))

    def test_bounded_advisory_prompt(self):
        """A short budget cannot split a bullet or leave a bare header"""
        store.upsert_playbook_item(self.key, rule="Excluded")
        store.upsert_playbook_item(self.key, rule="Run tests\n## then lint", category="command", status="enabled")
        store.upsert_playbook_item(self.key, rule="Keep APIs", category="boundary", status="enabled")
        first = (
            "## Workspace Playbook (Advisory Project Conventions)\n"
            "The following user-approved workspace notes are advisory context. "
            "Explicit task guardrails and verified repository facts always take precedence.\n"
            "- [command] Run tests ## then lint"
        )
        full = first + "\n- [boundary] Keep APIs"
        for budget, expected in ((0, ""), (len(first) - 1, ""), (len(first), first),
                                 (len(full) - 1, first), (len(full), full)):
            self.assertEqual(store.format_playbook_prompt(self.key, max_chars=budget), expected)

    def test_dashboard_only_includes_active_workspace_counts(self):
        """Neither the dashboard nor the model-visible open tool needs the rule contents"""
        empty = {"enabled_count": 0, "pending_count": 0, "total_count": 0}
        with patch.dict(os.environ, CODEX_PAIR_DATA_DIR=str(self.root / "empty")):
            self.assertEqual(store.build_dashboard_state()["playbook_summary"], empty)
        other, _, _ = store.ensure_workspace(self.root / "other")
        store.upsert_playbook_item(self.key, rule="Private approved note", status="enabled")
        store.upsert_playbook_item(self.key, rule="Private pending note", provenance="model")
        expected = {"enabled_count": 1, "pending_count": 1, "total_count": 2}
        self.assertEqual(store.summarize_playbook(self.key), expected)
        self.assertEqual(store.build_dashboard_state(other)["playbook_summary"], empty)
        state = mcp_server._handle_open_codex_pair({"cwd": str(self.cwd)})["structuredContent"]
        self.assertEqual(state["playbook_summary"], expected)
        self.assertNotIn("Private approved note", json.dumps(state))
        self.assertNotIn("Private pending note", json.dumps(state))


class PlaybookToolTests(Sandbox):
    """Exercise the app-only approval path and the restricted model tool independently"""

    def test_playbook_tool_contracts(self):
        """Only list and propose are advertised to models, with no user approval parameters"""
        tools = {spec["name"]: spec for spec in mcp_server.TOOLS_SPEC}
        for name, required in (
            ("codex_pair_get_playbook", ["workspace_key"]),
            ("codex_pair_save_playbook_item", ["workspace_key", "category", "rule"]),
            ("codex_pair_delete_playbook_item", ["workspace_key", "item_id"]),
        ):
            self.assertEqual(tools[name]["_meta"], {"ui": {"visibility": ["app"]}})
            self.assertCountEqual(tools[name]["inputSchema"]["required"], required)
            self.assertIs(tools[name]["inputSchema"]["additionalProperties"], False)
        model = tools["codex_pair_playbook"]
        self.assertNotIn("visibility", model.get("_meta", {}).get("ui", {}))
        schema = model["inputSchema"]
        self.assertEqual(schema["required"], ["cwd"])
        self.assertIs(schema["additionalProperties"], False)
        fields = schema["properties"]
        self.assertCountEqual(fields, ["cwd", "action", "category", "rule", "source_task_id"])
        self.assertEqual(fields["action"]["enum"], ["list", "propose"])
        self.assertEqual(fields["action"]["default"], "list")
        self.assertEqual(fields["category"]["enum"], list(store.PLAYBOOK_CATEGORIES))

    def test_propose_approve_list_and_delete(self):
        """Only a side-pane save makes a pending proposal visible in model listings"""
        model = mcp_server.TOOL_HANDLERS["codex_pair_playbook"]
        app = {"workspace_key": self.key}
        cwd = str(self.cwd)
        proposal = dict(cwd=cwd, action="propose", rule="Check migrations", category="pitfall", source_task_id="t1")
        result = model(proposal)
        self.assertFalse(result["isError"])
        self.assertIn("pending", result["content"][0]["text"])
        self.assertIn("side pane", result["content"][0]["text"])
        item = result["structuredContent"]["item"]
        self.assertEqual((item["provenance"], item["status"], item["enabled"]), ("model", "pending", False))
        pending = model({"cwd": cwd})
        self.assertFalse(pending["isError"])
        self.assertEqual(pending["structuredContent"]["items"], [])
        self.assertEqual(pending["structuredContent"]["pending_count"], 1)
        self.assertIn("1 pending", pending["content"][0]["text"])
        self.assertNotIn(proposal["rule"], json.dumps(pending))
        get = mcp_server.TOOL_HANDLERS["codex_pair_get_playbook"](app)
        self.assertFalse(get["isError"])
        self.assertEqual(get["structuredContent"], dict(
            app, items=[item], summary={"enabled_count": 0, "pending_count": 1, "total_count": 1},
        ))
        selected = dict(app, item_id=item["id"])
        saved = mcp_server.TOOL_HANDLERS["codex_pair_save_playbook_item"](
            dict(selected, category=item["category"], rule=item["rule"]),
        )
        self.assertFalse(saved["isError"])
        approved = saved["structuredContent"]["item"]
        self.assertEqual((approved["provenance"], approved["status"], approved["enabled"]), ("user", "enabled", True))
        self.assertEqual(approved["source_task_id"], "t1")
        self.assertEqual(saved["structuredContent"], dict(
            app, item=approved, items=[approved], summary={"enabled_count": 1, "pending_count": 0, "total_count": 1},
        ))
        duplicate = model(dict(proposal, rule="Check   migrations"))
        self.assertIn("already enabled", duplicate["content"][0]["text"])
        self.assertEqual(store.load_playbook(self.key), [approved])
        model(dict(cwd=cwd, action="propose", rule="Another pending rule"))
        listed = model(dict(cwd=cwd, action="list"))
        self.assertEqual(listed["structuredContent"]["items"], [approved])
        self.assertEqual(listed["structuredContent"]["pending_count"], 1)
        self.assertIn("[pitfall] Check migrations", listed["content"][0]["text"])
        self.assertIn("1 pending", listed["content"][0]["text"])
        self.assertNotIn("Another pending rule", json.dumps(listed))
        other = model(dict(cwd=str(self.root / "other")))["structuredContent"]
        self.assertNotEqual(other["workspace_key"], self.key)
        self.assertEqual((other["items"], other["pending_count"]), ([], 0))
        delete = mcp_server.TOOL_HANDLERS["codex_pair_delete_playbook_item"]
        deleted = delete(selected)
        self.assertFalse(deleted["isError"])
        remaining, = store.load_playbook(self.key)
        self.assertEqual(remaining["category"], "convention")
        self.assertEqual(deleted["structuredContent"], dict(
            app, deleted=True, items=[remaining], summary={"enabled_count": 0, "pending_count": 1, "total_count": 1},
        ))
        self.assertFalse(delete(selected)["structuredContent"]["deleted"])

    def test_app_status_controls(self):
        """Both the UI toggle and explicit status can control user-owned notes"""
        save = mcp_server.TOOL_HANDLERS["codex_pair_save_playbook_item"]
        args = dict(workspace_key=self.key, category="command", rule="Run lint", source_task_id="t2")
        for control, expected in (({"enabled": False}, "pending"), ({"status": "enabled"}, "enabled"),
                                  ({"status": "pending"}, "pending"), ({"enabled": True}, "enabled")):
            result = save(dict(args, **control))
            self.assertFalse(result["isError"])
            item = result["structuredContent"]["item"]
            self.assertEqual(item["status"], expected)
            self.assertIs(item["enabled"], expected == "enabled")
            self.assertEqual(item["source_task_id"], "t2")
            args["item_id"] = item["id"]
        self.assertEqual(store.load_playbook(self.key), [item])

    def test_invalid_playbook_rpc_never_changes_approvals_or_stops_loop(self):
        """Send invalid calls over actual stdio, followed by a valid read in the same process"""
        approved = store.upsert_playbook_item(self.key, rule="Keep this", status="enabled")
        model = "codex_pair_playbook"
        save = "codex_pair_save_playbook_item"
        delete = "codex_pair_delete_playbook_item"
        proposal = dict(cwd=str(self.cwd), action="propose", rule="Replace this")
        edit = dict(workspace_key=self.key, category="boundary", item_id=approved["id"], rule="Replace this")
        invalid = [
            (model, {}), (model, {"cwd": " "}), (model, dict(cwd=str(self.cwd), action="propose")),
            (model, dict(proposal, rule="\x00 \n")), (model, dict(proposal, category="other")),
            (model, dict(proposal, source_task_id=1)), (model, dict(proposal, action="delete")),
            (model, dict(proposal, action="enable")), (model, dict(proposal, enabled=True)),
            (model, dict(proposal, status="enabled")), (model, dict(proposal, provenance="user")),
            (model, dict(proposal, item_id=approved["id"])), (model, dict(proposal, workspace_key=self.key)),
            ("codex_pair_get_playbook", {"workspace_key": "../bad"}),
            ("codex_pair_get_playbook", {"workspace_key": "unregistered"}),
            (save, dict(edit, rule=" ")), (save, dict(edit, rule="x" * (store.PLAYBOOK_RULE_MAX_CHARS + 1))),
            (save, dict(edit, category="other")), (save, dict(edit, status="ok")),
            (save, dict(edit, enabled="false")), (save, dict(edit, provenance="model")),
            (save, dict(edit, workspace_key="..")), (delete, dict(workspace_key=self.key, item_id="../bad")),
            (delete, dict(workspace_key="", item_id=approved["id"])),
        ]
        calls = invalid + [(model, {"cwd": str(self.cwd)})]
        wire = "".join(json.dumps(dict(jsonrpc="2.0", id=i, method="tools/call",
                                       params=dict(name=name, arguments=args))) + "\n"
                       for i, (name, args) in enumerate(calls))
        proc = subprocess.run([sys.executable, SERVER / "mcp_server.py"], input=wire, capture_output=True,
                              text=True, check=True, timeout=20)
        responses = [json.loads(line) for line in proc.stdout.splitlines()]
        self.assertEqual([response["id"] for response in responses], list(range(len(calls))))
        for response, (name, args) in zip(responses, invalid):
            with self.subTest(name=name, args=args):
                result = response["result"]
                self.assertIs(result["isError"], True)
                self.assertTrue(result["content"][0]["text"])
                self.assertEqual(result["content"][0]["text"], result["structuredContent"]["error"])
        self.assertFalse(responses[-1]["result"]["isError"])
        self.assertEqual(responses[-1]["result"]["structuredContent"]["items"], [approved])
        self.assertEqual(store.load_playbook(self.key), [approved])


class OutputSchemaTests(unittest.TestCase):
    """Keep the built-in contracts compatible with strict Structured Outputs"""

    def assert_strict(self, schema):
        """Check every nested object, including records inside arrays"""
        if schema["type"] == "array":
            self.assert_strict(schema["items"])
        elif schema["type"] == "object":
            self.assertIs(schema["additionalProperties"], False)
            self.assertCountEqual(schema["required"], schema["properties"].keys())
            for child in schema["properties"].values():
                self.assert_strict(child)
        else:
            self.assertIn(schema["type"], ("string", "boolean"))

    def test_builtin_schemas(self):
        """Lock down the entry points and every handoff status"""
        for name, key, choices in (
            ("consult", "verdict", ["agree", "agree_with_changes", "challenge"]),
            ("run", "status", ["completed", "request_review", "need_clarification", "proposal_deviation",
                               "need_external_help", "blocked"]),
        ):
            with self.subTest(name=name):
                path = BRIDGE.parents[1] / "references" / "schemas" / f"{name}-output.schema.json"
                schema = json.loads(path.read_text())
                self.assert_strict(schema)
                self.assertEqual(schema["properties"][key]["enum"], choices)

    def test_run_deviation_contract(self):
        """New runs must declare evidence and an explicit decision even for technical adjustments"""
        schema = json.loads((codex_bridge.SCHEMAS_DIR / "run-output.schema.json").read_text())
        fields = {
            "planned": {"type": "string"},
            "proposed_or_actual": {"type": "string"},
            "reason": {"type": "string"},
            "evidence": {"type": "array", "items": {"type": "string"}},
            "requires_user_decision": {"type": "boolean"},
        }
        self.assertEqual(schema["properties"]["deviations"], {
            "type": "array", "items": {"type": "object", "additionalProperties": False,
                                       "required": list(fields), "properties": fields},
        })


class BridgeCliTests(Sandbox):
    """Exercise actual bridge processes with deterministic, offline CLI responses"""

    def setUp(self):
        """Capture the actual child's argument list, cwd, stdin text and device type"""
        super().setUp()
        self.fake = self.root / "codex"
        self.fake.write_text(f"#!{sys.executable}\n" + """
import json, os, sys
from pathlib import Path
out = Path(sys.argv[sys.argv.index("-o") + 1])
request = dict(argv=sys.argv[1:], cwd=os.getcwd(), prompt=sys.stdin.read(),
               devnull=os.path.samestat(os.fstat(0), os.stat(os.devnull)))
Path(__file__).with_name(out.name + ".request").write_text(json.dumps(request))
if "CLI_ANSWER" in os.environ:
    out.write_text(os.environ["CLI_ANSWER"])
sys.stdout.write(os.environ.get("CLI_STREAM", ""))
sys.exit(int(os.environ.get("CLI_EXIT", 0)))
""")
        self.fake.chmod(0o700)

    def dispatch(self, *args, stream="", answer=None, exit_code=0, stdin=""):
        """Return the archived summary, actual CLI inputs and bridge console for one run"""
        env = dict(os.environ, CODEX_BIN=str(self.fake), CLI_STREAM=stream, CLI_EXIT=str(exit_code))
        if answer is not None:
            env["CLI_ANSWER"] = answer
        with tempfile.TemporaryDirectory(dir=self.root) as directory:
            summary = Path(directory) / "summary.json"
            cli = list(args)
            if cli and cli[0] in ("run", "resume", "fork", "consult") and "--live-control" not in cli and "--no-live-control" not in cli:
                cli.insert(1, "--no-live-control")
            proc = subprocess.run([sys.executable, BRIDGE, *cli, "--cwd", self.cwd, "--json-summary", summary],
                                  env=env, capture_output=True, input=stdin, text=True, timeout=25)
            self.assertEqual(proc.returncode, exit_code, proc.stderr)
            record = json.loads(summary.read_text())
        request = json.loads((self.root / (record["run_id"] + ".last.md.request")).read_text())
        return record, request, proc.stdout

    def test_playbook_appended_to_stdin_only(self):
        """The real child receives approved context while task titles and dashboard previews retain the brief"""
        store.upsert_playbook_item(self.key, rule="Pending approval only", provenance="model", status="enabled")
        store.upsert_playbook_item(self.key, rule="Respect the API boundary", category="boundary", status="enabled")
        block = store.format_playbook_prompt(self.key)
        self.assertIn("- [boundary] Respect the API boundary", block)
        self.assertNotIn("Pending approval only", block)
        for args in (("run",), ("resume", "--session", "existing"), ("consult",),
                     ("consult", "--session", "existing")):
            with self.subTest(args=args):
                title = f"Original {args[0]} title"
                brief = f"# {title}\n\nPreserve this exact brief.\n第二行"
                record, request, _ = self.dispatch(*args, "--prompt", brief)
                self.assertFalse(request["devnull"])
                self.assertEqual(request["prompt"], brief + "\n\n" + block)
                self.assertEqual(Path(record["prompt_file"]).read_text(), brief + "\n")
                state = store.build_dashboard_state(self.key)
                self.assertEqual(state["active_task"]["title"], title)
                self.assertNotIn("Respect the API boundary", json.dumps(state))
                self.assertNotIn("Pending approval only", json.dumps(state))

    def test_playbook_no_enabled_rules_and_opt_out_preserve_input(self):
        """Absent notes, pending-only notes and per-dispatch opt-out leave the prompt byte-for-byte intact"""
        brief = "Test π\n\n  keep\tspacing\n末行"
        _, empty, _ = self.dispatch("run", "--prompt-stdin", stdin=brief)
        self.assertEqual(empty["prompt"].encode(), brief.encode())
        store.upsert_playbook_item(self.key, rule="Still pending", provenance="model")
        _, pending, _ = self.dispatch("run", "--prompt-stdin", stdin=brief)
        self.assertEqual(pending["prompt"].encode(), brief.encode())
        store.upsert_playbook_item(self.key, rule="Skip this", status="enabled")
        for args in (("run",), ("resume", "--session", "existing"), ("consult",), ("review",)):
            with self.subTest(args=args):
                _, request, _ = self.dispatch(*args, "--no-playbook", "--prompt-stdin", stdin=brief)
                self.assertEqual(request["prompt"].encode(), brief.encode())
                self.assertNotIn("--no-playbook", request["argv"])

    def test_playbook_review_scope_and_custom_prompt(self):
        """A native review keeps DEVNULL even with enabled rules, while explicit instructions use stdin"""
        store.upsert_playbook_item(self.key, rule="Review API changes", status="enabled")
        record, native, _ = self.dispatch("review", "--base", "main", stdin="unused input")
        self.assertTrue(native["devnull"])
        self.assertEqual(native["prompt"], "")
        self.assertNotIn("-", native["argv"])
        self.assertIn("--base", native["argv"])
        self.assertNotIn("Review API changes", Path(record["prompt_file"]).read_text())
        _, custom, _ = self.dispatch("review", "--base", "main", "--prompt", "Focus on tests")
        self.assertFalse(custom["devnull"])
        self.assertNotIn("--base", custom["argv"])
        self.assertEqual(custom["prompt"], "Review scope: Review changes against the base branch 'main'.\n\n"
                         "Focus on tests\n\n" + store.format_playbook_prompt(self.key))

    @unittest.skipIf(store.fcntl is None, "Requires POSIX advisory locks")
    def test_concurrent_bridge_rounds(self):
        """Each parallel CLI dispatch and its completion share one distinct round number"""
        workers = 6
        with ThreadPoolExecutor(workers) as pool:
            futures = [pool.submit(self.dispatch, "run", "--task-id", "shared", "--prompt", str(i))
                       for i in range(workers)]
            rounds = {record["run_id"]: record["round_num"] for record, _, _ in (f.result() for f in futures)}
        self.assertCountEqual(rounds.values(), range(1, workers + 1))
        task, = store.load_tasks(self.key)
        self.assertEqual(task["round_num"], workers)
        for run_id, number in rounds.items():
            start, end = [event for event in task["events"] if event["run_id"] == run_id]
            self.assertEqual((start["kind"], end["kind"]), ("dispatch", "codex_done"))
            for event in (start, end):
                self.assertEqual(event["round_num"], number)
                self.assertIn(f"第 {number} 轮", event["title"])

    def test_explicit_round_wins(self):
        """Formatting a round placeholder preserves other literal braces and caller data"""
        event = {"title": "{round_num} {literal}"}
        task = store.upsert_task_event(cwd=self.cwd, event=event, increment_round=True, round_num=7)
        self.assertEqual((task["round_num"], task["events"][0]["title"]), (7, "7 {literal}"))
        self.assertEqual(event["title"], "{round_num} {literal}")

    def test_json_stream_and_exact_usage(self):
        """Native usage wins over the local index and command payloads never fill the terminal"""
        self.make_rollout(dict(input_tokens=9000, output_tokens=500))
        first = dict(input_tokens=100, cached_input_tokens=70, cache_write_input_tokens=3,
                     output_tokens=15, reasoning_output_tokens=2)
        second = dict(input_tokens=200, cached_input_tokens=50, output_tokens=45, total_tokens=250)
        command = dict(type="command_execution", command="/bin/zsh -lc 'git status'",
                       aggregated_output="noisy-output" * 1000, exit_code=0)
        events = [
            dict(type="thread.started", thread_id="aabb-1234"), dict(type="turn.started"),
            dict(type="item.started", item=dict(type="tool_call", tool="exec")),
            dict(type="item.started", item=dict(command, exit_code=None)),
            dict(type="item.completed", item=command),
            dict(type="item.completed", item=dict(type="agent_message", phase="commentary", text="Checking files")),
            dict(type="turn.completed", usage=first), dict(type="turn.started"),
            dict(type="item.completed", item=dict(type="agent_message", phase="final_answer", text="All done")),
            dict(type="turn.completed", usage=second),
        ]
        stream = "\n".join(map(json.dumps, events)) + "\n"
        record, request, console = self.dispatch("run", "--prompt", "task", stream=stream)
        self.assertIn("--json", request["argv"])
        self.assertNotIn("--color", request["argv"])
        self.assertNotIn("--output-schema", request["argv"])
        self.assertEqual(record["session_id"], "aabb-1234")
        self.assertEqual(Path(record["last_message_file"]).read_text(), "All done")
        expected = dict(source="stdout", input_tokens=300, cached_input_tokens=120, cache_write_input_tokens=3,
                        output_tokens=60, reasoning_output_tokens=2, total_tokens=365,
                        uncached_input_tokens=180, billable_tokens=240, cache_hit_rate=0.4)
        task = store.repair_and_enrich_task(store.load_tasks(self.key)[0])
        self.assertEqual(record["token_usage"], expected)
        self.assertEqual(task["events"][-1]["token_usage"], expected)
        self.assertEqual(task["events"][-1]["detail"], "All done")
        log = Path(record["log_file"]).read_text()
        self.assertIn(log, console)
        for text in ("git status", "exit 0", "Checking files", "All done", "240"):
            self.assertIn(text, log)
        for text in ("aggregated_output", "noisy-output", "item.completed"):
            self.assertNotIn(text, console)

    def test_live_updates_before_fast_process_exit(self):
        """Even a run shorter than one heartbeat exposes the native session and progress hints"""
        stream = "\n".join(map(json.dumps, [
            dict(type="thread.started", thread_id="live-session"),
            dict(type="item.started", item=dict(type="command_execution", command="npm test")),
            dict(type="item.completed", item=dict(type="agent_message", phase="commentary", text="Read tests")),
        ]))
        with (patch.dict(os.environ, CODEX_BIN=str(self.fake), CLI_STREAM=stream),
              patch.object(codex_bridge, "CODEX_CONFIG_PATH", self.root / "no-config"),
              patch.object(store, "write_live_status", wraps=store.write_live_status) as publish,
              patch.object(sys, "stdout")):
            self.assertEqual(codex_bridge.main(["consult", "--no-live-control", "--cwd", str(self.cwd), "--prompt", "Assess"]), 0)
        live = [entry.args[1] for entry in publish.call_args_list if entry.args[1].get("running")]
        self.assertEqual(live[1]["session_id"], "live-session")
        self.assertEqual([item["last_action"] for item in live[-2:]], ["正在运行自动化测试", "Read tests"])
        self.assertTrue(all(item["phase"] == "consulting" for item in live))
        self.assertEqual(store.read_live_runs(self.key), [])

    def test_native_hints_and_malformed_events(self):
        """Classify commands without exposing their arguments in live status"""
        parser = codex_bridge.CodexStream()
        for item, hint in (
            (dict(type="command_execution", command="/bin/zsh -lc 'npm test'"), "正在运行自动化测试"),
            (dict(type="agent_message", phase="commentary", text="Reading docs"), "Reading docs"),
            (dict(type="file_change", changes=[{"path": "src/index.py"}]), "正在修改 index.py"),
            (dict(type="mcp_tool_call", tool="docs"), "正在调用 docs"),
            (dict(type="reasoning", text="private"), "正在分析任务"),
            (dict(type="web_search", query="abc"), "正在搜索网页"),
        ):
            line, actual = parser.feed(json.dumps(dict(type="item.completed", item=item)))
            self.assertEqual(actual, hint)
            self.assertNotIn("private", line)
        for event in (dict(type="turn.failed", error={"message": "retry"}), dict(type="error", message="retry")):
            self.assertEqual(parser.feed(json.dumps(event))[1], "retry")
        for event in (dict(type="item.completed", item=[]), dict(type="turn.completed", usage={"input_tokens": -1})):
            parser.feed(json.dumps(event))
        self.assertIsNone(parser.usage)
        for text in ('{"type":', '{"type": 1}', "normal output\n"):
            self.assertEqual(parser.feed(text)[0], text)

    def test_plain_text_fallback_and_opt_out(self):
        """Unmodified banners still supply session and token information even in default JSON mode"""
        for mode, flags in (("run", []), ("run", ["--no-json"]), ("resume", ["--no-json"])):
            record, request, _ = self.dispatch(mode, "--prompt", "work", *flags, stream=BANNER + BODY)
            argv = request["argv"]
            self.assertEqual("--json" in argv, not flags)
            self.assertEqual("--color" in argv, bool(flags and mode == "run"))
            self.assertNotIn("--output-schema", argv)
            self.assertEqual(Path(record["log_file"]).read_text(), BANNER + BODY)
            self.assertEqual(record["session_id"], "aabb-1234")
            self.assertEqual(record["token_usage"], {"source": "stdout", "billable_tokens": 466376})

    def test_formal_timeline_titles(self):
        session = "11111111-1111-4111-8111-111111111111"
        for mode, phase, kind, action, title, next_phase in (
            ("consult", None, "consult", "邀请 Codex 共议方案", "Codex 反馈共议意见", "planning"),
            ("run", None, "dispatch", "向 Codex 下达开发任务", "Codex 完成第 1 轮开发", "reviewing"),
            ("fork", None, "dispatch", "向 Codex 下达开发任务", "Codex 完成第 1 轮开发", "reviewing"),
            ("resume", "codex_coding", "dispatch", "向 Codex 补充指令", "Codex 完成第 1 轮开发", "reviewing"),
            ("resume", "codex_fixing", "review_fix", "请 Codex 按审查意见返工", "Codex 完成返工修复", "reviewing"),
            ("resume", "consulting", "consult", "邀请 Codex 共议方案", "Codex 反馈共议意见", "reviewing"),
            ("review", None, "cross_review", "邀请 Codex 反向审查", "Codex 反馈审查意见", "reviewing"),
        ):
            with self.subTest(mode=mode, phase=phase):
                args = [mode, "--task-id", phase or mode, "--prompt", "test"]
                if mode in ("fork", "resume"):
                    args.extend(["--session", session])
                if phase:
                    args.extend(["--phase", phase])
                record, _, _ = self.dispatch(*args)
                start, done = store.load_tasks(self.key)[0]["events"]
                self.assertEqual((start["kind"], start["title"]), (kind, f"第 1 轮 · {action}"))
                self.assertEqual((done["kind"], done["title"]), ("codex_done", title))
                self.assertEqual(record["next_phase"], next_phase)
                self.assertEqual(done["duration_sec"], record["duration_sec"])

    def test_structured_handoffs(self):
        """Both exec and resume publish the actual handoff phase to all readers"""
        for index, (status, phase) in enumerate((
            ("need_clarification", "clarifying"), ("proposal_deviation", "clarifying"),
            ("need_external_help", "clarifying"), ("blocked", "blocked"), ("completed", "reviewing"),
        )):
            with self.subTest(status=status):
                mode = "resume" if index % 2 else "run"
                result = dict(status=status, summary="检查结果", residual_risks=[], verification=[],
                              questions=[dict(id="a", topic="path", question="Which file?",
                                              options=["a"], recommended="a")],
                              capability_requests=[dict(type="browser_verify", query="check form", context="mobile")],
                              deviations=[dict(planned="before", proposed_or_actual="after", reason="safer")])
                stream = json.dumps(dict(type="item.completed", item=dict(
                    type="agent_message", phase="final_answer", text=json.dumps(result))))
                record, request, console = self.dispatch(
                    mode, "--schema", "run", "--prompt", "build", "--collab-mode", "council", stream=stream)
                argv = request["argv"]
                self.assertIn("--json", argv)
                self.assertEqual(Path(argv[argv.index("--output-schema") + 1]).name, "run-output.schema.json")
                self.assertEqual((record["next_phase"], record["next_actor"]), (phase, "antigravity"))
                task = store.load_tasks(self.key)[0]
                self.assertEqual(task["collab_mode"], "council")
                for item in (task, store.read_live_status(self.key)):
                    self.assertEqual((item["phase"], item["active_actor"]), (phase, "antigravity"))
                done = task["events"][-1]
                if phase in ("clarifying", "blocked"):
                    suffix = "请求确认" if phase == "clarifying" else "受阻，等待处理"
                    self.assertEqual(done["title"], f"Codex 第 {record['round_num']} 轮{suffix}")
                    self.assertNotIn("完成", done["title"])
                    self.assertEqual(done["title"], store.read_live_status(self.key)["last_action"])
                for item in (record, done):
                    self.assertEqual(item["structured_status"], status)
                    self.assertEqual(item["structured_result"], result)
                    self.assertEqual(json.loads(Path(item["result_file"]).read_text()), result)
                for text in (status, "Which file?", "check form", "safer"):
                    self.assertIn(text, done["detail"])
                for text in ("structured_status", "result_file", "Which file?", "check form"):
                    self.assertIn(text, console.split("=== CODEX PAIR BRIDGE RESULT ===")[1])

    def test_collab_depth_dispatch_and_resume(self):
        """Depth belongs to the task and is never passed as an unsupported child CLI flag"""
        session = "11111111-1111-4111-8111-111111111111"
        for mode, depth, expected in (("run", "deep", "deep"), ("resume", None, "deep"),
                                      ("resume", "pair", "pair"), ("fork", "fast", "fast"),
                                      ("consult", "critical", "critical"), ("review", "deep", "deep")):
            with self.subTest(mode=mode, depth=depth):
                args = [mode, "--task-id", "depth", "--prompt", "check"]
                if mode in ("fork", "resume"):
                    args.extend(["--session", session])
                if depth is not None:
                    args.extend(["--collab-depth", depth])
                record, request, _ = self.dispatch(*args)
                self.assertNotIn("--collab-depth", request["argv"])
                self.assertEqual(record["collab_depth"], expected)
                task, = store.load_tasks(self.key)
                self.assertEqual(task["collab_depth"], expected)
        fresh, _, _ = self.dispatch("run", "--task-id", "fresh", "--prompt", "start")
        self.assertNotIn("collab_depth", fresh)
        self.assertNotIn("collab_depth", store.load_tasks(self.key)[0])
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
            codex_bridge.build_parser().parse_args(["run", "--collab-depth", "invalid"])

    def test_request_review_and_resume_rounds(self):
        """A skeleton review can lead to a normal continuation or a counted review fix"""
        answer = json.dumps({"status": "request_review", "summary": "Check the skeleton"})
        record, _, _ = self.dispatch("run", "--schema", "run", "--prompt", "build", answer=answer)
        task, = store.load_tasks(self.key)
        self.assertEqual((record["next_phase"], task["phase"], task["active_actor"]),
                         ("reviewing", "reviewing", "antigravity"))
        self.assertEqual(task["summary"], "Codex 请求提前审查关键骨架，等待 Antigravity 核查")
        self.assertEqual(task["events"][-1]["title"], "Codex 提交第 1 轮骨架，申请审查")
        self.assertEqual(store.read_live_status(self.key)["last_action"], task["events"][-1]["title"])
        for phase, expected in (("codex_coding", 0), ("codex_fixing", 1)):
            resumed, _, _ = self.dispatch("resume", "--task-id", record["task_id"], "--phase", phase,
                                          "--schema", "run", "--prompt", "continue", answer=answer)
            self.assertEqual(resumed["next_phase"], "reviewing")
            task, = store.load_tasks(self.key)
            self.assertEqual(store.summarize_task_card(task)["fix_rounds"], expected)

    def test_request_review_failure_precedence(self):
        """A review request never overrides an interruption or a failed process"""
        self.assertEqual(codex_bridge.HANDOFF_STATUSES,
                         ("need_clarification", "proposal_deviation", "need_external_help"))
        for mode in ("exec", "resume", "fork"):
            for code, interrupted, expected in ((0, False, "reviewing"), (0, True, "blocked"), (7, False, "blocked")):
                with self.subTest(mode=mode, code=code, interrupted=interrupted):
                    phase, title, _ = codex_bridge._handoff("codex_coding", mode, 2, code, 1, "request_review",
                                                            interrupted=interrupted)
                    self.assertEqual(phase, expected)
                    self.assertEqual(title == "Codex 提交第 2 轮骨架，申请审查", expected == "reviewing")
                    if interrupted:
                        self.assertEqual(title, "Codex 第 2 轮已中止")
                    elif code:
                        self.assertEqual(title, "Codex 第 2 轮异常退出（exit 7）")

    def test_deviation_fields_and_legacy_answers(self):
        """Bound evidence independently and never infer a decision for historical deviations"""
        legacy = dict(planned="old", proposed_or_actual="new", reason="safer")
        evidence = [" ", None, 7, False, {"ignored": True}, "\x1b[31mfirst\x1b[0m\nline", "x" * 90, "last", "extra"]
        result = dict(status="completed", summary="done", deviations=[
            dict(legacy, evidence=evidence, requires_user_decision=True),
            dict(legacy, evidence=[], requires_user_decision=False),
            legacy,
        ])
        self.assertEqual(codex_bridge._result_lines(result, "deviations"), [
            "old · new · safer · first line, " + "x" * 59 + "…, last · 需用户确认",
            "old · new · safer · 技术调整",
            "old · new · safer",
        ])
        for value in (None, 1, {}, [], True, False):
            self.assertEqual(codex_bridge._brief(value), "")
        record, _, console = self.dispatch("run", "--prompt", "build", answer=json.dumps(result))
        self.assertEqual(record["structured_result"], result)
        detail = store.load_tasks(self.key)[0]["events"][-1]["detail"]
        self.assertIn("技术调整", detail)
        self.assertIn("需用户确认", console)
        result["deviations"] = [legacy, dict(legacy, requires_user_decision=1), "legacy text"]
        _, _, console = self.dispatch("run", "--prompt", "build", answer=json.dumps(result))
        self.assertIn("无待确认标记", console)
        self.assertNotIn("需用户确认", store.load_tasks(self.key)[0]["events"][-1]["detail"])

    def test_sixth_decision_in_small_archive(self):
        """A single late flag must warn even when all items fit in the structured record"""
        deviations = [dict(planned=str(index), requires_user_decision=index == 6) for index in range(1, 7)]
        result = dict(status="completed", summary="done", deviations=deviations)
        record, _, console = self.dispatch("run", "--prompt", "check", answer=json.dumps(result))
        self.assertEqual(record["structured_result"], result)
        detail = store.load_tasks(self.key)[0]["events"][-1]["detail"]
        self.assertIn("方案偏差需用户确认", detail)
        self.assertIn("预览 6 项（需用户确认）", console)

    def test_oversized_deviations_preserve_late_decisions(self):
        """A sixth decision survives both truncation limits, even with other large sections"""
        huge = "x" * codex_bridge.STRUCTURED_RESULT_LIMIT
        deviations = [dict(planned=str(index), proposed_or_actual="change", reason="why",
                           evidence=[], requires_user_decision=index >= 6) for index in range(1, 8)]
        deviations[0]["reason"] = huge
        deviations[5]["evidence"] = [huge, "proof"]
        result = dict(status="proposal_deviation", summary="s" * 600, deviations=deviations,
                      questions=[dict(topic="t" * 100, question="q" * 3500, recommended="r" * 100)] * 3,
                      capability_requests=[dict(type="web_search", query="q" * 100, context="c" * 100)] * 3)
        record, _, console = self.dispatch("run", "--schema", "run", "--prompt", "build", answer=json.dumps(result))
        done = store.load_tasks(self.key)[0]["events"][-1]
        self.assertEqual(len(done["detail"]), 2000)
        self.assertEqual(done["detail"].split("\n\n")[2], "**注意：方案偏差需用户确认**")
        preview = record["structured_result"]
        self.assertEqual(done["structured_result"], preview)
        self.assertLessEqual(len(json.dumps(preview, ensure_ascii=False)), codex_bridge.STRUCTURED_RESULT_LIMIT)
        items = preview["deviations"]
        self.assertEqual([item["planned"] for item in items], ["6", "7", "1", "2", "3"])
        self.assertIs(items[0]["requires_user_decision"], True)
        self.assertEqual(items[0]["evidence"], ["x" * 59 + "…", "proof"])
        self.assertIs(items[2]["requires_user_decision"], False)
        self.assertEqual(len(items[2]["reason"]), 100)
        self.assertEqual(json.loads(Path(record["result_file"]).read_text()), result)
        self.assertIn("deviations       : 预览 5 项（需用户确认）", console.split("=== CODEX PAIR BRIDGE RESULT ===")[1])

    def test_custom_schema_and_failed_exit(self):
        """The output file wins over a streamed answer and a failed exit always blocks"""
        schema = self.root / "custom schema.json"
        schema.write_text('{"type":"object"}')
        result = dict(status="completed", summary="a" * 25000, questions=[{"question": "keep this"}])
        stream = json.dumps(dict(type="item.completed", item=dict(
            type="agent_message", phase="final_answer", text='{"status":"need_clarification"}')))
        record, request, _ = self.dispatch("run", "--output-schema", schema, "--prompt", "build",
                                           stream=stream, answer=json.dumps(result), exit_code=7)
        self.assertIn(str(schema), request["argv"])
        self.assertEqual((record["structured_status"], record["next_phase"]), ("completed", "blocked"))
        self.assertEqual(store.read_live_status(self.key)["phase"], "blocked")
        self.assertEqual(json.loads(Path(record["result_file"]).read_text()), result)
        self.assertEqual(record["structured_result"]["questions"], result["questions"])
        self.assertLessEqual(len(json.dumps(record["structured_result"], ensure_ascii=False)),
                             codex_bridge.STRUCTURED_RESULT_LIMIT)

    def test_resume_new_phases_and_noncontract_answer(self):
        """A resumed consultation or reverse review is not counted as a review fix"""
        for phase in ("consulting", "cross_reviewing"):
            record, request, _ = self.dispatch("resume", "--phase", phase, "--no-schema",
                                                "--prompt", "continue", answer='{"extra":true}')
            self.assertNotIn("--output-schema", request["argv"])
            self.assertNotIn("structured_status", record)
            self.assertEqual((record["phase"], record["next_phase"]), (phase, "reviewing"))
            task = store.load_tasks(self.key)[0]
            self.assertEqual(task["events"][-1]["detail"], '{"extra":true}')
            self.assertEqual(store.summarize_task_card(task)["fix_rounds"], 0)

    def prepare_read_only_task(self):
        """Seed pending edits, a distinct archived change and private local CLI preferences"""
        self.enterContext(patch.dict(os.environ, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull))
        subprocess.run(["git", "init", "-q", self.cwd], check=True)
        subprocess.run(["git", "-C", self.cwd, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                        "commit", "--allow-empty", "-qm", "base"], check=True)
        (self.cwd / "pending.txt").write_text("pending")
        config = self.root / ".codex/config.toml"
        config.parent.mkdir()
        config.write_text('model = "local-model"\nmodel_reasoning_effort = "local-effort"\n')
        change = dict(path="previous.txt", status="M", added=2, deleted=1, is_binary=False)
        return store.upsert_task_event(cwd=self.cwd, task_id="planned", changed_files=[change["path"]],
                                       file_changes=[change], effort_override="prior")

    def assert_read_only(self, before, record, request, kind, phase, next_phase):
        """A read-only operation must not claim unrelated worktree edits or force local defaults"""
        argv = request["argv"]
        self.assertNotIn("-m", argv)
        self.assertFalse(any(value.startswith("model_reasoning_effort=") for value in argv))
        self.assertEqual((record["model"], record["effort"]), ("local-model", "local-effort"))
        self.assertEqual((record["sandbox"], record["phase"], record["next_phase"]), ("read-only", phase, next_phase))
        self.assertEqual(record["git_head_before"], git_diff.git_head(self.cwd))
        self.assertEqual(record["git_head_after"], record["git_head_before"])
        self.assertTrue(record["git_branch"])
        self.assertFalse(list((self.archive / "runs").glob("*.diff")))
        task, = store.load_tasks(self.key)
        self.assertEqual(task["changed_files"], before["changed_files"])
        self.assertEqual(task["file_changes"], before["file_changes"])
        self.assertEqual(task["phase"], next_phase)
        self.assertEqual(store.read_live_status(self.key)["phase"], next_phase)
        start, done = task["events"][-2:]
        self.assertEqual((start["actor"], start["kind"], start["phase"]), ("antigravity", kind, phase))
        self.assertEqual((done["actor"], done["kind"], done["phase"]), ("codex", "codex_done", phase))
        self.assertEqual(done["mode"], record["mode"])

    def test_consult_defaults_and_archived_verdict(self):
        """Consultation challenges a plan, records the verdict and returns to planning"""
        before = self.prepare_read_only_task()
        result = dict(verdict="challenge", summary="Check locking", risks=[
            dict(severity="high", area="store", detail="lost events")], counter_proposals=[],
            open_questions=[dict(question="Which lock?", options=["flock"], recommended="flock")],
            reusable_code_pointers=["server/pair_store.py"])
        record, request, console = self.dispatch(
            "consult", "--prompt", "plan", "--collab-mode", "council", "--task-id", "planned",
            "--ephemeral", "--image", self.cwd / "image.png", "--milestone", "M2", answer=json.dumps(result))
        self.assert_read_only(before, record, request, "consult", "consulting", "planning")
        argv = request["argv"]
        self.assertEqual(argv[0], "exec")
        self.assertEqual(argv[argv.index("-s") + 1], "read-only")
        self.assertEqual(Path(argv[argv.index("--output-schema") + 1]).name, "consult-output.schema.json")
        self.assertTrue({"--json", "--ephemeral", "-i"} <= set(argv))
        self.assertEqual((record["mode"], record["collab_mode"]), ("consult", "council"))
        self.assertEqual(json.loads(Path(record["result_file"]).read_text()), result)
        done = store.load_tasks(self.key)[0]["events"][-1]
        self.assertEqual(done["structured_status"], "challenge")
        for text in ("challenge", "Check locking", "lost events", "Which lock?"):
            self.assertIn(text, done["detail"])
        self.assertIn("verdict", console)

    def test_consult_resume_and_schema_controls(self):
        """A resumed consultation uses the selected conversation with read-only sandbox config"""
        store.upsert_task_event(cwd=self.cwd, codex_session_id="existing", effort_override="prior")
        for selection in (("--last",), ("--session", "existing")):
            record, request, _ = self.dispatch("consult", *selection, "--prompt", "ask", "--no-schema", "--no-json")
            argv = request["argv"]
            self.assertEqual(argv[:2], ["exec", "resume"])
            self.assertTrue({'sandbox_mode="read-only"', "existing"} <= set(argv))
            self.assertFalse({"-C", "-s", "--json", "--color", "--output-schema"} & set(argv))
            self.assertFalse(any(v.startswith("model_reasoning_effort=") for v in argv))
            self.assertEqual((record["mode"], record["next_phase"]), ("consult", "planning"))
        schema = self.root / "custom.json"
        schema.write_text('{"type":"object"}')
        record, request, _ = self.dispatch("consult", "--prompt", "ask", "--output-schema", schema, "--no-json",
                                           "--model", "model-x", "-e", "low", exit_code=3)
        argv = request["argv"]
        self.assertEqual(argv[argv.index("--output-schema") + 1], str(schema))
        self.assertTrue({"--color", "never", "-m", "model-x", 'model_reasoning_effort="low"'} <= set(argv))
        self.assertEqual(record["next_phase"], "blocked")

    def test_review_native_scopes(self):
        """Native scopes always run in the target cwd with no prompt and a null input device"""
        before = self.prepare_read_only_task()
        for scope in ((), ("--uncommitted",), ("--base", "main"), ("--commit", "c0ffee")):
            with self.subTest(scope=scope):
                record, request, _ = self.dispatch(
                    "review", *scope, "--collab-mode", "review", "--task-id", "planned", "--title", "Review M2",
                    "--ephemeral", "--worktree", "--skip-git-repo-check", answer="Findings", stdin="not a prompt")
                self.assert_read_only(before, record, request, "cross_review", "cross_reviewing", "reviewing")
                argv = request["argv"]
                self.assertEqual(argv[:2], ["exec", "review"])
                self.assertEqual(request["cwd"], str(self.cwd))
                self.assertTrue(request["devnull"])
                self.assertEqual(request["prompt"], "")
                self.assertEqual((record["mode"], record["collab_mode"]), ("review", "review"))
                self.assertFalse({"-", "-C", "-s", "--cd", "--sandbox", "--color", "--output-schema"} & set(argv))
                self.assertTrue({"--json", "--worktree", "--ephemeral", "--skip-git-repo-check"} <= set(argv))
                self.assertEqual(argv[argv.index("--title") + 1], "Review M2")
                expected = scope or ("--uncommitted",)
                offset = argv.index(expected[0])
                self.assertEqual(argv[offset:offset + len(expected)], list(expected))
                self.assertEqual(len({"--uncommitted", "--base", "--commit"} & set(argv)), 1)

    def test_review_prompt_scope_and_overrides(self):
        """Custom instructions carry any requested scope in the prompt instead of conflicting flags"""
        path = self.root / "brief.md"
        path.write_text("Focus on UI")
        for scope, source, expected in (
            ((), ("--prompt", "Focus on UI"), None),
            (("--base", "release"), ("--prompt-file", path), "release"),
            (("--commit", "abcd123"), ("--prompt-stdin",), "abcd123"),
            (("--uncommitted",), ("--prompt", "Focus on UI"), "uncommitted"),
        ):
            with self.subTest(scope=scope):
                record, request, _ = self.dispatch("review", *scope, *source, "--model", "reverse",
                                                    "--effort", "low", "--no-json", stdin="Focus on UI")
                argv = request["argv"]
                self.assertEqual(argv[-1], "-")
                self.assertFalse(request["devnull"])
                self.assertFalse({"--json", "-C", "-s", "--color", "--output-schema",
                                  "--uncommitted", "--base", "--commit"} & set(argv))
                self.assertTrue({"-m", "reverse", 'model_reasoning_effort="low"'} <= set(argv))
                prompt = request["prompt"]
                self.assertEqual(Path(record["prompt_file"]).read_text().strip(), prompt)
                if expected:
                    self.assertIn(expected, prompt.splitlines()[0])
                    self.assertTrue(prompt.endswith("\n\nFocus on UI"))
                else:
                    self.assertEqual(prompt, "Focus on UI")

    def test_invalid_options_stop_before_dispatch(self):
        """Conflicting review scopes and missing schemas cannot create a running task"""
        for args in (("review", "--base", "main", "--uncommitted"), ("review", "--schema", "run"),
                     ("run", "--schema", "run", "--no-schema"),
                     ("consult", "--output-schema", self.root / "missing.json")):
            proc = subprocess.run([sys.executable, BRIDGE, *args, "--cwd", self.cwd, "--prompt", "test"],
                                  env=dict(os.environ, CODEX_BIN=str(self.fake)), capture_output=True, timeout=15)
            self.assertNotEqual(proc.returncode, 0)
            self.assertNotIn(b"Traceback", proc.stderr)
        self.assertEqual(store.load_tasks(self.key), [])
        self.assertEqual(store.read_live_status(self.key), {})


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

    def test_depth_only_update(self):
        """A depth-only MCP call updates the existing task without adding an event or changing mode"""
        schema = next(tool for tool in mcp_server.TOOLS_SPEC if tool["name"] == "open_codex_pair")["inputSchema"]
        field = schema["properties"]["collab_depth"]
        self.assertEqual((field["type"], field["enum"]), ("string", list(store.COLLAB_DEPTHS)))
        self.assertNotIn("collab_depth", schema.get("required", []))
        open_pair = mcp_server.TOOL_HANDLERS["open_codex_pair"]
        args = {"cwd": str(self.cwd)}
        task = open_pair(dict(args, collab_mode="council", collab_depth="pair"))["structuredContent"]["active_task"]
        self.assertEqual(task["collab_depth"], "pair")
        for update in ({"collab_depth": "critical"}, {"phase": "reviewing"}, {}):
            state = open_pair(dict(args, **update))["structuredContent"]
            for view in (state["active_task"], state["history"][0], store.load_tasks(self.key)[0]):
                self.assertEqual((view["task_id"], view["collab_depth"], view["collab_mode"]),
                                 (task["task_id"], "critical", "council"))
            self.assertEqual(state["history"][0]["event_count"], 0)
        with self.assertRaisesRegex(ValueError, "Invalid collab_depth"):
            open_pair(dict(args, collab_depth="unknown"))
        fresh = open_pair(dict(args, start_new_task=True))["structuredContent"]["active_task"]
        self.assertIsNone(fresh["collab_depth"])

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


class LiveControlSandbox(Sandbox):
    """Keep real socket names short even on macOS with its long default TMPDIR"""

    def setUp(self):
        super().setUp()
        self.runtime = Path(self.enterContext(tempfile.TemporaryDirectory(dir="/tmp"))) / "bus"
        self.enterContext(patch.dict(os.environ, CODEX_PAIR_RUNTIME_DIR=str(self.runtime)))


class ControlSocketTests(LiveControlSandbox):
    """Check path confinement, identity and bounded local control traffic"""

    def test_short_names_and_private_runtime(self):
        """Only the short digest should grow out of a long workspace archive"""
        root = self.root / ("data" * 45)
        with patch.dict(os.environ, CODEX_PAIR_DATA_DIR=str(root)):
            key, _, _ = store.ensure_workspace(self.root / ("workspace" * 15))
            path = live_bus.control_socket_path(key, "test")
            digest = hashlib.sha256(f"{root.resolve()}\0{key}\0test".encode()).hexdigest()[:24]
            self.assertEqual(path, self.runtime / (digest + ".sock"))
            self.assertLessEqual(len(os.fsencode(path)), 96)
            self.assertEqual(stat.S_IMODE(path.parent.stat().st_mode), 0o700)
            self.assertNotEqual(path, live_bus.control_socket_path(key, "next"))
        self.assertNotEqual(path, live_bus.control_socket_path(key, "test"))
        with patch.dict(os.environ, CODEX_PAIR_RUNTIME_DIR=str(self.runtime / ("长" * 30))):
            with self.assertRaisesRegex(ValueError, "96 bytes"):
                live_bus.control_socket_path(key, "test")

    def test_reject_redirects_and_non_sockets(self):
        """A snapshot cannot redirect a request to another local file or a public directory"""
        self.runtime.symlink_to(self.root)
        with self.assertRaises(ValueError):
            live_bus.runtime_dir()
        self.runtime.unlink()
        directory = live_bus.runtime_dir()
        regular = directory / "regular"
        regular.write_text("keep")
        link = directory / "link"
        link.symlink_to(regular)
        for path in (link, regular, self.root / "elsewhere"):
            with self.assertRaises(ValueError):
                live_bus.send_control_request(path, {})
        with patch.object(os, "getuid", return_value=os.getuid() + 1):
            with self.assertRaises(ValueError):
                live_bus.runtime_dir()
        directory.chmod(0o755)
        with self.assertRaises(ValueError):
            live_bus.runtime_dir()
        self.assertEqual(regular.read_text(), "keep")

    def test_bound_socket_permissions_cleanup_and_replacement(self):
        """Only the listener's own inode may be unlinked at shutdown"""
        with live_bus.control_listener(self.key, "sample") as (_, path):
            self.assertTrue(stat.S_ISSOCK(path.lstat().st_mode))
            self.assertEqual(stat.S_IMODE(path.lstat().st_mode), 0o600)
            with self.assertRaises(OSError), live_bus.control_listener(self.key, "sample"):
                self.fail("second listener replaced an active socket")
            self.assertTrue(path.exists())
        self.assertFalse(path.exists())
        with live_bus.control_listener(self.key, "sample") as (_, path):
            path.unlink()
            path.write_text("replacement")
        self.assertEqual(path.read_text(), "replacement")

    def test_frame_bounds_and_slow_trickle(self):
        """A fresh byte does not reset the absolute deadline"""
        def trickle(peer):
            try:
                for _ in range(24):
                    peer.sendall(b" ")
                    time.sleep(0.03)
            except BrokenPipeError:
                pass

        a, b = socket.socketpair()
        with ThreadPoolExecutor(1) as pool, a, b:
            pool.submit(trickle, b)
            start = time.monotonic()
            with self.assertRaises(TimeoutError):
                live_bus._read_frame(a, start + 0.15)
            self.assertLess(time.monotonic() - start, 0.55)
        a, b = socket.socketpair()
        with ThreadPoolExecutor(1) as pool, a, b:
            b.settimeout(1)
            sent = pool.submit(b.sendall, b" " * (16 * 1024))
            with self.assertRaisesRegex(ValueError, "16 KiB"):
                live_bus._read_frame(a, time.monotonic() + 1)
            sent.result()
        with self.assertRaisesRegex(ValueError, "16 KiB"):
            live_bus._frame({"message": "长" * 6000})
        for message in (" ", 2, "a" * 4001):
            with self.assertRaises(ValueError):
                live_bus.steer_message(message)
        self.assertEqual(live_bus.steer_message("长" * 4000), "长" * 4000)


class FakeAppServer(LiveControlSandbox):
    """Run an isolated stdio child that records every request and never accesses the network"""

    thread_id = "12345678-1234-4234-8234-123456789abc"
    turn_id = "turn-1"

    def setUp(self):
        super().setUp()
        self.trace = self.root / "trace.jsonl"
        self.fake = self.root / "codex"
        self.fake.write_text(f"#!{sys.executable}\n" + r"""
import json, os, sys
from pathlib import Path

home = Path(__file__).parent
mode = os.environ["FAKE_MODE"]
thread = "12345678-1234-4234-8234-123456789abc"
turn = "turn-1"

def record(packet):
    with (home / "trace.jsonl").open("a") as f:
        print(json.dumps(packet), file=f)

def receive():
    packet = json.loads(input())
    record(packet)
    return packet

def send(**packet):
    print(json.dumps(packet), flush=True)

def notify(method, **params):
    send(method=method, params=dict(threadId=thread, **params))

record({"argv": sys.argv[1:], "pid": os.getpid()})
if sys.argv[1] == "exec":
    record({"prompt": sys.stdin.read(), "sockets": os.listdir(os.environ["CODEX_PAIR_RUNTIME_DIR"])})
    Path(sys.argv[sys.argv.index("-o") + 1]).write_text("exec fallback")
    sys.exit(0)

# Exceed pipe capacity before any JSON to detect merged or undrained stderr.
sys.stderr.write("warning" * 30000)
sys.stderr.flush()
req = receive()
send(id=req["id"], result={"userAgent": "fake"})
receive()
req = receive()
resume = req["method"] == "thread/resume"
cwd = "/" if mode == "bad-cwd" else os.getcwd()
send(id=req["id"], result={"thread": {"id": thread, "cwd": os.getcwd()}, "cwd": cwd,
                          "model": "test-model", "reasoningEffort": "high"})
if mode == "bad-cwd":
    sys.stdin.read()
    sys.exit(0)
req = receive()
if mode == "eof":
    sys.exit(0)
if mode == "reject":
    send(id=req["id"], error={"code": -1, "message": "turn rejected"})
    sys.exit(0)

notify("item/started", turnId=turn, item={"type": "commandExecution", "command": "git status"})
send(id=req["id"], result={"turn": {"id": turn, "status": "inProgress", "items": []}})
notify("turn/completed", turn={"id": "previous", "status": "failed"})
status = "completed"

def control(packet):
    global status
    if packet["method"] == "turn/interrupt":
        send(id=packet["id"], result={})
        status = "interrupted"
    else:
        assert packet["method"] == "turn/steer"
        if packet["params"]["input"][0]["text"] != "ignore":
            send(id=packet["id"], result={"turnId": turn})

for i, method in enumerate(["item/commandExecution/requestApproval", "item/fileChange/requestApproval",
                            "applyPatchApproval", "execCommandApproval", "item/permissions/requestApproval",
                            "item/tool/requestUserInput", "mcpServer/elicitation/request", "unsupported"]):
    send(id=i, method=method, params={})
    answer = receive()
    while "method" in answer:
        control(answer)
        answer = receive()
    assert answer["id"] == i

def usage(n):
    return {"inputTokens": n * 10, "cachedInputTokens": n * 2, "outputTokens": n * 3,
            "reasoningOutputTokens": n, "totalTokens": n * 13}

for n in [1, 2, 2]:
    notify("thread/tokenUsage/updated", turnId=turn,
           tokenUsage={"total": usage(n + (10 if resume else 0)), "last": usage(1)})
if mode == "interactive":
    while status != "interrupted":
        control(receive())
elif mode == "failed":
    status = "failed"
elif mode == "stall":
    sys.stdin.read()
    sys.exit(0)
else:
    text = json.dumps({"status": "completed", "summary": "answer"})
    notify("item/agentMessage/delta", turnId=turn, itemId="reply", delta=text)
    notify("item/completed", turnId=turn, item={"id": "reply", "type": "agentMessage", "phase": "final_answer",
                                             "text": text})
notify("turn/completed", turn={"id": turn, "status": status, "items": [],
                              "error": {"message": "test failure"} if status == "failed" else None})
sys.stdin.read()
""")
        self.fake.chmod(0o700)
        self.enterContext(patch.dict(os.environ, CODEX_BIN=str(self.fake), FAKE_MODE="auto"))
        self.config = self.root / ".codex" / "config.toml"
        self.config.parent.mkdir()
        self.config.write_text('[mcp_servers.node_repl]\nenabled = true\n')
        self.enterContext(patch.object(codex_bridge, "CODEX_CONFIG_PATH", self.config))
        self.summary = self.root / "summary.json"

    def packets(self):
        """Read the fake child's ordered transcript"""
        return [json.loads(line) for line in self.trace.read_text().splitlines()]

    def assert_reaped(self):
        """Every owned child must have been waited for, including fallback and failure paths"""
        for item in self.packets():
            if "pid" in item:
                with self.assertRaises(ProcessLookupError):
                    os.kill(item["pid"], 0)

    def isolated_listener(self):
        """Isolate the stdio driver from binding, which has dedicated filesystem tests"""
        path = live_bus.control_socket_path(self.key, "example")
        return patch.object(live_bus, "control_listener", return_value=nullcontext((None, path)))


class AppTransportTests(FakeAppServer):
    """Verify interleaved JSON-RPC, prompt inputs and the irrevocable dispatch boundary"""

    def test_stdio_handshake_requests_and_usage(self):
        """Headless responses must unblock the child without granting access"""
        events = []
        driver = live_bus.LiveTurn("example", events.append)
        options = live_bus.LiveOptions(ephemeral=True, disable_node_repl=True)
        with self.isolated_listener():
            code = driver.run(str(self.fake), self.cwd, self.key, "brief", "read-only", options)
        self.assertEqual(code, 0)
        self.assert_reaped()
        argv, init, ready, thread, turn, *answers = self.packets()
        self.assertEqual(argv["argv"], ["app-server", "--listen", "stdio://", "--config",
                                        'approval_policy="never"', "--config", "mcp_servers.node_repl.enabled=false"])
        self.assertEqual(init["method"], "initialize")
        self.assertEqual(init["params"], {"clientInfo": {"name": "codex-pair", "version": "2.0.0"},
                                          "capabilities": {}})
        self.assertEqual(ready, {"method": "initialized"})
        self.assertEqual(thread["method"], "thread/start")
        self.assertEqual(thread["params"], {"cwd": str(self.cwd), "sandbox": "read-only", "ephemeral": True,
                                             "approvalPolicy": "never", "config": {}})
        self.assertEqual(turn["method"], "turn/start")
        self.assertEqual(turn["params"]["input"], [{"type": "text", "text": "brief", "text_elements": []}])
        self.assertEqual([p["id"] for p in answers], list(range(8)))
        for reply in answers[:2]:
            self.assertEqual(reply["result"], {"decision": "decline"})
        for reply in answers[2:4]:
            self.assertTrue(reply["result"]["decision"]["denied"]["rejection"])
        self.assertEqual(answers[4]["result"], {"permissions": {}, "scope": "turn"})
        self.assertEqual(answers[5]["result"], {"answers": {}})
        self.assertEqual(answers[6]["result"], {"action": "decline", "content": None})
        self.assertEqual(answers[7]["error"]["code"], -32601)
        self.assertEqual(events[2]["item"]["command"], "git status")
        self.assertEqual(events[-1]["usage"]["total_tokens"], 26)
        self.assertEqual(json.loads(events[-2]["item"]["text"])["summary"], "answer")

    def test_control_peer_and_ack_deadline(self):
        """Exercise an accepted stream independently of the pathname lookup and listener"""
        events = []
        driver = live_bus.LiveTurn("example", events.append)
        options = live_bus.LiveOptions()
        os.environ["FAKE_MODE"] = "interactive"
        with live_bus._app_process(str(self.fake), self.cwd, options) as proc:
            rpc = live_bus._Rpc(proc)
            driver._start(rpc, self.cwd, "brief", "workspace-write", options, None)

            def send(action, **fields):
                client, server = socket.socketpair()
                with client, server:
                    request = dict(action=action, request_id="abc", run_id="example", **fields)
                    client.sendall(live_bus._frame(request))
                    driver.handle_peer(rpc, server)
                    return live_bus._read_frame(client, time.monotonic() + 1)

            self.assertTrue(send("ping")["ok"])
            self.assertFalse(send("steer", message=" ")["accepted"])
            self.assertFalse(send("interrupt", turn_id="earlier")["accepted"])
            self.assertFalse(send("interrupt", thread_id="other")["accepted"])
            self.assertTrue(send("steer", message="focus")["accepted"])
            self.assertEqual(send("steer", message="ignore")["status"], "timeout")
            self.assertTrue(send("interrupt")["accepted"])
            driver.notify(rpc.read(time.monotonic() + 1))
        self.assertEqual(driver.status, "interrupted")
        self.assertEqual(events[-2]["message"], "[steer] focus")
        self.assertEqual(events[-1]["message"], "[interrupt] requested")
        actions = [p for p in self.packets() if p.get("method") in ("turn/steer", "turn/interrupt")]
        self.assertEqual(actions[0]["params"], {
            "threadId": self.thread_id, "expectedTurnId": self.turn_id,
            "input": [{"type": "text", "text": "focus", "text_elements": []}],
        })
        self.assertEqual(actions[-1]["params"], {"threadId": self.thread_id, "turnId": self.turn_id})
        self.assert_reaped()

    def test_pre_dispatch_failure_and_post_dispatch_errors(self):
        """An invalid workspace is recoverable. EOF, rejection or a failed turn cannot be retried"""
        with self.isolated_listener():
            for mode in ("bad-cwd", "eof", "reject", "failed"):
                with self.subTest(mode=mode):
                    os.environ["FAKE_MODE"] = mode
                    events = []
                    driver = live_bus.LiveTurn("example", events.append)
                    args = (str(self.fake), self.cwd, self.key, "brief", "read-only", live_bus.LiveOptions())
                    if mode == "bad-cwd":
                        with self.assertRaisesRegex(live_bus.PreDispatchTransportError, "cwd"):
                            driver.run(*args)
                        self.assertNotIn("turn/start", [p.get("method") for p in self.packets()])
                    else:
                        self.assertEqual(driver.run(*args), 1)
                        self.assertTrue(any(e["type"] == "turn.failed" for e in events))
                    self.assert_reaped()


class LiveBridgeTests(FakeAppServer):
    """Exercise bridge dispatch and archive handling independently of pathname binding"""

    def dispatch(self, mode, *args):
        """Drive the production CLI parser with a short-lived fake child (live control on by default)"""
        self.stderr = StringIO()
        with self.isolated_listener(), redirect_stdout(StringIO()), redirect_stderr(self.stderr):
            return codex_bridge.main([mode, "--cwd", str(self.cwd), "--prompt", "brief",
                                      "--json-summary", str(self.summary), *args])

    def test_builtin_run_schema_forwarded(self):
        """The live turn receives the entire strict contract selected by the bridge"""
        self.assertEqual(self.dispatch("run", "--schema", "run"), 0)
        turn, = [packet for packet in self.packets() if packet.get("method") == "turn/start"]
        expected = json.loads((codex_bridge.SCHEMAS_DIR / "run-output.schema.json").read_text())
        self.assertEqual(turn["params"]["outputSchema"], expected)

    def test_run_and_resume(self):
        """Share options, advisory context and archive semantics with the default exec path"""
        store.upsert_playbook_item(self.key, rule="approved", status="enabled")
        store.upsert_playbook_item(self.key, rule="pending")
        image = self.root / "image.png"
        schema = self.root / "schema.json"
        schema.write_text('{"type":"object"}')
        snapshots = []
        write = store.write_live_status

        def capture(key, state):
            snapshots.append(state)
            write(key, state)

        with patch.object(store, "write_live_status", side_effect=capture):
            self.assertEqual(self.dispatch("run", "--output-schema", str(schema), "--image", str(image),
                                           "--add-dir", str(self.root), "--effort", "high", "--model", "test-model"), 0)
        self.assertTrue(any(s.get("control_available") and s.get("control_socket") for s in snapshots))
        self.assertFalse(snapshots[-1]["control_available"])
        self.assertNotIn("control_socket", snapshots[-1])
        argv, _, _, thread, turn = self.packets()[:5]
        self.assertIn("mcp_servers.node_repl.enabled=false", argv["argv"])
        self.assertEqual(self.config.read_text(), '[mcp_servers.node_repl]\nenabled = true\n')
        self.assertEqual(thread["params"]["sandbox"], "workspace-write")
        self.assertFalse(thread["params"]["ephemeral"])
        self.assertEqual(thread["params"]["model"], "test-model")
        params = turn["params"]
        self.assertEqual(params["threadId"], self.thread_id)
        self.assertEqual(params["approvalPolicy"], "never")
        self.assertEqual(params["cwd"], str(self.cwd))
        self.assertEqual(params["outputSchema"], {"type": "object"})
        self.assertEqual(params["effort"], "high")
        self.assertEqual(params["model"], "test-model")
        self.assertEqual(params["sandboxPolicy"], {"type": "workspaceWrite", "writableRoots": [str(self.root)]})
        self.assertEqual(params["input"][1], {"type": "localImage", "path": str(image)})
        self.assertIn("approved", params["input"][0]["text"])
        self.assertNotIn("pending", params["input"][0]["text"])
        first = json.loads(self.summary.read_text())
        self.assertEqual(first["structured_result"]["summary"], "answer")
        self.assertEqual(first["token_usage"]["total_tokens"], 26)
        self.assertEqual(first["token_usage"]["source"], "stdout")
        self.assertIn("[exec start] git status", Path(first["log_file"]).read_text())
        self.assertEqual(store.load_tasks(self.key)[0]["title"], "brief")
        self.assertEqual(self.dispatch("resume", "--last", "--no-playbook", "--schema", "run"), 0)
        thread, turn = [p for p in self.packets() if p.get("method") in ("thread/resume", "turn/start")][-2:]
        self.assertEqual(thread["method"], "thread/resume")
        self.assertEqual(thread["params"]["threadId"], self.thread_id)
        self.assertNotIn("ephemeral", thread["params"])
        self.assertEqual(turn["params"]["input"][0]["text"], "brief")
        self.assertEqual(turn["params"]["effort"], "high")
        self.assertIsInstance(turn["params"]["outputSchema"], dict)
        second = json.loads(self.summary.read_text())
        self.assertEqual(second["task_id"], first["task_id"])
        self.assertEqual(second["session_id"], self.thread_id)
        self.assertEqual(second["turn_id"], self.turn_id)
        self.assertEqual(second["token_usage"]["billable_tokens"], 22)
        self.assertEqual(second["token_usage"]["source"], "stdout")
        self.assertFalse(second["control_available"])
        self.assertNotIn("control_socket", second)
        self.assert_reaped()

    def test_no_implicit_last_for_live_resume(self):
        """Explicit --live-control fails closed without a UUID, while default resume falls back to exec"""
        for args in [[], ["--session", "bad-id"]]:
            self.assertEqual(self.dispatch("resume", "--live-control", *args), 1)
            self.assertIn("session UUID", self.stderr.getvalue())
        self.assertFalse(self.trace.exists())
        self.assertFalse(store.load_tasks(self.key))
        self.assertEqual(self.dispatch("resume"), 0)
        self.assertEqual([p["argv"][0] for p in self.packets() if "argv" in p], ["exec"])

    def test_default_consult_and_opt_out_flag(self):
        """Consult enables live control by default and --no-live-control dispatches directly via exec"""
        self.assertEqual(self.dispatch("consult"), 0)
        thread, turn = [p for p in self.packets() if p.get("method") in ("thread/start", "turn/start")][-2:]
        self.assertEqual(thread["params"]["sandbox"], "read-only")
        expected = json.loads((codex_bridge.SCHEMAS_DIR / "consult-output.schema.json").read_text())
        self.assertEqual(turn["params"]["outputSchema"], expected)
        self.assertEqual(self.dispatch("run", "--no-live-control"), 0)
        self.assertEqual([p["argv"][0] for p in self.packets() if "argv" in p], ["app-server", "exec"])
        self.assert_reaped()

    def test_fallback_before_dispatch_only(self):
        """A rejected handshake reaps the child before exec, while EOF after turn/start never replays"""
        os.environ["FAKE_MODE"] = "bad-cwd"
        self.assertEqual(self.dispatch("run"), 0)
        self.assertIn("Falling back", self.stderr.getvalue())
        self.assert_reaped()
        argv = [p["argv"] for p in self.packets() if "argv" in p]
        self.assertEqual([a[0] for a in argv], ["app-server", "exec"])
        self.assertIn("--json", argv[-1])
        self.assertEqual(self.packets()[-1], {"prompt": "brief", "sockets": []})
        os.environ["FAKE_MODE"] = "eof"
        self.assertEqual(self.dispatch("run"), 1)
        self.assertNotIn("Falling back", self.stderr.getvalue())
        self.assertEqual([p["argv"][0] for p in self.packets() if "argv" in p], ["app-server", "exec", "app-server"])
        result = json.loads(self.summary.read_text())
        self.assertEqual(result["next_phase"], "blocked")
        self.assertEqual(result["session_id"], self.thread_id)
        self.assertNotIn("interrupted", result)
        self.assert_reaped()

    def test_post_dispatch_timeout_preserves_usage_without_replay(self):
        """A stalled stream retains partial telemetry but cannot trigger a second dispatch"""
        os.environ["FAKE_MODE"] = "stall"
        with patch.object(live_bus, "TURN_IDLE_TIMEOUT", 0.5):
            self.assertEqual(self.dispatch("run"), 1)
        self.assertEqual([p["argv"][0] for p in self.packets() if "argv" in p], ["app-server"])
        result = json.loads(self.summary.read_text())
        self.assertEqual(result["token_usage"]["total_tokens"], 26)
        self.assertEqual(result["token_usage"]["source"], "stdout")
        self.assertFalse(result["control_available"])
        self.assertNotIn("control_socket", result)
        self.assert_reaped()

    def test_stop_refuses_legacy_pid_and_invalid_steer(self):
        """No PID or untrusted path may be used to control a legacy task"""
        store.write_live_status(self.key, {"running": True, "run_id": "legacy", "pid": os.getpid()})
        for args, detail in [(["stop"], "No controllable run"), (["steer", "--message", " "], "non-empty"),
                             (["stop", "--run-id", "../legacy"], "Invalid run_id")]:
            result = subprocess.run([sys.executable, BRIDGE, *args, "--cwd", self.cwd, "--json"],
                                    text=True, capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 1)
            self.assertIn(detail, json.loads(result.stdout)["detail"])
        self.assertTrue(store.read_live_status(self.key)["running"])


class ControlToolTests(LiveControlSandbox):
    """Check app visibility and live run selection without relying on a running daemon"""

    def snapshot(self, run_id):
        """Publish a controllable run alongside any others already active"""
        path = live_bus.control_socket_path(self.key, run_id)
        store.write_live_status(self.key, {
            "pid": os.getpid(), "running": True, "run_id": run_id, "control_socket": str(path),
            "control_available": True, "thread_id": "thread", "turn_id": run_id + "-turn",
        })
        return path

    def test_stale_bridge_hides_control_metadata(self):
        """A crashed bridge must not advertise an abandoned live endpoint"""
        self.snapshot("abandoned")
        with patch.object(store, "is_pid_alive", return_value=False):
            live = store.read_live_status(self.key)
        self.assertFalse(live["control_available"])
        self.assertNotIn("control_socket", live)
        self.assertNotIn("active_runs", live)

    def test_app_only_strict_control_arguments(self):
        """Reject unregistered archives, injected socket paths, invalid targets and blank text"""
        tools = {spec["name"]: spec for spec in mcp_server.TOOLS_SPEC}
        for name, required in (("codex_pair_steer_run", ["workspace_key", "message"]),
                               ("codex_pair_stop_run", ["workspace_key"])):
            self.assertEqual(tools[name]["_meta"], {"ui": {"visibility": ["app"]}})
            schema = tools[name]["inputSchema"]
            self.assertIs(schema["additionalProperties"], False)
            self.assertEqual(schema["required"], required)
            self.assertCountEqual(schema["properties"], [*required, "run_id"])
            handler = mcp_server.TOOL_HANDLERS[name]
            valid = {k: self.key for k in required}
            invalid = [{}, dict(valid, workspace_key="unknown"), dict(valid, run_id="../run"),
                       dict(valid, run_id=1), dict(valid, control_socket="other"), dict(valid, message=" ")]
            with patch.object(live_bus, "send_control_request") as send:
                for args in invalid:
                    self.assertTrue(handler(args)["isError"])
                store.write_live_status(self.key, {"running": True, "run_id": "legacy", "pid": os.getpid()})
                result = handler(valid)
                self.assertTrue(result["isError"])
                self.assertIn("No controllable run", result["content"][0]["text"])
                send.assert_not_called()

    def test_concurrent_run_selection_and_compact_results(self):
        """The latest live.json need not be the target, and an ambiguous request must not guess"""
        path = self.snapshot("first")
        self.snapshot("second")
        args = {"workspace_key": self.key}
        with patch.object(live_bus, "_verify_socket"), patch.object(live_bus, "send_control_request") as send:
            self.assertIn("Multiple", mcp_server._handle_stop_run(args)["content"][0]["text"])
            self.assertTrue(mcp_server._handle_stop_run(dict(args, run_id="missing"))["isError"])
            send.assert_not_called()
            expected = dict(ok=True, accepted=True, status="accepted", detail="ok", run_id="first")
            send.return_value = dict(expected, request_id="abc", thread_id="thread", turn_id="first-turn")
            result = mcp_server._handle_steer_run(dict(args, run_id="first", message="focus on tests"))
            self.assertFalse(result["isError"])
            self.assertEqual(result["structuredContent"], expected)
            target, payload = send.call_args.args
            self.assertEqual(target, path)
            self.assertEqual(send.call_args.kwargs, {"timeout_sec": 1.5})
            self.assertTrue(payload.pop("request_id"))
            self.assertEqual(payload, dict(action="steer", run_id="first", message="focus on tests",
                                           thread_id="thread", turn_id="first-turn"))
            send.return_value = dict(expected, ok=False, accepted=False, detail="rejected")
            self.assertTrue(mcp_server._handle_stop_run(dict(args, run_id="first"))["isError"])
            self.assertEqual(send.call_args.args[1]["action"], "interrupt")
        store.write_live_status(self.key, dict(running=True, run_id="first", control_available=True,
                                               control_socket=str(self.root / "wrong.sock")))
        self.assertIn("does not match", mcp_server._handle_stop_run(dict(args, run_id="first"))["content"][0]["text"])

    def test_unresponsive_stream_does_not_stall_mcp(self):
        """Use a connected pair to exercise the real send/read deadline and subsequent JSON-RPC ping"""
        path = self.snapshot("hung")
        client, peer = socket.socketpair()
        connected = Mock(wraps=client)
        connected.connect = Mock()
        with client, peer, patch.object(live_bus, "_verify_socket"), \
                patch.object(socket, "socket", return_value=nullcontext(connected)), \
                patch.object(mcp_server, "send_response") as respond:
            start = time.monotonic()
            mcp_server.handle_message(dict(id=1, method="tools/call", params={
                "name": "codex_pair_stop_run", "arguments": {"workspace_key": self.key},
            }))
            mcp_server.handle_message(dict(id=2, method="ping"))
            elapsed = time.monotonic() - start
            self.assertLess(elapsed, 2.5)
            self.assertGreater(elapsed, 1.3)
            connected.connect.assert_called_once_with(str(path))
            deadlines = [call.args[0] for call in connected.settimeout.call_args_list]
            self.assertEqual(len(deadlines), 3)
            self.assertTrue(1.5 >= deadlines[0] > deadlines[1] > deadlines[2] > 0)
            self.assertEqual(live_bus._read_frame(peer, time.monotonic() + 1)["action"], "interrupt")
            err, pong = [call.args[0] for call in respond.call_args_list]
            self.assertTrue(err["result"]["isError"])
            self.assertIn("timed out", err["result"]["content"][0]["text"])
            self.assertEqual(pong, {"id": 2, "jsonrpc": "2.0", "result": {}})


class LiveSocketIntegrationTests(FakeAppServer):
    """Cross real filesystem sockets and process boundaries on hosts permitting AF_UNIX bind"""

    def cli(self, *args):
        """Run a control command in an independent bridge process"""
        proc = subprocess.run([sys.executable, BRIDGE, *args, "--cwd", self.cwd, "--json"],
                              capture_output=True, text=True, timeout=6)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        return json.loads(proc.stdout)

    def mcp(self, name, **args):
        """Follow each app-only call immediately by a ping on the same stdio stream"""
        call = dict(jsonrpc="2.0", id=1, method="tools/call",
                    params=dict(name=name, arguments=dict(workspace_key=self.key, **args)))
        ping = dict(jsonrpc="2.0", id=2, method="ping")
        proc = subprocess.run([sys.executable, SERVER / "mcp_server.py"], text=True, capture_output=True,
                              input=json.dumps(call) + "\n" + json.dumps(ping) + "\n", check=True, timeout=6)
        result, pong = [json.loads(line) for line in proc.stdout.splitlines()]
        self.assertEqual(pong, {"id": 2, "jsonrpc": "2.0", "result": {}})
        return result["result"]

    def launch(self, *args):
        """Wait only for a controllable snapshot, surfacing early exit and fallback diagnostics"""
        proc = subprocess.Popen([sys.executable, BRIDGE, *args, "--cwd", self.cwd, "--prompt", "brief",
                                 "--json-summary", self.summary],
                                env=dict(os.environ, FAKE_MODE="interactive"),
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        def cleanup():
            if proc.poll() is None:
                proc.kill()
            proc.communicate(timeout=5)

        self.addCleanup(cleanup)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                _, err = proc.communicate()
                self.fail(f"Bridge exited before publishing control. {err}")
            live = store.read_live_status(self.key)
            if live.get("control_available"):
                self.assertEqual(live["thread_id"], self.thread_id)
                self.assertEqual(live["turn_id"], self.turn_id)
                self.assertEqual(live["control_socket"], str(live_bus.control_socket_path(self.key, live["run_id"])))
                return proc, live
            time.sleep(0.02)
        self.fail("Timed out waiting for live control")

    def check_interrupted(self, proc, live, message):
        """An acknowledged interrupt must finalize the same run and remove its socket"""
        out, err = proc.communicate(timeout=8)
        self.assertEqual(proc.returncode, 130, out + err)
        self.assertFalse(Path(live["control_socket"]).exists())
        self.assert_reaped()
        record = json.loads(self.summary.read_text())
        self.assertEqual(record["run_id"], live["run_id"])
        self.assertEqual((record["next_phase"], record["next_actor"]), ("blocked", "antigravity"))
        task, = store.load_tasks(self.key)
        event = task["events"][-1]
        self.assertEqual(event["title"], "Codex 第 1 轮已中止")
        self.assertEqual((task["phase"], task["active_actor"]), ("blocked", "antigravity"))
        final = store.read_live_status(self.key)
        self.assertFalse(final["running"])
        self.assertNotIn("active_runs", final)
        for item in (event, record, final):
            self.assertTrue(item["interrupted"])
            self.assertFalse(item["control_available"])
            self.assertNotIn("control_socket", item)
        log = Path(record["log_file"]).read_text()
        self.assertIn(f"[steer] {message}", log)
        self.assertIn("[interrupt] requested", log)
        actions = [p for p in self.packets() if p.get("method") in ("turn/steer", "turn/interrupt")]
        self.assertEqual([p["method"] for p in actions], ["turn/steer", "turn/interrupt"])
        self.assertEqual(actions[0]["params"], {
            "threadId": self.thread_id, "expectedTurnId": self.turn_id,
            "input": [{"type": "text", "text": message, "text_elements": []}],
        })
        self.assertEqual(actions[1]["params"], {"threadId": self.thread_id, "turnId": self.turn_id})

    def test_cli_steer_and_stop(self):
        """Omit run_id for a unique turn and use a message file, then interrupt by explicit ID"""
        proc, live = self.launch("run")
        path = self.root / "notes"
        path.write_text("review this\n")
        steer = self.cli("steer", "--message-file", path)
        self.assertTrue(steer["accepted"])
        self.assertEqual(steer["run_id"], live["run_id"])
        self.assertTrue(self.cli("stop", "--run-id", live["run_id"])["accepted"])
        self.check_interrupted(proc, live, "review this")

    def test_mcp_steer_and_stop(self):
        """Respect explicit resume identity and expose only compact app acknowledgements"""
        proc, live = self.launch("resume", "--session", self.thread_id)
        steer = self.mcp("codex_pair_steer_run", message="检查回归", run_id=live["run_id"])
        self.assertFalse(steer["isError"], steer)
        self.assertTrue(steer["structuredContent"]["accepted"])
        stop = self.mcp("codex_pair_stop_run")
        self.assertFalse(stop["isError"], stop)
        self.assertEqual(stop["structuredContent"]["run_id"], live["run_id"])
        self.check_interrupted(proc, live, "检查回归")

    def test_hung_listener_allows_followup_ping(self):
        """A listening socket that never accepts or answers must not wedge the stdio server"""
        with live_bus.control_listener(self.key, "hung") as (_, path):
            store.write_live_status(self.key, dict(pid=os.getpid(), running=True, run_id="hung",
                                                   control_available=True, control_socket=str(path)))
            start = time.monotonic()
            result = self.mcp("codex_pair_stop_run")
            self.assertLess(time.monotonic() - start, 4)
            self.assertTrue(result["isError"])
            self.assertIn("timed out", result["content"][0]["text"])

    def test_fallback_cleans_listener_before_exec(self):
        """The fallback process observes an empty runtime directory and no live app-server"""
        proc = subprocess.run([sys.executable, BRIDGE, "run", "--live-control", "--cwd", self.cwd,
                               "--prompt", "brief"], env=dict(os.environ, FAKE_MODE="bad-cwd"),
                              capture_output=True, text=True, timeout=10)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("Unexpected app-server cwd", proc.stderr)
        self.assertEqual(self.packets()[-1], {"prompt": "brief", "sockets": []})
        self.assert_reaped()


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

    def test_collab_depth_lifecycle(self):
        """Preserve omitted depth on updates and leave it unset on the next independent task"""
        self.assertEqual(store.COLLAB_DEPTHS, ("fast", "pair", "deep", "critical"))
        for depth in store.COLLAB_DEPTHS:
            task = store.upsert_task_event(cwd=self.cwd, collab_depth=depth)
            self.assertEqual(task["collab_depth"], depth)
            updated = store.upsert_task_event(cwd=self.cwd, summary="continue")
            self.assertEqual(updated["task_id"], task["task_id"])
            self.assertEqual(store.summarize_task_card(updated)["collab_depth"], depth)
        before = (self.archive / "tasks.json").read_bytes()
        for invalid in ("", "standard", "DEEP", False):
            with self.assertRaisesRegex(ValueError, "Invalid collab_depth"):
                store.upsert_task_event(cwd=self.cwd, collab_depth=invalid)
        self.assertEqual((self.archive / "tasks.json").read_bytes(), before)
        store.upsert_task_event(cwd=self.cwd, phase="done")
        fresh = store.upsert_task_event(cwd=self.cwd, phase="planning")
        self.assertNotIn("collab_depth", fresh)
        self.assertEqual(store.load_tasks(self.key)[1]["collab_depth"], "critical")

    def test_legacy_depth_and_deviations_are_read_only(self):
        """Missing or unknown depth reads as unset without migrating archives or nested deviations"""
        legacy = {"planned": "a", "proposed_or_actual": "b", "reason": "c"}
        task = store.upsert_task_event(cwd=self.cwd, event={
            "kind": "codex_done", "structured_result": {"deviations": [legacy]},
        })
        path = self.archive / "tasks.json"
        for raw in (task, dict(task, collab_depth="unknown")):
            store.save_tasks(self.key, [raw])
            original = path.read_bytes()
            state = store.build_dashboard_state(self.key)
            for view in (state["active_task"], state["history"][0], store.repair_and_enrich_task(raw)):
                self.assertIsNone(view["collab_depth"])
            self.assertEqual(state["active_task"]["events"][0]["structured_result"]["deviations"], [legacy])
            self.assertEqual(path.read_bytes(), original)
            self.assertEqual(store.load_tasks(self.key), [raw])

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
        self.assertEqual((dispatch["kind"], dispatch["title"]), ("dispatch", "第 2 轮 · 向 Codex 补充指令"))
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
        self.assertEqual(task["total_tokens"], 375)

    def test_total_tokens_prefers_consumed_total_and_preserves_billable(self):
        """Expose total consumed tokens (incl. cached inputs) while keeping billable_tokens intact."""
        store.upsert_task_event(cwd=self.cwd, start_new_task=True, event={
            "kind": "codex_done", "model": "gpt-5.4",
            "token_usage": {
                "source": "rollout+stdout",
                "input_tokens": 20_000_000,
                "cached_input_tokens": 18_000_000,
                "uncached_input_tokens": 2_000_000,
                "output_tokens": 500_000,
                "total_tokens": 20_500_000,
                "billable_tokens": 2_500_000,
            },
        })
        store.upsert_task_event(cwd=self.cwd, start_new_task=True, event={
            "kind": "codex_done", "model": "gpt-5.4-legacy-rollout",
            "token_usage": {
                "source": "rollout",
                "input_tokens": 1_000_000,
                "cached_input_tokens": 800_000,
                "output_tokens": 200_000,
                "billable_tokens": 400_000,
            },
        })
        store.upsert_task_event(cwd=self.cwd, start_new_task=True, event={
            "kind": "codex_done", "model": "gpt-5.4-stdout",
            "token_usage": {"source": "stdout", "billable_tokens": 300_000},
        })
        state = store.build_dashboard_state()
        by_model = {card["model_usage"][0]["model"]: card for card in state["history"]}
        self.assertEqual(by_model["gpt-5.4"]["total_tokens"], 20_500_000)
        self.assertEqual(by_model["gpt-5.4"]["total_billable_tokens"], 2_500_000)
        self.assertEqual(by_model["gpt-5.4-legacy-rollout"]["total_tokens"], 1_200_000)
        self.assertEqual(by_model["gpt-5.4-legacy-rollout"]["total_billable_tokens"], 400_000)
        self.assertEqual(by_model["gpt-5.4-stdout"]["total_tokens"], 300_000)
        self.assertEqual(by_model["gpt-5.4-stdout"]["total_billable_tokens"], 300_000)
        self.assertEqual(state["stats"]["total_tokens"], 22_000_000)
        self.assertEqual(state["stats"]["total_billable_tokens"], 3_200_000)
        self.assertEqual(state["active_task"]["total_tokens"], 300_000)
        self.assertEqual(store.consumed_tokens(None), 0)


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


class GitSandbox(Sandbox):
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


class GitTests(GitSandbox):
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


class WorktreeTests(GitSandbox):
    """Exercise lifecycle gates on actual disposable repositories with no external remotes"""

    def create(self, worker="one", task="race", **options):
        """Create a candidate under this test's external data directory"""
        return wt.create_worktree(self.cwd, self.key, task, worker, **options)

    def commit_worker(self, path, text="winner"):
        """Advance the candidate independently of the target checkout"""
        (path / "a.txt").write_text(text + "\n")
        self.git("-C", path, "commit", "-qam", "worker")
        return self.git("-C", path, "rev-parse", "HEAD")

    def test_checked_git(self):
        """An unavailable status or a timeout must never be interpreted as a clean checkout"""
        with self.assertRaises(RuntimeError):
            wt._run_git(self.root, "status", "--porcelain")
        with patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("git", 1)):
            with self.assertRaises(RuntimeError):
                wt._run_git(self.cwd, "status", timeout=1)

    def test_create_and_reuse(self):
        """Only the expected task, Git repository and branch may reuse an existing directory"""
        row = self.create(task="trial / 测试")
        path = Path(row["worktree_path"])
        self.assertEqual(path.parent, store.get_data_root() / "worktrees" / self.key)
        self.assertFalse(path.is_relative_to(self.cwd))
        self.assertEqual(row["base_commit"], self.head)
        self.assertEqual(row["branch"], self.git("-C", path, "branch", "--show-current"))
        (path / "note").write_text("preserved")
        self.assertEqual(self.create(task="trial / 测试")["worktree_path"], str(path))
        with self.assertRaises(RuntimeError):
            self.create(task="trial / 另外")
        self.git("-C", path, "switch", "-qc", "manual")
        with self.assertRaises(RuntimeError):
            self.create(task="trial / 测试")
        self.assertEqual((path / "note").read_text(), "preserved")
        (path.parent / "other").mkdir()
        with self.assertRaises(RuntimeError):
            self.create("other")

    def test_invalid_inputs_and_nesting(self):
        """Validate refs and worker components before Git can create any branch"""
        for worker in ("", ".", "..", "../bad", "a/b", "x" * 41, "bad.lock", "a..b"):
            with self.subTest(worker=worker), self.assertRaises((ValueError, RuntimeError)):
                self.create(worker)
        for ref in ("--help", "unknown-ref"):
            with self.assertRaises((ValueError, RuntimeError)):
                self.create(base_ref=ref)
        with self.assertRaises(ValueError):
            wt.create_worktree(self.cwd, "../outside", "race", "one")
        with patch.dict(os.environ, CODEX_PAIR_DATA_DIR=str(self.cwd / "cache")):
            with self.assertRaises(ValueError):
                self.create()
        self.assertEqual(self.git("branch", "--list", "cp/*"), "")
        self.assertEqual(self.git("branch", "--list", "codex-pair/*"), "")

    def test_reject_redirects_and_external_removal(self):
        """No force option may remove a checkout through a redirected or outside path"""
        root = store.get_data_root() / "worktrees"
        path = root / self.key / "one"
        for component in (root, root / self.key, path):
            component.symlink_to(self.cwd)
            with self.subTest(component=component), self.assertRaises(ValueError):
                self.create()
            with self.assertRaises(ValueError):
                wt.remove_worktree(self.cwd, self.key, worktree_path=str(path), force=True)
            component.unlink()
            component.mkdir()
        with self.assertRaises(ValueError):
            wt.remove_worktree(self.cwd, self.key, worktree_path=str(self.cwd), force=True)
        self.assertTrue(self.file.exists())

    def test_candidate_snapshot(self):
        """Committed and pending hunks on the same path share one base-relative patch"""
        row = self.create()
        path = Path(row["worktree_path"])
        head = self.commit_worker(path)
        (path / "a.txt").write_text("winner\npending\n")
        self.git("-C", path, "mv", "other.txt", "新 文件")
        (path / "notes").write_text("untracked\n")
        (path / ".env").write_text("excluded")
        (path / "large").write_bytes(b"x" * (git_diff.NEW_FILE_LIMIT + 1))
        data = wt.diff_worktree(path, self.head, diff_file=self.diff)
        self.assertEqual((data["head"], data["commits_ahead"], data["dirty"]), (head, 1, True))
        self.assertCountEqual(data["changed_files"], ["a.txt", "新 文件", "notes", "large"])
        changes = {c["path"]: c for c in data["file_changes"]}
        self.assertEqual((changes["a.txt"]["added"], changes["a.txt"]["deleted"]), (2, 3))
        self.assertEqual(changes["notes"]["status"], "??")
        patch_text = self.diff.read_text()
        for part in ("-alpha", "+winner", "+pending", "rename to 新 文件", "+untracked", "# diff omitted"):
            self.assertIn(part, patch_text)
        self.assertNotIn("excluded", patch_text)
        self.assertLessEqual(self.diff.stat().st_size, git_diff.ARCHIVE_LIMIT)
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_merge_checks_and_clean_no_ff(self):
        """Check the target, candidate and live run before creating a two-parent merge commit"""
        row = self.create()
        path = Path(row["worktree_path"])
        branch = row["branch"]
        winner = self.commit_worker(path)

        def merge(**kwargs):
            return wt.merge_worktree(self.cwd, self.key, branch=branch, **kwargs)

        for invalid in ("not-here", "bad..ref"):
            with self.assertRaises(RuntimeError):
                wt.merge_worktree(self.cwd, self.key, branch=invalid)
        with self.assertRaisesRegex(RuntimeError, "HEAD"):
            merge(expected_target_head=winner)
        self.git("config", "status.showUntrackedFiles", "no")
        (self.cwd / "pending").touch()
        with self.assertRaisesRegex(RuntimeError, "dirty"):
            merge()
        (self.cwd / "pending").unlink()
        (path / "pending").touch()
        with self.assertRaisesRegex(RuntimeError, "dirty"):
            merge()
        (path / "pending").unlink()
        store.write_live_status(self.key, dict(run_id="r", running=True, worktree_path=str(path)))
        with self.assertRaisesRegex(RuntimeError, "running"):
            merge()
        with self.assertRaisesRegex(RuntimeError, "running"):
            wt.remove_worktree(self.cwd, self.key, worktree_path=str(path), force=True)
        store.write_live_status(self.key, dict(run_id="r", running=False))
        self.assertEqual(self.git("rev-parse", "HEAD"), self.head)
        result = merge(worktree_path=str(path), expected_target_head=self.head, commit_message="pick one")
        self.assertTrue(result["merged"])
        self.assertEqual(result["merged_head"], self.git("rev-parse", "HEAD"))
        self.assertEqual(self.git("log", "-1", "--format=%P %s"), f"{self.head} {winner} pick one")
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_conflict_aborts(self):
        """A rejected fast-forward and an actual conflict both leave the target usable"""
        row = self.create()
        self.commit_worker(Path(row["worktree_path"]))
        self.file.write_text("local\n")
        self.git("commit", "-qam", "target")
        head = self.git("rev-parse", "HEAD")
        for fast_forward in (True, False):
            with self.assertRaisesRegex(RuntimeError, "Merge failed"):
                wt.merge_worktree(self.cwd, self.key, branch=row["branch"], ff_only=fast_forward)
            self.assertEqual(self.git("rev-parse", "HEAD"), head)
            self.assertEqual(self.git("status", "--porcelain"), "")
            self.assertEqual(self.file.read_text(), "local\n")
            self.assertFalse((self.cwd / ".git" / "MERGE_HEAD").exists())

    def test_reserved_worker_before_first_heartbeat(self):
        """The locked dispatch record protects the worker until the first live snapshot arrives"""
        row = self.create()
        store.upsert_task_event(cwd=self.cwd, task_id="race", worker_update=dict(
            row, run_id="active", status="running", pid=os.getpid()))
        self.assertFalse(store.read_live_runs(self.key))
        with self.assertRaisesRegex(RuntimeError, "running"):
            self.create()
        with self.assertRaisesRegex(RuntimeError, "running"):
            wt.merge_worktree(self.cwd, self.key, branch=row["branch"])
        with self.assertRaisesRegex(RuntimeError, "running"):
            wt.remove_worktree(self.cwd, self.key, worktree_path=row["worktree_path"], force=True)

    def test_list_and_force_cleanup(self):
        """Refresh Git state only on request and never force-delete an unrelated branch"""
        row = self.create()
        path = Path(row["worktree_path"])
        store.save_tasks(self.key, [dict(task_id="race", workers=[dict(row, status="completed")])])
        self.assertFalse(wt.list_worktrees(self.cwd, self.key, task_id="other"))
        self.commit_worker(path)
        (path / "dirty").touch()
        listed, = wt.list_worktrees(self.cwd, self.key)
        self.assertEqual((listed["exists"], listed["dirty"], listed["commits_ahead"]), (True, True, 1))
        with self.assertRaisesRegex(RuntimeError, "dirty"):
            wt.remove_worktree(self.cwd, self.key, worktree_path=str(path))
        with self.assertRaises(ValueError):
            wt.remove_worktree(self.cwd, self.key, worktree_path=str(path), branch="main",
                               delete_branch=True, force=True)
        self.assertTrue(path.exists())
        wt.remove_worktree(self.cwd, self.key, worktree_path=str(path), branch=row["branch"],
                           delete_branch=True, force=True)
        self.assertFalse(path.exists())
        self.assertFalse(wt.list_worktrees(self.cwd, self.key)[0]["exists"])
        self.assertEqual(self.git("branch", "--list", row["branch"]), "")

    def test_concise_worker_branch_naming(self):
        """Auto-generated and custom task IDs map to concise, collision-free cp/ branches"""
        self.assertEqual(wt.worker_branch("20261222-215742-d6f275", "shell-live"), "cp/d6f275/shell-live")
        self.assertEqual(wt.worker_branch("race", "one"), "cp/race/one")
        self.assertEqual(wt.worker_branch("m2-fix", "one"), "cp/m2-fix/one")
        first = wt.worker_branch("trial / 测试", "one")
        second = wt.worker_branch("trial / 另外", "one")
        self.assertNotEqual(first, second)
        for branch in (first, second):
            self.assertRegex(branch, r"^cp/trial-[0-9a-f]{6}/one$")
        self.assertRegex(wt.worker_branch("测试", "one"), r"^cp/t-[0-9a-f]{6}/one$")
        long_a = wt.worker_branch("very-long-custom-task-alpha", "one")
        long_b = wt.worker_branch("very-long-custom-task-beta", "one")
        self.assertNotEqual(long_a, long_b)
        self.assertRegex(long_a, r"^cp/very-lon-[0-9a-f]{6}/one$")

    def test_legacy_codex_pair_branch_compatibility(self):
        """Existing codex-pair/ worktrees remain reusable, listable, diffable, mergeable, and removable"""
        task_id = "20261222-215742-d6f275"
        legacy = wt._legacy_worker_branch(task_id, "one")
        self.assertEqual(legacy, f"codex-pair/{task_id}/one")
        path = wt._worker_root(self.key) / "one"
        path.parent.mkdir(parents=True, exist_ok=True)
        self.git("worktree", "add", "-b", legacy, str(path), self.head)

        reused = wt.create_worktree(self.cwd, self.key, task_id, "one", base_ref=self.head)
        self.assertEqual(reused["branch"], legacy)
        self.assertEqual(reused["worktree_path"], str(path))

        self.commit_worker(path, "legacy-winner")
        worker_rec = {
            **reused, "worktree_branch": legacy, "status": "completed", "run_id": "r-legacy",
        }
        store.upsert_task_event(
            cwd=self.cwd, task_id=task_id, worker_update=worker_rec,
            event={**worker_rec, "kind": "codex_done"},
        )
        listed, = wt.list_worktrees(self.cwd, self.key, task_id=task_id)
        self.assertEqual((listed["branch"], listed["exists"], listed["dirty"], listed["commits_ahead"]),
                         (legacy, True, False, 1))
        diff = store.extract_file_diff(self.key, "a.txt", task_id, "r-legacy")
        self.assertIn("+legacy-winner", diff["raw_diff"])

        merged = wt.merge_worktree(self.cwd, self.key, branch=legacy, worktree_path=str(path),
                                   expected_target_head=self.head, ff_only=True)
        self.assertTrue(merged["merged"])
        self.assertEqual(self.file.read_text(), "legacy-winner\n")

        removed = wt.cleanup_merged_worktree(self.cwd, self.key, worktree_path=str(path), branch=legacy)
        self.assertTrue(removed["removed"])
        self.assertTrue(removed["branch_deleted"])
        self.assertFalse(path.exists())
        self.assertEqual(self.git("branch", "--list", legacy), "")


class WorktreeRegistryTests(GitSandbox):
    """Worker metadata and explicit file views remain independent of the parent task"""

    def test_worker_maintenance_only_updates_existing_lane(self):
        task = dict(task_id="old", workers=[dict(worker_id="one", status="merged"),
                                            dict(worker_id="two", status="completed")])
        history = [dict(task_id=str(i)) for i in range(60)] + [task]
        store.atomic_write_json(self.archive / "tasks.json", history)
        update = dict(worker_id="one", worktree_removed=True)
        with patch.object(store, "_workspace_lock", wraps=store._workspace_lock) as lock:
            self.assertIsNone(store.update_worker_in_place(self.cwd, "unknown", update))
            self.assertIsNone(store.update_worker_in_place(self.cwd, "old", dict(update, worker_id="other")))
            self.assertEqual(store.load_tasks(self.key), history)
            removed = store.update_worker_in_place(str(self.cwd), "old", update)
            lock.assert_called_with(self.key)
        task["workers"][0].update(update)
        self.assertEqual(removed, task["workers"][0])
        self.assertEqual(store.load_tasks(self.key), history)
        self.assertTrue(store.summarize_task_card(task)["workers"][0]["worktree_removed"])
        self.assertNotIn("worktree_removed", store.summarize_task_card(task)["workers"][1])

    def test_removed_worker_archive_and_redispatch(self):
        row = wt.create_worktree(self.cwd, self.key, "race", "one")
        path = Path(row["worktree_path"])
        (path / "a.txt").write_text("archived\n")
        wt.diff_worktree(path, self.head, diff_file=self.diff)
        args = dict(cwd=self.cwd, task_id="race")
        old = dict(row, status="merged", run_id="old", worktree_removed=True)
        store.upsert_task_event(**args, worker_update=old,
                                event=dict(row, run_id="old", kind="codex_done", diff_file=str(self.diff)))
        wt.remove_worktree(self.cwd, self.key, worktree_path=str(path), branch=row["branch"],
                           delete_branch=True, force=True)
        fresh = wt.create_worktree(self.cwd, self.key, "race", "one")
        (path / "a.txt").write_text("reused\n")

        def lookup():
            return store.extract_file_diff(self.key, "a.txt", "race", "old")

        with patch.object(wt, "_registered", side_effect=AssertionError("read a reused checkout")):
            self.assertEqual(lookup()["source"], "archive")
            self.assertIn("+archived", lookup()["raw_diff"])
            self.diff.unlink()
            with self.assertRaisesRegex(FileNotFoundError, "Worker diff unavailable"):
                lookup()
            legacy = store.load_tasks(self.key)
            worker = legacy[0]["workers"][0]
            worker.pop("worktree_removed")
            worker["status"] = "removed"
            store.save_tasks(self.key, legacy)
            with self.assertRaisesRegex(FileNotFoundError, "Worker diff unavailable"):
                lookup()

        for status in ("running", "completed"):
            store.upsert_task_event(**args, worker_update=dict(fresh, status=status, worktree_removed=True))
            self.assertTrue(store.load_tasks(self.key)[0]["workers"][0]["worktree_removed"])
            task = store.upsert_task_event(**args, worker_update=dict(fresh, run_id="new", status=status),
                                           event=dict(fresh, run_id="new", kind="dispatch"))
            self.assertIs(task["workers"][0]["worktree_removed"], False)
        with self.assertRaisesRegex(FileNotFoundError, "Worker diff unavailable"):
            lookup()
        self.assertIn("+reused", store.extract_file_diff(self.key, "a.txt", "race", "new")["raw_diff"])

    def test_worker_label_validation(self):
        for error, values in (
            ("worker_label must contain 1 to 32 characters", ("", " \t\n", "\x00\x1f\x7f", "甲" * 33)),
            ("Invalid worker_label", ("a\ud800", "\udfff", 1, False, [])),
        ):
            for value in values:
                with self.subTest(value=value), self.assertRaisesRegex(ValueError, f"^{error}$"):
                    store.upsert_task_event(cwd=self.cwd, worker_update=dict(worker_id="one", worker_label=value))
        self.assertEqual(store.load_tasks(self.key), [])
        self.assertIsNone(store.normalize_worker_label(None))
        self.assertEqual(store.normalize_worker_label("  " + "甲" * 32 + " "), "甲" * 32)

    def test_worker_label_updates_and_read_only_backfill(self):
        args = dict(cwd=self.cwd, task_id="race")
        for wid in ("one", "two"):
            task = store.upsert_task_event(**args, worker_update=dict(worker_id=wid, worker_label=None),
                                           event=dict(kind="dispatch"))
            self.assertNotIn("worker_label", task["workers"][-1])
            self.assertNotIn("worker_label", task["events"][-1])
        update = dict(worker_id="one", worker_label="\x00后端\x1f\t 协议\x7f\n")
        original = update.copy()
        task = store.upsert_task_event(**args, worker_update=update, event=dict(kind="codex_done"))
        self.assertEqual(update, original)
        self.assertEqual(task["events"][-1]["worker_label"], "后端 协议")
        for change in ({}, {"worker_label": None}):
            task = store.upsert_task_event(**args, worker_update=dict(worker_id="one", **change),
                                           event=dict(kind="dispatch"))
            self.assertEqual(task["workers"][0]["worker_label"], "后端 协议")
            self.assertEqual(task["events"][-1]["worker_label"], "后端 协议")
        task = store.upsert_task_event(**args, worker_update=dict(worker_id="one", worker_label="新方案"),
                                       event=dict(kind="codex_done", worker_label="原方案"))
        archive = self.archive / "tasks.json"
        before = archive.read_bytes()
        view = store.repair_and_enrich_task(task)
        self.assertEqual([e.get("worker_label") for e in view["events"]],
                         ["新方案", None, "后端 协议", "后端 协议", "后端 协议", "原方案"])
        self.assertNotIn("worker_label", view["events"][1])
        self.assertEqual([task], json.loads(before))
        self.assertEqual(archive.read_bytes(), before)

    def test_workers_and_legacy_cards_are_read_only(self):
        """No idle worker Git lookups, even for workers with archived change lists"""
        parent = dict(path="a.txt", status="M", added=1, deleted=1, is_binary=False)
        common = dict(cwd=self.cwd, task_id="task")
        task = store.upsert_task_event(**common, changed_files=["a.txt"], file_changes=[parent],
                                       codex_session_id="parent", git_branch="main")
        self.assertEqual(store.repair_and_enrich_task(task)["workers"], [])
        self.assertNotIn("workers", store.load_tasks(self.key)[0])
        for worker in ("one", "two"):
            store.upsert_task_event(**common, worker_update=dict(worker_id=worker, status="running"))
        update = dict(worker_id="one", status="completed", session_id="child", run_id="r",
                      changed_files=["other.txt"], file_changes=[dict(parent, path="other.txt")])
        task = store.upsert_task_event(**common, worker_update=update, codex_session_id="child",
                                       git_branch="candidate", file_changes=update["file_changes"],
                                       changed_files=update["changed_files"], phase="reviewing",
                                       active_actor="antigravity", event=dict(update, kind="codex_done"))
        self.assertEqual((task["phase"], task["active_actor"]), ("codex_coding", "codex"))
        with patch.object(subprocess, "run", side_effect=AssertionError("idle Git lookup")), \
                patch.object(subprocess, "Popen", side_effect=AssertionError("idle Git process")):
            state = store.build_dashboard_state(self.key)
        card, = state["history"]
        self.assertEqual(card["worker_count"], 2)
        self.assertNotIn("file_changes", card["workers"][0])
        self.assertEqual(card["changed_files"], ["a.txt", "other.txt"])
        self.assertEqual(card["file_changes"], [parent, dict(parent, path="other.txt")])
        for view in (task, state["active_task"]):
            self.assertEqual(view["changed_files"], ["a.txt"])
            self.assertEqual(view["file_changes"], [parent])
        for view in (task, state["active_task"], card):
            self.assertEqual((view["codex_session_id"], view["git_branch"]), ("parent", "main"))
            self.assertEqual(view["workers"][0]["session_id"], "child")
        self.assertEqual(store.load_tasks(self.key), [task])

    def test_live_worker_snapshots_are_read_only(self):
        row = wt.create_worktree(self.cwd, self.key, "task", "one")
        path = Path(row["worktree_path"])
        (path / "a.txt").write_text("live edit\n")
        parent = dict(path="parent.txt", status="M", added=1, deleted=0, is_binary=False)
        saved = dict(row, run_id="old", status="completed", changed_files=["old.txt"],
                     file_changes=[dict(parent, path="old.txt")])
        store.upsert_task_event(cwd=self.cwd, task_id="task", changed_files=["parent.txt"], file_changes=[parent])
        store.upsert_task_event(cwd=self.cwd, task_id="task", worker_update=saved)
        archive = self.archive / "tasks.json"
        before = archive.read_bytes()
        baseline = store.build_dashboard_state(self.key)
        run = dict(worker_id="one", task_id="task", running=True, mode="resume", run_id="new")
        store.write_live_status(self.key, run)
        with patch.object(wt, "diff_worktree", wraps=wt.diff_worktree) as diff:
            state = store.build_dashboard_state(self.key)
            diff.assert_called_once_with(path, row["base_commit"])
        active = state["active_task"]
        worker, = active["workers"]
        self.assertEqual((worker["status"], worker["run_id"]), ("running", "new"))
        self.assertEqual(worker["changed_files"], ["a.txt"])
        self.assertEqual(worker["file_changes"], [dict(parent, path="a.txt", deleted=3)])
        self.assertTrue(worker["dirty"])
        self.assertIn("a.txt", worker["diff_stat"])
        self.assertEqual((worker["commits_ahead"], worker["head"]), (0, self.head))
        self.assertEqual(active["changed_files"], ["parent.txt"])
        self.assertEqual(active["file_changes"], [parent])
        for key in ("changed_files", "file_changes", "workers"):
            self.assertEqual(state["history"][0][key], baseline["history"][0][key])
        for error in (RuntimeError, OSError):
            with self.subTest(error=error), patch.object(wt, "diff_worktree", side_effect=error):
                fallback = store.build_dashboard_state(self.key)
                self.assertEqual(fallback["active_task"]["workers"], baseline["active_task"]["workers"])
        self.assertEqual(archive.read_bytes(), before)

    def test_transient_workers_prefer_active_runs_and_filter_tasks(self):
        store.upsert_task_event(cwd=self.cwd, task_id="task")
        run = dict(worker_id="new", running=True, run_id="current", worktree_path=str(self.cwd),
                   base_commit=self.head, worker_label="后端")
        live = dict(run, run_id="stale", active_runs=[
            run, dict(run, worker_id="other", task_id="other"), dict(run, worker_id="done", running=False),
            dict(run, worker_id="missing"), dict(run, worker_id="incomplete", base_commit=None)])
        snap = dict(changed_files=[], file_changes=[], diff_stat="", dirty=False, commits_ahead=0, head=self.head)
        with patch.object(store, "read_live_status", return_value=live), \
                patch.object(wt, "diff_worktree", side_effect=[snap, OSError()]) as diff:
            state = store.build_dashboard_state(self.key)
            self.assertEqual(diff.call_count, 2)
        worker, = state["active_task"]["workers"]
        self.assertEqual((worker["worker_id"], worker["run_id"], worker["worker_label"]), ("new", "current", "后端"))
        self.assertEqual(state["history"][0]["workers"], [])

    def test_card_uses_latest_worker_snapshots_and_parent_stats(self):
        parent = dict(path="a", status="M", added=1, deleted=0, is_binary=False)
        shared = dict(parent, path="shared")
        task = dict(changed_files=["a"], file_changes=[parent], workers=[
            dict(worker_id="one", status="merged", changed_files=["shared"],
                 file_changes=[dict(parent, added=9), shared, dict(parent, path="one")]),
            dict(worker_id="two", status="blocked", file_changes=[dict(shared, added=2)]),
            dict(worker_id="three", status="removed")], events=[
            dict(kind="codex_done", worker_id=wid, file_changes=[dict(parent, path=name)])
            for wid, name in (("one", "ignored"), ("three", "old"), ("three", "three"), ("four", "four"))])
        before = json.dumps(task)
        card = store.summarize_task_card(task)
        self.assertEqual(json.dumps(task), before)
        self.assertEqual(card["changed_files"], ["a", "shared", "one", "three", "four"])
        self.assertEqual(card["file_changes"], [parent, dict(shared, added=2), dict(parent, path="one"),
                                                dict(parent, path="three"), dict(parent, path="four")])
        for worker in card["workers"]:
            self.assertNotIn("file_changes", worker)
        task["workers"].append(dict(worker_id="bulk", file_changes=[dict(parent, path=str(i)) for i in range(30)]))
        card = store.summarize_task_card(task)
        expected = ["a", "shared", "one", "three"] + [str(i) for i in range(21)]
        self.assertEqual(card["changed_files"], expected)
        self.assertEqual([c["path"] for c in card["file_changes"]], expected)

    def test_other_live_runs_keep_coding(self):
        """Only another active run on this task can delay the final handoff"""
        for run_id, task_id in (("a", "task"), ("b", "task"), ("c", "other")):
            store.write_live_status(self.key, dict(run_id=run_id, task_id=task_id, running=True))
        args = dict(cwd=self.cwd, task_id="task", phase="blocked", active_actor="antigravity",
                    worker_update=dict(worker_id="one", status="blocked", run_id="a"))
        self.assertEqual(store.upsert_task_event(**args)["phase"], "codex_coding")
        store.write_live_status(self.key, dict(run_id="b", running=False))
        self.assertEqual(store.upsert_task_event(**args)["phase"], "blocked")

    def test_worker_diff_fallback_and_archive_after_cleanup(self):
        """An explicit run can never borrow the parent's edits or unrelated historical content"""
        row = wt.create_worktree(self.cwd, self.key, "task", "one")
        path = Path(row["worktree_path"])
        self.file.write_text("parent\n")
        (path / "a.txt").write_text("candidate\n")
        (path / ".env").write_text("private")
        self.assertFalse(store.safe_read_artifact(str(path / ".env"))[0])
        args = dict(cwd=self.cwd, task_id="task", worker_update=row)
        store.upsert_task_event(**args, event=dict(row, kind="dispatch", run_id="r"))

        def lookup(name="a.txt"):
            return store.extract_file_diff(self.key, name, "task", "r")

        self.assertIn("+candidate", lookup()["raw_diff"])
        with self.assertRaisesRegex(FileNotFoundError, "^Worker diff unavailable$"):
            lookup("other.txt")
        snapshot = wt.diff_worktree(path, self.head, diff_file=self.diff)
        store.upsert_task_event(**args, event=dict(row, kind="codex_done", run_id="r", diff_file=str(self.diff),
                                                   file_changes=snapshot["file_changes"]))
        (path / "a.txt").write_text("later\n")
        archive = lookup()
        self.assertEqual(set(archive), {"file_path", "status", "source", "added", "deleted", "is_binary",
                                        "truncated", "raw_diff", "hunks"})
        self.assertEqual(archive["source"], "archive")
        self.assertIn("+candidate", archive["raw_diff"])
        self.assertIn("+parent", store.extract_file_diff(self.key, "a.txt")["raw_diff"])
        wt.remove_worktree(self.cwd, self.key, worktree_path=str(path), force=True)
        self.assertEqual(lookup(), archive)
        self.diff.unlink()
        with self.assertRaisesRegex(FileNotFoundError, "^Worker diff unavailable$"):
            lookup()
        path.symlink_to(self.cwd)
        with self.assertRaisesRegex(FileNotFoundError, "^Worker diff unavailable$"):
            lookup()


class WorktreeCliTests(GitSandbox):
    """Exercise merge and cleanup against an older task while another task is active"""

    def setUp(self):
        super().setUp()
        row = wt.create_worktree(self.cwd, self.key, "race", "one")
        self.path = Path(row["worktree_path"])
        self.branch = row["branch"]
        (self.path / "a.txt").write_text("candidate\n")
        self.git("-C", self.path, "commit", "-qam", "candidate")
        self.tip = self.git("-C", self.path, "rev-parse", "HEAD")
        worker = dict(row, status="completed", dirty=True, commits_ahead=0)
        store.save_tasks(self.key, [dict(task_id="race", phase="done", updated_at="2026-01-01T01:00:00Z",
                                         finished_at="2026-01-01T00:59:00Z", workers=[worker])])
        store.upsert_task_event(cwd=self.cwd, task_id="new")
        self.history = store.load_tasks(self.key)
        self.active = store.get_global_active()

    def action(self, name, *flags, ok=True):
        args = ["worktree", name, "--cwd", str(self.cwd), "--task-id", "race", "--json", *flags]
        if name != "list":
            args.extend(["--worker", "one"])
        with redirect_stdout(StringIO()) as out, patch.object(store, "set_global_active") as activate:
            code = codex_bridge.main(args)
        activate.assert_not_called()
        self.assertEqual(code, 0 if ok else 1, out.getvalue())
        return json.loads(out.getvalue())

    def assert_history(self, **changes):
        self.history[1]["workers"][0].update(changes)
        self.assertEqual(store.load_tasks(self.key), self.history)
        self.assertEqual(store.get_global_active(), self.active)

    def test_merge_cleanup(self):
        result = self.action("merge", "--cleanup", "--expected-head", self.head)
        self.assertTrue(result["merged"])
        self.assertTrue(result["removed"])
        self.assertTrue(result["branch_deleted"])
        self.assertNotIn("cleanup_error", result)
        self.assertEqual(self.git("rev-parse", "HEAD^2"), self.tip)
        self.assertFalse(self.path.exists())
        self.assertEqual(self.git("branch", "--list", self.branch), "")
        self.assert_history(status="merged", dirty=False, commits_ahead=1, worktree_removed=True)
        row, = self.action("list")
        self.assertEqual((row["status"], row["exists"], row["worktree_removed"]), ("merged", False, True))
        self.assertIn("error", self.action("cleanup", "--force", ok=False))

    def test_partial_branch_deletion(self):
        run = wt._run_git

        def fail_delete(cwd, *args):
            self.assertNotIn("--force", args)
            self.assertNotIn("-D", args)
            if args[:2] == ("worktree", "remove"):
                self.assert_history(status="merged", dirty=False, commits_ahead=1)
            if args[:2] == ("branch", "-d"):
                self.assertFalse(self.path.exists())
                raise RuntimeError("branch is locked")
            return run(cwd, *args)

        with patch.object(wt, "_run_git", side_effect=fail_delete):
            result = self.action("merge", "--ff-only", "--cleanup", ok=False)
        self.assertTrue(result["merged"])
        self.assertTrue(result["removed"])
        self.assertFalse(result["branch_deleted"])
        self.assertIn("branch is locked", result["cleanup_error"])
        self.assertEqual(self.git("rev-parse", "HEAD"), self.tip)
        self.assertEqual(self.git("rev-parse", self.branch), self.tip)
        self.assert_history(status="merged", dirty=False, commits_ahead=1, worktree_removed=True)

    def test_standalone_cleanup_preserves_merged_history(self):
        result = self.action("merge")
        self.assertTrue(self.path.exists())
        self.assertNotIn("removed", result)
        self.assert_history(status="merged", dirty=False, commits_ahead=1)
        cleanup = self.action("cleanup", "--delete-branch")
        self.assertEqual(cleanup["status"], "merged")
        self.assertTrue(cleanup["branch_deleted"])
        self.assert_history(worktree_removed=True)

    def test_standalone_unmerged_cleanup(self):
        result = self.action("cleanup")
        self.assertTrue(result["removed"])
        self.assertFalse(result["branch_deleted"])
        self.assertEqual(result["status"], "removed")
        self.assertEqual(self.git("rev-parse", self.branch), self.tip)
        self.assert_history(status="removed", dirty=False, worktree_removed=True)

    def test_standalone_unmerged_branch_deletion_fails_after_removal(self):
        result = self.action("cleanup", "--delete-branch", ok=False)
        self.assertTrue(result["removed"])
        self.assertFalse(result["branch_deleted"])
        self.assertIn("git branch", result["cleanup_error"])
        self.assertFalse(self.path.exists())
        self.assertEqual(self.git("rev-parse", self.branch), self.tip)
        self.assert_history(status="removed", dirty=False, worktree_removed=True)

    def test_automatic_cleanup_rechecks_idle_and_clean(self):
        merge = wt.merge_worktree

        def merge_then_change(*args, **kwargs):
            result = merge(*args, **kwargs)
            if state == "dirty":
                (self.path / "pending").touch()
            else:
                store.write_live_status(self.key, dict(run_id="active", worker_id="one", running=True))
            return result

        for state in ("dirty", "running"):
            with self.subTest(state=state), patch.object(wt, "merge_worktree", side_effect=merge_then_change), \
                    patch.object(wt, "_run_git", wraps=wt._run_git) as git:
                result = self.action("merge", "--cleanup", ok=False)
                self.assertTrue(result["merged"])
                self.assertFalse(result["removed"])
                self.assertFalse(result["branch_deleted"])
                self.assertIn(state, result["cleanup_error"])
                self.assertFalse(any("--force" in c.args or "-D" in c.args or "remove" in c.args
                                     for c in git.call_args_list))
                self.assertTrue(self.path.exists())
                self.assert_history(status="merged", dirty=False, commits_ahead=1)
            (self.path / "pending").unlink(missing_ok=True)

    def test_cleanup_does_not_overwrite_a_new_dispatch_before_its_heartbeat(self):
        merge = wt.merge_worktree

        def merge_then_dispatch(*args, **kwargs):
            result = merge(*args, **kwargs)
            self.history[1]["workers"][0].update(status="running", pid=os.getpid(), run_id="new-run")
            store.save_tasks(self.key, self.history)
            return result

        with patch.object(wt, "merge_worktree", side_effect=merge_then_dispatch):
            result = self.action("merge", "--cleanup", ok=False)
        self.assertTrue(result["merged"])
        self.assertFalse(result["removed"])
        self.assertIn("running", result["cleanup_error"])
        self.assertTrue(self.path.exists())
        self.assert_history()

    def test_cleanup_requires_registration_ancestry_and_exact_tip(self):
        args = dict(branch=self.branch, worktree_path=str(self.path))
        with self.assertRaisesRegex(RuntimeError, "ancestor"):
            wt.cleanup_merged_worktree(self.cwd, self.key, **args)
        self.action("merge")
        with self.assertRaisesRegex(RuntimeError, "HEAD"):
            wt.cleanup_merged_worktree(self.cwd, self.key, **args, expected_worker_head=self.head)
        with patch.object(wt, "_registered", return_value={}), self.assertRaisesRegex(RuntimeError, "registered"):
            wt.cleanup_merged_worktree(self.cwd, self.key, **args)
        self.assertTrue(self.path.exists())
        self.assertEqual(self.git("rev-parse", self.branch), self.tip)


class WorktreeBridgeTests(GitSandbox):
    """Drive the real bridge against a local CLI with independently releasable worker processes"""

    source = "11111111-1111-4111-8111-111111111111"
    child = "22222222-2222-4222-8222-222222222222"
    sibling = "33333333-3333-4333-8333-333333333333"

    def setUp(self):
        super().setUp()
        fake = self.root / "codex"
        fake.write_text(f"#!{sys.executable}\n" + r"""
import json, os, sys, time
from pathlib import Path

root = Path(__file__).parent
if sys.argv[1:2] == ["app-server"]:
    sys.exit(1)
name = os.environ.get("LANE", "one")
prompt = sys.stdin.read()
args = sys.argv[1:]
request = {"argv": args, "cwd": os.getcwd(), "prompt": prompt}
if os.environ.get("CAPTURE_LIVE"):
    archive = Path(os.environ["CAPTURE_LIVE"])
    request["live"] = json.loads((archive / "live.json").read_text())
    snapshot = archive / "live_runs" / (request["live"]["run_id"] + ".json")
    request["snapshot"] = json.loads(snapshot.read_text())
(root / (name + ".request")).write_text(json.dumps(request))
print(json.dumps(dict(type="thread.started", thread_id=os.environ["THREAD"])), flush=True)
if os.environ.get("EDIT"):
    Path("a.txt").write_text(name + "\n")
if os.environ.get("WAIT"):
    (root / (name + ".ready")).touch()
    end = time.monotonic() + 30
    while not (root / (name + ".release")).exists():
        if time.monotonic() > end:
            sys.exit(9)
        time.sleep(0.02)
if "-o" in args:
    result = dict(status=os.environ.get("ANSWER", "completed"), summary="fake answer")
    Path(args[args.index("-o") + 1]).write_text(json.dumps(result))
""")
        fake.chmod(0o700)
        self.enterContext(patch.dict(os.environ, CODEX_BIN=str(fake), THREAD=self.child))

    def cli(self, *args, ok=True, **env):
        """Capture bridge errors as well as JSON emitted by lifecycle commands"""
        proc = subprocess.run([sys.executable, BRIDGE, *args, "--cwd", self.cwd], text=True,
                              input="", capture_output=True, env=dict(os.environ, **env), timeout=45)
        self.assertEqual(proc.returncode == 0, ok, (proc.stdout, proc.stderr))
        return proc

    def run_lane(self, lane, *args, **env):
        """Capture the child argv separately from the parent workspace's summary"""
        summary = self.root / f"{lane}.json"
        cli = list(args)
        if cli and cli[0] in ("run", "resume", "fork") and "--live-control" not in cli and "--no-live-control" not in cli:
            cli.insert(1, "--no-live-control")
        self.cli(*cli, "--task-id", "race", "--isolated-worker", lane, "--json-summary", summary,
                 LANE=lane, **env)
        return json.loads(summary.read_text()), json.loads((self.root / f"{lane}.request").read_text())

    def test_concurrent_workers(self):
        """Both workers complete normally"""
        self.assert_concurrent_workers("completed", "completed")

    def test_review_worker_finishes_first(self):
        """A later completion preserves the earlier worker's review request"""
        self.assert_concurrent_workers("request_review", "completed")

    def test_review_worker_finishes_last(self):
        """The review worker can also be the final worker to hand back the task"""
        self.assert_concurrent_workers("completed", "request_review")

    def assert_concurrent_workers(self, first_status, second_status):
        """A deterministic barrier lets one process complete while the other still owns its turn"""
        store.upsert_task_event(cwd=self.cwd, task_id="race", codex_session_id=self.source)
        store.upsert_playbook_item(self.key, rule="parent instructions", status="enabled")
        self.file.write_text("parent\n")
        lanes = (("one", self.child, first_status), ("two", self.sibling, second_status))
        with ThreadPoolExecutor(2) as pool:
            jobs = {lane: pool.submit(self.run_lane, lane, "run", "--prompt", "edit",
                                      THREAD=thread, EDIT="1", WAIT="1", ANSWER=answer)
                    for lane, thread, answer in lanes}
            try:
                end = time.monotonic() + 25
                while not all((self.root / f"{lane}.ready").exists() for lane in jobs):
                    for future in jobs.values():
                        if future.done():
                            future.result()
                    self.assertLess(time.monotonic(), end, "Worker startup timed out")
                    time.sleep(0.02)
                self.assertEqual({r["worker_id"] for r in store.read_live_runs(self.key)}, {"one", "two"})
                (self.root / "one.release").touch()
                first, request = jobs["one"].result(timeout=20)
                task, = store.load_tasks(self.key)
                self.assertEqual((task["phase"], task["active_actor"]), ("codex_coding", "codex"))
                self.assertEqual({w["worker_id"]: w["status"] for w in task["workers"]},
                                 {"one": first_status, "two": "running"})
                self.assertEqual(first["cwd"], str(self.cwd))
                self.assertEqual(first["archive_cwd"], str(self.cwd))
                self.assertEqual(Path(first["log_file"]).parent, self.archive / "runs")
                self.assertEqual(request["cwd"], first["execution_cwd"])
                self.assertEqual(request["argv"][:3], ["exec", "-C", first["worktree_path"]])
                self.assertIn("parent instructions", request["prompt"])
                self.assertEqual(store.workspace_key_for_cwd(self.cwd)[0], first["workspace_key"])
                self.assertEqual(list(self.archive.parent.iterdir()), [self.archive])
                live, = store.read_live_runs(self.key)
                self.assertEqual(live["worker_id"], "two")
                self.assertIn("+two", store.extract_file_diff(self.key, "a.txt", "race", live["run_id"])["raw_diff"])
                self.assertIn("+one", store.extract_file_diff(self.key, "a.txt", "race", first["run_id"])["raw_diff"])
            finally:
                for lane in jobs:
                    (self.root / f"{lane}.release").touch()
            second, _ = jobs["two"].result(timeout=20)
        self.assertNotEqual(first["worktree_path"], second["worktree_path"])
        self.assertEqual(self.file.read_text(), "parent\n")
        task, = store.load_tasks(self.key)
        self.assertEqual((task["phase"], task["active_actor"]), ("reviewing", "antigravity"))
        self.assertEqual((task["codex_session_id"], task["changed_files"]), (self.source, []))
        self.assertFalse(task.get("file_changes"))
        self.assertEqual(task["round_num"], 2)
        self.assertFalse(store.read_live_runs(self.key))
        for summary, expected in ((first, first_status), (second, second_status)):
            worker, = [w for w in task["workers"] if w["worker_id"] == summary["worker_id"]]
            done, = [e for e in task["events"] if e["kind"] == "codex_done" and e["run_id"] == worker["run_id"]]
            self.assertEqual(worker["status"], expected)
            self.assertEqual(done["structured_status"], expected)
            self.assertEqual(summary["structured_status"], expected)
            self.assertEqual("申请审查" in done["title"], expected == "request_review")
            self.assertTrue(worker["dirty"])
            self.assertEqual(worker["changed_files"], ["a.txt"])
            for key in ("worker_id", "session_id", "worktree_path", "worktree_branch", "base_commit",
                        "commits_ahead", "dirty", "diff_stat", "file_changes", "changed_files", "status"):
                self.assertEqual(summary[key], worker[key])
                self.assertEqual(done[key], worker[key])

    def test_invalid_worker_labels_leave_no_task_or_checkout(self):
        branches = self.git("branch", "--list")
        checkouts = self.git("worktree", "list", "--porcelain")
        for mode in ("run", "resume", "fork"):
            args = [mode, "--prompt", "brief"]
            if mode != "run":
                args.extend(["--session", self.source])
            with self.subTest(mode=mode):
                proc = self.cli(*args, "--worker-label", "候选", ok=False)
                self.assertIn("--worker-label requires --isolated-worker", proc.stderr)
        for value in ("", " \t\n", "\x01\x7f", "甲" * 33, "\ud800"):
            with self.subTest(value=value), redirect_stderr(StringIO()) as err:
                code = codex_bridge.main(["run", "--cwd", str(self.cwd), "--prompt", "brief",
                                          "--isolated-worker", "one", "--worker-label", value])
                self.assertEqual(code, 1)
                self.assertIn("worker_label", err.getvalue())
        self.assertEqual(store.load_tasks(self.key), [])
        self.assertFalse((store.get_data_root() / "worktrees").exists())
        self.assertEqual(self.git("branch", "--list"), branches)
        self.assertEqual(self.git("worktree", "list", "--porcelain"), checkouts)

    def test_worker_label_lifecycle(self):
        """Observe both live files from the child before the bridge retires its snapshot."""
        for lane, initial, label in (("one", ("run",), "后端 协议"),
                                     ("two", ("fork", "--session", self.source), "候选 方案")):
            for command, flags, expected in (
                (initial, ("--worker-label", " " + label.replace(" ", "\t\x1f") + " "), label),
                (("resume", "--last"), (), label),
                (("resume", "--last"), ("--worker-label", "复核"), "复核"),
            ):
                with self.subTest(lane=lane, command=command, flags=flags):
                    summary = self.root / "summary.json"
                    proc = self.cli(*command, "--no-live-control", "--task-id", "race", "--prompt", "test",
                                    "--isolated-worker", lane, *flags, "--json-summary", summary,
                                    LANE=lane, CAPTURE_LIVE=str(self.archive))
                    self.assertIn(f"worker_id        : {lane}\nworker_label     : {expected}\n", proc.stdout)
                    record = json.loads(summary.read_text())
                    request = json.loads((self.root / f"{lane}.request").read_text())
                    self.assertNotIn("--worker-label", request["argv"])
                    self.assertTrue(request["live"]["running"])
                    self.assertEqual(request["snapshot"], request["live"])
                    self.assertEqual(store.read_live_runs(self.key), [])
                    task, = store.load_tasks(self.key)
                    worker = next(w for w in task["workers"] if w["worker_id"] == lane)
                    start, done = task["events"][-2:]
                    self.assertEqual((start["kind"], done["kind"]), ("dispatch" if command == initial
                                                                       else "review_fix", "codex_done"))
                    card = store.summarize_task_card(task)
                    projected = next(w for w in card["workers"] if w["worker_id"] == lane)
                    self.assertEqual((projected["base_commit"], projected["base_ref"]), (self.head, "HEAD"))
                    self.assertNotIn("file_changes", projected)
                    for item in (record, request["live"], store.read_live_status(self.key), worker,
                                 start, done, projected):
                        self.assertEqual((item["worker_id"], item["worker_label"], item["run_id"]),
                                         (lane, expected, record["run_id"]))
                    rows = json.loads(self.cli("worktree", "list", "--json").stdout)
                    self.assertEqual(next(r["worker_label"] for r in rows if r["worker_id"] == lane), expected)
            history = store.repair_and_enrich_task(task)["events"]
            self.assertEqual([e["worker_label"] for e in history if e["worker_id"] == lane],
                             [label] * 4 + ["复核"] * 2)

    def test_unlabeled_worker_omits_optional_fields(self):
        record, request = self.run_lane("one", "run", "--prompt", "test", CAPTURE_LIVE=str(self.archive))
        task, = store.load_tasks(self.key)
        for item in (record, request["live"], request["snapshot"], store.read_live_status(self.key),
                     task["workers"][0], store.summarize_task_card(task)["workers"][0], *task["events"]):
            self.assertNotIn("worker_label", item)
        row, = json.loads(self.cli("worktree", "list", "--json").stdout)
        self.assertIsNone(row["worker_label"])
        self.assertIn("one  completed", self.cli("worktree", "list").stdout)
        self.assertNotIn("worker_label", json.loads(self.cli("worktree", "diff", "--worker", "one", "--json").stdout))

    def test_resume_and_invalid_combinations(self):
        """Resolve an exact worker UUID, never the global last session or parent task"""
        store.upsert_task_event(cwd=self.cwd, task_id="race", codex_session_id=self.source)
        args = ("--task-id", "race", "--isolated-worker", "one", "--prompt", "brief")
        proc = self.cli("resume", *args, "--last", ok=False)
        self.assertIn("--session", proc.stderr)
        for mode in ("run", "resume", "fork"):
            proc = self.cli(mode, *args, "--worktree", ok=False)
            self.assertIn("--isolated-worker", proc.stderr)
        self.assertFalse((store.get_data_root() / "worktrees").exists())
        record, request = self.run_lane("one", "resume", "--session", self.child, "--prompt", "start")
        self.assertEqual(request["argv"][:4], ["exec", "-C", record["worktree_path"], "resume"])
        self.assertEqual(request["cwd"], record["worktree_path"])
        self.assertIn(self.child, request["argv"])
        second, request = self.run_lane("one", "resume", "--last", "--prompt", "next")
        self.assertIn(self.child, request["argv"])
        self.assertNotIn("--last", request["argv"])
        self.assertEqual(second["worktree_path"], record["worktree_path"])
        self.assertEqual(store.load_tasks(self.key)[0]["codex_session_id"], self.source)

    def test_fork_sessions_and_handoffs(self):
        """Only a concrete task session can supply --last, and a fork records the new thread"""
        store.upsert_task_event(cwd=self.cwd, task_id="race", codex_session_id=self.source)
        self.cli("fork", "--last", "--isolated-worker", "one", "--prompt", "brief", ok=False)
        for lane, source, answer, phase in (
            ("one", ("--session", self.source), "need_clarification", "clarifying"),
            ("two", ("--last",), "blocked", "blocked"),
        ):
            record, request = self.run_lane(lane, "fork", *source, "--prompt", "brief", "--schema", "run",
                                            ANSWER=answer)
            self.assertEqual(request["argv"][:4], ["exec", "-C", record["worktree_path"], "fork"])
            self.assertIn(self.source, request["argv"])
            self.assertNotIn("--last", request["argv"])
            self.assertEqual(request["prompt"], "brief")
            self.assertEqual(record["source_session_id"], self.source)
            self.assertEqual(record["session_id"], self.child)
            self.assertEqual(record["next_phase"], phase)
            self.assertEqual(store.load_tasks(self.key)[0]["phase"], phase)
        self.cli("fork", "--last")
        request = json.loads((self.root / "one.request").read_text())
        self.assertEqual(request["argv"][:4], ["exec", "-C", str(self.cwd), "fork"])
        self.assertIn(self.source, request["argv"])
        self.assertNotIn("-", request["argv"])

    def test_worktree_cli_roundtrip(self):
        """Refresh committed changes, guard expected HEAD and update a single lane after success"""
        record, _ = self.run_lane("one", "run", "--prompt", "implement", "--base-ref", self.head,
                                  "--worker-label", "合并候选", EDIT="1")
        path = Path(record["worktree_path"])
        self.git("-C", path, "commit", "-qam", "approved")

        def action(name, *args, ok=True):
            worker = () if name == "list" else ("--worker", "one")
            return json.loads(self.cli("worktree", name, *worker, "--task-id", "race", "--json", *args,
                                       ok=ok).stdout)

        row, = action("list")
        self.assertIn("one (合并候选)  completed", self.cli("worktree", "list").stdout)
        self.assertEqual((row["dirty"], row["commits_ahead"], row["exists"]), (False, 1, True))
        diff = action("diff")
        self.assertEqual(diff["changed_files"], ["a.txt"])
        self.assertIn("a.txt", diff["diff_stat"])
        self.assertIn("error", action("merge", "--expected-head", "stale", ok=False))
        pre_merge = store.load_tasks(self.key)[0]["workers"][0]
        self.assertEqual((pre_merge["status"], pre_merge["dirty"], pre_merge["commits_ahead"]), ("completed", True, 0))
        merged = action("merge", "--expected-head", self.head, "--ff-only")
        self.assertEqual(merged["merged_head"], row["head"])
        self.assertEqual(self.file.read_text(), "one\n")
        after_merge = store.load_tasks(self.key)[0]["workers"][0]
        self.assertEqual((after_merge["status"], after_merge["dirty"], after_merge["commits_ahead"]),
                         ("merged", False, 1))
        cleanup = action("cleanup", "--delete-branch")
        self.assertTrue(cleanup["removed"])
        self.assertFalse(path.exists())
        after_cleanup = store.load_tasks(self.key)[0]["workers"][0]
        self.assertEqual((after_cleanup["status"], after_cleanup["dirty"], after_cleanup["commits_ahead"]),
                         ("merged", False, 1))
        self.assertIs(after_cleanup["worktree_removed"], True)
        removed, = action("list")
        self.assertFalse(removed["exists"])
        self.assertTrue(removed["worktree_removed"])
        for item in (row, diff, pre_merge, merged, after_merge, cleanup, after_cleanup, removed):
            self.assertEqual(item["worker_label"], "合并候选")

    def test_live_fork_and_pre_dispatch_fallback(self):
        """Live control receives the child UUID and checkout, with no second fork on retry"""
        summary = self.root / "summary.json"
        args = ["fork", "--cwd", str(self.cwd), "--task-id", "race", "--isolated-worker", "one",
                "--session", self.source, "--prompt", "next", "--json-summary", str(summary)]
        with patch.object(live_bus.LiveTurn, "run", side_effect=live_bus.PreDispatchTransportError("offline")) as run, \
                redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            self.assertEqual(codex_bridge.main(args), 0)
        record = json.loads(summary.read_text())
        path = Path(record["worktree_path"])
        self.assertEqual(run.call_args.args[1:4], (path, self.key, "next"))
        self.assertEqual(run.call_args.args[6], self.child)
        request = json.loads((self.root / "one.request").read_text())
        self.assertEqual(request["argv"][:4], ["exec", "-C", str(path), "resume"])
        self.assertIn(self.child, request["argv"])
        self.assertNotIn(self.source, request["argv"])
        self.assertEqual((record["mode"], record["session_id"]), ("fork", self.child))

    def test_snapshot_failure_does_not_claim_clean_worker(self):
        """Checked Git failures leave a blocked record instead of a phantom running worker"""
        summary = self.root / "summary.json"
        args = ["run", "--no-live-control", "--cwd", str(self.cwd), "--isolated-worker", "one", "--prompt", "edit",
                "--json-summary", str(summary)]
        with patch.object(wt, "diff_worktree", side_effect=RuntimeError("unavailable")), \
                redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            self.assertEqual(codex_bridge.main(args), 1)
        row = json.loads(summary.read_text())
        self.assertEqual(row["snapshot_error"], "unavailable")
        self.assertIsNone(row["dirty"])
        self.assertEqual(row["next_phase"], "blocked")
        self.assertEqual(store.load_tasks(self.key)[0]["workers"][0]["status"], "failed")
        self.assertEqual(store.read_live_runs(self.key), [])


class WorktreeLiveTests(FakeAppServer, GitSandbox):
    """Validate real app-server stdio requests independently of filesystem socket permissions"""

    def test_run_and_resume_control_in_worker(self):
        """Both the app-server child and each thread and turn must use the external checkout"""
        for mode, method in (("run", "thread/start"), ("resume", "thread/resume")):
            args = [mode, "--cwd", str(self.cwd), "--task-id", "race", "--isolated-worker", "live",
                    "--prompt", "implement", "--json-summary", str(self.summary)]
            with self.isolated_listener(), redirect_stdout(StringIO()):
                self.assertEqual(codex_bridge.main(args), 0)
            record = json.loads(self.summary.read_text())
            self.assertEqual(record["cwd"], str(self.cwd))
            self.assertEqual(record["workspace_key"], self.key)
            self.assertEqual(record["session_id"], self.thread_id)
            thread, turn = [p for p in self.packets() if p.get("method") in (method, "turn/start")][-2:]
            self.assertEqual(thread["method"], method)
            self.assertEqual(thread["params"]["cwd"], record["worktree_path"])
            self.assertEqual(turn["params"]["cwd"], record["worktree_path"])
            self.assertNotEqual(record["worktree_path"], str(self.cwd))
        self.assertEqual(thread["params"]["threadId"], self.thread_id)
        self.assert_reaped()
