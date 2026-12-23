import { forwardRef } from "react";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronsUpDown } from "lucide-react";
import { focusRing, mergeClassName, popupStyles } from "@/lib/utils";

export function Select<Value, Multiple extends boolean | undefined = false>(
  { modal = false, ...props }: BaseSelect.Root.Props<Value, Multiple>,
) {
  return <BaseSelect.Root<Value, Multiple> modal={modal} {...props} />;
}

export const SelectValue = BaseSelect.Value;
export const SelectGroup = BaseSelect.Group;

type SelectTriggerProps = BaseSelect.Trigger.Props & { size?: "default" | "sm" };

export const SelectTrigger = forwardRef<HTMLButtonElement, SelectTriggerProps>(function SelectTrigger(
  { size = "default", className, children, ...props }, ref,
) {
  return <BaseSelect.Trigger ref={ref} data-slot="select-trigger" className={mergeClassName([
    "inline-flex min-w-0 items-center justify-between gap-1.5 rounded-md border border-input bg-card px-2.5 text-[13px] text-foreground",
    "data-[popup-open]:border-ring data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 aria-[invalid=true]:border-destructive",
    size === "sm" ? "h-7" : "h-8", focusRing,
  ], className)} {...props}>
    {children}
    <BaseSelect.Icon className="shrink-0 text-muted-foreground">
      <ChevronsUpDown aria-hidden="true" className="h-3.5 w-3.5" />
    </BaseSelect.Icon>
  </BaseSelect.Trigger>;
});

type SelectContentProps = BaseSelect.Popup.Props & Pick<BaseSelect.Positioner.Props,
  "side" | "sideOffset" | "align" | "alignOffset" | "collisionPadding">;

export const SelectContent = forwardRef<HTMLDivElement, SelectContentProps>(function SelectContent(
  { side, sideOffset = 6, align = "start", alignOffset, collisionPadding = 12, className, ...props }, ref,
) {
  return <BaseSelect.Portal>
    <BaseSelect.Positioner alignItemWithTrigger={false} side={side} sideOffset={sideOffset} align={align}
      alignOffset={alignOffset} collisionPadding={collisionPadding} className="z-[70] outline-none">
      <BaseSelect.Popup ref={ref} data-slot="select-content" className={mergeClassName([
        popupStyles, "min-w-[var(--anchor-width)] max-h-[min(350px,var(--available-height))] overflow-y-auto overscroll-contain p-1",
      ], className)} {...props} />
    </BaseSelect.Positioner>
  </BaseSelect.Portal>;
});

export const SelectItem = forwardRef<HTMLElement, BaseSelect.Item.Props>(function SelectItem(
  { className, children, ...props }, ref,
) {
  return <BaseSelect.Item ref={ref} data-slot="select-item" className={mergeClassName([
    "relative flex min-h-8 cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1 text-[13px] outline-none",
    "data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[selected]:font-medium",
    "data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
  ], className)} {...props}>
    <BaseSelect.ItemText className="flex min-w-0 flex-1 items-center gap-2">{children}</BaseSelect.ItemText>
    <BaseSelect.ItemIndicator className="shrink-0">
      <Check aria-hidden="true" className="h-3.5 w-3.5" />
    </BaseSelect.ItemIndicator>
  </BaseSelect.Item>;
});

export const SelectLabel = forwardRef<HTMLDivElement, BaseSelect.GroupLabel.Props>(function SelectLabel(
  { className, ...props }, ref,
) {
  return <BaseSelect.GroupLabel ref={ref}
    className={mergeClassName("px-2 py-1 text-xs font-medium text-muted-foreground", className)} {...props} />;
});

export const SelectSeparator = forwardRef<HTMLDivElement, BaseSelect.Separator.Props>(function SelectSeparator(
  { className, ...props }, ref,
) {
  return <BaseSelect.Separator ref={ref} className={mergeClassName("my-1 h-px bg-border", className)} {...props} />;
});
