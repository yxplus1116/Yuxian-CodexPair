import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { MarkdownView } from "./MarkdownView";

/** 按实际排版决定是否折叠，完整 Markdown 始终保留在同一阅读位置 */
export function EventDetail({ text }: { text: string }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    const node = body.current;
    if (!node || expanded) return;
    const measure = (): void => setClipped(node.scrollHeight > node.clientHeight + 2);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  }, [text, expanded]);

  const Chevron = expanded ? ChevronUp : ChevronDown;
  return <div className="event-detail">
    <div ref={body} id={id} className="event-body" data-collapsed={!expanded} data-fade={clipped && !expanded}
      onFocus={() => { if (clipped) setExpanded(true); }}>
      <MarkdownView text={text} compact />
    </div>
    {clipped && <button className="link expand-event" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(!expanded)}>
      {expanded ? "收起" : "展开全部"}<Chevron strokeWidth={1.75} />
    </button>}
  </div>;
}
