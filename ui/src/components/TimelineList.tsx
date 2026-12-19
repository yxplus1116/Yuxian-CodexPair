import { useEffect, useId, useRef, useState } from "react";
import {
  Activity, AlertCircle, ArrowDownWideNarrow, ArrowUpNarrowWide, ChevronRight, CheckCircle2, Clock3, Coins, Cpu, GitCommitHorizontal, User,
} from "lucide-react";
import { EventActions } from "./ArtifactModal";
import { AntigravityLogo, CodexLogo } from "./BrandLogos";
import type { TaskRecord, TimelineEvent } from "../types";
import { fmtDuration, fmtShortTime, fmtTokens, formatDurationInText, usageTitle } from "../utils/format";
import { EventDetail } from "./EventDetail";
import { SessionButton } from "./Feedback";

const actors = {
  antigravity: { name: "Antigravity", icon: AntigravityLogo, tone: "blue" },
  codex: { name: "Codex CLI", icon: CodexLogo, tone: "green" },
  user: { name: "你", icon: User, tone: "amber" },
  system: { name: "系统", icon: Activity, tone: "neutral" },
  idle: { name: "系统", icon: Activity, tone: "neutral" },
};

/** 轮次元数据保持单行高度，只有确实提供计量或退出码时才显示相应字段 */
function EventMeta({ event }: { event: TimelineEvent }): JSX.Element {
  const usage = event.token_usage;
  const success = event.exit_code === 0;
  const Result = success ? CheckCircle2 : AlertCircle;
  const model = [event.model, event.effort].filter(Boolean).join(" · ");
  return <div className="wrap event-meta">
    {event.mode && <span className="mode">{event.mode.toUpperCase()}</span>}
    {event.duration_sec != null && <span><Clock3 strokeWidth={1.75} />{fmtDuration(event.duration_sec)}</span>}
    {usage?.billable_tokens != null && <span title={usageTitle(usage)}>
      <Coins strokeWidth={1.75} />{fmtTokens(usage.billable_tokens)} tok
    </span>}
    {model && <span className="round-model" title={model}><Cpu strokeWidth={1.75} /><b>{model}</b></span>}
    {event.exit_code != null && <span className="outcome" data-tone={success ? "green" : "red"}>
      <Result strokeWidth={1.75} />{success ? "成功" : `失败 (exit ${event.exit_code})`}
    </span>}
    {event.session_id && <SessionButton id={event.session_id} />}
  </div>;
}

/** 轨道仅使用事件类型与结果，不从用户编写的标题猜测阶段 */
function stageName(event: TimelineEvent): string {
  switch (event.kind) {
    case "plan": return "方案";
    case "approval": return "确认";
    case "dispatch": return "派发";
    case "review_fix": return "返工";
    case "codex_done":
      if (event.exit_code != null && event.exit_code !== 0) return "异常";
      return event.phase === "codex_fixing" ? "修复" : "编码";
    case "review": return "审查";
    case "completed": return "验收";
    case "blocked": return "阻塞";
    default: return "记录";
  }
}

/** 顶部始终按归档顺序排列，正文默认最新在前。同秒事件也保留真实交接先后 */
export function TimelineList({ task, revision }: { task: TaskRecord; revision: string | number }): JSX.Element {
  const { events } = task;
  const [descending, setDescending] = useState(true);
  const [highlight, setHighlight] = useState<string>();
  const timer = useRef<number>();
  const prefix = useId();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (!events.length) return <div className="empty"><GitCommitHorizontal strokeWidth={1.75} />暂无事件记录</div>;
  const ordered = descending ? [...events].reverse() : events;
  const Sort = descending ? ArrowDownWideNarrow : ArrowUpNarrowWide;

  /** 每次跳转只高亮最新目标，减少动态效果时仍立即定位 */
  function jump(eventId: string): void {
    const target = document.getElementById(prefix + eventId);
    if (!target) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: reduce ? "instant" : "smooth", block: "start" });
    window.clearTimeout(timer.current);
    setHighlight(eventId);
    timer.current = window.setTimeout(() => setHighlight(undefined), 1400);
  }

  return <>
    <header className="timeline-heading group">
      <h3 className="row">任务时间轴<span className="count">{events.length}</span></h3>
      {events.length >= 2 && <button className="sort-events" aria-pressed={descending}
        title={descending ? "切换到正序查看" : "切换到最新在前"} onClick={() => setDescending(!descending)}>
        <Sort strokeWidth={1.75} />{descending ? "最新在前" : "正序查看"}
      </button>}
    </header>
    {events.length >= 2 && <nav className="overview-rail" aria-label="协作步骤概览">
      {events.map((event, index) => {
        const failed = event.kind === "blocked" || (event.exit_code != null && event.exit_code !== 0);
        const tone = failed ? "red" : event.kind === "completed" ? "green" : actors[event.actor].tone;
        return <span key={event.event_id} data-tone={tone}>
          {index > 0 && <ChevronRight strokeWidth={1.75} />}
          <button title={formatDurationInText(event.title)} aria-controls={prefix + event.event_id}
            aria-current={highlight === event.event_id ? "step" : undefined} onClick={() => jump(event.event_id)}>
            <i aria-hidden="true" />{index + 1} {stageName(event)}
            {event.kind === "codex_done" && event.duration_sec != null && <span>{fmtDuration(event.duration_sec)}</span>}
          </button>
        </span>;
      })}
    </nav>}
    <ol className="timeline" reversed={descending}>
      {ordered.map(event => {
        const { name, icon: Icon, tone } = actors[event.actor] ?? actors.system;
        return (
          <li key={event.event_id} id={prefix + event.event_id} tabIndex={-1}
            data-highlight={highlight === event.event_id}>
            <div className="actor-node" data-tone={tone}><Icon strokeWidth={1.75} /></div>
            <div className="event">
              <div className="group">
                <strong data-tone={tone}>{name}</strong>
                <time dateTime={event.timestamp} title={event.timestamp}>{fmtShortTime(event.timestamp)}</time>
              </div>
              <h3>{formatDurationInText(event.title)}</h3>
              <EventMeta event={event} />
              {event.detail.trim() && <EventDetail text={event.detail} />}
              <EventActions event={event} task={task} revision={revision}
                actor={<span className="row" data-tone={tone}><Icon strokeWidth={1.75} />{name}</span>} />
            </div>
          </li>
        );
      })}
    </ol>
  </>;
}
