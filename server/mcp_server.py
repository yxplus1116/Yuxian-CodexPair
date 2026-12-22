#!/usr/bin/env python3
"""Zero-dependency MCP App stdio server for Codex Pair.

Exposes:
- Resource `ui://codex-pair/dashboard.html` (MIME `text/html;profile=mcp-app`)
- Tool `open_codex_pair` (model + app; aux_pane & global entrypoints)
  Antigravity calls this to auto-open/update the right side-pane live dashboard
  and log planning/approval/review/completion milestones into the timeline.
- Tool `codex_pair_playbook` for approved notes and pending model proposals.
- App-only tools (`visibility: ["app"]`) for live polling, full historical
  task timeline replay, archived files and user management of playbook rules.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

SERVER_DIR = Path(__file__).resolve().parent
PLUGIN_ROOT = SERVER_DIR.parent
sys.path.insert(0, str(SERVER_DIR))

import live_bus  # noqa: E402
import pair_store  # noqa: E402


APP_URI = "ui://codex-pair/dashboard.html"
APP_MIME = "text/html;profile=mcp-app"
DEFAULT_HTML_PATH = PLUGIN_ROOT / "assets" / "dashboard.html"


def _load_app_html() -> str:
    override = os.environ.get("CODEX_PAIR_APP_HTML")
    path = Path(override) if override else DEFAULT_HTML_PATH
    if not path.is_file():
        return (
            "<!doctype html><html><body style='font-family:system-ui;padding:24px'>"
            "<h3>YuXian &amp; Codex UI asset missing</h3>"
            f"<p>Expected HTML file at: <code>{path}</code></p>"
            "</body></html>"
        )
    return path.read_text(encoding="utf-8")


TOOLS_SPEC: list[dict[str, Any]] = [
    {
        "name": "open_codex_pair",
        "title": "YuXian & Codex",
        "description": (
            "Open or update the Codex Pair live collaboration dashboard in the side pane "
            "and record the current Antigravity <-> Codex phase/milestone into the task timeline. "
            "All parameters are optional; calling with {} opens the latest live & history view."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "cwd": {
                    "type": "string",
                    "description": "Absolute path to the target project workspace.",
                },
                "task_id": {
                    "type": "string",
                    "description": "Optional explicit task ID to update.",
                },
                "antigravity_model": {
                    "type": "string",
                    "description": "Host model name when supplied by Antigravity.",
                },
                "effort_override": {
                    "type": "string",
                    "description": "Task-specific Codex reasoning effort, or default to clear the override.",
                },
                "start_new_task": {
                    "type": "boolean",
                    "description": "Set true when beginning a brand-new user request in the same workspace.",
                },
                "title": {
                    "type": "string",
                    "description": "Short task title shown on the dashboard and history timeline.",
                },
                "track": {
                    "type": "string",
                    "enum": ["track_a", "track_b"],
                    "description": "track_a (small direct execution) or track_b (large plan-then-approve).",
                },
                "collab_mode": {
                    "type": "string",
                    "enum": list(pair_store.COLLAB_MODES),
                    "description": (
                        "Collaboration orchestration mode: standard, council (dual-model debate), "
                        "or review (Codex reverse review)."
                    ),
                },
                "collab_depth": {
                    "type": "string",
                    "enum": list(pair_store.COLLAB_DEPTHS),
                    "description": "Optional collaboration depth. Omit to keep the task's current depth.",
                },
                "phase": {
                    "type": "string",
                    "enum": [*pair_store.OPEN_PHASES, "done", "blocked"],
                    "description": "Current pipeline stage.",
                },
                "active_actor": {
                    "type": "string",
                    "enum": ["antigravity", "codex", "user", "idle"],
                    "description": "Who currently holds the baton.",
                },
                "milestone": {
                    "type": "string",
                    "description": "Current milestone label (e.g., 'Milestone 1/3: Extract auth interface').",
                },
                "summary": {
                    "type": "string",
                    "description": "Concise current status summary shown in the live stage card.",
                },
                "event_kind": {
                    "type": "string",
                    "enum": [
                        "plan",
                        "consult",
                        "approval",
                        "dispatch",
                        "clarify",
                        "review",
                        "cross_review",
                        "review_fix",
                        "completed",
                        "blocked",
                    ],
                    "description": "Optional timeline event kind to record.",
                },
                "event_title": {
                    "type": "string",
                    "description": "Optional timeline event heading.",
                },
                "event_detail": {
                    "type": "string",
                    "description": "Optional timeline event detail (plan highlights, review findings, test verdict).",
                },
                "round_num": {
                    "type": "integer",
                    "description": "Current implementation/review round number.",
                },
                "max_rounds": {
                    "type": "integer",
                    "description": "Circuit-breaker max rounds (default 3).",
                },
                "git_branch": {
                    "type": "string",
                    "description": "Active git branch name.",
                },
                "changed_files": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "List of created or modified relative file paths.",
                },
            },
        },
        "_meta": {
            "ui": {"resourceUri": APP_URI},
            "ui/resourceUri": APP_URI,
            "com.google.antigravity/ui": {
                "entrypoints": [
                    {"type": "aux_pane", "title": "YuXian & Codex"},
                    {"type": "global", "title": "YuXian & Codex"},
                ]
            },
        },
    },
    {
        "name": "codex_pair_get_state",
        "title": "Get Codex Pair Live State",
        "description": "App-only polling endpoint returning active stage, live log tail, and history cards.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "workspace_key": {"type": "string"},
            },
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "codex_pair_get_task_detail",
        "title": "Get Full Task Timeline Detail",
        "description": "App-only endpoint returning full multi-round timeline for a specific historical task.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "workspace_key": {"type": "string"},
                "task_id": {"type": "string"},
            },
            "required": ["workspace_key", "task_id"],
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "codex_pair_get_file_diff",
        "title": "Get Codex Pair File Diff",
        "description": "App-only structured diff for one workspace-relative file in an archived or live run.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "workspace_key": {"type": "string"},
                "file_path": {"type": "string"},
                "task_id": {"type": "string"},
                "run_id": {"type": "string"},
            },
            "required": ["workspace_key", "file_path"],
            "additionalProperties": False,
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "codex_pair_get_artifact",
        "title": "Read Archived Prompt, Log, or Report",
        "description": "App-only endpoint to safely read an archived prompt, run log, or Codex final report.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "max_chars": {"type": "integer"},
            },
            "required": ["path"],
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "codex_pair_reset_live",
        "title": "Reset Stale Live Status",
        "description": "App-only endpoint to clear a stuck live running indicator for a workspace.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "workspace_key": {"type": "string"},
            },
            "required": ["workspace_key"],
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "codex_pair_steer_run",
        "title": "Steer Active Codex Run",
        "description": "App-only guidance for a running turn started with --live-control.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "workspace_key": {"type": "string"},
                "message": {"type": "string", "minLength": 1, "maxLength": live_bus.MESSAGE_LIMIT},
                "run_id": {"type": "string"},
            },
            "required": ["workspace_key", "message"],
            "additionalProperties": False,
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "codex_pair_stop_run",
        "title": "Interrupt Active Codex Run",
        "description": "App-only request to gracefully interrupt a turn started with --live-control.",
        "inputSchema": {
            "type": "object",
            "properties": {"workspace_key": {"type": "string"}, "run_id": {"type": "string"}},
            "required": ["workspace_key"],
            "additionalProperties": False,
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "codex_pair_get_playbook",
        "title": "Get Workspace Playbook",
        "description": "App-only list of approved notes and pending proposals for the selected workspace.",
        "inputSchema": {
            "type": "object",
            "properties": {"workspace_key": {"type": "string"}},
            "required": ["workspace_key"],
            "additionalProperties": False,
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "codex_pair_save_playbook_item",
        "title": "Save Workspace Playbook Rule",
        "description": "App-only user edit or approval. New saves are enabled unless explicitly marked pending.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "workspace_key": {"type": "string"},
                "item_id": {"type": "string"},
                "category": {"type": "string", "enum": list(pair_store.PLAYBOOK_CATEGORIES)},
                "rule": {"type": "string"},
                "enabled": {"type": "boolean"},
                "status": {"type": "string", "enum": list(pair_store.PLAYBOOK_STATUSES)},
                "source_task_id": {"type": "string"},
            },
            "required": ["workspace_key", "category", "rule"],
            "additionalProperties": False,
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "codex_pair_delete_playbook_item",
        "title": "Delete Workspace Playbook Rule",
        "description": "App-only removal of a selected workspace playbook item.",
        "inputSchema": {
            "type": "object",
            "properties": {"workspace_key": {"type": "string"}, "item_id": {"type": "string"}},
            "required": ["workspace_key", "item_id"],
            "additionalProperties": False,
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "codex_pair_playbook",
        "title": "Workspace Playbook",
        "description": (
            "Read the workspace playbook summary and approved rules or propose a pending project rule "
            "for explicit user approval in the Codex Pair side pane."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "cwd": {"type": "string"},
                "action": {"type": "string", "enum": ["list", "propose"], "default": "list"},
                "category": {"type": "string", "enum": list(pair_store.PLAYBOOK_CATEGORIES)},
                "rule": {"type": "string", "description": "Required when proposing a rule."},
                "source_task_id": {"type": "string"},
            },
            "required": ["cwd"],
            "additionalProperties": False,
        },
    },
]


def _handle_open_codex_pair(args: dict[str, Any]) -> dict[str, Any]:
    cwd = args.get("cwd")
    has_update = any(
        args.get(k) is not None
        for k in (
            "title",
            "collab_mode",
            "collab_depth",
            "phase",
            "active_actor",
            "summary",
            "antigravity_model",
            "effort_override",
            "event_kind",
            "event_title",
            "event_detail",
            "start_new_task",
        )
    )
    wkey: str | None = None
    updated_task: dict[str, Any] | None = None

    if cwd and has_update:
        event_obj = None
        if args.get("event_kind") or args.get("event_title") or args.get("event_detail"):
            event_kind = args.get("event_kind") or "plan"
            actor = args.get("active_actor") or "antigravity"
            if event_kind == "plan":
                actor = "antigravity"
            elif event_kind == "approval":
                actor = "user"
            event_obj = {
                "actor": actor,
                "kind": event_kind,
                "title": args.get("event_title") or args.get("summary") or "阶段更新",
                "detail": args.get("event_detail") or "",
            }
        updated_task = pair_store.upsert_task_event(
            cwd=cwd,
            task_id=args.get("task_id"),
            title=args.get("title"),
            track=args.get("track"),
            collab_mode=args.get("collab_mode"),
            collab_depth=args.get("collab_depth"),
            phase=args.get("phase"),
            active_actor=args.get("active_actor"),
            milestone=args.get("milestone"),
            summary=args.get("summary"),
            antigravity_model=args.get("antigravity_model"),
            effort_override=args.get("effort_override"),
            round_num=args.get("round_num"),
            max_rounds=args.get("max_rounds"),
            git_branch=args.get("git_branch"),
            changed_files=args.get("changed_files"),
            event=event_obj,
            start_new_task=bool(args.get("start_new_task")),
        )
        wkey = updated_task["workspace_key"]
        # Sync non-running live status when Antigravity updates phases
        live = pair_store.read_live_status(wkey)
        if not live.get("running"):
            pair_store.write_live_status(
                wkey,
                {
                    "running": False,
                    "task_id": updated_task["task_id"],
                    **pair_store.effort_settings(updated_task.get("effort_override")),
                    "phase": updated_task.get("phase"),
                    "active_actor": updated_task.get("active_actor"),
                    "last_action": updated_task.get("summary") or "",
                },
            )
    elif cwd:
        wkey, _, _ = pair_store.ensure_workspace(cwd)

    state = pair_store.build_dashboard_state(filter_workspace_key=wkey)
    if updated_task:
        text = (
            f"Codex Pair dashboard updated: task={updated_task['task_id']} "
            f"phase={updated_task.get('phase')} actor={updated_task.get('active_actor')} "
            f"title={updated_task.get('title')}"
        )
    else:
        act = state.get("active_task")
        text = (
            f"Codex Pair dashboard opened ({state['stats']['total_tasks']} archived tasks"
            + (f", active={act.get('title')} [{act.get('phase')}]" if act else "")
            + ")."
        )

    return {
        "content": [{"type": "text", "text": text}],
        "structuredContent": state,
        "isError": False,
    }


def _handle_get_state(args: dict[str, Any]) -> dict[str, Any]:
    wkey = args.get("workspace_key") or None
    state = pair_store.build_dashboard_state(filter_workspace_key=wkey)
    return {
        "content": [{"type": "text", "text": "ok"}],
        "structuredContent": state,
        "isError": False,
    }


def _handle_get_task_detail(args: dict[str, Any]) -> dict[str, Any]:
    wkey = str(args.get("workspace_key") or "")
    tid = str(args.get("task_id") or "")
    tasks = pair_store.load_tasks(wkey)
    found = next((t for t in tasks if t.get("task_id") == tid), None)
    if not found:
        return {
            "content": [{"type": "text", "text": f"Task not found: {tid}"}],
            "structuredContent": {"error": f"Task not found: {tid}"},
            "isError": True,
        }

    # Enrich each run event with compact previews (full log still loadable on demand)
    enriched = pair_store.repair_and_enrich_task(found, shared=pair_store.shared_sessions(tasks))
    for event in enriched["events"]:
        for artifact in ("prompt", "last_message", "result"):
            path = event.get(f"{artifact}_file")
            if not path:
                continue
            ok, txt, trunc = pair_store.safe_read_artifact(path, max_chars=16000)
            if ok:
                event[f"{artifact}_preview"] = txt
                event[f"{artifact}_truncated"] = trunc

    return {
        "content": [{"type": "text", "text": f"Loaded task {tid}"}],
        "structuredContent": {"task": enriched},
        "isError": False,
    }


def _handle_get_file_diff(args: dict[str, Any]) -> dict[str, Any]:
    """Reject unexpected fields even if the client skips MCP schema validation."""
    try:
        if set(args) - {"workspace_key", "file_path", "task_id", "run_id"} or not all(
            isinstance(value, str) for value in args.values()
        ):
            raise ValueError("Invalid file diff arguments")
        diff = pair_store.extract_file_diff(
            args.get("workspace_key", ""), args.get("file_path", ""), args.get("task_id"), args.get("run_id")
        )
    except (ValueError, OSError, RuntimeError) as exc:
        message = str(exc) if isinstance(exc, (ValueError, FileNotFoundError)) else "Cannot load file diff"
        return {"content": [{"type": "text", "text": message}], "structuredContent": {"error": message},
                "isError": True}
    return {"content": [{"type": "text", "text": "loaded"}], "structuredContent": diff, "isError": False}


def _handle_get_artifact(args: dict[str, Any]) -> dict[str, Any]:
    path = str(args.get("path") or "")
    max_chars = int(args.get("max_chars") or 120000)
    max_chars = max(1000, min(max_chars, 300000))
    ok, text, truncated = pair_store.safe_read_artifact(path, max_chars=max_chars)
    if not ok:
        return {
            "content": [{"type": "text", "text": text}],
            "structuredContent": {"error": text},
            "isError": True,
        }
    return {
        "content": [{"type": "text", "text": "loaded"}],
        "structuredContent": {
            "path": path,
            "content": text,
            "truncated": truncated,
        },
        "isError": False,
    }


def _handle_reset_live(args: dict[str, Any]) -> dict[str, Any]:
    wkey = str(args.get("workspace_key") or "")
    if wkey:
        previous = pair_store.read_live_status(wkey)
        pair_store.clear_live_runs(wkey)
        pair_store.write_live_status(
            wkey,
            {
                "running": False,
                **pair_store.effort_settings(previous.get("effort_override")),
                "active_actor": "idle",
                "phase": "done",
                "last_action": "已手动重置实时状态",
            },
        )
    state = pair_store.build_dashboard_state(filter_workspace_key=wkey or None)
    return {
        "content": [{"type": "text", "text": "reset"}],
        "structuredContent": state,
        "isError": False,
    }


def _validate_flat_args(name: str, args: dict[str, Any], subject: str) -> None:
    """Check required fields, types, enums and extra keys even if a client skips validation"""
    schema = next(tool["inputSchema"] for tool in TOOLS_SPEC if tool["name"] == name)
    if not isinstance(args, dict):
        raise ValueError(f"Expected {subject} arguments as an object")
    for key in schema["required"]:
        if key not in args:
            raise ValueError(f"Missing {key}")
    for key, value in args.items():
        field = schema["properties"].get(key)
        if field is None:
            raise ValueError(f"Unexpected {subject} argument {key!r}")
        expected = bool if field["type"] == "boolean" else str
        if not isinstance(value, expected) or ("enum" in field and value not in field["enum"]):
            raise ValueError(f"Invalid {key}")


def _handle_control(name: str, action: str, args: dict[str, Any]) -> dict[str, Any]:
    """Resolve only registered runs and keep socket addresses out of MCP results"""
    try:
        _validate_flat_args(name, args, "live control")
        reply = live_bus.control_run(args["workspace_key"], action, run_id=args.get("run_id"),
                                     message=args.get("message"))
        data = {k: reply[k] for k in ("ok", "accepted", "status", "detail", "run_id")}
    except (ValueError, OSError, RuntimeError) as exc:
        if isinstance(exc, TimeoutError):
            detail = "Live control timed out. Check the run before retrying."
        elif isinstance(exc, OSError):
            detail = "Cannot connect to the live control socket. Check that the run is active."
        else:
            detail = str(exc)
        data = {"ok": False, "accepted": False, "status": "error", "detail": detail,
                "run_id": args.get("run_id") if isinstance(args, dict) else None}
    return {"content": [{"type": "text", "text": data["detail"]}], "structuredContent": data,
            "isError": not (data["ok"] and data["accepted"])}


def _handle_steer_run(args: dict[str, Any]) -> dict[str, Any]:
    """Forward a user's mid-turn instructions through the verified run socket"""
    return _handle_control("codex_pair_steer_run", "steer", args)


def _handle_stop_run(args: dict[str, Any]) -> dict[str, Any]:
    """Request interruption of the selected turn without sending a process signal"""
    return _handle_control("codex_pair_stop_run", "interrupt", args)


def _validate_playbook_args(name: str, args: dict[str, Any]) -> None:
    """Require registered archives for workspace-key playbook tools"""
    _validate_flat_args(name, args, "playbook")
    if "workspace_key" in args:
        # Only the cwd-based tool registers workspaces. App edits target a registered archive.
        pair_store._workspace_cwd(args["workspace_key"])


def _playbook_error(exc: Exception) -> dict[str, Any]:
    """Report validation failures to the caller without exposing local filesystem errors"""
    message = str(exc) if isinstance(exc, ValueError) else "Cannot access the workspace playbook"
    return {"content": [{"type": "text", "text": message}], "structuredContent": {"error": message},
            "isError": True}


def _playbook_result(text: str, **data: Any) -> dict[str, Any]:
    """Return compact text alongside the playbook payload for this caller"""
    return {"content": [{"type": "text", "text": text}], "structuredContent": data, "isError": False}


def _app_playbook_snapshot(workspace_key: str, **changes: Any) -> dict[str, Any]:
    """Refresh the side pane from a single snapshot, including pending items"""
    items = pair_store.load_playbook(workspace_key)
    return _playbook_result("ok", workspace_key=workspace_key, items=items,
                            summary=pair_store.playbook_counts(items), **changes)


def _handle_get_playbook(args: dict[str, Any]) -> dict[str, Any]:
    """Load all notes for user review in the side pane"""
    try:
        _validate_playbook_args("codex_pair_get_playbook", args)
        return _app_playbook_snapshot(args["workspace_key"])
    except (ValueError, OSError, RuntimeError) as exc:
        return _playbook_error(exc)


def _handle_save_playbook_item(args: dict[str, Any]) -> dict[str, Any]:
    """Apply a user save, preferring explicit status over the optional enabled toggle"""
    try:
        _validate_playbook_args("codex_pair_save_playbook_item", args)
        wkey = args["workspace_key"]
        status = args.get("status", "enabled" if args.get("enabled", True) else "pending")
        item = pair_store.upsert_playbook_item(
            wkey, item_id=args.get("item_id"), category=args["category"], rule=args["rule"],
            status=status, provenance="user", source_task_id=args.get("source_task_id"),
        )
        return _app_playbook_snapshot(wkey, item=item)
    except (ValueError, OSError, RuntimeError) as exc:
        return _playbook_error(exc)


def _handle_delete_playbook_item(args: dict[str, Any]) -> dict[str, Any]:
    """Delete the user's selection and return the remaining workspace notes"""
    try:
        _validate_playbook_args("codex_pair_delete_playbook_item", args)
        wkey = args["workspace_key"]
        deleted = pair_store.delete_playbook_item(wkey, args["item_id"])
        return _app_playbook_snapshot(wkey, deleted=deleted)
    except (ValueError, OSError, RuntimeError) as exc:
        return _playbook_error(exc)


def _handle_playbook(args: dict[str, Any]) -> dict[str, Any]:
    """Limit model access to reading approved notes and proposing pending ones"""
    try:
        _validate_playbook_args("codex_pair_playbook", args)
        if not args["cwd"].strip():
            raise ValueError("A non-empty cwd is required")
        wkey, _, _ = pair_store.ensure_workspace(args["cwd"])
        if args.get("action", "list") == "propose":
            item = pair_store.upsert_playbook_item(
                wkey, category=args.get("category", "convention"), rule=args.get("rule", ""),
                provenance="model", status="pending", source_task_id=args.get("source_task_id"),
            )
            text = "Rule queued as pending for user activation in the Codex Pair side pane."
            if item["enabled"]:
                text = "This rule is already enabled. No changes were made."
            return _playbook_result(text, workspace_key=wkey, item=item)

        items = pair_store.load_playbook(wkey)
        enabled = [item for item in items if item["status"] == "enabled"]
        pending = len(items) - len(enabled)
        lines = [f"Workspace Playbook has {len(enabled)} enabled rules and {pending} pending."]
        lines.extend(pair_store.format_playbook_bullet(item) for item in enabled)
        return _playbook_result("\n".join(lines), workspace_key=wkey, items=enabled, pending_count=pending)
    except (ValueError, OSError, RuntimeError) as exc:
        return _playbook_error(exc)


TOOL_HANDLERS = {
    "open_codex_pair": _handle_open_codex_pair,
    "codex_pair_get_state": _handle_get_state,
    "codex_pair_get_task_detail": _handle_get_task_detail,
    "codex_pair_get_file_diff": _handle_get_file_diff,
    "codex_pair_get_artifact": _handle_get_artifact,
    "codex_pair_reset_live": _handle_reset_live,
    "codex_pair_steer_run": _handle_steer_run,
    "codex_pair_stop_run": _handle_stop_run,
    "codex_pair_get_playbook": _handle_get_playbook,
    "codex_pair_save_playbook_item": _handle_save_playbook_item,
    "codex_pair_delete_playbook_item": _handle_delete_playbook_item,
    "codex_pair_playbook": _handle_playbook,
}


def send_response(msg: dict[str, Any]) -> None:
    line = json.dumps(msg, ensure_ascii=False, separators=(",", ":"))
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def handle_message(req: dict[str, Any]) -> None:
    method = req.get("method")
    req_id = req.get("id")
    params = req.get("params") or {}

    # Notifications have no id -> never reply
    if req_id is None:
        return

    try:
        if method == "initialize":
            client_proto = params.get("protocolVersion") or "2025-03-26"
            send_response(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": client_proto,
                        "capabilities": {
                            "tools": {"listChanged": False},
                            "resources": {"subscribe": False, "listChanged": False},
                        },
                        "serverInfo": {
                            "name": "codex-pair",
                            "version": "1.0.0",
                        },
                    },
                }
            )
            return

        if method == "ping":
            send_response({"jsonrpc": "2.0", "id": req_id, "result": {}})
            return

        if method == "tools/list":
            send_response({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS_SPEC}})
            return

        if method == "tools/call":
            name = params.get("name")
            arguments = params.get("arguments") or {}
            handler = TOOL_HANDLERS.get(name)
            if handler is None:
                send_response(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32601, "message": f"Unknown tool: {name}"},
                    }
                )
                return
            result = handler(arguments)
            send_response({"jsonrpc": "2.0", "id": req_id, "result": result})
            return

        if method == "resources/list":
            send_response(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "resources": [
                            {
                                "uri": APP_URI,
                                "name": "YuXian & Codex Dashboard",
                                "description": (
                                    "Live Antigravity <-> Codex collaboration stage and "
                                    "full historical task timeline viewer."
                                ),
                                "mimeType": APP_MIME,
                                "_meta": {"ui": {"prefersBorder": False}},
                            }
                        ]
                    },
                }
            )
            return

        if method == "resources/templates/list":
            send_response({"jsonrpc": "2.0", "id": req_id, "result": {"resourceTemplates": []}})
            return

        if method == "prompts/list":
            send_response({"jsonrpc": "2.0", "id": req_id, "result": {"prompts": []}})
            return

        if method == "resources/read":
            uri = params.get("uri")
            if uri != APP_URI:
                send_response(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32602, "message": f"Unknown resource URI: {uri}"},
                    }
                )
                return
            html = _load_app_html()
            send_response(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "contents": [
                            {
                                "uri": APP_URI,
                                "mimeType": APP_MIME,
                                "text": html,
                                "_meta": {"ui": {"prefersBorder": False}},
                            }
                        ]
                    },
                }
            )
            return

        send_response(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Method not found: {method}"},
            }
        )
    except Exception as exc:
        print(f"[codex-pair mcp_server error] {exc}", file=sys.stderr, flush=True)
        send_response(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32603, "message": str(exc)},
            }
        )


def main() -> int:
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError as exc:
            print(f"[codex-pair mcp_server] invalid JSON: {exc}", file=sys.stderr, flush=True)
            continue
        if isinstance(msg, dict):
            handle_message(msg)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
