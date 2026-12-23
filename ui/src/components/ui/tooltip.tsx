import { forwardRef } from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { mergeClassName, popupStyles } from "@/lib/utils";

export const TooltipProvider = BaseTooltip.Provider;
export const Tooltip = BaseTooltip.Root;
export const TooltipTrigger = BaseTooltip.Trigger;

type TooltipContentProps = BaseTooltip.Popup.Props & Pick<BaseTooltip.Positioner.Props,
  "side" | "sideOffset" | "align" | "alignOffset" | "collisionPadding">;

export const TooltipContent = forwardRef<HTMLDivElement, TooltipContentProps>(function TooltipContent(
  { side = "top", sideOffset = 6, align = "center", alignOffset, collisionPadding = 10, className, ...props }, ref,
) {
  return <BaseTooltip.Portal>
    <BaseTooltip.Positioner side={side} sideOffset={sideOffset} align={align} alignOffset={alignOffset}
      collisionPadding={collisionPadding} className="z-[75] outline-none">
      <BaseTooltip.Popup ref={ref} data-slot="tooltip-content" className={mergeClassName([
        popupStyles, "max-w-xs px-2.5 py-1.5 text-xs leading-snug",
      ], className)} {...props} />
    </BaseTooltip.Positioner>
  </BaseTooltip.Portal>;
});
