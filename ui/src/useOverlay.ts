import { useCallback, useEffect, useState, type AnimationEvent } from "react";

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
