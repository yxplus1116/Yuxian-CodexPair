import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type AnimationEvent, type FocusEvent, type RefObject } from "react";

/** 浮层在退场期间保留选中内容，动画结束后才释放 */
export interface Overlay<T> {
  value: T | null;
  open: boolean;
  state: "open" | "closing" | "closed";
  show: (value: T) => void;
  close: () => void;
  onAnimationEnd: (event: AnimationEvent<HTMLElement>) => void;
}

/** 跳转、关闭和样式表跟随同一系统偏好 */
export function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 菜单和对话框共享退出时序，重开会取消旧的退场，子节点动画不能提前卸载浮层 */
export function useOverlay<T>(exit: "menu-out" | "dialog-out" = "menu-out"): Overlay<T> {
  const [layer, setLayer] = useState<{ value: T; closing: boolean } | null>(null);
  const closing = Boolean(layer?.closing);
  const show = useCallback((value: T): void => {
    setLayer(current => current && current.value === value && !current.closing ? current : { value, closing: false });
  }, []);
  const close = useCallback((): void => {
    const immediate = reducedMotion();
    setLayer(current => !current || immediate ? null : current.closing ? current : { ...current, closing: true });
  }, []);
  const finish = useCallback((): void => {
    setLayer(current => current?.closing ? null : current);
  }, []);

  useEffect(() => {
    if (!closing) return;
    // 隐藏的宿主面板可能暂停动画，额外预留 50ms 后兜底卸载
    const timer = window.setTimeout(finish, exit === "dialog-out" ? 210 : 170);
    return () => window.clearTimeout(timer);
  }, [closing, exit, finish]);

  return {
    value: layer?.value ?? null, open: Boolean(layer && !closing),
    state: !layer ? "closed" : closing ? "closing" : "open",
    show, close,
    onAnimationEnd(event): void {
      if (event.target === event.currentTarget && event.animationName === exit) finish();
    },
  };
}

/** 保持浮层与触发器相邻，空间不足时优先向上展开，限定可滚动内容的高度 */
function positionPanel(rect: DOMRect, panel: HTMLElement, list: HTMLElement): void {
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
  panel.style.setProperty("--panel-height", Math.min(heightLimit, flip ? above : below) + "px");
  panel.style.top = flip ? "auto" : top + "px";
  panel.style.bottom = flip ? bottom + "px" : "auto";
}

/** 将挂载到 body 的菜单和提示定位到触发器附近，滚动面板自身时保持位置 */
export function usePanelPosition(
  open: boolean, trigger: RefObject<HTMLElement>, panel: RefObject<HTMLElement>, dismiss: () => void,
  content: readonly unknown[], list?: RefObject<HTMLElement>,
): void {
  useLayoutEffect(() => {
    if (!open) return;
    function position(event?: Event): void {
      const anchor = trigger.current;
      const menu = panel.current;
      if (!anchor || !menu) return;
      if (event?.type === "scroll" && event.target instanceof Element && !event.target.contains(anchor)) return;
      const rect = anchor.getBoundingClientRect();
      // WebKit 可能先派发焦点事件，再把入口滚入视口。仅在实际滚出时关闭
      if (event?.type === "scroll" && (rect.bottom <= 0 || rect.top >= window.innerHeight)) return dismiss();
      positionPanel(rect, menu, list?.current ?? menu);
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open, trigger, panel, content, list, dismiss]);
}

/** 流程总览、模型详情和截断正文共用的触发器与 Portal 交互 */
interface HoverPanel<Trigger extends HTMLElement> extends Overlay<boolean> {
  id: string;
  trigger: RefObject<Trigger>;
  panel: RefObject<HTMLElement>;
  reveal: () => void;
  dismiss: () => void;
  cancelLeave: () => void;
  leave: () => void;
  blur: (event: FocusEvent) => void;
}

/** 轮询内容变化时重新定位，含固定标题的面板可指定内部滚动列表 */
export function useHoverPanel<Trigger extends HTMLElement = HTMLButtonElement>(
  content: readonly unknown[], list?: RefObject<HTMLElement>,
): HoverPanel<Trigger> {
  const id = useId();
  const trigger = useRef<Trigger>(null);
  const panel = useRef<HTMLElement>(null);
  const timer = useRef<number>();
  const overlay = useOverlay<boolean>();
  const { open, show, close } = overlay;

  const cancelLeave = useCallback((): void => window.clearTimeout(timer.current), []);
  const dismiss = useCallback((): void => {
    cancelLeave();
    close();
  }, [cancelLeave, close]);
  useEffect(() => cancelLeave, [cancelLeave]);

  /** 点击和焦点都能独立打开浮层，鼠标移入则取消待执行的关闭 */
  function reveal(): void {
    cancelLeave();
    show(true);
  }

  /** 键盘在列表内导航时，鼠标离开不打断当前焦点 */
  function leave(): void {
    cancelLeave();
    if (!panel.current?.contains(document.activeElement) && !trigger.current?.matches(":focus-visible")) {
      timer.current = window.setTimeout(dismiss, 120);
    }
  }

  /** Portal 与触发器不共享 DOM 祖先，失焦和外部点击需同时检查两处 */
  const outside = useCallback((target: EventTarget | null): boolean =>
    !(target instanceof Node) || (!trigger.current?.contains(target) && !panel.current?.contains(target)), []);

  /** 从入口切换到列表项时保留浮层 */
  function blur(event: FocusEvent): void {
    if (outside(event.relatedTarget)) dismiss();
  }

  usePanelPosition(open, trigger, panel, dismiss, content, list);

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

  return { ...overlay, id, trigger, panel, reveal, dismiss, cancelLeave, leave, blur };
}
