import { useEffect, useState } from "react";
import {
  Activity, AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, CirclePause, ClipboardCheck,
  Code2, Compass, Cpu, FileSearch, Gauge, Repeat, RotateCcw, Search, Shield, Terminal,
  Timer, type LucideIcon,
} from "lucide-react";
import type { DashboardState, LiveStatus, Phase, TaskKey } from "../types";
import { fmtClock, phases } from "../utils/format";
import { TaskHeading } from "./TaskHeading";

/** 流向与步骤由同一阶段决定，审批中不传输信号 */
const signals: Record<Phase, { icon: LucideIcon; label: string }> = {
  planning: { icon: Search, label: "评估方案" },
  awaiting_approval: { icon: CirclePause, label: "等待确认" },
  codex_coding: { icon: ArrowRight, label: "派发编码" },
  codex_fixing: { icon: Repeat, label: "返工修复" },
  reviewing: { icon: ArrowLeft, label: "回传审查" },
  done: { icon: CheckCircle2, label: "协作完成" },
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
  return <span className="elapsed mono"><Timer strokeWidth={1.75} />{fmtClock(seconds)}</span>;
}

/** 百分比几何保留圆形端点，反向审查时同时反转虚线和信号点 */
function Conduit({ phase, live }: { phase: Phase; live: LiveStatus }): JSX.Element {
  const { direction, tone } = phases[phase];
  const { label, icon: Icon } = signals[phase];
  return (
    <div className="conduit" data-tone={tone} data-direction={direction}>
      <span className="signal-label"><Icon strokeWidth={1.75} />{label}</span>
      <svg className="track" height="20" width="100%" fill="none" aria-hidden="true">
        <line x1="0" x2="100%" y1="10" y2="10" stroke="currentColor" strokeWidth="2" opacity=".22" />
        <line className="signal-line" x1="0" x2="100%" y1="10" y2="10" stroke="currentColor" strokeWidth="2" />
        <circle cx="0" cy="10" r="4" />
        <circle cx="100%" cy="10" r="4" />
        {direction !== "still" && <g className="pulse">
          <circle cx="0" cy="10" r="8" fill="currentColor" opacity=".18" />
          <circle cx="0" cy="10" r="4" fill="currentColor" />
        </g>}
      </svg>
      {live.running && <Elapsed key={live.run_id} live={live} />}
    </div>
  );
}

/** 代理状态由当前执行者和流程终态共同决定 */
interface AgentProps {
  codex?: boolean;
  active: boolean;
  status: string;
  live?: LiveStatus;
}

/** 模型、推理强度和沙箱仅在数据可用时展示 */
function Agent({ codex = false, active, status, live }: AgentProps): JSX.Element {
  const Icon = codex ? Terminal : Compass;
  return (
    <div className="agent" data-tone={codex ? "green" : "blue"} data-active={active}>
      <div className="agent-body">
        <div className="agent-heading">
          <span className="avatar"><Icon strokeWidth={1.75} /></span>
          <div>
            <h3>{codex ? "Codex CLI" : "Antigravity"}</h3>
            <p>{codex ? "代码实施 · 自动测试" : "架构规划 · 独立审查"}</p>
          </div>
          <span className="badge" data-tone={active ? (codex ? "green" : "blue") : "neutral"}>
            {active && <Activity strokeWidth={1.75} />}{active ? "工作中" : "待命"}
          </span>
        </div>
        <p className="agent-description" title={status}>{status}</p>
      </div>
      {codex && live && (live.model || live.effort || live.sandbox) && <div className="agent-meta wrap">
        {live.model && <span className="chip" title="模型"><Cpu strokeWidth={1.75} />{live.model}</span>}
        {live.effort && <span className="chip" title="推理强度"><Gauge strokeWidth={1.75} />{live.effort}</span>}
        {live.sandbox && <span className="chip" title="沙箱"><Shield strokeWidth={1.75} />{live.sandbox}</span>}
      </div>}
    </div>
  );
}

const steps = [
  { name: "需求摸底", icon: Search },
  { name: "方案确认", icon: ClipboardCheck },
  { name: "Codex 编码", icon: Code2 },
  { name: "独立审查", icon: FileSearch },
  { name: "验收交付", icon: CheckCircle2 },
];

/** 返工阶段回到编码节点，只有验收后才点亮交付节点 */
function Pipeline({ phase }: { phase: Phase }): JSX.Element {
  const { step, tone } = phases[phase];
  return <ol className="pipeline" aria-label="协作流程">
    {steps.map(({ name, icon: Icon }, index) => {
      const complete = index < step || phase === "done";
      const current = index === step && !complete;
      return <li key={name} aria-current={current ? "step" : undefined}
        data-tone={complete ? "green" : current ? tone : "neutral"} data-complete={complete}>
        <span><Icon strokeWidth={1.75} /></span>{name}
      </li>;
    })}
  </ol>;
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
      live.last_action || (live.running ? "正在执行派工单" : "等待本机进程启动"),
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

/** 任务头部、代理交接、流程轨道与最新消息共用同一快照 */
export function CollaborationStage({ state, resetting, onReset, onReplay }: StageProps): JSX.Element {
  const { active_task: task, live, active_workspace_key: workspace } = state;
  const phase = currentPhase(state);
  const [planning, coding] = agentDescriptions(phase, live);
  const action = live.stale_process_exited ? "本机进程已退出，运行状态已失效"
    : live.running || phase === "idle" ? live.last_action : task?.summary || live.last_action;
  const config = { ...live, model: live.model || task?.codex_model, effort: live.effort || task?.codex_effort };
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
        <Agent active={planningActive} status={planning} />
        <Conduit phase={phase} live={live} />
        <Agent codex live={config} active={Boolean(live.running)} status={coding} />
      </div>
      <Pipeline phase={phase} />
      <div className="group live-strip" data-tone={phases[phase].tone}>
        <div className="row"><Activity strokeWidth={1.75} /><span>{action || phases[phase].label}</span></div>
        {task && <button className="link" onClick={() => onReplay(task)}>查看全流程回放<ArrowRight strokeWidth={1.75} /></button>}
      </div>
    </section>
  );
}
