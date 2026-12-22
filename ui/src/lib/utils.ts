import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Base UI 允许根据当前状态生成 className。 */
export function mergeClassName<State>(base: ClassValue, className?: string | ((state: State) => string | undefined)) {
  return typeof className === "function" ? (state: State) => cn(base, className(state)) : cn(base, className);
}

export const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

export const popupStyles = [
  "max-w-[var(--available-width)] origin-[var(--transform-origin)] rounded-lg border border-border",
  "bg-popover text-[13px] text-popover-foreground shadow-lg outline-none",
  "transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none data-[instant]:transition-none",
  "data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0",
];
