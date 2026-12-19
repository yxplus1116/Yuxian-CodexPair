import { useCallback, useEffect, useId, useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ListTree } from "lucide-react";
import type { TimelineEvent } from "../types";
import { useOverlay } from "../useOverlay";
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

/** 保持浮层与触发器相邻，空间不足时优先向上展开，仅列表内部滚动 */
function positionOverview(rect: DOMRect, panel: HTMLElement, list: HTMLElement): void {
  const margin = 12;
  const gap = 6;
  const heightLimit = 420;
  const top = Math.max(margin, rect.bottom + gap);
  const bottom = Math.max(margin, window.innerHeight - rect.top + gap);
  const below = window.innerHeight - top - margin;
  const above = window.innerHeight - bottom - margin;
  const natural = panel.offsetHeight - list.clientHeight + list.scrollHeight;
  const flip = below < Math.min(heightLimit, natural) && above > below;
  const center = rect.left + (rect.width - panel.offsetWidth) / 2;
  const rightLimit = window.innerWidth - panel.offsetWidth - margin;
  panel.dataset.side = flip ? "above" : "below";
  panel.style.left = Math.max(margin, Math.min(center, rightLimit)) + "px";
  panel.style.maxHeight = Math.min(heightLimit, flip ? above : below) + "px";
  panel.style.top = flip ? "auto" : top + "px";
  panel.style.bottom = flip ? bottom + "px" : "auto";
}

/** 实时和历史共用同一入口，跨越触发器与浮层间隙时保留短暂的悬停窗口 */
export function TimelineOverviewTrigger({ events, onSelectEvent }: OverviewProps): JSX.Element {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const timer = useRef<number>();
  const { open, state, show, close, onAnimationEnd } = useOverlay<boolean>();

  const cancelLeave = useCallback((): void => window.clearTimeout(timer.current), []);
  const dismiss = useCallback((): void => {
    cancelLeave();
    close();
  }, [cancelLeave, close]);
  useEffect(() => cancelLeave, [cancelLeave]);

  /** 点击和焦点都能独立打开总览，鼠标移入则取消待执行的关闭 */
  function reveal(): void {
    cancelLeave();
    show(true);
  }

  /** 键盘在列表内导航时，鼠标离开不打断当前焦点 */
  function leave(): void {
    cancelLeave();
    if (!panel.current?.contains(document.activeElement)) {
      timer.current = window.setTimeout(dismiss, 130);
    }
  }

  /** Portal 与触发器不共享 DOM 祖先，失焦和外部点击需同时检查两处 */
  const outside = useCallback((target: EventTarget | null): boolean =>
    !(target instanceof Node) || (!trigger.current?.contains(target) && !panel.current?.contains(target)), []);

  /** 从入口切换到列表项时保留浮层 */
  function blur(event: FocusEvent): void {
    if (outside(event.relatedTarget)) dismiss();
  }

  useLayoutEffect(() => {
    if (!open) return;
    function position(event?: Event): void {
      const anchor = trigger.current;
      const menu = panel.current;
      if (!anchor || !menu || !list.current) return;
      if (event?.type === "scroll" && event.target instanceof Element && !event.target.contains(anchor)) return;
      const rect = anchor.getBoundingClientRect();
      // WebKit 可能先派发焦点事件，再把入口滚入视口。仅在实际滚出时关闭
      if (event?.type === "scroll" && (rect.bottom <= 0 || rect.top >= window.innerHeight)) return dismiss();
      positionOverview(rect, menu, list.current);
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open, events, dismiss]);

  useEffect(() => {
    if (!open) return;
    const pointer = (event: PointerEvent): void => {
      if (outside(event.target)) dismiss();
    };
    const escape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      if (panel.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
      dismiss();
    };
    document.addEventListener("pointerdown", pointer, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open, outside, dismiss]);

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
      <ListTree strokeWidth={1.75} />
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
            return <li key={event.event_id} data-tone={tone}>
              <button type="button" title={title} tabIndex={open ? 0 : -1} onMouseDown={e => e.preventDefault()}
                onClick={() => { dismiss(); onSelectEvent(event.event_id); }}>
                <span className="step-icon" data-tone={stepResult(event)} aria-hidden="true"><Icon strokeWidth={1.75} /></span>
                <span className="step-actor">{shortName}</span>
                <span className="step-title">{title}</span>
                <span className="step-time" title={time}>{event.duration_sec != null
                  ? fmtDuration(event.duration_sec) : <time dateTime={event.timestamp}>
                    <span>{time.slice(0, -8)}</span>{time.slice(-8)}
                  </time>}</span>
              </button>
            </li>;
          })}
        </ol>
      </nav>, document.body)}
  </>;
}
