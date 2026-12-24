import { createContext, useContext, useId, useRef, useState, type ReactNode } from "react";
import { Check, CheckCircle2, CircleStop, ClipboardCheck, MessageSquareText, RefreshCw, Send } from "lucide-react";
import { CopyButton } from "@/components/shared/Feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Feedback } from "@/contexts/FeedbackContext";
import { controlEvent, controlMessage, type ControlAction } from "@/domain/control";
import { sendChatMessage, steerRun, stopRun } from "@/services/mcp";
import type { LiveStatus, TaskRecord, Worker } from "@/schemas/dashboard";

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

/** 与实时控制通道按 Unicode 码点计数的上限一致 */
function exceedsSteerLimit(text: string): boolean {
  return text.length > steerLimit && Array.from(text).length > steerLimit;
}

/** 直接寻址运行，避免并行时将用户操作交给工作区内另一轮 */
interface ControlTarget {
  id: string;
  label: string;
  title: string;
}

/** 仅在同一任务有多个可控运行时显示选择器 */
function RunPicker({ targets, selected, select }: {
  targets: ControlTarget[]; selected: ControlTarget; select: (id: string) => void;
}): JSX.Element {
  return <Select<string> modal={false} value={selected.id} onValueChange={next => {
    if (next !== null && next !== selected.id) select(next);
  }}>
    <SelectTrigger className="run-picker max-w-full" aria-label={`选择运行，${selected.label}`} title={selected.title}>
      <SelectValue className="min-w-0 truncate">{selected.label}</SelectValue>
    </SelectTrigger>
    <SelectContent className="w-64" aria-label="可控运行">
      {targets.map(({ id, label, title }) => <SelectItem key={id} value={id} label={label} title={title}>
        <span className="truncate">{label}</span>
      </SelectItem>)}
    </SelectContent>
  </Select>;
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
  const tooLong = exceedsSteerLimit(body);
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
    <Textarea className="min-h-8 flex-[1_1_min(56%,190px)] resize-y py-1.5 leading-[18px]"
      rows={1} aria-label="中途纠偏" placeholder="中途纠偏" value={body}
      aria-invalid={tooLong} disabled={busy} onChange={event => record(identity, { status: "draft", body: event.target.value })} />
    <div className="wrap run-actions" aria-busy={busy}>
      {busy ? <span className="muted" role="status">正在发送…</span> : confirming ? <>
        <Button variant="destructive" onClick={() => void submit(true)}>确认中止</Button>
        <Button variant="outline" onClick={() => setConfirming(false)}>取消</Button>
      </> : <>
        <Button disabled={invalid} onClick={() => void submit(false)}><Send />发送纠偏</Button>
        <Button variant="outline" onClick={() => setConfirming(true)}><CircleStop />优雅中止</Button>
      </>}
    </div>
    {tooLong && <span className="inline-error" role="alert">纠偏内容请控制在 {steerLimit} 字以内</span>}
    {submission?.error && <span className="inline-error" role="alert">操作未确认 · {submission.error}</span>}
  </>;
}

/** 最新快照也可能出现在并发列表里，按运行编号去重并保持用户选择 */
export function LiveRunControls({ workspace, taskId, live, workers }: {
  workspace: string; taskId?: string; live: LiveStatus; workers?: readonly Worker[];
}): JSX.Element | null {
  const targets = new Map<string, ControlTarget>();
  let hasConnecting = false;
  let hasDirectExec = false;
  for (const run of [...(live.active_runs ?? []), live]) {
    if (!run.running || (run.workspace_key && run.workspace_key !== workspace)
      || (taskId && run.task_id && run.task_id !== taskId)) continue;
    if (run.control_available === true && run.run_id) {
      const matched = workers?.find(w => (run.worker_id && w.worker_id === run.worker_id)
        || (run.run_id && w.run_id === run.run_id));
      const workerId = run.worker_id?.trim() || matched?.worker_id?.trim();
      const prev = targets.get(run.run_id);
      const workerLabel = run.worker_label?.trim() || matched?.worker_label?.trim()
        || (prev && prev.label !== workerId && prev.label !== run.run_id ? prev.label : undefined);
      const label = workerLabel || workerId || run.run_id;
      const title = workerId ? `${label} (${workerId})` : run.run_id;
      targets.set(run.run_id, { id: run.run_id, label, title });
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
        <Badge variant="secondary" shape="chip" className="max-w-[min(42%,184px)]" title={target.title}>
          <span className="truncate">{target.label}</span>
        </Badge>}
      <RunActions key={target.id} workspace={workspace} target={target} />
    </div>}
    {!target && hasConnecting && <p className="muted" role="status">正在连接实时控制通道…</p>}
    {hasDirectExec && <p className="muted">{target ? "其他运行" : "当前运行"}为直连执行模式（如原生 review 或 <code>--no-live-control</code>），暂不支持中途纠偏或优雅中止。</p>}
  </div>;
}

function useDecision(task: TaskRecord) {
  const session = useContext(DecisionContext);
  if (!session) throw new Error("缺少任务操作上下文");
  const identity = JSON.stringify([task.workspace_key, task.task_id, task.phase, controlEvent(task)]);
  const { entries, record } = session;
  const submission = entries.get(identity);
  const busy = submission?.status === "sending";

  /** 消息确认后等待真实阶段更新，宿主拒绝时保留原文供重试。 */
  async function send(action: ControlAction, body: string): Promise<void> {
    if (busy || submission?.status === "sent") return;
    record(identity, { status: "sending", body });
    try {
      await sendChatMessage(controlMessage(task, action, body.trim()));
      record(identity, { status: "sent" });
    } catch (cause) {
      record(identity, { status: "failed", body, error: cause instanceof Error ? cause.message : "发送失败，请重试" });
    }
  }
  return { identity, submission, record, busy, send };
}

function SentConfirmation({ className = "", approval }: { className?: string; approval?: boolean }): JSX.Element {
  return <div className={`row text-[var(--green)] ${className}`} role="status">
    <CheckCircle2 aria-hidden="true" />{approval ? "已发送给 Antigravity，正在等待任务推进" : "消息已发送，等待任务更新"}
  </div>;
}

/** 待审批时舞台只展示入口与回执，澄清和阻塞继续在原位回复。 */
export function ControlBar({ task, onOpenPlan }: { task: TaskRecord; onOpenPlan: () => void }): JSX.Element | null {
  const decision = useDecision(task);
  if (task.phase === "awaiting_approval") return <div className="control-bar wrap justify-between">
    {decision.submission?.status === "sent" ? <SentConfirmation approval /> :
      <span data-tone="amber" className="text-[var(--accent-text)]">方案已经准备好，点开就能看全文并决定是否开工</span>}
    <Button onClick={onOpenPlan}><ClipboardCheck aria-hidden="true" />查看方案并审批</Button>
  </div>;
  if (task.phase !== "clarifying" && task.phase !== "blocked") return null;
  return <Decision key={decision.identity} task={task} {...decision} />;
}

export function PlanActions({ task, canSendMessage, documentText, onClose }: {
  task: TaskRecord; canSendMessage: boolean; documentText: string; onClose: () => void;
}): JSX.Element {
  const { identity, submission, record, busy, send } = useDecision(task);
  const note = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const [needsNote, setNeedsNote] = useState(false);
  const sent = submission?.status === "sent";
  const text = submission?.body ?? "";
  const tooLong = exceedsSteerLimit(text);

  function revise(): void {
    if (!text.trim()) {
      setNeedsNote(true);
      note.current?.focus();
      return;
    }
    void send("revise", text);
  }

  return <div className="grid w-full min-w-0 gap-2.5" aria-busy={busy}>
    {sent ? <SentConfirmation approval className="rounded-md bg-[var(--soft)] p-2" /> : !canSendMessage ? (
      <p className="text-xs text-muted-foreground">当前只能查看，你可以复制方案，到项目对话里回复。</p>
    ) : <>
      <Textarea ref={note} className="min-h-12 max-h-[20dvh] resize-y leading-5" rows={2} aria-label="审批说明（可选）"
        placeholder="可选：顺便回复上面的确认项、指定分支或推理强度，或者写下需要修改的地方…"
        value={text} disabled={busy} aria-invalid={tooLong || needsNote} aria-describedby={tooLong || needsNote ? hintId : undefined}
        onChange={event => {
          setNeedsNote(false);
          record(identity, { status: "draft", body: event.target.value });
        }} />
      {(needsNote || tooLong) && <p id={hintId} className="inline-error" role="alert">
        {needsNote ? "先在上面写一下想改的地方，再点「带意见修改」" : `说明超过 ${steerLimit} 字，建议精简后再发送。`}
      </p>}
      {busy && <p role="status" className="muted">正在发送…</p>}
      {submission?.error && <p role="alert" className="inline-error">{submission.error}</p>}
    </>}
    <div className="wrap justify-between">
      <div className="wrap">
        <CopyButton text={documentText} label="方案">复制方案</CopyButton>
        <Button size="sm" variant="ghost" onClick={onClose}>{sent ? "关闭" : "稍后处理"}</Button>
      </div>
      {canSendMessage && !sent && <div className="wrap approval-actions ml-auto max-[520px]:w-full max-[520px]:[&>button]:grow">
        <Button variant="outline" disabled={busy} onClick={revise}><MessageSquareText />带意见修改</Button>
        <Button variant="outline" disabled={busy} onClick={() => void send("consult", text)}>
          <RefreshCw />让 Codex 再挑刺一轮
        </Button>
        <Button className="max-[520px]:basis-full" disabled={busy} onClick={() => void send("approve", text)}>
          <Check />{text.trim() ? "批准并附带说明实施" : "批准并开始实施"}
        </Button>
      </div>}
    </div>
  </div>;
}

function Decision({ task, submission, busy, send }: { task: TaskRecord } & ReturnType<typeof useDecision>): JSX.Element {
  const [reply, setReply] = useState(submission?.body ?? "");
  if (submission?.status === "sent") return <SentConfirmation className="control-bar" />;
  const prompt = task.phase === "blocked" ? "补充解除阻塞所需的指引" : "回复本轮澄清问题";
  return <div className="control-bar" aria-busy={busy}>
    <div className="wrap reply-box">
      <Textarea className="min-h-12 resize-y leading-5" rows={2} aria-label={prompt} aria-invalid={exceedsSteerLimit(reply)}
        placeholder={prompt} value={reply} disabled={busy} onChange={event => setReply(event.target.value)} />
      <Button disabled={busy || !reply.trim()} onClick={() => void send("reply", reply)}><Send />发送回复</Button>
    </div>
    {busy && <p role="status" className="muted">正在发送…</p>}
    {submission?.error && <p role="alert" className="inline-error">{submission.error}</p>}
  </div>;
}
