import { forwardRef } from "react";
import { Separator as BaseSeparator } from "@base-ui/react/separator";
import { mergeClassName } from "@/lib/utils";

export const Separator = forwardRef<HTMLDivElement, BaseSeparator.Props>(function Separator(
  { orientation = "horizontal", className, ...props }, ref,
) {
  return <BaseSeparator ref={ref} data-slot="separator" orientation={orientation}
    className={mergeClassName([
      "shrink-0 bg-border",
      orientation === "vertical" ? "h-full w-px" : "h-px w-full",
    ], className)} {...props} />;
});
