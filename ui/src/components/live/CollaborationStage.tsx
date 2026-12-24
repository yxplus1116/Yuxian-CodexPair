import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import {
  AlertCircle, CheckCircle2, CirclePause, FileText, Loader2, Timer, type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useListMotion } from "@/hooks/useListMotion";
import { cn, focusRing } from "@/lib/utils";
import { AntigravityLogo, CodexLogo } from "@/components/shell/BrandLogos";
import type { DashboardState, LiveStatus, Phase, TaskKey, TaskRecord, TimelineEvent } from "@/schemas/dashboard";
import { fmtDuration, phases, readableSummary, structuredStatusMeta, type Tone } from "@/lib/format";
import { CodexSpecs } from "@/components/shared/ModelUsagePanel";
import { TaskHeading } from "@/components/shared/TaskHeading";
import { ControlBar, LiveRunControls } from "./ControlBar";
import { buildTimelineEntries, type WorkerBatchEntry, type WorkerRowData } from "@/domain/timeline/entries";
import { LiveElapsed, WorkerAvatar } from "@/components/timeline/WorkerLanes";

/** 交接方向与状态共用任务阶段，审批中不传输信号 */
const signals: Record<Phase, { icon: LucideIcon; label: string }> = {
  planning: { icon: Loader2, label: "评估方案" },
  consulting: { icon: Loader2, label: "方案共议" },
  awaiting_approval: { icon: CirclePause, label: "等待确认" },
  codex_coding: { icon: Loader2, label: "派发编码" },
  clarifying: { icon: Loader2, label: "主动协商" },
  cross_reviewing: { icon: Loader2, label: "反向审查" },
  codex_fixing: { icon: Loader2, label: "返工修复" },
  reviewing: { icon: Loader2, label: "回传审查" },
  done: { icon: CheckCircle2, label: "协作闭环" },
  blocked: { icon: AlertCircle, label: "等待介入" },
  idle: { icon: CirclePause, label: "已停止" },
};

/** 仅在时钟内部每秒更新，不重绘日志、时间轴和任务头部 */
function Elapsed({ live }: { live: LiveStatus }): JSX.Element {
  const [initialStart] = useState(() => Date.now() / 1000 - (live.elapsed_sec ?? 0));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = now / 1000 - (live.started_epoch ?? initialStart);
  return <span className="elapsed"><Timer strokeWidth={1.75} />{fmtDuration(Math.max(0, Math.floor(seconds)))}</span>;
}

/** 每条路径按数据方向绘制，虚线和亮脉冲都沿该路径运动 */
function Channel({ path, gradient, active, reverse }: {
  path: string; gradient: string; active: boolean; reverse: boolean;
}): JSX.Element {
  return <g className="channel" data-active={active} stroke={`url(#${gradient})`}>
    <path className="wire-glow" d={path} />
    <path className="wire" d={path} />
    {active && <>
      <path d={path} className="signal" />
      <path d={path} className="packet" pathLength="100" />
    </>}
    <path className="arrowhead wide-arrow" d={reverse ? "M144 91l-6 5 6 5" : "M136 9l6 5-6 5"} />
    <path className="arrowhead narrow-arrow" d={reverse ? "M252 59l6-8 6 8" : "M16 51l6 8 6-8"} />
  </g>;
}

/** 中心按钮直达回放，运行时显示本轮计时，完成后优先展示端到端耗时 */
function Conduit({ phase, live, wall, coding, replay }: {
  phase: Phase; live: LiveStatus; wall?: number | null; coding?: number; replay?: () => void;
}): JSX.Element {
  const id = useId().replace(/:/g, "");
  const { direction, tone } = phases[phase];
  const { label, icon: Icon } = signals[phase];
  const hubLoading = Boolean(live.running) || Icon === Loader2;
    const hub = (
      <Button variant="outline"
        className={cn(
          "hub h-auto flex-wrap whitespace-normal rounded-full border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold leading-[17px] text-[var(--accent-text)]",
          "shadow-[0_2px_7px_var(--tint),0_1px_2px_var(--border)] hover:border-[var(--tone-accent)] hover:bg-[var(--surface)] hover:text-[var(--accent-text)]",
          "max-[1120px]:flex-col max-[1120px]:gap-0.5 max-[1120px]:px-2.5 max-[1120px]:py-1.5",
          "max-[679px]:max-w-[min(76%,224px)] max-[679px]:flex-row max-[679px]:gap-x-1.5 max-[679px]:gap-y-0.5 max-[679px]:px-2.5 max-[679px]:py-1",
          phase === "done" && wall != null && wall >= 3600 && "max-[679px]:flex-col max-[679px]:py-1",
        )}
        data-hours={phase === "done" && wall != null && wall >= 3600}
        disabled={!replay} onClick={replay}>
        <span>
          {hubLoading ? <Loader2 className="spin" strokeWidth={2} aria-hidden="true" /> : <Icon strokeWidth={1.75} />}
          {label}
        </span>
        {live.running ? <Elapsed key={live.run_id} live={live} /> : phase === "done" && wall != null
          ? <span className="elapsed"><Timer strokeWidth={1.75} />总耗时 {fmtDuration(wall)}</span>
          : coding != null && <span className="elapsed"><Timer strokeWidth={1.75} />{fmtDuration(coding)}</span>}
      </Button>
    );
    return <div className="conduit" data-tone={tone} data-done={phase === "done"}>
    <svg className="channels" viewBox="0 0 280 110" preserveAspectRatio="none" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" x2="280" gradientUnits="userSpaceOnUse">
          <stop stopColor="var(--blue)" /><stop offset="1" stopColor="var(--green)" />
        </linearGradient>
      </defs>
      <Channel path="M0 43 C48 43 46 14 94 14 H186 C234 14 232 43 280 43"
        gradient={id} active={direction === "forward"} reverse={false} />
      <Channel path="M280 67 C232 67 234 96 186 96 H94 C46 96 48 67 0 67"
        gradient={id} active={direction === "reverse"} reverse />
      {[0, 280].map(x => <g key={x} stroke={x ? "var(--green)" : "var(--blue)"} fill="var(--surface)" strokeWidth={1.75}>
        <circle cx={x} cy="43" r="3" /><circle cx={x} cy="67" r="3" />
      </g>)}
    </svg>
    <svg className="vertical-channels" viewBox="0 0 280 110" preserveAspectRatio="none" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id + "v"} x1="0" x2="0" y1="0" y2="110" gradientUnits="userSpaceOnUse">
          <stop stopColor="var(--blue)" /><stop offset="1" stopColor="var(--green)" />
        </linearGradient>
      </defs>
      <Channel path="M118 0 C118 19 22 7 22 55 S118 91 118 110"
        gradient={id + "v"} active={direction === "forward"} reverse={false} />
      <Channel path="M162 110 C162 91 258 103 258 55 S162 19 162 0"
        gradient={id + "v"} active={direction === "reverse"} reverse />
    </svg>
    {replay ? (
      <Tooltip>
        <TooltipTrigger render={hub} />
        <TooltipContent>{coding != null && !live.running && phase !== "done" ? "打开当前任务回放 · Codex 累计运行" : "打开当前任务回放"}</TooltipContent>
      </Tooltip>
    ) : hub}
  </div>;
}

/** 两侧由同一阶段控制活动状态，标题旁仅补充已知的模型和计量 */
interface AgentProps {
  codex?: boolean;
  active: boolean;
  phase: Phase;
  label: string;
  description: string;
  children?: ReactNode;
}

/** 交接文案跟随阶段，宿主活动标记只控制动画，避免审查间隙误报就绪 */
function agentStatuses(phase: Phase, live: LiveStatus): [string, string] {
  switch (phase) {
    case "planning": return ["规划中", "就绪"];
    case "consulting": return ["待反馈", live.running ? "共议中" : "准备中"];
    case "awaiting_approval": return ["待确认", "就绪"];
    case "codex_coding": return ["等待回传", live.running ? "编码中" : "准备中"];
    case "clarifying": return ["协商中", "已请求"];
    case "cross_reviewing": return ["待反馈", live.running ? "审查中" : "准备中"];
    case "codex_fixing": return ["等待回传", live.running ? "修复中" : "准备中"];
    case "reviewing": return ["审查中", "已回传"];
    case "done": return ["已完成", "已完成"];
    case "blocked": return ["需介入", "已暂停"];
    case "idle": return ["就绪", "就绪"];
  }
}

/** 仅工作中的徽标使用参与者色，审批和任务结果沿用阶段语义色 */
function badgeTone(phase: Phase, active: boolean, codex: boolean): Tone {
  if (active) return codex ? "green" : "blue";
  if (phase === "done" || phase === "blocked" || (phase === "awaiting_approval" && !codex)) return phases[phase].tone;
  return "neutral";
}

/** 卡片主标题概括交接状态，副文案提示下一步 */
type StandbyCopy = [title: string, context: string];

/** 编码和返工期间宿主只做验证准备，回传后再执行检查 */
const verificationPrep: StandbyCopy = ["已下发派工单，准备独立验证", "核对调用关系与边界场景，待回传后执行复验"];

/** 终态缺少归档正文时只提示可查看的记录，不推测执行结果 */
const standbyCopy: Record<Phase, { antigravity: StandbyCopy; codex: StandbyCopy }> = {
  planning: {
    antigravity: ["正在梳理需求与实施范围", "规划进展将同步到本任务时间轴"],
    codex: ["编码环境已就绪，等待派单", "Antigravity 完成代码摸底后将自动派发明确改动范围与验收标准"],
  },
  consulting: {
    antigravity: ["已提交方案，等待意见", "收到反馈后将核对风险与备选方案"],
    codex: ["正在准备方案共议", "将结合项目代码评估方案与实施风险"],
  },
  awaiting_approval: {
    antigravity: ["落地方案已就绪，等待确认", "确认后将切出独立分支并派发 Codex 开始编码实施"],
    codex: ["等待方案确认，随即实施", "确认后将按既定分支与约束直接编写代码并运行自动化验证"],
  },
  codex_coding: {
    antigravity: verificationPrep,
    codex: ["正在准备本轮编码", "本机进程启动后，这里将同步编码进度"],
  },
  clarifying: {
    antigravity: ["等待确认协作请求", "请在时间轴查看 Codex 提出的问题或需要的协助"],
    codex: ["已发出协作请求", "等待 Antigravity 确认后继续执行"],
  },
  cross_reviewing: {
    antigravity: ["已提交改动，等待审查", "收到审查意见后将逐项核实"],
    codex: ["正在准备反向审查", "将检查指定范围内的代码改动和回归风险"],
  },
  codex_fixing: {
    antigravity: verificationPrep,
    codex: ["正在准备本轮修复", "本机进程启动后，这里将同步修复进度"],
  },
  reviewing: {
    antigravity: ["本轮改动已送审", "独立审查结果将同步到本任务时间轴"],
    codex: ["改动已回传，等待独立审查", "Antigravity 正在核验 Diff 与测试结果，如有问题将自动续跑修复"],
  },
  idle: {
    antigravity: ["架构规划与独立审查已就绪", "在对话中输入 /codex-pair 描述需求，即可启动双代理协作"],
    codex: ["本机 Codex 引擎已就绪", "等待接收任务派工单，执行期间将实时同步改动文件与进度"],
  },
  blocked: {
    antigravity: ["协作已暂停，等待处理", "请查看时间轴中的最近记录，确认恢复协作所需的条件"],
    codex: ["编码已暂停，等待处理", "解除外部限制或调整方案后，可原地续跑恢复上下文"],
  },
  done: {
    antigravity: ["本次协作已结束", "可在任务回放中查看审查与验收记录"],
    codex: ["本轮实施已结束", "可在改动文件和时间轴中回顾本轮工作"],
  },
};

/** 蓝图校验与终端脉冲分别标识两侧职责，颜色继承卡片主题 */
function StandbyGraphic({ codex }: { codex: boolean }): JSX.Element {
  return <svg className="standby-graphic" width="56" height="46" viewBox="0 0 64 52" aria-hidden="true"
    fill="none" stroke="var(--tone-accent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path stroke="var(--border)" strokeWidth="1" d="M2 10h60M2 26h60M2 42h60M8 3v46M32 3v46M56 3v46" />
    {codex ? <>
      <path stroke="var(--beam-tail)" d="M11 36v8h39M44 8h11v12" />
      <rect x="5" y="8" width="39" height="28" rx="5" fill="var(--tint)" />
      <path d="m13 17 5 5-5 5m10 0h6" />
      <path stroke="var(--beam-tail)" strokeWidth="2" d="M30 31h6l4-8 5 15 4-10 3 3h8" />
      <g fill="var(--beam-tail)" stroke="none">
        <rect x="52" y="5" width="6" height="6" rx="1.5" />
        <rect x="48" y="41" width="6" height="6" rx="1.5" />
      </g>
    </> : <>
      <circle cx="25" cy="26" r="20" strokeDasharray="2 4.28" />
      <circle cx="25" cy="26" r="14" fill="var(--tint)" />
      <path d="M25 3v6m0 34v6M2 26h6m34 0h6M11 12l4 4m20 20 4 4" />
      <path stroke="var(--beam-tail)" strokeWidth="2" d="m18 26 5 5 9-10" />
      <path stroke="var(--beam-tail)" d="m35 16 6-6h18m-11 5h8M35 36l6 6h13m-7-5h12" />
      <circle cx="59" cy="42" r="1.5" fill="var(--tone-accent)" />
    </>}
  </svg>;
}

/** 只有正文确实被裁剪时才挂载浮层交互，焦点留在卡片上也能翻阅长文 */
function TruncatedActivity({ text, children }: { text: string; children: ReactNode }): JSX.Element {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  /** 截断提示没有可操作子项，键盘翻页只滚动浮层 */
  function scrollText(event: KeyboardEvent<HTMLDivElement>): void {
    const body = panel.current;
    if (!open || !body || body.scrollHeight <= body.clientHeight) return;
    const line = parseFloat(getComputedStyle(body).lineHeight);
    const page = Math.max(line, body.clientHeight - line);
    if (event.key === "ArrowDown") body.scrollTop += line;
    else if (event.key === "ArrowUp") body.scrollTop -= line;
    else if (event.key === "PageDown") body.scrollTop += page;
    else if (event.key === "PageUp") body.scrollTop -= page;
    else if (event.key === "Home") body.scrollTop = 0;
    else if (event.key === "End") body.scrollTop = body.scrollHeight;
    else return;
    event.preventDefault();
  }

  return <HoverCard open={open} onOpenChange={setOpen}>
    <HoverCardTrigger delay={0} closeDelay={150} aria-describedby={open ? id : undefined}
      render={<div tabIndex={0} className={cn("agent-activity", focusRing)} onKeyDown={scrollText} />}>
      {children}
    </HoverCardTrigger>
    <HoverCardContent id={id} ref={panel} role="tooltip" tabIndex={-1} aria-hidden={!open}
      className="max-h-[min(360px,60dvh,var(--available-height))] w-max max-w-[min(460px,var(--available-width))] whitespace-pre-line leading-relaxed">
      {text}
    </HoverCardContent>
  </HoverCard>;
}

/** 同高的四行摘要也可能发生裁剪变化，正文更新时立即复测，宽度变化时由观察器复测 */
function ClampedText({ text }: { text: string }): JSX.Element {
  const para = useRef<HTMLParagraphElement>(null);
  const [truncated, setTruncated] = useState(false);
  // 切换浮层包装后需要观察新挂载的段落
  useLayoutEffect(() => {
    const el = para.current;
    if (!el) return;
    const measure = (): void => setTruncated(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, truncated]);

  const paragraph = <p ref={para}>{text}</p>;
  return truncated ? <TruncatedActivity text={text}>{paragraph}</TruncatedActivity>
    : <div className="agent-activity">{paragraph}</div>;
}

/** 工作进度和真实摘要独占正文区域，非活动且无正文时显示交接说明与插图 */
function Agent({ codex = false, active, phase, label, description, children }: AgentProps): JSX.Element {
  const Logo = codex ? CodexLogo : AntigravityLogo;
  const standby = !active && !description;
  const [title, context] = standbyCopy[phase][codex ? "codex" : "antigravity"];
  return <div className="agent" data-tone={codex ? "green" : "blue"} data-active={active}>
    <div className="agent-heading">
      <span className="avatar"><Logo /></span>
      <h3>{codex ? "Codex" : "Antigravity"}</h3>
      {children}
      <Badge tone={badgeTone(phase, active, codex)}
        className="col-start-4 row-start-1 px-1.5 [@container_agent_(max-width:165px)]:[grid-area:2/2] [@container_agent_(max-width:165px)]:justify-self-start">
        {active && <Loader2 className="spin size-3.5" strokeWidth={2} aria-hidden="true" />}
        {label}
      </Badge>
    </div>
    {standby ? <div className="agent-activity" data-standby="true">
      <div className="standby-copy"><p title={title}>{title}</p><span>{context}</span></div>
      <StandbyGraphic codex={codex} />
    </div> : description && <ClampedText text={description} />}
  </div>;
}

/** 非运行状态遵循任务的审查或阻塞结果，重置和死亡进程不得继续显示编码动画 */
function currentPhase(task: DashboardState["active_task"], live: LiveStatus): Phase {
  if (live.running) return live.phase || "codex_coding";
  if (live.stale_process_exited || (live.active_actor === "idle" && !live.task_id && live.phase === "done")) return "idle";
  return task?.phase ?? "idle";
}

/** 从实时快照定位到当前任务的历史回放 */
export interface StageProps {
  state: DashboardState;
  enrichedTask?: TaskRecord | null;
  onJumpToBatch?: (batchId: string) => void;
  canSendMessage: boolean;
  onOpenStage: (task: TaskRecord) => void;
  onReplay: (task: TaskKey) => void;
}

function workerIssue({ worker, latestDone, isRunning }: WorkerRowData) {
  if (isRunning || worker.status === "merged" || worker.status === "removed") return;
  if (worker.status === "interrupted" || latestDone?.interrupted) return { label: "已中止", tone: "amber" };
  if (worker.status === "failed" || (latestDone?.exit_code != null && latestDone.exit_code !== 0)) {
    return { label: "运行失败", tone: "red" };
  }
  const status = [worker.structured_status, latestDone?.structured_status, worker.status].find(value =>
    value && ["blocked", "need_clarification", "proposal_deviation", "need_external_help", "challenge", "clarifying"].includes(value));
  if (status) return structuredStatusMeta(status === "clarifying" ? "need_clarification" : status);
}

function WorkerGroup({ batch, onJumpToBatch, children }: {
  batch: WorkerBatchEntry;
  onJumpToBatch: StageProps["onJumpToBatch"];
  children: ReactNode;
}): JSX.Element {
  const total = batch.workers.length;
  const running = batch.runningCount > 0;
  const merged = batch.mergedCount === total;
  const sortedWorkers = batch.workers.map((row, index) => {
    const issue = workerIssue(row);
    return { row, index, issue, priority: row.isRunning ? 0 : issue ? 1 : 2 };
  }).sort((a, b) => a.priority - b.priority || a.index - b.index);
  const visibleWorkers = sortedWorkers.slice(0, 4);
  const listRef = useListMotion();
  const jump = () => onJumpToBatch?.(batch.id);
  const button = cn("flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs", focusRing,
    "focus-visible:ring-inset focus-visible:ring-offset-0");

  return <div className="agent worker-group" data-tone="green" data-active={batch.isRunning}>
    <div className="agent-heading">
      <span className="avatar"><CodexLogo /></span>
      <h3>Codex 工人组</h3>
      {children}
      <Badge tone={!running && !merged && batch.blockedCount > 0 ? "amber" : "green"}
        className="col-start-4 row-start-1 shrink-0 whitespace-nowrap px-1.5">
        {running && <Loader2 className="spin size-3.5" strokeWidth={2} aria-hidden="true" />}
        {running ? `${batch.runningCount} 运行中` : `${total} 名工人`}
      </Badge>
    </div>
    <div ref={listRef} className="flex min-w-0 flex-col gap-0.5 self-start">
      {visibleWorkers.map(({ row, index, issue }) => {
        const { worker, liveRun, isRunning } = row;
        const name = row.workerLabel ?? row.workerId;
        const status = isRunning ? liveRun?.last_action?.trim().split(/[\r\n]/, 1)[0] || "正在独立工作区执行任务…"
          : issue?.label ?? (worker.status === "removed" ? "已清理" : worker.status === "merged" ? "已合并" : "已完成");
        return <button key={row.key} data-motion-key={row.key} type="button" title={`${name} · ${status}`}
          className={cn(button, "h-8 justify-start text-left", isRunning
            ? "bg-[color-mix(in_srgb,var(--blue)_4.5%,var(--surface))]" : "enabled:hover:bg-accent/25")}
          onClick={jump} disabled={!onJumpToBatch}>
          <WorkerAvatar seed={row.workerId} index={index} status={isRunning ? "running" : issue ? "issue" : "done"} size="sm" />
          <span className={cn("shrink-0 truncate font-semibold text-foreground", isRunning ? "max-w-[42%]" : "max-w-[56%]")}>
            {name}
          </span>
          {isRunning ? (
            <Loader2 className="spin size-3.5 shrink-0 text-[var(--blue)]" strokeWidth={2} aria-hidden="true" />
          ) : issue ? (
            <AlertCircle className={cn("size-3.5 shrink-0", issue.tone === "red" ? "text-[var(--red)]" : "text-[var(--amber)]")}
              strokeWidth={1.75} aria-hidden="true" />
          ) : worker.status !== "removed" && (
            <CheckCircle2 className="size-3.5 shrink-0 text-[var(--green)]" strokeWidth={1.75} aria-hidden="true" />
          )}
          <span className={cn("min-w-0 truncate", isRunning ? "flex-1 text-foreground/80" : worker.status === "removed" && "text-muted-foreground")}>
            {status}
          </span>
          {isRunning ? <LiveElapsed key={liveRun?.run_id ?? row.workerId} startedEpoch={liveRun?.started_epoch}
            elapsedSec={liveRun?.elapsed_sec} className="ml-auto shrink-0 text-xs" />
            : row.durationSec != null && <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
              {fmtDuration(row.durationSec)}
            </span>}
        </button>;
      })}
      {total > visibleWorkers.length && <button type="button" data-motion-tail=""
        style={{ "--stagger": Math.min(visibleWorkers.length, 5) } as CSSProperties}
        className={cn(button, "min-h-6 justify-center text-primary enabled:hover:bg-accent/25")}
        onClick={jump} disabled={!onJumpToBatch}>+{total - visibleWorkers.length} 名 Codex 工人 · 查看全部</button>}
    </div>
  </div>;
}

/** 协商和审查只采用最新回传之后的宿主回复，避免沿用上一轮意见 */
function hostActivity(phase: Phase, task: DashboardState["active_task"], active: boolean): string {
  if (phase === "done" || phase === "blocked") return readableSummary(task?.summary);
  if (phase === "awaiting_approval") {
    const plan = task?.events.slice().reverse().find(item => item.kind === "plan");
    return [task?.summary, plan?.detail].map(readableSummary).find(text => text.includes("\n")) ?? "";
  }
  if (!active) return "";
  if (phase === "clarifying") {
    const latest = task?.events.slice().reverse().find(item =>
      item.kind === "codex_done" || (item.actor === "codex" && item.kind === "clarify")
      || (item.actor === "antigravity" && ["clarify", "consult", "plan", "review"].includes(item.kind)));
    if (latest?.actor === "antigravity") {
      const reply = readableSummary(latest.detail) || readableSummary(latest.title);
      if (reply) return reply;
    }
    if (latest?.structured_status === "need_external_help") return "Codex 请求协助，等待 Antigravity 处理";
    if (latest?.structured_status === "proposal_deviation") return "Codex 提出方案调整，等待 Antigravity 确认";
    return "Codex 请求澄清，等待 Antigravity 回复";
  }
  if (phase === "reviewing") {
    const latest = task?.events.slice().reverse().find(item =>
      item.kind === "codex_done" || (item.actor === "antigravity" && item.kind === "review"));
    if (latest?.kind === "codex_done" && latest.structured_status === "request_review") {
      return "Codex 请求提前审查关键骨架，等待 Antigravity 核查";
    }
    if (latest?.kind === "review") {
      const review = readableSummary(latest.detail) || readableSummary(latest.title);
      if (review) return review;
    }
    return "正在独立审查本轮改动与测试结果";
  }
  const plan = task?.events.slice().reverse().find(item => item.actor === "antigravity" && item.kind === "plan");
  return readableSummary(plan?.detail) || readableSummary(plan?.title) || "正在分析代码库，梳理需求与实施范围";
}

/** 省略桥接器生成的状态行，让卡片优先显示协商、骨架审查或交付正文 */
function codexActivity(phase: Phase, live: LiveStatus, last?: TimelineEvent): string {
  if (live.running) return live.last_action.trim() || phases[phase].label;
  const skeleton = phase === "reviewing" && last?.structured_status === "request_review";
  if (!last || (phase !== "clarifying" && phase !== "done" && !skeleton)) return "";
  const detail = last.structured_status ? last.detail.replace(/^\*\*(?:状态|结论)\*\* .*?(?:\r?\n|$)/, "") : last.detail;
  const summary = last.structured_result?.summary;
  return readableSummary(detail) || readableSummary(typeof summary === "string" ? summary : last.last_message_preview);
}

/** 任务头部、交接状态与当前活动共用实时快照 */
export function CollaborationStage({ state, onReplay, canSendMessage, enrichedTask, onJumpToBatch, onOpenStage }: StageProps): JSX.Element {
  const { active_task: task, live: latest, active_workspace_key: workspace } = state;
  const entries = useMemo(() => buildTimelineEntries(enrichedTask ?? task, latest), [enrichedTask, task, latest]);
  const batch = entries.slice().reverse().find((entry): entry is WorkerBatchEntry =>
    entry.kind === "worker_batch" && entry.workers.length >= 2);
  const runs = latest.active_runs?.filter(run => run.running) ?? [];
  // 最近更新可能来自刚退出的进程。仅在 Codex 持有当前任务时接续同任务的运行
  const live = latest.running || (task && task.active_actor !== "codex") ? latest
    : runs.slice().reverse().find(run => !task || run.task_id === task.task_id) ?? latest;
  const phase = currentPhase(task, live);
  const rows = task?.model_usage ?? [];
  const codex = rows.filter(row => row.actor === "codex");
  const duration = codex.length ? codex.reduce((sum, row) => sum + (row.duration_sec ?? 0), 0) : undefined;
  const last = task?.events.slice().reverse().find(event => event.kind === "codex_done");
  const model = live.model || task?.codex_model || last?.model;
  const resolvedModel = live.model || runs.find(run => (!task || run.task_id === task.task_id) && run.model)?.model
    || task?.codex_model || last?.model;
  const effort = live.effort || live.effort_override || task?.effort_override || task?.codex_effort || last?.effort;
  const source = live.effort_source ?? (live.effort_override ? "override" : task?.effort_source);
  const override = source ? source === "override" : Boolean(task?.effort_override);
  const planningActive = task?.active_actor === "antigravity"
    && (phase === "planning" || phase === "reviewing" || phase === "clarifying");
  const planning = hostActivity(phase, task, planningActive);
  const outcome = codexActivity(phase, live, last);
  const [hostLabel, codexLabel] = agentStatuses(phase, live);
  return (
    <Card className="stage shrink-0" role="region" aria-label="协作任务">
      <TaskHeading compact task={task} phase={phase}
        workspace={state.workspaces.find(item => item.workspace_key === workspace)?.name}>
        {task?.phase === "done" && <Button size="sm" variant="outline" className="ml-auto" onClick={() => onOpenStage(task)}>
          <FileText aria-hidden="true" />查看总汇报
        </Button>}
        {(runs.length > 1 || (!latest.running && runs.length > 0)) &&
          <Badge tone="blue" className="gap-1.5">
            <Loader2 className="spin size-3" strokeWidth={2} aria-hidden="true" />{runs.length} 名工人运行中
          </Badge>}
      </TaskHeading>
      <div className="arena">
        <Agent active={planningActive} phase={phase} label={hostLabel} description={planning}>
          {task?.antigravity_model && <span className="spec-model" title={task.antigravity_model}>{task.antigravity_model}</span>}
        </Agent>
        <Conduit phase={phase} live={live} wall={task?.wall_duration_sec} coding={task?.total_codex_sec ?? duration}
          replay={task ? () => onReplay(task) : undefined} />
        {batch ? <WorkerGroup batch={batch} onJumpToBatch={onJumpToBatch}>
          <CodexSpecs rows={rows} model={resolvedModel} effort={effort} override={override} />
        </WorkerGroup> : <Agent codex active={Boolean(live.running)} phase={phase} label={codexLabel} description={outcome}>
          <CodexSpecs rows={rows} model={model} effort={effort} override={override} />
        </Agent>}
      </div>
      {workspace && <LiveRunControls key={JSON.stringify([workspace, task?.task_id])}
        workspace={workspace} taskId={task?.task_id} live={latest} workers={(enrichedTask ?? task)?.workers} />}
      {task && (task.phase === "awaiting_approval" || (canSendMessage && task.phase === phase)) &&
        <ControlBar task={task} onOpenPlan={() => onOpenStage(task)} />}
    </Card>
  );
}
