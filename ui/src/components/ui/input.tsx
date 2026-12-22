import { forwardRef } from "react";
import { Input as BaseInput } from "@base-ui/react/input";
import { focusRing, mergeClassName } from "@/lib/utils";

export const Input = forwardRef<HTMLInputElement, BaseInput.Props>(function Input({ className, ...props }, ref) {
  return <BaseInput ref={ref} data-slot="input" className={mergeClassName([
    "h-8 w-full rounded-md border border-input bg-card px-2.5 py-1 text-[13px] text-foreground",
    "placeholder:text-muted-foreground aria-[invalid=true]:border-destructive disabled:cursor-not-allowed disabled:opacity-50",
    focusRing,
  ], className)} {...props} />;
});
