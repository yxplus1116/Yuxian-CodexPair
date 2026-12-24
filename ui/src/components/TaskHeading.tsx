import type { ReactNode } from "react";
import {
  AlertCircle, CheckCircle2, CircleDashed, ClipboardCheck, Clock3, Code2, FileSearch, Flag,
  Folder, GitBranch, Layers3, MessageCircleQuestion, MessagesSquare, Repeat, ScanSearch, Search, Zap, type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { CollabDepth, Phase, TaskRecord } from "@/schemas/dashboard";
import { collabDepthsMeta, collabModes, fmtDuration, phases } from "../utils/format";
import { SessionButton } from "./Feedback";

/** 实时与回放使用相同的阶段名称和颜色 */
const phaseIcons: Record<Phase, LucideIcon> = {
  planning: Search, consulting: MessagesSquare, awaiting_approval: ClipboardCheck, codex_coding: Code2,
  clarifying: MessageCircleQuestion, reviewing: FileSearch, cross_reviewing: ScanSearch,
  codex_fixing: Repeat, done: CheckCircle2, blocked: AlertCircle, idle: CircleDashed,
};

export function PhaseBadge({ phase }: { phase: Phase }): JSX.Element {
  const Icon = phaseIcons[phase];
  return <Badge tone={phases[phase].tone}><Icon aria-hidden="true" className="size-3.5" />{phases[phase].label}</Badge>;
}

/** 历史摘要与详情只标注已知的协作深度，旧归档不推断默认值 */
export function DepthBadge({ depth }: { depth?: CollabDepth | null }): JSX.Element | null {
  const meta = depth && collabDepthsMeta[depth];
  return meta?.label ? <Badge tone={meta.tone} title="协作深度">{meta.label}</Badge> : null;
}

/** 实时舞台只展示任务身份，历史详情默认保留阶段和会话操作 */
interface HeadingProps {
  task: TaskRecord | null;
  phase: Phase;
  compact?: boolean;
  workspace?: string;
  session?: string | null;
  children?: ReactNode;
}

/** 将身份、阶段、执行轨道与低频操作分层，回放复用相同任务标识 */
export function TaskHeading({ task, phase, compact = false, workspace, session, children }: HeadingProps): JSX.Element {
  const sid = session || task?.codex_session_id;
  const project = task?.workspace_name || workspace;
  const milestone = task?.track === "track_b";
  const Track = milestone ? Layers3 : Zap;
  const mode = task?.collab_mode;
  return (
    <div className="task-head" data-compact={compact}>
      <div className="wrap task-title">
        <h2 className="min-w-0" title={task?.title}>{task?.title || "YuXian & Codex 实时协作"}</h2>
        {compact && children}
        {!compact && <PhaseBadge phase={phase} />}
        {!compact && task && <Badge variant="secondary">
          <Track aria-hidden="true" className="size-3.5" />{milestone ? "大需求里程碑" : "小改动直跑"}
        </Badge>}
        {!compact && mode && mode !== "standard" && <Badge variant="outline">{collabModes[mode]}</Badge>}
        {!compact && <DepthBadge depth={task?.collab_depth} />}
      </div>
      <div className="wrap task-info">
        {project && <span title={task?.cwd}><Folder strokeWidth={1.75} />{project}</span>}
        {task?.git_branch && <span title={task.git_branch}><GitBranch strokeWidth={1.75} />{task.git_branch}</span>}
        {task?.milestone && <span title={task.milestone}><Flag strokeWidth={1.75} />{task.milestone}</span>}
        {task && <span><Repeat strokeWidth={1.75} />轮次 {task.round_num} / {task.max_rounds}</span>}
        {task?.wall_duration_sec != null && <span
          title={`端到端总耗时 ${fmtDuration(task.wall_duration_sec)}\nCodex 累计运行 ${fmtDuration(task.total_codex_sec)}`}>
          <Clock3 strokeWidth={1.75} />总耗时 {fmtDuration(task.wall_duration_sec)}
        </span>}
      </div>
      {!compact && (sid || children) && <div className="row task-actions">
        {sid && <SessionButton key={sid} id={sid} />}
        {children}
      </div>}
    </div>
  );
}
