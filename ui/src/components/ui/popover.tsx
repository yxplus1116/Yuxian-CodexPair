import { forwardRef } from "react";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { mergeClassName, popupStyles } from "@/lib/utils";

export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;
export const PopoverClose = BasePopover.Close;

type PopoverContentProps = BasePopover.Popup.Props & Pick<BasePopover.Positioner.Props,
  "side" | "sideOffset" | "align" | "alignOffset" | "collisionPadding">;

export const PopoverContent = forwardRef<HTMLDivElement, PopoverContentProps>(function PopoverContent(
  { side, sideOffset = 6, align, alignOffset, collisionPadding = 12, className, ...props }, ref,
) {
  return <BasePopover.Portal>
    <BasePopover.Positioner side={side} sideOffset={sideOffset} align={align} alignOffset={alignOffset}
      collisionPadding={collisionPadding} className="z-[60] outline-none">
      <BasePopover.Popup ref={ref} data-slot="popover-content" className={mergeClassName([
        popupStyles, "max-h-[var(--available-height)] overflow-y-auto overscroll-contain p-3",
      ], className)} {...props} />
    </BasePopover.Positioner>
  </BasePopover.Portal>;
});

export const PopoverTitle = forwardRef<HTMLHeadingElement, BasePopover.Title.Props>(function PopoverTitle(
  { className, ...props }, ref,
) {
  return <BasePopover.Title ref={ref}
    className={mergeClassName("text-[13px] font-semibold leading-5 tracking-normal", className)} {...props} />;
});

export const PopoverDescription = forwardRef<HTMLParagraphElement, BasePopover.Description.Props>(function PopoverDescription(
  { className, ...props }, ref,
) {
  return <BasePopover.Description ref={ref} className={mergeClassName("text-xs text-muted-foreground", className)} {...props} />;
});
