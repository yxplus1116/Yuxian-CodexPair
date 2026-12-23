import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { cn, focusRing } from "@/lib/utils";

export const Textarea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<"textarea">>(function Textarea(
  { className, ...props }, ref,
) {
  return <textarea ref={ref} data-slot="textarea" className={cn(
    "w-full rounded-md border border-input bg-card px-2.5 py-1.5 text-[13px] text-foreground",
    "placeholder:text-muted-foreground aria-[invalid=true]:border-destructive disabled:cursor-not-allowed disabled:opacity-50",
    focusRing, className,
  )} {...props} />;
});
