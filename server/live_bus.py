"""Per-run Codex app-server transport and local control. Importing starts no services."""

from __future__ import annotations

import hashlib
import json
import math
import os
import select
import socket
import stat
import subprocess
import tempfile
import threading
import time
import uuid
from collections import deque
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator

if __package__:
    from . import pair_store
else:
    import pair_store


FRAME_LIMIT = 16 * 1024
MESSAGE_LIMIT = 4000
SOCKET_PATH_LIMIT = 96
CONTROL_TIMEOUT = 1.5
RPC_TIMEOUT = 15.0
CONTROL_ACK_TIMEOUT = 1.0
TURN_IDLE_TIMEOUT = 30 * 60
PIPE_CHUNK = 64 * 1024


def runtime_dir() -> Path:
    """Keep the system temp path short on macOS and require a private per-user directory"""
    if not hasattr(os, "getuid") or not hasattr(socket, "AF_UNIX"):
        raise ValueError("Live control requires Unix domain sockets")
    override = os.environ.get("CODEX_PAIR_RUNTIME_DIR")
    directory = (Path(override).expanduser().absolute() if override else
                 Path(tempfile.gettempdir()) / f"codex-pair-{os.getuid()}")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid()
            or stat.S_IMODE(info.st_mode) != 0o700):
        raise ValueError("Live control runtime directory must be owned by this user, mode 0700 and not a symlink")
    return directory


def control_socket_path(workspace_key: str, run_id: str) -> Path:
    """Bind the name to this archive, workspace and run without embedding their long paths"""
    if not pair_store._valid_archive_key(workspace_key) or not pair_store._valid_archive_key(run_id):
        raise ValueError("Invalid workspace_key or run_id")
    root = pair_store.get_data_root().resolve()
    digest = hashlib.sha256(f"{root}\0{workspace_key}\0{run_id}".encode()).hexdigest()[:24]
    path = runtime_dir() / f"{digest}.sock"
    if len(os.fsencode(path)) > SOCKET_PATH_LIMIT:
        raise ValueError(f"Live control socket path exceeds {SOCKET_PATH_LIMIT} bytes, shorten CODEX_PAIR_RUNTIME_DIR")
    return path


def _verify_socket(path: Path) -> os.stat_result:
    """Reject redirects, regular files and sockets outside the private runtime directory"""
    if path.parent != runtime_dir() or len(os.fsencode(path)) > SOCKET_PATH_LIMIT:
        raise ValueError("Invalid live control socket path")
    info = path.lstat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():
        raise ValueError("Invalid live control socket")
    return info


@contextmanager
def control_listener(workspace_key: str, run_id: str) -> Iterator[tuple[socket.socket, Path]]:
    """Never replace another listener or unlink a path replaced during this run"""
    path = control_socket_path(workspace_key, run_id)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
        listener.bind(str(path))
        original = path.lstat()
        try:
            if not stat.S_ISSOCK(original.st_mode) or original.st_uid != os.getuid():
                raise ValueError("Invalid bound socket")
            path.chmod(0o600)
            listener.listen()
            listener.setblocking(False)
            yield listener, path
        finally:
            try:
                current = path.lstat()
                if stat.S_ISSOCK(current.st_mode) and os.path.samestat(original, current):
                    path.unlink()
            except FileNotFoundError:
                pass


def _frame(payload: dict[str, Any]) -> bytes:
    """Limit the actual UTF-8 packet including the newline delimiter"""
    data = (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
    if len(data) > FRAME_LIMIT:
        raise ValueError("Control frame exceeds 16 KiB")
    return data


def _remaining(deadline: float) -> float:
    """A peer sending one byte at a time must not extend a request's budget"""
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("Request timed out")
    return remaining


def _read_frame(peer: socket.socket, deadline: float) -> dict[str, Any]:
    """Read one complete control packet without accepting unterminated or oversized JSON"""
    data = bytearray()
    while len(data) < FRAME_LIMIT:
        peer.settimeout(_remaining(deadline))
        chunk = peer.recv(FRAME_LIMIT - len(data))
        if not chunk:
            raise ConnectionError("Live control connection closed before a complete response")
        data.extend(chunk)
        if b"\n" in chunk:
            try:
                value = json.loads(data.partition(b"\n")[0].decode("utf-8"))
            except (ValueError, RecursionError) as exc:
                raise ValueError("Invalid control JSON") from exc
            if not isinstance(value, dict):
                raise ValueError("Expected a control object")
            return value
    raise ValueError("Control frame exceeds 16 KiB")


def send_control_request(
    sock_path: str | Path, payload: dict[str, Any], *, timeout_sec: float = CONTROL_TIMEOUT,
) -> dict[str, Any]:
    """Send once and match the acknowledgement to the intended run within one absolute deadline"""
    if not math.isfinite(timeout_sec) or timeout_sec <= 0:
        raise ValueError("Expected a positive finite control timeout")
    deadline = time.monotonic() + timeout_sec
    path = Path(sock_path)
    _verify_socket(path)
    packet = _frame(payload)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as peer:
        peer.settimeout(_remaining(deadline))
        peer.connect(str(path))
        peer.settimeout(_remaining(deadline))
        peer.sendall(packet)
        result = _read_frame(peer, deadline)
    if (any(result.get(k) != payload[k] for k in ("request_id", "run_id", "thread_id", "turn_id") if k in payload)
            or any(not isinstance(result.get(k), bool) for k in ("ok", "accepted"))
            or any(not isinstance(result.get(k), str) for k in ("status", "detail"))):
        raise ValueError("Invalid or mismatched live control response")
    return result


def steer_message(message: object) -> str:
    """Validate text both at the CLI/MCP boundary and at the receiving socket"""
    if not isinstance(message, str) or not message.strip() or len(message) > MESSAGE_LIMIT:
        raise ValueError(f"Steer message must be non-empty and at most {MESSAGE_LIMIT} characters")
    return message.strip()


def control_run(
    workspace_key: str, action: str, *, run_id: str | None = None, message: str | None = None,
) -> dict[str, Any]:
    """Resolve a registered controllable run for either frontend, never signal an archived PID"""
    if action not in ("ping", "steer", "interrupt"):
        raise ValueError("Unknown control action")
    if action == "steer":
        message = steer_message(message)
    if run_id is not None and not pair_store._valid_archive_key(run_id):
        raise ValueError("Invalid run_id")
    pair_store._workspace_cwd(workspace_key)
    live = pair_store.read_live_status(workspace_key)
    candidates = {}
    for run in [live, *live.get("active_runs", [])]:
        key = run.get("run_id")
        if (not pair_store._valid_archive_key(key) or (run_id and key != run_id)
                or run.get("workspace_key") != workspace_key or run.get("running") is not True
                or run.get("control_available") is not True or not run.get("control_socket")):
            continue
        path = control_socket_path(workspace_key, key)
        if str(path) != run["control_socket"]:
            raise ValueError("Control socket does not match this run")
        try:
            _verify_socket(path)
        except FileNotFoundError:
            continue
        candidates[key] = (path, run)
    if not candidates:
        raise ValueError("No controllable run with a verified live socket (turn may have finished or used --no-live-control)")
    if len(candidates) != 1:
        raise ValueError("Multiple controllable runs. Specify run_id with --run-id")
    key, (path, run) = candidates.popitem()
    payload = {"request_id": uuid.uuid4().hex, "action": action, "run_id": key}
    for field in ("thread_id", "turn_id"):
        if run.get(field):
            payload[field] = run[field]
    if action == "steer":
        payload["message"] = message
    return send_control_request(path, payload, timeout_sec=CONTROL_TIMEOUT)


class PreDispatchTransportError(RuntimeError):
    """Only this failure permits the bridge to dispatch the same prompt through exec"""


@dataclass(frozen=True)
class LiveOptions:
    """Explicit exec settings carried across the v2 thread and turn boundaries"""

    model: str | None = None
    effort: str | None = None
    schema: Path | None = None
    images: tuple[str, ...] = ()
    writable_roots: tuple[str, ...] = ()
    ephemeral: bool = False
    worktree: bool = False
    disable_node_repl: bool = False


def _text_input(text: str) -> dict[str, Any]:
    """Use the v2 UserInput text shape for both the brief and follow-up guidance"""
    return {"type": "text", "text": text, "text_elements": []}


def _server_response(request: dict[str, Any]) -> dict[str, Any]:
    """Answer headless requests without granting permissions or waiting for interactive input"""
    method = request["method"]
    response = {"id": request["id"]}
    if method in ("item/commandExecution/requestApproval", "item/fileChange/requestApproval"):
        response["result"] = {"decision": "decline"}
    elif method in ("applyPatchApproval", "execCommandApproval"):
        response["result"] = {"decision": {"denied": {"rejection": "Headless run cannot approve requests"}}}
    elif method == "item/permissions/requestApproval":
        response["result"] = {"permissions": {}, "scope": "turn"}
    elif method == "item/tool/requestUserInput":
        response["result"] = {"answers": {}}
    elif method == "mcpServer/elicitation/request":
        response["result"] = {"action": "decline", "content": None}
    else:
        response["error"] = {"code": -32601, "message": "Unsupported server request"}
    return response


def _drain_stderr(proc: subprocess.Popen[bytes], tail: deque[bytes]) -> None:
    """Bound diagnostic memory even when the child emits a warning without any newlines"""
    assert proc.stderr is not None
    while chunk := proc.stderr.read(4096):
        tail.append(chunk)


@contextmanager
def _app_process(binary: str, cwd: Path, options: LiveOptions) -> Iterator[subprocess.Popen[bytes]]:
    """Close stdin first, then terminate and reap only the child created by this invocation"""
    command = [binary, "app-server", "--listen", "stdio://", "--config", 'approval_policy="never"']
    if options.disable_node_repl:
        command.extend(["--config", "mcp_servers.node_repl.enabled=false"])
    with subprocess.Popen(command, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, bufsize=0) as proc:
        assert proc.stdin is not None
        reader = threading.Thread(target=_drain_stderr, args=(proc, deque(maxlen=8)), daemon=True)
        try:
            reader.start()
            os.set_blocking(proc.stdin.fileno(), False)
            yield proc
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                proc.terminate()
                try:
                    proc.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            if reader.is_alive():
                reader.join(timeout=0.5)


class _Rpc:
    """One owner of the stdio stream, including callbacks interleaved with request replies"""

    def __init__(self, child: subprocess.Popen[bytes]) -> None:
        assert child.stdin and child.stdout
        self.input = child.stdin.fileno()
        self.output = child.stdout.fileno()
        self.buffer = bytearray()
        self.counter = 0
        self.dispatched = False

    def write(self, message: dict[str, Any], deadline: float) -> None:
        """Use bounded pipe writes and disallow replay from the first written turn/start byte"""
        data = memoryview((json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
        while data:
            if not select.select([], [self.input], [], _remaining(deadline))[1]:
                raise TimeoutError("app-server write timed out")
            try:
                written = os.write(self.input, data)
            except BlockingIOError:
                continue
            if message.get("method") == "turn/start":
                self.dispatched = True
            data = data[written:]

    def read(self, deadline: float, listener: socket.socket | None = None) -> dict[str, Any] | None:
        """Read a complete JSON line, or return None when the control listener needs attention"""
        readers = [self.output] if listener is None else [self.output, listener]
        while True:
            remaining = _remaining(deadline)
            end = self.buffer.find(b"\n")
            if end < 0:
                ready = select.select(readers, [], [], remaining)[0]
                if not ready:
                    raise TimeoutError("app-server response timed out")
                if listener is not None and listener in ready:
                    return None
                chunk = os.read(self.output, PIPE_CHUNK)
                if not chunk:
                    raise EOFError("app-server closed stdout")
                self.buffer.extend(chunk)
                continue
            line = self.buffer[:end]
            del self.buffer[:end + 1]
            if not line.strip():
                continue
            try:
                message = json.loads(line.decode())
            except (ValueError, RecursionError) as exc:
                raise ValueError("Invalid app-server JSON") from exc
            if not isinstance(message, dict):
                raise ValueError("Invalid app-server message")
            if "method" in message and "id" in message:
                self.write(_server_response(message), min(deadline, time.monotonic() + RPC_TIMEOUT))
                continue
            return message

    def call(
        self, method: str, params: dict[str, Any], *, timeout: float = RPC_TIMEOUT,
        notify: Callable[[dict[str, Any]], None] | None = None,
    ) -> dict[str, Any]:
        """Correlate replies, processing notifications even while a control RPC is outstanding"""
        deadline = time.monotonic() + timeout
        self.counter += 1
        self.write({"id": self.counter, "method": method, "params": params}, deadline)
        while True:
            packet = self.read(deadline)
            assert packet is not None
            if "method" in packet:
                if notify:
                    notify(packet)
                continue
            if packet.get("id") != self.counter:
                continue  # Late acknowledgement for a previous timed-out control request
            if "error" in packet or not isinstance(packet.get("result"), dict):
                error = packet.get("error")
                detail = error.get("message") if isinstance(error, dict) else None
                raise RuntimeError(f"app-server rejected {method}: {str(detail or 'invalid response')[:240]}")
            return packet["result"]


_ITEM_TYPES = {
    "agentMessage": "agent_message", "commandExecution": "command_execution",
    "fileChange": "file_change", "mcpToolCall": "mcp_tool_call",
    "dynamicToolCall": "tool_call", "webSearch": "web_search", "reasoning": "reasoning",
}
_TOKEN_KEYS = {
    "inputTokens": "input_tokens", "cachedInputTokens": "cached_input_tokens",
    "cacheWriteInputTokens": "cache_write_input_tokens", "outputTokens": "output_tokens",
    "reasoningOutputTokens": "reasoning_output_tokens", "totalTokens": "total_tokens",
}


def _counts(raw: object) -> dict[str, int] | None:
    """Map v2 counters to the same validated fields as the exec JSON stream"""
    if not isinstance(raw, dict) or not ("inputTokens" in raw or "outputTokens" in raw):
        return None
    counts = {field: raw.get(key, 0) for key, field in _TOKEN_KEYS.items()}
    if any(type(n) is not int or n < 0 for n in counts.values()):
        return None
    if "totalTokens" not in raw:
        counts["total_tokens"] = counts["input_tokens"] + counts["output_tokens"]
    return counts


class LiveTurn:
    """Track the single dispatched turn and translate v2 notifications for the existing archive"""

    def __init__(self, run_id: str, emit: Callable[[dict[str, Any]], None]) -> None:
        self.run_id = run_id
        self.emit = emit
        self.thread_id = ""
        self.turn_id = ""
        self.socket_path: Path | None = None
        self.status = ""
        self.baseline: dict[str, int] | None = None
        self.usage: dict[str, int] | None = None
        self._deltas: dict[str, list[str]] = {}
        self._answer = ""

    def metadata(self, running: bool) -> dict[str, Any]:
        """Publish a target only after the turn is identified and while its listener exists"""
        available = bool(running and not self.status and self.turn_id and self.socket_path)
        fields: dict[str, Any] = {"control_available": available}
        if self.thread_id:
            fields["thread_id"] = self.thread_id
        if self.turn_id:
            fields["turn_id"] = self.turn_id
        if available:
            fields["control_socket"] = str(self.socket_path)
        if self.status == "interrupted":
            fields["interrupted"] = True
        return fields

    def _tokens(self, usage: dict[str, Any]) -> None:
        """Use the latest cumulative delta, deriving a resume baseline from the first new sample if needed"""
        total, last = _counts(usage.get("total")), _counts(usage.get("last"))
        if total is None:
            if last:
                self.usage = last
            return
        if self.baseline is None:
            if not last:
                return  # A resumed thread's lifetime total alone cannot be charged to this run
            self.baseline = {k: max(0, total[k] - last[k]) for k in total}
        self.usage = {k: max(0, value - self.baseline.get(k, 0)) for k, value in total.items()}

    def _item(self, item: dict[str, Any], completed: bool) -> None:
        """Translate typed progress and keep full final text separate from compact log hints"""
        kind = _ITEM_TYPES.get(item.get("type"))
        if not kind:
            return
        normalized = dict(item, type=kind, exit_code=item.get("exitCode"))
        if kind == "agent_message":
            if not completed:
                return
            chunks = self._deltas.pop(item.get("id"), [])
            text = item.get("text") or "".join(chunks)
            normalized["text"] = text
            if item.get("phase") in (None, "final_answer") and isinstance(text, str):
                self._answer = text
                normalized["phase"] = "final_answer"
        self.emit({"type": "item.completed" if completed else "item.started", "item": normalized})

    def notify(self, packet: dict[str, Any]) -> None:
        """Ignore other threads and older turns, including replayed history during resume"""
        method = packet.get("method")
        params = packet.get("params")
        if self.status or not isinstance(params, dict) or params.get("threadId") != self.thread_id:
            return
        if method == "turn/completed":
            turn = params.get("turn")
            if not isinstance(turn, dict) or turn.get("id") != self.turn_id:
                return
            status = turn.get("status")
            if status not in ("completed", "failed", "interrupted"):
                raise ValueError("Invalid turn completion status")
            self.status = status
            for item in reversed(turn.get("items") or []):
                if (isinstance(item, dict) and item.get("type") == "agentMessage"
                        and item.get("phase") in (None, "final_answer")):
                    if item.get("text") != self._answer:
                        self._item(item, True)
                    break
            if not self._answer and self._deltas and self.status == "completed":
                self._item({"type": "agentMessage", "id": next(reversed(self._deltas))}, True)
            if self.status == "failed":
                self.emit({"type": "turn.failed", "error": turn.get("error")})
            return
        if params.get("turnId") != self.turn_id:
            return
        if method == "thread/tokenUsage/updated" and isinstance(params.get("tokenUsage"), dict):
            self._tokens(params["tokenUsage"])
        elif method in ("item/started", "item/completed") and isinstance(params.get("item"), dict):
            self._item(params["item"], method == "item/completed")
        elif method == "item/agentMessage/delta" and isinstance(params.get("delta"), str):
            self._deltas.setdefault(params.get("itemId"), []).append(params["delta"])
        elif method == "error":
            self.emit({"type": "error", "error": params.get("error")})

    def _control(self, rpc: _Rpc, request: dict[str, Any]) -> str:
        """Forward only validated guidance or interruption for exactly this active turn"""
        if (not self.thread_id or not self.turn_id or self.status or request.get("run_id") != self.run_id
                or request.get("thread_id", self.thread_id) != self.thread_id
                or request.get("turn_id", self.turn_id) != self.turn_id):
            raise ValueError("Control target is not the active turn")
        if not isinstance(request.get("request_id"), str) or not request["request_id"].strip():
            raise ValueError("Missing request_id")
        action = request.get("action")
        if action == "ping":
            return "Active turn"
        if action == "steer":
            text = steer_message(request.get("message"))
            params = {"threadId": self.thread_id, "expectedTurnId": self.turn_id, "input": [_text_input(text)]}
            result = rpc.call("turn/steer", params, timeout=CONTROL_ACK_TIMEOUT, notify=self.notify)
            if result.get("turnId") != self.turn_id:
                raise ValueError("Steer acknowledgement for a different turn")
            self.emit({"type": "control", "message": f"[steer] {text}", "hint": "已向 Codex 发送补充指令"})
            return "Steer accepted"
        if action == "interrupt":
            rpc.call("turn/interrupt", {"threadId": self.thread_id, "turnId": self.turn_id},
                     timeout=CONTROL_ACK_TIMEOUT, notify=self.notify)
            self.emit({"type": "control", "message": "[interrupt] requested", "hint": "已请求 Codex 中止本轮"})
            return "Interrupt requested"
        raise ValueError("Invalid control action")

    def handle_peer(self, rpc: _Rpc, peer: socket.socket) -> None:
        """Keep a slow, malformed or disconnected controller from aborting a running task"""
        reply = {"request_id": "", "run_id": self.run_id, "thread_id": self.thread_id,
                 "turn_id": self.turn_id, "ok": False, "accepted": False, "status": "rejected"}
        try:
            request = _read_frame(peer, time.monotonic() + 0.25)
            reply["request_id"] = request.get("request_id")
            detail = self._control(rpc, request)
            reply.update(ok=True, accepted=True, status="active" if request["action"] == "ping" else "accepted",
                         detail=detail)
        except TimeoutError:
            reply.update(status="timeout", detail="Control request timed out, acceptance unknown")
        except (OSError, EOFError, ValueError, RuntimeError) as exc:
            reply["detail"] = str(exc)
        try:
            peer.settimeout(0.1)
            peer.sendall(_frame(reply))
        except (OSError, ValueError):
            pass  # The controller can disconnect after dispatch. Never retry its action.

    def _start(
        self, rpc: _Rpc, cwd: Path, prompt: str, sandbox: str, options: LiveOptions, session_id: str | None,
    ) -> None:
        """Verify the effective thread and workspace before crossing the one-way dispatch boundary"""
        rpc.call("initialize", {"clientInfo": {"name": "codex-pair", "version": "2.0.0"}, "capabilities": {}})
        rpc.write({"method": "initialized"}, time.monotonic() + RPC_TIMEOUT)
        shared = {"cwd": str(cwd), "approvalPolicy": "never"}
        if options.model:
            shared["model"] = options.model
        config = {"model_reasoning_effort": options.effort} if options.effort else {}
        params = dict(shared, sandbox=sandbox, config=config)
        if session_id:
            result = rpc.call("thread/resume", dict(params, threadId=session_id))
        else:
            result = rpc.call("thread/start", dict(params, ephemeral=options.ephemeral))
        thread = result.get("thread")
        if not isinstance(thread, dict) or not isinstance(thread.get("id"), str) or not thread["id"].strip():
            raise ValueError("Missing app-server thread.id")
        if session_id and thread["id"] != session_id:
            raise ValueError("Unexpected resumed thread.id")
        effective_cwd = result.get("cwd", thread.get("cwd"))
        for effective in (effective_cwd, thread.get("cwd", effective_cwd)):
            if not isinstance(effective, str) or not Path(effective).is_absolute() or Path(effective).resolve() != cwd:
                raise ValueError("Unexpected app-server cwd")
        self.thread_id = thread["id"]
        inputs = [_text_input(prompt), *({"type": "localImage", "path": path} for path in options.images)]
        turn = dict(shared, threadId=self.thread_id, input=inputs)
        if options.effort:
            turn["effort"] = options.effort
        if options.writable_roots:
            if sandbox != "workspace-write":
                raise ValueError("Writable roots require a workspace-write sandbox")
            turn["sandboxPolicy"] = {"type": "workspaceWrite", "writableRoots": list(options.writable_roots)}
        if options.schema:
            schema = json.loads(options.schema.read_text(encoding="utf-8"))
            if not isinstance(schema, dict):
                raise ValueError("Expected a JSON object for outputSchema")
            turn["outputSchema"] = schema
        early: list[dict[str, Any]] = []
        started = rpc.call("turn/start", turn, notify=early.append).get("turn")
        if not isinstance(started, dict) or not isinstance(started.get("id"), str) or not started["id"].strip():
            raise ValueError("Missing app-server turn.id after dispatch")
        self.turn_id = started["id"]
        self.emit({"type": "thread.started", "thread_id": self.thread_id,
                   "model": result.get("model"), "effort": result.get("reasoningEffort")})
        self.emit({"type": "turn.started"})
        for packet in early:
            self.notify(packet)

    def run(
        self, binary: str, cwd: Path, workspace_key: str, prompt: str, sandbox: str, options: LiveOptions,
        session_id: str | None = None, baseline: dict[str, int] | None = None,
    ) -> int:
        """Scope both resources to one turn. Only failures before writing turn/start permit fallback"""
        rpc = None
        self.baseline = baseline if session_id else {}
        try:
            if options.worktree:
                raise ValueError("Managed --worktree requires codex exec")
            with control_listener(workspace_key, self.run_id) as (listener, self.socket_path):
                with _app_process(binary, cwd, options) as child:
                    rpc = _Rpc(child)
                    self._start(rpc, cwd, prompt, sandbox, options, session_id)
                    deadline = time.monotonic() + TURN_IDLE_TIMEOUT
                    while not self.status:
                        packet = rpc.read(deadline, listener)
                        if packet is None:
                            try:
                                peer, _ = listener.accept()
                            except (BlockingIOError, ConnectionAbortedError):
                                continue
                            with peer:
                                self.handle_peer(rpc, peer)
                        else:
                            deadline = time.monotonic() + TURN_IDLE_TIMEOUT
                            self.notify(packet)
                    return {"completed": 0, "interrupted": 130, "failed": 1}[self.status]
        except (OSError, EOFError, ValueError, TypeError, RuntimeError) as exc:
            if not rpc or not rpc.dispatched:
                self.thread_id = ""
                raise PreDispatchTransportError(str(exc)) from exc
            if not self.turn_id:
                # Even if the acknowledgement was lost, preserve the dispatched session for diagnosis
                self.emit({"type": "thread.started", "thread_id": self.thread_id})
            self.emit({"type": "turn.failed", "error": str(exc)})
            return 1
        finally:
            self.socket_path = None
            # Preserve the last usage sample even on a broken stream. Never sum cumulative snapshots.
            if self.usage or self.status == "completed":
                self.emit({"type": "turn.completed", "usage": self.usage})
