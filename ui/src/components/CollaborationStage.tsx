import { useEffect, useId, useState, type ReactNode } from "react";
import {
  AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, CirclePause, Repeat, RotateCcw, Search,
  Timer, type LucideIcon,
} from "lucide-react";
import { AntigravityLogo, CodexLogo } from "./BrandLogos";
import type { DashboardState, LiveStatus, Phase, TaskKey } from "../types";
import { fmtDuration, phases } from "../utils/format";
import { CodexSpecs } from "./ModelUsagePanel";
import { TaskHeading } from "./TaskHeading";

/** 交接方向与状态共用任务阶段，审批中不传输信号 */
const signals: Record<Phase, { icon: LucideIcon; label: string }> = {
  planning: { icon: Search, label: "评估方案" },
  awaiting_approval: { icon: CirclePause, label: "等待确认" },
  codex_coding: { icon: ArrowRight, label: "派发编码" },
  codex_fixing: { icon: Repeat, label: "返工修复" },
  reviewing: { icon: ArrowLeft, label: "回传审查" },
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
    <button className="hub" data-hours={phase === "done" && wall != null && wall >= 3600}
      title={replay ? "打开当前任务回放" : undefined} disabled={!replay} onClick={replay}>
      <span><Icon strokeWidth={1.75} />{label}</span>
      {live.running ? <Elapsed key={live.run_id} live={live} /> : phase === "done" && wall != null
        ? <span className="elapsed"><Timer strokeWidth={1.75} />总耗时 {fmtDuration(wall)}</span>
        : coding != null && <span className="elapsed" title="Codex 累计编码"><Timer strokeWidth={1.75} />{fmtDuration(coding)}</span>}
    </button>
  </div>;
}

/** 两侧由同一阶段控制活动状态，标题旁仅补充已知的模型和计量 */
interface AgentProps {
  codex?: boolean;
  active: boolean;
  status: string;
  children?: ReactNode;
}

/** 状态固定在右上角，当前工作最多展示两行，悬停可读完整摘要 */
function Agent({ codex = false, active, status, children }: AgentProps): JSX.Element {
  const Logo = codex ? CodexLogo : AntigravityLogo;
  return <div className="agent" data-tone={codex ? "green" : "blue"} data-active={active}>
    <div className="agent-heading">
      <span className="avatar"><Logo /></span>
      <div className="agent-identity">
        <h3>{codex ? "Codex CLI" : "Antigravity"}</h3>
        {children}
      </div>
      <span className="badge" data-tone={active ? (codex ? "green" : "blue") : "neutral"}>
        {active ? "工作中" : "待命"}
      </span>
    </div>
    <div className="agent-activity" title={status}>
      <p key={status} className={active && codex ? "ticker" : undefined}>{status}</p>
    </div>
  </div>;
}

/** 非运行状态遵循任务的审查或阻塞结果，重置和死亡进程不得继续显示编码动画 */
function currentPhase({ active_task: task, live }: DashboardState): Phase {
  if (live.running) return live.phase || "codex_coding";
  if (live.stale_process_exited || (live.active_actor === "idle" && !live.task_id && live.phase === "done")) return "idle";
  return task?.phase ?? "idle";
}

/** 状态说明依据当前交接阶段生成，避免推测测试结果 */
function agentDescriptions(phase: Phase, live: LiveStatus): [string, string] {
  switch (phase) {
    case "planning": return ["分析代码库，梳理需求与实施范围", "等待派工单"];
    case "awaiting_approval": return ["方案已提交，等待你确认", "确认方案后开始实施"];
    case "reviewing": return ["独立审查代码改动与测试结果", "已回传本轮执行结果"];
    case "done": return ["已完成独立审查与验收", "本轮实施已结束"];
    case "blocked": return ["等待处理阻塞问题", "已暂停执行"];
    case "idle": return ["等待下一步指令", "当前没有运行中的进程"];
    default: return [
      phase === "codex_fixing" ? "等待修复结果，准备复验" : "等待实施结果，准备独立审查",
      live.running ? "正在执行派工单" : "等待本机进程启动",
    ];
  }
}

/** 实时舞台只允许重置运行标记，回放始终定位到当前任务 */
export interface StageProps {
  state: DashboardState;
  resetting: boolean;
  onReset: () => Promise<void>;
  onReplay: (task: TaskKey) => void;
}

/** 按交接阶段选取最近的实际工作，空归档沿用阶段说明 */
function activities(phase: Phase, live: LiveStatus, task: DashboardState["active_task"], report?: string | null): [string, string] {
  const [planning, coding] = agentDescriptions(phase, live);
  let hostAction: string | undefined;
  if (phase === "done" || phase === "blocked") {
    hostAction = task?.summary.trim();
  } else if (phase === "planning" || phase === "reviewing" || phase === "awaiting_approval") {
    hostAction = task?.events.slice().reverse().find(item => item.actor === "antigravity" && item.title.trim())?.title;
  }
  const headline = report?.trim().split("\n", 1)[0].replace(/^[#* ]+|[* ]+$/g, "");
  const action = live.running ? live.last_action.trim() : phase === "done" && headline;
  return [hostAction || planning, action || coding];
}

/** 任务头部、交接状态与当前活动共用实时快照 */
export function CollaborationStage({ state, resetting, onReset, onReplay }: StageProps): JSX.Element {
  const { active_task: task, live, active_workspace_key: workspace } = state;
  const phase = currentPhase(state);
  const rows = task?.model_usage ?? [];
  const codex = rows.filter(row => row.actor === "codex");
  const duration = codex.length ? codex.reduce((sum, row) => sum + (row.duration_sec ?? 0), 0) : undefined;
  const last = task?.events.slice().reverse().find(event => event.kind === "codex_done");
  const model = live.model || task?.codex_model || last?.model;
  const effort = live.effort || live.effort_override || task?.effort_override || task?.codex_effort || last?.effort;
  const [planning, outcome] = activities(phase, live, task, last?.detail.trim() || last?.last_message_preview);
  const planningActive = task?.active_actor === "antigravity" && (phase === "planning" || phase === "reviewing");
  const canReset = live.running && workspace;
  return (
    <section className="card stage" aria-label="协作任务">
      <TaskHeading task={task} phase={phase} session={live.session_id}
        workspace={state.workspaces.find(item => item.workspace_key === workspace)?.name}>
        {canReset && <button className="action reset" disabled={resetting}
          onClick={() => void onReset()} aria-label="重置实时状态" title="仅清除失效的运行标志，不会终止 CLI">
          <RotateCcw className={resetting ? "spin" : ""} strokeWidth={1.75} /><span>重置状态</span>
        </button>}
      </TaskHeading>
      <div className="arena">
        <Agent active={planningActive} status={planning}>
          {task?.antigravity_model && <span className="chip spec-model" title={task.antigravity_model}>{task.antigravity_model}</span>}
        </Agent>
        <Conduit phase={phase} live={live} wall={task?.wall_duration_sec} coding={task?.total_codex_sec ?? duration}
          replay={task ? () => onReplay(task) : undefined} />
        <Agent codex active={Boolean(live.running)} status={outcome}>
          <CodexSpecs rows={rows} model={model} effort={effort} />
        </Agent>
      </div>
    </section>
  );
}
