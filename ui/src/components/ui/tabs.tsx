import { forwardRef } from "react";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { focusRing, mergeClassName } from "@/lib/utils";

export const Tabs = BaseTabs.Root;

type TabsListProps = BaseTabs.List.Props & { variant?: "segmented" | "underline" };

export const TabsList = forwardRef<HTMLDivElement, TabsListProps>(function TabsList(
  { variant = "segmented", className, ...props }, ref,
) {
  return <BaseTabs.List ref={ref} data-slot="tabs-list" data-variant={variant} className={mergeClassName([
    "group/tabs inline-flex max-w-full items-center text-muted-foreground",
    variant === "segmented" ? "gap-0.5 rounded-lg bg-muted p-0.5" : "gap-1 border-b border-border",
  ], className)} {...props} />;
});

export const TabsTrigger = forwardRef<HTMLButtonElement, BaseTabs.Tab.Props>(function TabsTrigger(
  { className, ...props }, ref,
) {
  return <BaseTabs.Tab ref={ref} data-slot="tabs-trigger" className={mergeClassName([
    "inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[12.5px] font-medium leading-none",
    "text-muted-foreground transition-colors motion-reduce:transition-none",
    "hover:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
    "group-data-[variant=segmented]/tabs:data-[active]:bg-card group-data-[variant=segmented]/tabs:data-[active]:text-primary",
    "group-data-[variant=segmented]/tabs:data-[active]:font-semibold group-data-[variant=segmented]/tabs:data-[active]:shadow-sm",
    "group-data-[variant=segmented]/tabs:data-[active]:ring-1 group-data-[variant=segmented]/tabs:data-[active]:ring-[var(--border)]",
    "dark:group-data-[variant=segmented]/tabs:data-[active]:bg-accent dark:group-data-[variant=segmented]/tabs:data-[active]:ring-[var(--accent-border)]",
    "group-data-[variant=underline]/tabs:h-9 group-data-[variant=underline]/tabs:rounded-none group-data-[variant=underline]/tabs:px-3 group-data-[variant=underline]/tabs:text-[13px]",
    "group-data-[variant=underline]/tabs:border-b-2 group-data-[variant=underline]/tabs:border-transparent",
    "group-data-[variant=underline]/tabs:data-[active]:border-primary group-data-[variant=underline]/tabs:data-[active]:text-primary group-data-[variant=underline]/tabs:data-[active]:font-semibold",
    focusRing,
  ], className)} {...props} />;
});

export const TabsContent = forwardRef<HTMLDivElement, BaseTabs.Panel.Props>(function TabsContent(
  { className, ...props }, ref,
) {
  return <BaseTabs.Panel ref={ref} data-slot="tabs-content"
    className={mergeClassName(["min-w-0 [&[hidden]]:hidden", focusRing], className)} {...props} />;
});
