import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { Check, ChevronsUpDown, FolderKanban } from "lucide-react";
import type { Workspace } from "../types";
import { useOverlay } from "../useOverlay";

/** 空键表示全部工作区，筛选范围由看板的 MCP 查询维护 */
interface WorkspaceProps {
  workspaces: Workspace[];
  value: string;
  onChange: (key: string) => void;
}

/** 按工作区键保持键盘导航位置，避免轮询改变排序时选中错误的项目 */
export function WorkspaceSelect({ workspaces, value, onChange }: WorkspaceProps): JSX.Element {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { value: highlight, state, open, show, close, onAnimationEnd } = useOverlay<string>();
  const options = [
    { workspace_key: "", name: "全部工作区", task_count: workspaces.length, running: false, cwd: "" },
    ...workspaces,
  ];
  const selected = options.find(item => item.workspace_key === value) ?? options[0];
  const index = Math.max(0, options.findIndex(item => item.workspace_key === highlight));
  const activeId = id + "-" + index;

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open, close]);

  useLayoutEffect(() => {
    if (open) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId]);

  /** 不重复请求已选工作区，也不清除其页面状态 */
  function choose(key: string): void {
    close();
    trigger.current?.focus({ preventScroll: true });
    if (key !== value) onChange(key);
  }

  /** 焦点保留在组合框，读屏通过活动选项跟踪方向键 */
  function navigate(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.nativeEvent.isComposing) return;
    const key = event.key;
    if (key === "Escape" && open) close();
    else if (key === "Enter" || key === " ") {
      if (open) choose(options[index].workspace_key);
      else show(selected.workspace_key);
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      const next = Math.min(options.length - 1, Math.max(0, index + (key === "ArrowDown" ? 1 : -1)));
      show(open ? options[next].workspace_key : selected.workspace_key);
    } else if (open && (key === "Home" || key === "End")) {
      show(options[key === "Home" ? 0 : options.length - 1].workspace_key);
    } else return;
    event.preventDefault();
  }

  return <div className="workspace-picker" ref={root}>
    <button ref={trigger} type="button" className="workspace" role="combobox" aria-haspopup="listbox"
      aria-label={`切换工作区，${selected.name}${selected.running ? "，运行中" : ""}`}
      title={selected.cwd || selected.name} aria-controls={open ? id : undefined}
      aria-expanded={open} aria-activedescendant={open ? activeId : undefined}
      onKeyDown={navigate} onBlur={close}
      onClick={() => {
        trigger.current?.focus();
        if (open) close();
        else show(selected.workspace_key);
      }}>
      <FolderKanban strokeWidth={1.75} />
      <span className="workspace-name">{selected.name}</span>
      {selected.running && <span className="live-dot" />}
      <span className="count">{selected.task_count}</span>
      <ChevronsUpDown strokeWidth={1.75} />
    </button>
    {state !== "closed" && <ul className="workspace-menu floating-menu" role="listbox" id={id} aria-label="工作区"
      data-state={state} aria-hidden={!open} onAnimationEnd={onAnimationEnd} onMouseDown={event => event.preventDefault()}>
      {options.map((item, position) => (
        <li role="option" key={item.workspace_key} id={id + "-" + position} title={item.cwd || item.name}
          aria-selected={selected.workspace_key === item.workspace_key} data-active={index === position}
          onMouseMove={() => show(item.workspace_key)} onClick={() => choose(item.workspace_key)}>
          <span className="workspace-name">{item.name}</span>
          {item.running && <span className="live-dot" role="img" aria-label="运行中" />}
          <span className="count">{item.task_count}</span>
          <Check strokeWidth={1.75} />
        </li>
      ))}
    </ul>}
  </div>;
}
