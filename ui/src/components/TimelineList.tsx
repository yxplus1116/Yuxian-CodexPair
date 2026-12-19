import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  Activity, AlertCircle, ArrowDownWideNarrow, ArrowUpNarrowWide, CheckCircle2, Clock3, Coins, Cpu, GitCommitHorizontal, User,
} from "lucide-react";
import { EventActions } from "./ArtifactModal";
import { AntigravityLogo, CodexLogo } from "./BrandLogos";
import type { TaskRecord, TimelineEvent } from "../types";
import { reducedMotion } from "../useOverlay";
import { actorTones, fmtDuration, fmtShortTime, fmtTokens, formatDurationInText, usageTitle } from "../utils/format";
import { TimelineOverviewTrigger } from "./TimelineOverview";
import { EventDetail } from "./EventDetail";
import { SessionButton } from "./Feedback";

const actors = {
  antigravity: { name: "Antigravity", icon: AntigravityLogo },
  codex: { name: "Codex CLI", icon: CodexLogo },
  user: { name: "你", icon: User },
  system: { name: "系统", icon: Activity },
  idle: { name: "系统", icon: Activity },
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

/** 同一步骤每次选择都产生新的跳转，轮询不会再次触发 */
export interface TimelineJump {
  id: string;
  nonce: number;
}

/** 实时视图的入口在上方页签，历史视图在正文标题旁提供入口 */
interface TimelineProps {
  task: TaskRecord;
  revision: string | number;
  hideTitle?: boolean;
  jump?: TimelineJump;
}

/** 正文默认最新在前，总览始终使用原始事件顺序 */
export function TimelineList({ task, revision, hideTitle, jump }: TimelineProps): JSX.Element {
  const { events } = task;
  const [descending, setDescending] = useState(true);
  const [highlight, setHighlight] = useState<string>();
  const timer = useRef<number>();
  const prefix = useId();
  useEffect(() => () => window.clearTimeout(timer.current), []);

  /** 待页签内容挂载后定位，跳转不改变当前排序或正文折叠状态 */
  const jumpTo = useCallback((eventId: string): void => {
    const target = document.getElementById(prefix + eventId);
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: reducedMotion() ? "instant" : "smooth", block: "start" });
    window.clearTimeout(timer.current);
    setHighlight(eventId);
    timer.current = window.setTimeout(() => setHighlight(undefined), 1400);
  }, [prefix]);
  useLayoutEffect(() => {
    if (jump) jumpTo(jump.id);
  }, [jump, jumpTo]);

  if (!events.length) return <div className="empty"><GitCommitHorizontal strokeWidth={1.75} />暂无事件记录</div>;
  const ordered = descending ? [...events].reverse() : events;
  const Sort = descending ? ArrowDownWideNarrow : ArrowUpNarrowWide;
  return <>
    {(!hideTitle || events.length >= 2) && <header className="timeline-heading group">
      {!hideTitle && <div className="row">
        <h3 className="row">任务时间轴<span className="count">{events.length}</span></h3>
        <TimelineOverviewTrigger events={events} onSelectEvent={jumpTo} />
      </div>}
      {events.length >= 2 && <button className="sort-events" aria-pressed={descending}
        title={descending ? "切换到正序查看" : "切换到最新在前"} onClick={() => setDescending(!descending)}>
        <Sort strokeWidth={1.75} />{descending ? "最新在前" : "正序查看"}
      </button>}
    </header>}
    <ol className="timeline" reversed={descending}>
      {ordered.map(event => {
        const { name, icon: Icon } = actors[event.actor];
        const tone = actorTones[event.actor];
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
