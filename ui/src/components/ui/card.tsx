import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

type CardSectionProps = ComponentPropsWithoutRef<"div">;

export const Card = forwardRef<HTMLDivElement, CardSectionProps>(function Card({ className, ...props }, ref) {
  return <div ref={ref} data-slot="card" className={cn(
    "min-w-0 rounded-[var(--radius-card)] border border-border bg-card text-card-foreground shadow-[var(--shadow)]",
    className,
  )} {...props} />;
});

export const CardHeader = forwardRef<HTMLDivElement, CardSectionProps>(function CardHeader({ className, ...props }, ref) {
  return <div ref={ref} data-slot="card-header" className={cn("grid gap-1 p-3", className)} {...props} />;
});

export const CardTitle = forwardRef<HTMLHeadingElement, ComponentPropsWithoutRef<"h3">>(function CardTitle(
  { className, ...props }, ref,
) {
  return <h3 ref={ref} data-slot="card-title" className={cn("text-sm font-semibold leading-5", className)} {...props} />;
});

export const CardDescription = forwardRef<HTMLParagraphElement, ComponentPropsWithoutRef<"p">>(function CardDescription(
  { className, ...props }, ref,
) {
  return <p ref={ref} data-slot="card-description" className={cn("text-xs text-muted-foreground", className)} {...props} />;
});

export const CardContent = forwardRef<HTMLDivElement, CardSectionProps>(function CardContent({ className, ...props }, ref) {
  return <div ref={ref} data-slot="card-content" className={cn("min-w-0 p-3 pt-0", className)} {...props} />;
});

export const CardFooter = forwardRef<HTMLDivElement, CardSectionProps>(function CardFooter({ className, ...props }, ref) {
  return <div ref={ref} data-slot="card-footer" className={cn("flex items-center gap-2 p-3 pt-0", className)} {...props} />;
});
