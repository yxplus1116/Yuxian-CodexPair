import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { LayoutList } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { focusRing } from "@/lib/utils";
import type { TimelineEvent } from "@/schemas/dashboard";
import { fmtDuration, fmtShortTime, type Tone } from "@/lib/format";
import { isDeliveryCompleted, timelineActor } from "./timelineActors";
import { buildTimelineEntries, type TimelineEntry } from "@/domain/timeline/entries";

/** 事件保持归档顺序，选择后由所在视图负责切换页签和定位 */
interface OverviewProps {
  events?: TimelineEvent[];
  entries?: TimelineEntry[];
  onSelectEvent: (id: string) => void;
}

/** 图标标记执行结果，不改变参与者名称的颜色。 */
function stepResult(entry: TimelineEntry): Tone | undefined {
  if (entry.kind === "live_run") return "blue";
  if (entry.kind === "worker_batch") {
    if (entry.isRunning) return "blue";
    if (entry.blockedCount > 0) return "red";
    return entry.mergedCount > 0 ? "green" : undefined;
  }
  const { event } = entry;
  if (event.kind === "blocked" || event.interrupted === true || (event.exit_code != null && event.exit_code !== 0)
    || (event.kind === "codex_done" && event.structured_status === "blocked")) return "red";
  if (isDeliveryCompleted(event) || event.kind === "completed") return "green";
}

function stepDuration(entry: TimelineEntry): string {
  if (entry.kind === "live_run") {
    const { run } = entry;
    return run.elapsed_sec != null ? fmtDuration(run.elapsed_sec) : "进行中";
  }
  if (entry.kind === "worker_batch" && entry.isRunning) return `${entry.completedCount}/${entry.workers.length}`;
  const sec = entry.kind === "event" ? entry.event.duration_sec : entry.maxWorkerDurationSec ?? entry.totalDurationSec;
  return sec != null ? fmtDuration(sec) : "";
}

/** 只有浮层挂载时才格式化整组步骤，避免轮询时重复处理隐藏列表。 */
function OverviewSteps({ entries, onSelectEvent, open }: {
  entries: TimelineEntry[];
  onSelectEvent: OverviewProps["onSelectEvent"];
  open: boolean;
}): JSX.Element {
  return <>
    {entries.map(entry => {
      const { title, timestamp } = entry;
      const { shortName, icon: Icon, tone } = entry.kind === "event"
        ? timelineActor(entry.event.actor, entry.event.kind) : timelineActor("codex");
      const running = entry.kind === "live_run" || (entry.kind === "worker_batch" && entry.isRunning);
      const time = timestamp ? fmtShortTime(timestamp) : "";
      const label = stepDuration(entry);
      const duration = time && label ? ` · ${label}` : label;
      return <li key={entry.id} data-tone={running ? "blue" : tone}>
        <button type="button" className={focusRing} title={title} tabIndex={open ? 0 : -1}
          onClick={() => onSelectEvent(entry.id)}>
          <span className="step-icon" data-tone={stepResult(entry)} aria-hidden="true"><Icon strokeWidth={1.75} /></span>
          <span className="step-actor">{shortName}</span>
          <span className="step-title">{title}</span>
          <span className="step-time" title={time + duration}>
            {time && <time dateTime={timestamp}>
              {time.length >= 8 ? <><span>{time.slice(0, -8)}</span>{time.slice(-8)}</> : time}
            </time>}
            {duration && <span className="step-duration">{duration}</span>}
          </span>
        </button>
      </li>;
    })}
  </>;
}

/** 实时和历史共用同一入口，跨越触发器与浮层间隙时保留短暂的悬停窗口 */
export function TimelineOverviewTrigger({ events, entries, onSelectEvent }: OverviewProps): JSX.Element {
  const resolvedEntries = useMemo(() => entries ?? buildTimelineEntries({ events: events ?? [] }), [entries, events]);
  const list = useRef<HTMLOListElement>(null);
  const [open, setOpen] = useState(false);
  const jumping = useRef(false);
  const restoring = useRef(false);

  function reveal(): void {
    jumping.current = false;
    setOpen(true);
  }

  /** Tab 顺序由 Popover 管理，方向键始终按归档顺序循环。 */
  function navigate(event: KeyboardEvent): void {
    if (!open || !list.current || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    event.preventDefault();
    const buttons = Array.from(list.current.querySelectorAll("button"));
    const index = buttons.findIndex(item => item === event.target);
    const next = event.key === "ArrowDown" ? (index + 1) % buttons.length : index <= 0 ? buttons.length - 1 : index - 1;
    buttons[next]?.focus({ preventScroll: true });
    buttons[next]?.scrollIntoView({ block: "nearest" });
  }

  return <Popover open={open} onOpenChange={(next, details) => {
    if (next) return reveal();
    const focusInList = !!list.current?.contains(document.activeElement);
    if (details.reason === "trigger-hover" && focusInList) return details.cancel();
    // Escape 返回入口时不重新展开，跳转时则由时间轴接管焦点。
    restoring.current = details.reason === "escape-key" && focusInList;
    setOpen(false);
  }}>
    <PopoverTrigger openOnHover closeDelay={120} aria-label="流程总览" title="悬停查看流程总览"
      render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground aria-expanded:bg-accent" />}
      onFocus={event => {
        if (!restoring.current && event.currentTarget.matches(":focus-visible")) reveal();
        restoring.current = false;
      }} onKeyDown={navigate}>
      <LayoutList strokeWidth={1.75} />
    </PopoverTrigger>
    <PopoverContent initialFocus={false} finalFocus={!jumping.current} onKeyDown={navigate}
      className="timeline-overview relative z-auto max-h-[min(420px,var(--available-height))] overflow-hidden p-0">
      <header className="group"><PopoverTitle>流程总览</PopoverTitle><span className="muted">共 {resolvedEntries.length} 步</span></header>
      <ol ref={list}>
        <OverviewSteps entries={resolvedEntries} open={open} onSelectEvent={id => {
          jumping.current = true;
          setOpen(false);
          onSelectEvent(id);
        }} />
      </ol>
    </PopoverContent>
  </Popover>;
}
