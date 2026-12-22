import { createContext, useContext, useState, type ReactNode } from "react";
import { Check, CheckCircle2, ChevronsUpDown, CircleStop, MessageSquareText, RefreshCw, Send } from "lucide-react";
import { sendChatMessage, steerRun, stopRun } from "../mcp";
import type { LiveStatus, TaskRecord } from "../types";
import { useListbox } from "../useListbox";
import { taskReference } from "../utils/format";
import { Feedback } from "./Feedback";

/** 只在用户明确操作后发起请求，避免将一次追问解释为批准 */
const instructions = {
  approve: "我批准这项任务当前的实施方案，请按已确认的范围和约束开始实施。",
  consult: "我要求 Codex 再进行一轮只读 consult，复核当前方案的风险和遗漏。请更新方案后再等我批准。",
  revise: "请根据以下意见修改当前方案，重新提交给我确认，暂不实施。",
  reply: "这是我对当前问题或阻塞项的回复，请按以下指引继续处理。",
};

/** 从时间轴末端定位本次待确认的方案、问题或阻塞记录 */
export function controlEvent(task: TaskRecord): string | undefined {
  const kinds = task.phase === "awaiting_approval" ? ["plan", "consult", "approval"]
    : task.phase === "blocked" ? ["blocked", "codex_done", "clarify"] : ["clarify", "codex_done"];
  const events = task.events.slice().reverse();
  return (events.find(event => kinds.includes(event.kind)
    || (task.phase === "awaiting_approval" && event.kind === "codex_done" && event.mode === "consult"))
    ?? events[0])?.event_id;
}

/** 绑定发送时的目标，用户切换工作区后仍可核对消息属于哪一轮 */
export function controlMessage(task: TaskRecord, action: keyof typeof instructions, text = ""): string {
  return [
    `YuXian & Codex · ${task.title}`,
    taskReference(task, controlEvent(task)),
    instructions[action], text.trim(),
  ].filter(Boolean).join("\n");
}

/** 决策与实时操作均保留在面板会话内，避免切页时重复提交或丢失失败的回复 */
interface Submission {
  status: "draft" | "sending" | "sent" | "failed";
  body?: string;
  error?: string;
}

/** 每个任务阶段及相关事件独立记录消息回执 */
interface Decisions {
  entries: Map<string, Submission>;
  record: (key: string, value: Submission) => void;
}
const DecisionContext = createContext<Decisions | null>(null);

/** 按任务事件或运行编号保留草稿和回执，仅刷新消费操作状态的组件 */
export function ControlSession({ children }: { children: ReactNode }): JSX.Element {
  const [entries, setEntries] = useState(() => new Map<string, Submission>());
  function record(key: string, value: Submission): void {
    setEntries(current => new Map(current).set(key, value));
  }
  return <DecisionContext.Provider value={{ entries, record }}>{children}</DecisionContext.Provider>;
}

const steerLimit = 4000;

/** 直接寻址运行，避免并行时将用户操作交给工作区内另一轮 */
interface ControlTarget {
  id: string;
  label: string;
}

/** 仅在同一任务有多个可控运行时显示选择器 */
function RunPicker({ targets, selected, select }: {
  targets: ControlTarget[]; selected: ControlTarget; select: (id: string) => void;
}): JSX.Element {
  const picker = useListbox(targets.map(target => target.id), selected.id, select);
  return <div className="run-picker">
    <button {...picker.button} className="workspace" aria-label={`选择运行，${selected.label}`} title={selected.id}>
      <span className="workspace-name">{selected.label}</span><ChevronsUpDown />
    </button>
    {picker.mounted && <ul {...picker.list} className="select-menu floating-menu" aria-label="可控运行">
      {targets.map(({ id, label }, index) => <li key={id} {...picker.option(id, index)} title={id}>
        <span className="workspace-name">{label}</span><Check />
      </li>)}
    </ul>}
  </div>;
}

/** 切换目标即撤销中止确认，草稿和异步回执仍归属于原运行 */
function RunActions({ workspace, target }: { workspace: string; target: ControlTarget }): JSX.Element {
  const session = useContext(DecisionContext);
  const notify = useContext(Feedback);
  const [confirming, setConfirming] = useState(false);
  if (!session) throw new Error("缺少任务操作上下文");
  const { entries, record } = session;
  const identity = JSON.stringify(["live", workspace, target.id]);
  const submission = entries.get(identity);
  const body = submission?.body ?? "";
  const busy = submission?.status === "sending";
  const stopping = submission?.status === "sent";
  // 与服务端按 Unicode 码点计数的上限一致
  const tooLong = body.length > steerLimit && Array.from(body).length > steerLimit;
  const invalid = tooLong || !body.trim();

  /** 纠偏可多次发送，中止受理后等待轮询确认结束 */
  async function submit(stop: boolean): Promise<void> {
    if (busy || stopping || (stop ? !confirming : invalid)) return;
    setConfirming(false);
    record(identity, { status: "sending", body });
    try {
      if (stop) await stopRun(workspace, target.id);
      else await steerRun(workspace, body.trim(), target.id);
      record(identity, stop ? { status: "sent", body } : { status: "draft" });
      notify(`${target.label} · ${stop ? "已受理中止请求" : "纠偏已发送"}`);
    } catch (cause) {
      record(identity, { status: "failed", body, error: cause instanceof Error ? cause.message : "操作失败，请核对运行状态" });
    }
  }

  if (stopping) return <span className="muted" role="status">中止请求已受理，等待本轮结束…</span>;
  return <>
    <textarea className="note-input" rows={1} aria-label="中途纠偏" placeholder="中途纠偏" value={body}
      aria-invalid={tooLong} disabled={busy} onChange={event => record(identity, { status: "draft", body: event.target.value })} />
    <div className="wrap run-actions" aria-busy={busy}>
      {busy ? <span className="muted" role="status">正在发送…</span> : confirming ? <>
        <button className="action danger" onClick={() => void submit(true)}>确认中止</button>
        <button className="action" onClick={() => setConfirming(false)}>取消</button>
      </> : <>
        <button className="action primary" disabled={invalid} onClick={() => void submit(false)}><Send />发送纠偏</button>
        <button className="action" onClick={() => setConfirming(true)}><CircleStop />优雅中止</button>
      </>}
    </div>
    {tooLong && <span className="inline-error" role="alert">纠偏内容请控制在 {steerLimit} 字以内</span>}
    {submission?.error && <span className="inline-error" role="alert">操作未确认 · {submission.error}</span>}
  </>;
}

/** 最新快照也可能出现在并发列表里，按运行编号去重并保持用户选择 */
export function LiveRunControls({ workspace, taskId, live }: {
  workspace: string; taskId?: string; live: LiveStatus;
}): JSX.Element | null {
  const targets = new Map<string, ControlTarget>();
  let hasConnecting = false;
  let hasDirectExec = false;
  for (const run of [...(live.active_runs ?? []), live]) {
    if (!run.running || (run.workspace_key && run.workspace_key !== workspace)
      || (taskId && run.task_id && run.task_id !== taskId)) continue;
    if (run.control_available === true && run.run_id) {
      targets.set(run.run_id, { id: run.run_id, label: run.worker_id || run.run_id });
    } else if (run.last_action === "正在启动 Codex app-server...") {
      hasConnecting = true;
    } else hasDirectExec = true;
  }
  const choices = [...targets.values()];
  const [selected, select] = useState(choices[0]?.id);
  const target = targets.get(selected) ?? choices[0];
  if (!target && !hasConnecting && !hasDirectExec) return null;
  return <div className="control-bar">
    {target && <div className="wrap run-controls">
      {choices.length > 1 && <RunPicker targets={choices} selected={target} select={select} />}
      {choices.length === 1 && (hasDirectExec || target.id !== target.label) &&
        <span className="chip run-target" title={target.id}>{target.label}</span>}
      <RunActions key={target.id} workspace={workspace} target={target} />
    </div>}
    {!target && hasConnecting && <p className="muted" role="status">正在连接实时控制通道…</p>}
    {hasDirectExec && <p className="muted">{target ? "其他运行" : "当前运行"}为直连执行模式（如原生 review 或 <code>--no-live-control</code>），暂不支持中途纠偏或优雅中止。</p>}
  </div>;
}

/** 不同任务和事件分别挂载，轮询同一事件不重置意见或重复提交 */
export function ControlBar({ task }: { task: TaskRecord }): JSX.Element | null {
  if (!["awaiting_approval", "clarifying", "blocked"].includes(task.phase)) return null;
  const identity = JSON.stringify([task.workspace_key, task.task_id, task.phase, controlEvent(task)]);
  return <Decision key={identity} identity={identity} task={task} />;
}

/** 消息确认后等待真实阶段更新，宿主拒绝时保留原文供重试 */
function Decision({ task, identity }: { task: TaskRecord; identity: string }): JSX.Element {
  const session = useContext(DecisionContext);
  if (!session) throw new Error("缺少任务操作上下文");
  const { entries, record } = session;
  const submission = entries.get(identity);
  const approval = task.phase === "awaiting_approval";
  const [editing, setEditing] = useState(!approval || !!submission?.body);
  const [text, setText] = useState(submission?.body ?? "");
  const busy = submission?.status === "sending";

  /** 批准和复核不夹带未提交的修改意见 */
  async function send(action: keyof typeof instructions, body = ""): Promise<void> {
    if (busy || submission?.status === "sent") return;
    record(identity, { status: "sending", body });
    try {
      await sendChatMessage(controlMessage(task, action, body));
      record(identity, { status: "sent" });
    } catch (cause) {
      record(identity, { status: "failed", body, error: cause instanceof Error ? cause.message : "发送失败，请重试" });
    }
  }

  if (submission?.status === "sent") return <div className="control-bar row" role="status">
    <CheckCircle2 />消息已发送，等待任务更新
  </div>;
  const prompt = approval ? "说明方案需要调整的地方" : task.phase === "blocked" ? "补充解除阻塞所需的指引" : "回复本轮澄清问题";
  return <div className="control-bar" aria-busy={busy}>
    {approval && <div className="wrap approval-actions">
      <button className="action primary" disabled={busy || editing} onClick={() => void send("approve")}>
        <Check />批准并开始实施
      </button>
      <button className="action" disabled={busy || editing} onClick={() => void send("consult")}>
        <RefreshCw />让 Codex 再挑刺一轮
      </button>
      <button className="action" aria-expanded={editing} disabled={busy} onClick={() => setEditing(!editing)}>
        <MessageSquareText />{editing ? "收起意见" : "带意见修改"}
      </button>
    </div>}
    {editing && <div className="wrap reply-box">
      <textarea className="note-input" rows={2} aria-label={prompt} placeholder={prompt} value={text}
        autoFocus={approval} disabled={busy} onChange={event => setText(event.target.value)} />
      <button className="action primary" disabled={busy || !text.trim()}
        onClick={() => void send(approval ? "revise" : "reply", text)}>
        <Send />{approval ? "发送意见" : "发送回复"}
      </button>
    </div>}
    {busy && <p role="status" className="muted">正在发送…</p>}
    {submission?.error && <p role="alert" className="inline-error">{submission.error}</p>}
  </div>;
}
