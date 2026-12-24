import { useLayoutEffect, useRef } from "react";
import { reducedMotion } from "@/lib/utils";

const easing = "cubic-bezier(.2,.8,.2,1)";

function cancelAnimations(animations: Map<HTMLElement, Animation>): void {
  for (const animation of animations.values()) animation.cancel();
  animations.clear();
}

/** 用同一组实测行高还原新旧顺序，排除折叠面板和正文高度变化。 */
function rowTops(order: string[], heights: Map<string, number>, gap: number) {
  const tops = new Map<string, number>();
  let top = 0;
  for (const key of order) {
    tops.set(key, top);
    top += heights.get(key)! + gap;
  }
  return tops;
}

/** 仅跟踪带 data-motion-key 的直接子行，尾部按钮只参与 CSS 入场。 */
export function useListMotion() {
  const listRef = useRef<HTMLDivElement>(null);
  const previous = useRef<string[]>();
  const animations = useRef(new Map<HTMLElement, Animation>());

  useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const owned = animations.current;
    function onChange(): void {
      if (!media.matches) return;
      listRef.current?.removeAttribute("data-list-enter");
      cancelAnimations(owned);
    }
    media.addEventListener("change", onChange);
    return () => {
      media.removeEventListener("change", onChange);
      cancelAnimations(owned);
    };
  }, []);

  useLayoutEffect(() => {
    const list = listRef.current;
    const owned = animations.current;
    if (!list) {
      previous.current = undefined;
      cancelAnimations(owned);
      return;
    }
    const nodes = list.querySelectorAll<HTMLElement>(":scope > [data-motion-key]");
    const rows = new Map(Array.from(nodes, row => [row.dataset.motionKey!, row]));
    const keys = [...rows.keys()];
    const before = previous.current;
    previous.current = keys;
    if (reducedMotion()) {
      cancelAnimations(owned);
      list.removeAttribute("data-list-enter");
      return;
    }
    if (before && before.length === keys.length && keys.every((key, i) => key === before[i])) return;
    // 重叠更新必须先恢复自然行高，不能把展开中的高度当作下一轮的终点。
    cancelAnimations(owned);
    const oldOrder = before?.filter(key => rows.has(key)) ?? [];
    if (!before || (before.length > 0 && keys.length > 0 && !oldOrder.length)) {
      // 整批替换时 React 可能复用尾部按钮，先让旧入场样式失效再重新播放。
      if (list.hasAttribute("data-list-enter")) {
        list.removeAttribute("data-list-enter");
        void list.offsetHeight;
      }
      list.setAttribute("data-list-enter", "");
      return;
    }
    list.removeAttribute("data-list-enter");
    if (!list.animate) return;

    const seen = new Set(before);
    const inserted = keys.filter(key => !seen.has(key));
    const newOrder = keys.filter(key => seen.has(key));
    const moved = newOrder.filter((key, i) => key !== oldOrder[i]);
    if (!inserted.length && !moved.length) return;

    // 先读完布局再启动动画。仅插入时不测量已有行。
    const gap = keys.length > 1 ? parseFloat(getComputedStyle(list).rowGap) || 0 : 0;
    const measure = moved.length ? keys : inserted;
    const heights = new Map(measure.map(key => [key, rows.get(key)!.getBoundingClientRect().height]));

    function animate(key: string, frames: Keyframe[], options: KeyframeAnimationOptions): void {
      const row = rows.get(key)!;
      const animation = row.animate(frames, { easing, ...options });
      owned.set(row, animation);
      animation.onfinish = () => {
        if (owned.get(row) === animation) owned.delete(row);
      };
    }

    // 新行自己撑开间距和高度，FLIP 只补偿已有行之间的换位。
    for (const [idx, key] of inserted.entries()) {
      const margin = key === keys[0] ? "marginBottom" : "marginTop";
      animate(key, [
        { height: "0px", borderTopWidth: "0px", [margin]: `${-gap}px`, overflow: "hidden", opacity: 0 },
        { height: `${heights.get(key)}px`, [margin]: "0px", overflow: "hidden", opacity: 1 },
      ], { duration: 260, ...(inserted.length > 1 && { delay: Math.min(idx, 5) * 65, fill: "backwards" }) });
    }
    if (!moved.length) return;
    const first = rowTops(oldOrder, heights, gap);
    const last = rowTops(newOrder, heights, gap);
    for (const key of moved) {
      const delta = first.get(key)! - last.get(key)!;
      if (!delta) continue;
      animate(key, [
        { transform: `translateY(${delta}px)` }, { transform: "none" },
      ], { duration: 280 });
    }
  });

  return listRef;
}
