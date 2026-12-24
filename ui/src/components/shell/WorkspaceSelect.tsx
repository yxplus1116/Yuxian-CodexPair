import { FolderKanban } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Workspace } from "@/schemas/dashboard";

// 工作区键始终为字符串，数字哨兵不会与真实键冲突，也不会触发 Select 的空值占位。
const ALL_WORKSPACES = -1;

/** 空键表示全部工作区，筛选范围由看板的 MCP 查询维护 */
interface WorkspaceProps {
  workspaces: Workspace[];
  value: string;
  onChange: (key: string) => void;
}

/** 选中值按工作区键绑定，切换到新范围时才重新轮询 */
export function WorkspaceSelect({ workspaces, value, onChange }: WorkspaceProps): JSX.Element {
  const options = [
    { workspace_key: "", name: "全部工作区", task_count: workspaces.length, running: false, cwd: "" },
    ...workspaces,
  ];
  const selected = options.find(item => item.workspace_key === value) ?? options[0];
  const selectedKey = selected.workspace_key || ALL_WORKSPACES;

  return <Select<string | typeof ALL_WORKSPACES> value={selectedKey} modal={false} onValueChange={next => {
    if (next === null || next === selectedKey) return;
    onChange(next === ALL_WORKSPACES ? "" : next);
  }}>
    <SelectTrigger className="w-full min-w-0 max-w-full max-[800px]:gap-1 max-[800px]:px-1.5"
      aria-label={`切换工作区，${selected.name}${selected.running ? "，运行中" : ""}`}
      title={selected.cwd || selected.name}>
      <FolderKanban aria-hidden="true" className="size-3.5 text-muted-foreground" />
      <SelectValue className="min-w-0 flex-1 truncate text-left">{selected.name}</SelectValue>
      {selected.running && <span className="live-dot" aria-hidden="true" />}
      <Badge variant="secondary" className="shrink-0 px-1.5 py-0 tabular-nums">{selected.task_count}</Badge>
    </SelectTrigger>
    <SelectContent aria-label="工作区" className="w-[310px]">
      {options.map(item => (
        <SelectItem key={item.workspace_key} value={item.workspace_key || ALL_WORKSPACES}
          label={item.name} title={item.cwd || item.name}>
          <span className="min-w-0 flex-1 truncate">{item.name}</span>
          {item.running && <span className="live-dot" role="img" aria-label="运行中" />}
          <Badge variant="secondary" className="shrink-0 px-1.5 py-0 tabular-nums">{item.task_count}</Badge>
        </SelectItem>
      ))}
    </SelectContent>
  </Select>;
}
