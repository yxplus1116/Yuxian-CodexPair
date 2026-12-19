import { useEffect, useId, useLayoutEffect, useRef, type ComponentPropsWithRef, type KeyboardEvent } from "react";
import { useOverlay, usePanelPosition, type Overlay } from "./useOverlay";

/** 焦点始终留在组合框，列表项通过稳定键区分当前选择与键盘高亮 */
interface Listbox<Key extends string> {
  button: ComponentPropsWithRef<"button">;
  list: ComponentPropsWithRef<"ul"> & { "data-state": Overlay<Key>["state"] };
  option: (key: Key, index: number) => ComponentPropsWithRef<"li"> & { "data-active": boolean };
  mounted: boolean;
}

/** 工作区和文件筛选都提供非空选项，只有受祖先裁切的菜单需要 Portal 定位 */
export function useListbox<Key extends string>(
  keys: readonly Key[], selected: Key, onChange: (key: Key) => void, portal = false,
): Listbox<Key> {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const { value, state, open, show, close, onAnimationEnd } = useOverlay<Key>("menu-out");
  const index = Math.max(0, keys.indexOf(value ?? selected));
  const activeId = id + "-" + index;
  usePanelPosition(open && portal, trigger, menu, close, keys);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && !trigger.current?.contains(target) && !menu.current?.contains(target)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open, close]);

  useLayoutEffect(() => {
    if (open) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId]);

  /** 重选时保留当前工作区或文件状态 */
  function choose(key: Key): void {
    close();
    trigger.current?.focus({ preventScroll: true });
    if (key !== selected) onChange(key);
  }

  /** 键盘只移动高亮，确认后才更新筛选 */
  function navigate(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.nativeEvent.isComposing) return;
    const key = event.key;
    if (key === "Escape" && open) close();
    else if (key === "Enter" || key === " ") {
      if (open) choose(keys[index]);
      else show(selected);
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      const next = Math.min(keys.length - 1, Math.max(0, index + (key === "ArrowDown" ? 1 : -1)));
      show(open ? keys[next] : selected);
    } else if (open && (key === "Home" || key === "End")) {
      show(keys[key === "Home" ? 0 : keys.length - 1]);
    } else return;
    event.preventDefault();
  }

  return {
    mounted: state !== "closed",
    button: {
      ref: trigger, type: "button", role: "combobox", "aria-haspopup": "listbox",
      "aria-controls": open ? id : undefined, "aria-expanded": open, "aria-activedescendant": open ? activeId : undefined,
      onKeyDown: navigate, onBlur: close,
      onClick(): void {
        trigger.current?.focus({ preventScroll: true });
        if (open) close();
        else show(selected);
      },
    },
    list: {
      ref: menu, role: "listbox", id, "data-state": state, "aria-hidden": !open,
      onAnimationEnd, onMouseDown: event => event.preventDefault(),
    },
    option: (key, position) => ({
      role: "option", id: id + "-" + position, "aria-selected": selected === key, "data-active": index === position,
      onMouseMove: () => show(key), onClick: () => choose(key),
    }),
  };
}
