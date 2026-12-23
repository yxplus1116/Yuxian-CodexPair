import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { cn, mergeClassName } from "@/lib/utils";
import { buttonVariants } from "./button";

export const Dialog = BaseDialog.Root;
export const DialogTrigger = BaseDialog.Trigger;
export const DialogPortal = BaseDialog.Portal;
export const DialogViewport = BaseDialog.Viewport;
export const DialogClose = BaseDialog.Close;

export const DialogBackdrop = forwardRef<HTMLDivElement, BaseDialog.Backdrop.Props>(function DialogBackdrop(
  { className, ...props }, ref,
) {
  return <BaseDialog.Backdrop ref={ref} data-slot="dialog-backdrop" className={mergeClassName([
    "fixed inset-0 z-50 bg-black/50 transition-opacity duration-150 motion-reduce:transition-none",
    "data-[starting-style]:opacity-0 data-[ending-style]:opacity-0",
  ], className)} {...props} />;
});

type DialogContentProps = BaseDialog.Popup.Props & {
  variant?: "modal" | "sheet";
  showCloseButton?: boolean;
  portalContainer?: BaseDialog.Portal.Props["container"];
};

const modalPopupClasses = [
  "fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2",
  "flex-col gap-3 overflow-y-auto overscroll-contain rounded-lg border border-border bg-card p-4 text-[13px] text-card-foreground shadow-lg outline-none",
  "transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
  "data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0",
];

const sheetPopupClasses = [
  "fixed inset-y-0 right-0 left-auto top-0 z-50 flex h-full w-full max-w-[420px] translate-x-0 translate-y-0",
  "flex-col gap-0 overflow-hidden rounded-none border-l border-border bg-card p-0 text-[13px] text-card-foreground shadow-xl outline-none",
  "transition-transform duration-200 ease-out motion-reduce:transition-none",
  "data-[starting-style]:translate-x-full data-[ending-style]:translate-x-full",
];

export const DialogContent = forwardRef<HTMLDivElement, DialogContentProps>(function DialogContent(
  { children, className, variant = "modal", showCloseButton = true, portalContainer, ...props }, ref,
) {
  return <DialogPortal container={portalContainer}>
    <DialogBackdrop />
    <BaseDialog.Popup ref={ref} data-slot="dialog-content" data-variant={variant}
      className={mergeClassName(variant === "sheet" ? sheetPopupClasses : modalPopupClasses, className)} {...props}>
      {children}
      {showCloseButton && <DialogClose aria-label="关闭" className={cn(
        buttonVariants({ variant: "ghost", size: "icon-sm" }),
        "absolute text-muted-foreground",
        variant === "sheet" ? "right-3 top-3" : "right-2 top-2",
      )}>
        <X aria-hidden="true" />
      </DialogClose>}
    </BaseDialog.Popup>
  </DialogPortal>;
});

export function DialogHeader({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-1 pr-7", className)} {...props} />;
}

export const DialogTitle = forwardRef<HTMLHeadingElement, BaseDialog.Title.Props>(function DialogTitle(
  { className, ...props }, ref,
) {
  return <BaseDialog.Title ref={ref}
    className={mergeClassName("text-sm font-semibold leading-5 tracking-normal", className)} {...props} />;
});

export const DialogDescription = forwardRef<HTMLParagraphElement, BaseDialog.Description.Props>(function DialogDescription(
  { className, ...props }, ref,
) {
  return <BaseDialog.Description ref={ref} className={mergeClassName("text-[13px] text-muted-foreground", className)} {...props} />;
});

export function DialogFooter({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return <div data-slot="dialog-footer" className={cn("flex flex-wrap items-center justify-end gap-2", className)} {...props} />;
}
