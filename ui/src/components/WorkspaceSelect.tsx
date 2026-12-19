import { Check, ChevronsUpDown, FolderKanban } from "lucide-react";
import type { Workspace } from "../types";
import { useListbox } from "../useListbox";

/** 空键表示全部工作区，筛选范围由看板的 MCP 查询维护 */
interface WorkspaceProps {
  workspaces: Workspace[];
  value: string;
  onChange: (key: string) => void;
}

/** 按工作区键保持键盘导航位置，避免轮询改变排序时选中错误的项目 */
export function WorkspaceSelect({ workspaces, value, onChange }: WorkspaceProps): JSX.Element {
  const options = [
    { workspace_key: "", name: "全部工作区", task_count: workspaces.length, running: false, cwd: "" },
    ...workspaces,
  ];
  const selected = options.find(item => item.workspace_key === value) ?? options[0];
  const picker = useListbox(options.map(item => item.workspace_key), selected.workspace_key, onChange);

  return <div className="workspace-picker">
    <button {...picker.button} className="workspace"
      aria-label={`切换工作区，${selected.name}${selected.running ? "，运行中" : ""}`}
      title={selected.cwd || selected.name}>
      <FolderKanban strokeWidth={1.75} />
      <span className="workspace-name">{selected.name}</span>
      {selected.running && <span className="live-dot" />}
      <span className="count">{selected.task_count}</span>
      <ChevronsUpDown strokeWidth={1.75} />
    </button>
    {picker.mounted && <ul {...picker.list} className="workspace-menu select-menu floating-menu" aria-label="工作区">
      {options.map((item, position) => (
        <li key={item.workspace_key} {...picker.option(item.workspace_key, position)} title={item.cwd || item.name}>
          <span className="workspace-name">{item.name}</span>
          {item.running && <span className="live-dot" role="img" aria-label="运行中" />}
          <span className="count">{item.task_count}</span>
          <Check strokeWidth={1.75} />
        </li>
      ))}
    </ul>}
  </div>;
}
