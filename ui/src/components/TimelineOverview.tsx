import { useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { LayoutList } from "lucide-react";
import type { TimelineEvent } from "../types";
import { useHoverPanel } from "../useOverlay";
import { fmtDuration, fmtShortTime, formatDurationInText, type Tone } from "../utils/format";
import { timelineActor } from "./timelineActors";

/** 事件保持归档顺序，选择后由所在视图负责切换页签和定位 */
interface OverviewProps {
  events: TimelineEvent[];
  onSelectEvent: (id: string) => void;
}

/** 结果色仅标记失败或验收，不改变参与者名称的颜色 */
function stepResult(event: TimelineEvent): Tone | undefined {
  if (event.kind === "blocked" || (event.exit_code != null && event.exit_code !== 0)) return "red";
  if (event.kind === "completed") return "green";
}

/** 实时和历史共用同一入口，跨越触发器与浮层间隙时保留短暂的悬停窗口 */
export function TimelineOverviewTrigger({ events, onSelectEvent }: OverviewProps): JSX.Element {
  const list = useRef<HTMLOListElement>(null);
  const { id, trigger, panel, open, state, reveal, dismiss, leave, cancelLeave, blur, onAnimationEnd } =
    useHoverPanel(events, list);

  /** Portal 位于文档末尾，显式衔接入口和第一步的键盘顺序 */
  function navigate(event: KeyboardEvent): void {
    if (!open || !list.current) return;
    const buttons = Array.from(list.current.querySelectorAll("button"));
    const index = buttons.findIndex(item => item === document.activeElement);
    if (event.key === "Tab" && event.shiftKey && index === 0) {
      event.preventDefault();
      trigger.current?.focus({ preventScroll: true });
      return;
    }
    const forward = event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey && index < 0);
    if (!forward && event.key !== "ArrowUp") return;
    event.preventDefault();
    const next = forward ? (index + 1) % buttons.length : index <= 0 ? buttons.length - 1 : index - 1;
    buttons[next]?.focus({ preventScroll: true });
    buttons[next]?.scrollIntoView({ block: "nearest" });
  }

  return <>
    <button type="button" ref={trigger} className="overview-trigger" aria-label="流程总览"
      aria-expanded={open} aria-controls={open ? id : undefined} title="悬停查看流程总览"
      onMouseEnter={reveal} onMouseLeave={leave} onFocus={reveal} onBlur={blur} onClick={reveal} onKeyDown={navigate}>
      <LayoutList strokeWidth={1.75} />
    </button>
    {state !== "closed" && createPortal(
      <nav ref={panel} id={id} aria-label="流程总览" className="timeline-overview floating-menu" data-state={state}
        onMouseEnter={cancelLeave} onMouseLeave={leave} onFocus={cancelLeave} onBlur={blur}
        onKeyDown={navigate} onAnimationEnd={onAnimationEnd}>
        <header className="group"><strong>流程总览</strong><span className="muted">共 {events.length} 步</span></header>
        <ol ref={list}>
          {events.map(event => {
            const title = formatDurationInText(event.title);
            const { shortName, icon: Icon, tone } = timelineActor(event.actor);
            const time = fmtShortTime(event.timestamp);
            const duration = event.duration_sec != null ? ` · ${fmtDuration(event.duration_sec)}` : "";
            return <li key={event.event_id} data-tone={tone}>
              <button type="button" title={title} tabIndex={open ? 0 : -1} onMouseDown={e => e.preventDefault()}
                onClick={() => { dismiss(); onSelectEvent(event.event_id); }}>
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
        </ol>
      </nav>, document.body)}
  </>;
}
