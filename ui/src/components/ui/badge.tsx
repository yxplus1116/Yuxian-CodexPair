import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const badgeVariants = cva(
  "inline-flex max-w-full items-center gap-1 whitespace-nowrap border px-2 py-0.5 text-xs font-medium leading-4",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        outline: "border-border bg-transparent text-foreground",
        destructive: "border-transparent bg-destructive text-destructive-foreground",
        tone: "border-[var(--line)] bg-[var(--tint)] text-[var(--accent-text)]",
      },
      shape: { pill: "rounded-full", chip: "rounded-md" },
    },
    defaultVariants: { variant: "default", shape: "pill" },
  },
);

export type BadgeProps = ComponentPropsWithoutRef<"span"> & VariantProps<typeof badgeVariants> & {
  tone?: "blue" | "green" | "amber" | "red" | "neutral";
};

export const Badge = forwardRef<HTMLSpanElement, BadgeProps>(function Badge(
  { tone, variant = tone ? "tone" : "default", shape, className, ...props }, ref,
) {
  return <span ref={ref} data-slot="badge" data-tone={tone ?? (variant === "tone" ? "neutral" : undefined)}
    className={cn(badgeVariants({ variant, shape }), className)} {...props} />;
});
