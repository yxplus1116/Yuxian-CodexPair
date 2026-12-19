import { useState } from "react";
import { ChevronDown, FolderKanban, History, Radio, RefreshCw } from "lucide-react";
import type { View, Workspace } from "../types";
import { BrandMark } from "./BrandMark";

/** 工作区筛选与主视图共享，手动刷新状态与后台轮询独立 */
interface HeaderProps {
  workspaces: Workspace[];
  workspace: string;
  count?: number;
  /** 包括当前筛选以外的后台运行任务 */
  anyRunning: boolean;
  view: View;
  refreshing: boolean;
  onWorkspace: (value: string) => void;
  onView: (view: View) => void;
  onRefresh: () => void;
}

/** 在侧栏与全屏视图保留相同的工作区和回放入口 */
export function Header({
  workspaces, workspace, count, anyRunning, view, refreshing, onWorkspace, onView, onRefresh,
}: HeaderProps): JSX.Element {
  const current = workspaces.find(item => item.workspace_key === workspace);
  const [turn, setTurn] = useState(0);
  return (
    <header className="topbar">
      <div className="shell toolbar">
        <div className="row brand">
          <BrandMark />
          <h1>Codex Pair</h1>
        </div>
        <label className="workspace row" title={current?.cwd || "全部工作区"}>
          <FolderKanban strokeWidth={1.75} />
          <select aria-label="切换工作区" value={workspace} onChange={event => onWorkspace(event.target.value)}>
            <option value="">全部工作区 ({workspaces.length})</option>
            {workspaces.map(item => (
              <option key={item.workspace_key} value={item.workspace_key} title={item.cwd}>
                {item.name} ({item.task_count}){item.running ? " 运行中" : ""}
              </option>
            ))}
          </select>
          <ChevronDown strokeWidth={1.75} />
        </label>
        <nav className="segments" aria-label="看板视图">
          <button aria-pressed={view === "live"} onClick={() => onView("live")}
            aria-label={anyRunning ? "实时协作，Codex 正在运行" : "实时协作"}
            title={anyRunning ? "有工作区正在运行 Codex" : undefined}>
            <Radio className={anyRunning ? "running-radio" : undefined} strokeWidth={1.75} /><span>实时协作</span>
          </button>
          <button aria-label="历史回放" aria-pressed={view === "history"} onClick={() => onView("history")}>
            <History strokeWidth={1.75} /><span>历史回放</span>{count != null && <span className="count">{count}</span>}
          </button>
        </nav>
        <button className="icon refresh" aria-label="刷新看板" title="刷新看板" disabled={refreshing}
          onClick={() => { setTurn(value => value + 1); onRefresh(); }}>
          <RefreshCw key={turn} strokeWidth={1.75} className={refreshing ? "spin" : turn ? "turn" : ""} />
        </button>
      </div>
    </header>
  );
}
