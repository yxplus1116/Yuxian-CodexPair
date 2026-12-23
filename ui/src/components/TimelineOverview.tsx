import { useRef, useState, type KeyboardEvent } from "react";
import { LayoutList } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { focusRing } from "@/lib/utils";
import type { TimelineEvent } from "../types";
import { fmtDuration, fmtShortTime, formatDurationInText, type Tone } from "../utils/format";
import { timelineActor } from "./timelineActors";
import type { TimelineEntry } from "./timelineEntries";

/** 事件保持归档顺序，选择后由所在视图负责切换页签和定位 */
interface OverviewProps {
  events: TimelineEvent[];
  entries?: TimelineEntry[];
  onSelectEvent: (id: string) => void;
}

/** 结果色仅标记失败或验收，不改变参与者名称的颜色 */
function stepResult(event: TimelineEvent): Tone | undefined {
  if (event.kind === "blocked" || (event.exit_code != null && event.exit_code !== 0)) return "red";
  if (event.kind === "completed") return "green";
}

/** 只有浮层挂载时才格式化整组步骤，避免轮询时重复处理隐藏列表。 */
function OverviewSteps({ events, onSelectEvent, open }: OverviewProps & { open: boolean }): JSX.Element {
  return <>
    {events.map(event => {
      const title = formatDurationInText(event.title);
      const { shortName, icon: Icon, tone } = timelineActor(event.actor);
      const time = fmtShortTime(event.timestamp);
      const duration = event.duration_sec != null ? ` · ${fmtDuration(event.duration_sec)}` : "";
      return <li key={event.event_id} data-tone={tone}>
        <button type="button" className={focusRing} title={title} tabIndex={open ? 0 : -1}
          onClick={() => onSelectEvent(event.event_id)}>
          <span className="step-icon" data-tone={stepResult(event)} aria-hidden="true"><Icon strokeWidth={1.75} /></span>
          <span className="step-actor">{shortName}</span>
          <span className="step-title">{title}</span>
          <span className="step-time" title={time + duration}>
            <time dateTime={event.timestamp}><span>{time.slice(0, -8)}</span>{time.slice(-8)}</time>
            {duration && <span className="step-duration">{duration}</span>}
          </span>
        </button>
      </li>;
    })}
  </>;
}

/** 实时和历史共用同一入口，跨越触发器与浮层间隙时保留短暂的悬停窗口 */
export function TimelineOverviewTrigger({ events, onSelectEvent }: OverviewProps): JSX.Element {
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
      <header className="group"><PopoverTitle>流程总览</PopoverTitle><span className="muted">共 {events.length} 步</span></header>
      <ol ref={list}>
        <OverviewSteps events={events} open={open} onSelectEvent={id => {
          jumping.current = true;
          setOpen(false);
          onSelectEvent(id);
        }} />
      </ol>
    </PopoverContent>
  </Popover>;
}
