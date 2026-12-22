import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  AlertCircle, ArrowDownWideNarrow, ArrowUpNarrowWide, CheckCircle2, Clock3, Coins, Cpu, GitCommitHorizontal,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { reducedMotion } from "@/lib/utils";
import { EventActions } from "./ArtifactModal";
import { timelineActor } from "./timelineActors";
import type { TaskRecord, TimelineEvent } from "../types";
import { fmtDuration, fmtShortTime, fmtTokens, formatDurationInText, structuredStatusMeta, usageTitle } from "../utils/format";
import { TimelineOverviewTrigger } from "./TimelineOverview";
import { EventDetail } from "./EventDetail";
import { SessionButton } from "./Feedback";

/** 轮次元数据保持单行高度，只有确实提供计量或退出码时才显示相应字段 */
function EventMeta({ event }: { event: TimelineEvent }): JSX.Element {
  const usage = event.token_usage;
  const status = event.structured_status?.trim();
  const result = status && structuredStatusMeta(status);
  const success = event.exit_code === 0;
  const Result = success ? CheckCircle2 : AlertCircle;
  const model = [event.model, event.effort].filter(Boolean).join(" · ");
  return <div className="wrap event-meta">
    {event.mode && <Badge variant="secondary" shape="chip" className="tracking-wide">{event.mode.toUpperCase()}</Badge>}
    {result && <Badge tone={result.tone} title={status}><span className="truncate">{result.label}</span></Badge>}
    {event.duration_sec != null && <span><Clock3 strokeWidth={1.75} />{fmtDuration(event.duration_sec)}</span>}
    {usage?.billable_tokens != null && <span title={usageTitle(usage)}>
      <Coins strokeWidth={1.75} />{fmtTokens(usage.billable_tokens)} tok
    </span>}
    {model && <span className="round-model" title={model}><Cpu strokeWidth={1.75} /><b>{model}</b></span>}
    {/* 成功退出也可能在等待澄清，非零退出时仍展示进程错误 */}
    {event.exit_code != null && (!success || !result) && <Badge variant="secondary" shape="chip">
      <Result strokeWidth={1.75} data-tone={success ? "green" : "red"} className="text-[var(--accent-text)]" />
      {success ? "成功" : `失败 (exit ${event.exit_code})`}
    </Badge>}
    {event.session_id && <SessionButton id={event.session_id} />}
  </div>;
}

/** 同一步骤每次选择都产生新的跳转，轮询不会再次触发 */
export interface TimelineJump {
  id: string;
  nonce: number;
}

/** 实时与历史页共用排序操作，按钮文案表示当前顺序 */
interface SortProps {
  descending: boolean;
  onToggleDescending: () => void;
}

/** 窄栏缩短可见文案，读屏与悬停提示保留完整语义 */
export function TimelineSort({ descending, onToggleDescending }: SortProps): JSX.Element {
  const Sort = descending ? ArrowDownWideNarrow : ArrowUpNarrowWide;
  const label = descending ? "最新在前" : "正序查看";
  return <Button variant="outline" size="sm" className="sort-events max-[600px]:gap-1 max-[600px]:px-1.5"
    aria-pressed={descending} aria-label={label}
    title={descending ? "切换到正序查看" : "切换到最新在前"} onClick={onToggleDescending}>
    <Sort strokeWidth={1.75} /><span>{label.slice(0, 2)}<span>{label.slice(2)}</span></span>
  </Button>;
}

/** 实时视图的入口在上方页签，历史视图在正文标题旁提供入口 */
interface TimelineProps extends Partial<SortProps> {
  task: TaskRecord;
  revision: string | number;
  hideHeader?: boolean;
  jump?: TimelineJump;
}

/** 正文默认最新在前，总览始终使用原始事件顺序 */
export function TimelineList({
  task, revision, hideHeader, jump, descending: controlled, onToggleDescending,
}: TimelineProps): JSX.Element {
  const { events } = task;
  const [localDescending, setLocalDescending] = useState(true);
  const descending = controlled ?? localDescending;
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
  return <>
    {!hideHeader && <header className="timeline-heading group">
      <div className="row">
        <h3 className="row">任务时间轴<Badge variant="secondary" className="px-1.5 py-0 tabular-nums">{events.length}</Badge></h3>
        <TimelineOverviewTrigger events={events} onSelectEvent={jumpTo} />
      </div>
      {events.length >= 2 && <TimelineSort descending={descending}
        onToggleDescending={onToggleDescending ?? (() => setLocalDescending(value => !value))} />}
    </header>}
    <ol className="timeline" reversed={descending}>
      {ordered.map(event => {
        const { name, icon: Icon, tone } = timelineActor(event.actor);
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
