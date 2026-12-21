import { createContext, useContext, useState, type ReactNode } from "react";
import { Check, CheckCircle2, MessageSquareText, RefreshCw, Send } from "lucide-react";
import { sendChatMessage } from "../mcp";
import type { TaskRecord } from "../types";
import { taskReference } from "../utils/format";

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
    `Codex Pair · ${task.title}`,
    taskReference(task, controlEvent(task)),
    instructions[action], text.trim(),
  ].filter(Boolean).join("\n");
}

/** 已提交的决定保存在面板会话内，避免切页后重复批准或丢失失败的回复 */
interface Submission {
  status: "sending" | "sent" | "failed";
  body?: string;
  error?: string;
}

/** 每个任务阶段及相关事件独立记录消息回执 */
interface Decisions {
  entries: Map<string, Submission>;
  record: (key: string, value: Submission) => void;
}
const DecisionContext = createContext<Decisions | null>(null);

/** 只在点击发送或收到回执时更新，输入时不刷新整个看板 */
export function ControlSession({ children }: { children: ReactNode }): JSX.Element {
  const [entries, setEntries] = useState(() => new Map<string, Submission>());
  function record(key: string, value: Submission): void {
    setEntries(current => new Map(current).set(key, value));
  }
  return <DecisionContext.Provider value={{ entries, record }}>{children}</DecisionContext.Provider>;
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
