import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEventHandler, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, Eye } from "lucide-react";
import { MarkdownView } from "./MarkdownView";

/** 浮层脱离检查面板的裁切区域，按可见空间选择上下方并避开固定导航 */
function Preview({ anchor, card, text, id, dismiss, keepOpen, onLeave, onBlur }: {
  anchor: RefObject<HTMLDivElement>; card: RefObject<HTMLDivElement>; text: string; id: string;
  dismiss: () => void; keepOpen: () => void; onLeave: () => void; onBlur: FocusEventHandler<HTMLDivElement>;
}): JSX.Element {
  useLayoutEffect(() => {
    const panel = card.current;
    const target = anchor.current;
    if (!panel || !target) return;
    const place = (): void => {
      const rect = (target.parentElement ?? target).getBoundingClientRect();
      const gap = 8;
      const topLimit = (document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0) + gap;
      const bottomLimit = window.innerHeight - gap;
      if (rect.bottom < topLimit || rect.top > bottomLimit) {
        dismiss();
        return;
      }
      const above = rect.top - gap - topLimit;
      const below = bottomLimit - rect.bottom - gap;
      const height = Math.min(340, bottomLimit - topLimit, Math.max(80, above, below));
      panel.style.maxHeight = height + "px";
      const top = below >= panel.offsetHeight || below >= above ? rect.bottom + gap : rect.top - gap - panel.offsetHeight;
      panel.style.top = Math.max(topLimit, Math.min(top, bottomLimit - panel.offsetHeight)) + "px";
      panel.style.left = Math.max(gap, Math.min(rect.left, document.documentElement.clientWidth - panel.offsetWidth - gap)) + "px";
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        if (panel.contains(document.activeElement)) target.querySelector("button")?.focus({ preventScroll: true });
        dismiss();
      }
    };
    place();
    window.addEventListener("keydown", escape, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, card, dismiss]);
  return createPortal(<div className="event-popover" ref={card} id={id} tabIndex={-1} role="region"
    aria-label="事件全文预览" onMouseEnter={keepOpen} onMouseLeave={onLeave} onFocus={keepOpen} onBlur={onBlur}>
    <MarkdownView text={text} compact />
  </div>, document.body);
}

/** 摘要只排两行纯文本，完整 Markdown 可通过指针、键盘或展开按钮阅读 */
export function EventDetail({ text }: { text: string }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [show, setShow] = useState(false);
  const [clipped, setClipped] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLParagraphElement>(null);
  const timer = useRef<number>();
  const id = useId();
  const long = clipped || text.length > 120 || text.trim().split("\n").length > 2;
  const excerpt = text.trim().replace(/^#{1,6}\s+|^[-*+]\s+/gm, "").replace(/\*\*|`/g, "").replace(/\n+/g, "\n");

  useLayoutEffect(() => {
    const node = summary.current;
    if (!node) return;
    const measure = (): void => setClipped(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, expanded]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  /** 给指针跨过锚点与浮层之间的间距留出时间 */
  function schedule(open: boolean, delay: number): void {
    window.clearTimeout(timer.current);
    if (!delay) setShow(open);
    else timer.current = window.setTimeout(() => setShow(open), delay);
  }

  /** 摘要与浮层共享关闭计时器，移出指针时保留正在用键盘阅读的浮层 */
  function leave(): void {
    if (!card.current?.contains(document.activeElement)) schedule(false, 180);
  }

  /** 焦点可以在两个独立的 DOM 区域间移动，离开两者后才关闭 */
  const blur: FocusEventHandler<HTMLDivElement> = ({ relatedTarget }) => {
    if (!anchor.current?.contains(relatedTarget) && !card.current?.contains(relatedTarget)) schedule(false, 150);
  };

  const Chevron = expanded ? ChevronUp : ChevronDown;
  return <div className="event-detail">
    {!expanded && <div className="summary-hover" ref={anchor}
      onMouseEnter={() => { if (long) schedule(true, show ? 0 : 220); }}
      onMouseLeave={leave} onBlur={blur}>
      <p ref={summary} className="event-summary">{excerpt}</p>
      {long && <button className="icon preview-trigger" aria-label="预览全文" aria-expanded={show}
        aria-controls={show ? id : undefined} onFocus={() => schedule(true, 0)} onClick={() => {
          schedule(true, 0);
          window.setTimeout(() => card.current?.focus({ preventScroll: true }), 0);
        }}>
        <Eye strokeWidth={1.75} />
      </button>}
    </div>}
    {!expanded && long && show && <Preview anchor={anchor} card={card} text={text} id={id}
      dismiss={() => schedule(false, 0)} keepOpen={() => schedule(true, 0)} onLeave={leave} onBlur={blur} />}
    {long && <button className="link expand-event" aria-expanded={expanded} onClick={() => {
      schedule(false, 0);
      setExpanded(!expanded);
    }}>
      {expanded ? "收起" : "展开全文"}<Chevron strokeWidth={1.75} />
    </button>}
    {expanded && <MarkdownView text={text} compact />}
  </div>;
}
