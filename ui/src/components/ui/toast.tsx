import { forwardRef } from "react";
import { Toast as BaseToast } from "@base-ui/react/toast";
import { focusRing, mergeClassName } from "@/lib/utils";

export const ToastProvider = BaseToast.Provider;
export const ToastPortal = BaseToast.Portal;
export const useToastManager = BaseToast.useToastManager;
export const createToastManager = BaseToast.createToastManager;

export const ToastViewport = forwardRef<HTMLDivElement, BaseToast.Viewport.Props>(function ToastViewport(
  { className, ...props }, ref,
) {
  return <BaseToast.Viewport ref={ref} data-slot="toast-viewport" className={mergeClassName([
    "pointer-events-none fixed bottom-5 left-1/2 z-[80] flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2",
    "flex-col-reverse items-center gap-2 outline-none",
  ], className)} {...props} />;
});

export const ToastRoot = forwardRef<HTMLDivElement, BaseToast.Root.Props>(function ToastRoot(
  { swipeDirection = "down", className, ...props }, ref,
) {
  return <BaseToast.Root ref={ref} data-slot="toast-root" swipeDirection={swipeDirection} className={mergeClassName([
    "pointer-events-auto relative flex w-max max-w-[calc(100vw-2rem)] select-none items-center gap-2",
    "rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg",
    "transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
    "data-[starting-style]:translate-y-2 data-[starting-style]:opacity-0",
    "data-[ending-style]:translate-y-2 data-[ending-style]:opacity-0",
    "data-[limited]:opacity-0 data-[swiping]:transition-none",
    "data-[swiping]:[transform:translate(var(--toast-swipe-movement-x,0px),var(--toast-swipe-movement-y,0px))]",
    focusRing,
  ], className)} {...props} />;
});

export const ToastContent = forwardRef<HTMLDivElement, BaseToast.Content.Props>(function ToastContent(
  { className, ...props }, ref,
) {
  return <BaseToast.Content ref={ref} data-slot="toast-content"
    className={mergeClassName("flex min-w-0 items-center gap-2", className)} {...props} />;
});

export const ToastTitle = forwardRef<HTMLHeadingElement, BaseToast.Title.Props>(function ToastTitle(
  { className, ...props }, ref,
) {
  return <BaseToast.Title ref={ref} data-slot="toast-title"
    className={mergeClassName("m-0 text-xs font-medium leading-snug text-popover-foreground", className)} {...props} />;
});

export const ToastDescription = forwardRef<HTMLParagraphElement, BaseToast.Description.Props>(function ToastDescription(
  { className, ...props }, ref,
) {
  return <BaseToast.Description ref={ref} data-slot="toast-description"
    className={mergeClassName("m-0 text-xs leading-snug text-popover-foreground", className)} {...props} />;
});

export const ToastClose = forwardRef<HTMLButtonElement, BaseToast.Close.Props>(function ToastClose(
  { className, ...props }, ref,
) {
  return <BaseToast.Close ref={ref} data-slot="toast-close" className={mergeClassName([
    "inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground",
    "hover:bg-accent hover:text-accent-foreground",
    focusRing,
  ], className)} {...props} />;
});
