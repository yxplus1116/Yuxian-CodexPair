import { forwardRef } from "react";
import { Button as BaseButton } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { focusRing, mergeClassName } from "@/lib/utils";

export const buttonVariants = cva([
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium",
  "transition-colors motion-reduce:transition-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
  focusRing,
], {
  variants: {
    variant: {
      default: "bg-primary text-primary-foreground shadow-sm hover:opacity-90",
      secondary: "bg-secondary text-secondary-foreground hover:bg-accent hover:text-accent-foreground",
      outline: "border border-input bg-card text-foreground hover:border-[var(--accent-border)] hover:bg-accent hover:text-accent-foreground",
      ghost: "bg-transparent text-foreground hover:bg-accent hover:text-accent-foreground",
      destructive: "bg-destructive text-destructive-foreground shadow-sm hover:opacity-90",
      link: "bg-transparent text-primary underline-offset-4 hover:underline",
    },
    size: {
      default: "h-8 px-3 text-[13px]",
      sm: "h-7 px-2.5 text-xs",
      xs: "h-6 px-2 text-xs",
      icon: "h-8 w-8 p-0",
      "icon-sm": "h-7 w-7 p-0",
    },
  },
  defaultVariants: { variant: "default", size: "default" },
});

export type ButtonProps = BaseButton.Props & VariantProps<typeof buttonVariants>;

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, size, className, type = "button", ...props }, ref,
) {
  return <BaseButton ref={ref} data-slot="button" type={type}
    className={mergeClassName(buttonVariants({ variant, size }), className)} {...props} />;
});
