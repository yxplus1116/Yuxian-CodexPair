import { forwardRef } from "react";
import { PreviewCard } from "@base-ui/react/preview-card";
import { mergeClassName, popupStyles } from "@/lib/utils";

export const HoverCard = PreviewCard.Root;
export const HoverCardTrigger = PreviewCard.Trigger;

type HoverCardContentProps = PreviewCard.Popup.Props & Pick<PreviewCard.Positioner.Props,
  "side" | "sideOffset" | "align" | "alignOffset" | "collisionPadding">;

export const HoverCardContent = forwardRef<HTMLDivElement, HoverCardContentProps>(function HoverCardContent(
  { side, sideOffset = 6, align, alignOffset, collisionPadding = 12, className, ...props }, ref,
) {
  return <PreviewCard.Portal>
    <PreviewCard.Positioner side={side} sideOffset={sideOffset} align={align} alignOffset={alignOffset}
      collisionPadding={collisionPadding} className="z-[60] outline-none">
      <PreviewCard.Popup ref={ref} data-slot="hover-card-content" className={mergeClassName([
        popupStyles, "max-h-[var(--available-height)] overflow-y-auto overscroll-contain p-3",
      ], className)} {...props} />
    </PreviewCard.Positioner>
  </PreviewCard.Portal>;
});
