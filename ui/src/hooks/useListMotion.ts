import { useLayoutEffect, useRef, type RefObject } from "react";
import { reducedMotion } from "@/lib/utils";

const easing = "cubic-bezier(0.22, 1, 0.36, 1)";
const workerBatches = new Map<string, string[]>();
const batchLimit = 256;

interface ListMotionOptions<T extends HTMLElement> {
  ref?: RefObject<T>;
  mode?: "worker" | "insert";
  scopeId?: string;
  resetKey?: string;
  targetSelector?: string;
  suppress?: boolean;
}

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

/** 只为工人批次跨页签保留顺序，普通列表在每次挂载时静默建立基线。 */
export function useListMotion<T extends HTMLElement = HTMLDivElement>({
  ref, mode = "worker", scopeId, resetKey, targetSelector, suppress,
}: ListMotionOptions<T> = {}) {
  const internal = useRef<T>(null);
  const listRef = ref ?? internal;
  const previous = useRef<{ keys: string[]; scopeId?: string; resetKey?: string }>();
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
      listRef.current?.removeAttribute("data-list-enter");
      cancelAnimations(owned);
    };
  }, [listRef]);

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
    const prior = previous.current;
    const batch = mode === "worker" ? scopeId : undefined;
    const sameScope = prior && prior.scopeId === batch;
    const before = sameScope ? prior.keys : batch ? workerBatches.get(batch) : undefined;
    const reset = (prior && prior.resetKey !== resetKey) || reducedMotion();
    // 归档只补齐正文时，保留正在播放的实时插入动画。
    if (!reset && sameScope && prior.keys.length === keys.length && keys.every((key, i) => key === prior.keys[i])) return;
    previous.current = { keys, scopeId: batch, resetKey };
    if (batch) {
      workerBatches.delete(batch);
      workerBatches.set(batch, keys);
      if (workerBatches.size > batchLimit) workerBatches.delete(workerBatches.keys().next().value!);
    }

    // 重叠更新必须先恢复自然行高，不能把展开中的高度当作下一轮的终点。
    cancelAnimations(owned);
    list.removeAttribute("data-list-enter");
    if (reset || suppress) return;
    if (!before) {
      if (mode === "worker") list.setAttribute("data-list-enter", "");
      return;
    }
    if (!list.animate) return;

    const seen = new Set(before);
    const inserted = keys.filter(key => !seen.has(key));
    function animate(row: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions): void {
      const animation = row.animate(frames, { easing, ...options });
      owned.set(row, animation);
      animation.onfinish = () => {
        if (owned.get(row) === animation) owned.delete(row);
      };
    }

    const end = { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 };
    if (mode === "insert") {
      for (const [idx, key] of inserted.entries()) {
        const row = rows.get(key)!;
        const target = targetSelector ? row.querySelector<HTMLElement>(targetSelector) : row;
        if (!target) continue;
        animate(target, [
          { transform: "translate3d(-10px, -8px, 0) scale(0.992)", opacity: 0 }, end,
        ], { duration: 380, delay: Math.min(idx, 5) * 55, fill: "backwards" });
      }
      return;
    }

    const oldOrder = before.filter(key => rows.has(key));
    const newOrder = keys.filter(key => seen.has(key));
    const reordered = newOrder.some((key, i) => key !== oldOrder[i]);
    if (!inserted.length && !reordered) return;

    // 先读完布局再启动动画。仅插入时不测量已有行。
    const gap = keys.length > 1 ? parseFloat(getComputedStyle(list).rowGap) || 0 : 0;
    const measure = reordered ? keys : inserted;
    const heights = new Map(measure.map(key => [key, rows.get(key)!.getBoundingClientRect().height]));

    // 新行自己撑开间距和高度，FLIP 只补偿已有行之间的换位。
    for (const [idx, key] of inserted.entries()) {
      const margin = key === keys[0] ? "marginBottom" : "marginTop";
      animate(rows.get(key)!, [
        { height: "0px", borderTopWidth: "0px", [margin]: `${-gap}px`, overflow: "hidden",
          transform: "translate3d(-12px, -6px, 0) scale(0.992)", opacity: 0 },
        { height: `${heights.get(key)}px`, [margin]: "0px", overflow: "hidden", ...end },
      ], { duration: 360, delay: Math.min(idx, 5) * 55, fill: "backwards" });
    }
    if (!reordered) return;
    const first = rowTops(oldOrder, heights, gap);
    const last = rowTops(newOrder, heights, gap);
    for (const key of newOrder) {
      const delta = first.get(key)! - last.get(key)!;
      if (!delta) continue;
      animate(rows.get(key)!, [
        { transform: `translateY(${delta}px)` }, { transform: "none" },
      ], { duration: 280 });
    }
  });

  return listRef;
}
