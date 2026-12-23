import { forwardRef } from "react";
import { Progress as BaseProgress } from "@base-ui/react/progress";
import { cn, mergeClassName } from "@/lib/utils";

export const ProgressLabel = BaseProgress.Label;
export const ProgressValue = BaseProgress.Value;

export const ProgressTrack = forwardRef<HTMLDivElement, BaseProgress.Track.Props>(function ProgressTrack(
  { className, ...props }, ref,
) {
  return <BaseProgress.Track ref={ref} data-slot="progress-track"
    className={mergeClassName("relative h-1.5 w-full overflow-hidden rounded-full bg-muted", className)} {...props} />;
});

export const ProgressIndicator = forwardRef<HTMLDivElement, BaseProgress.Indicator.Props>(function ProgressIndicator(
  { className, ...props }, ref,
) {
  return <BaseProgress.Indicator ref={ref} data-slot="progress-indicator"
    className={mergeClassName(
      "block h-full rounded-full bg-primary transition-[width] duration-200 motion-reduce:transition-none",
      className,
    )} {...props} />;
});

export type ProgressProps = BaseProgress.Root.Props & {
  trackClassName?: string;
  indicatorClassName?: string;
};

export const Progress = forwardRef<HTMLDivElement, ProgressProps>(function Progress(
  { className, trackClassName, indicatorClassName, children, ...props }, ref,
) {
  return <BaseProgress.Root ref={ref} data-slot="progress" className={mergeClassName("w-full", className)} {...props}>
    {children ?? (
      <ProgressTrack className={cn(trackClassName)}>
        <ProgressIndicator className={cn(indicatorClassName)} />
      </ProgressTrack>
    )}
  </BaseProgress.Root>;
});
