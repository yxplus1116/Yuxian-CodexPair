import { Toggle as BaseToggle } from "@base-ui/react/toggle";
import { ToggleGroup as BaseToggleGroup } from "@base-ui/react/toggle-group";
import { cva, type VariantProps } from "class-variance-authority";
import { focusRing, mergeClassName } from "@/lib/utils";

export const toggleVariants = cva([
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium",
  "transition-colors motion-reduce:transition-none",
  "data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
  focusRing,
], {
  variants: {
    variant: {
      outline: [
        "border border-border bg-card text-muted-foreground",
        "hover:border-[var(--accent-border)] hover:bg-accent hover:text-accent-foreground",
        "data-[pressed]:border-[var(--accent-border)] data-[pressed]:bg-accent data-[pressed]:font-semibold",
        "data-[pressed]:text-accent-foreground dark:data-[pressed]:text-primary",
      ],
      soft: [
        "border border-transparent bg-transparent text-muted-foreground",
        "hover:bg-accent hover:text-accent-foreground",
        "data-[pressed]:border-[var(--accent-border)] data-[pressed]:bg-accent data-[pressed]:font-semibold",
        "data-[pressed]:text-accent-foreground dark:data-[pressed]:text-primary",
      ],
    },
    size: {
      default: "h-8 px-3 text-[13px]",
      sm: "h-7 px-2.5 text-xs",
      xs: "h-6 px-2 text-xs",
    },
  },
  defaultVariants: { variant: "outline", size: "sm" },
});

export function ToggleGroup<Value extends string = string>(
  { className, ...props }: BaseToggleGroup.Props<Value>,
) {
  return <BaseToggleGroup<Value> data-slot="toggle-group"
    className={mergeClassName("inline-flex max-w-full flex-wrap items-center gap-1.5", className)} {...props} />;
}

export type ToggleGroupItemProps<Value extends string = string> =
  BaseToggle.Props<Value> & VariantProps<typeof toggleVariants>;

export function ToggleGroupItem<Value extends string = string>(
  { variant, size, className, ...props }: ToggleGroupItemProps<Value>,
) {
  return <BaseToggle<Value> data-slot="toggle-group-item"
    className={mergeClassName(toggleVariants({ variant, size }), className)} {...props} />;
}

export const Toggle = ToggleGroupItem;
