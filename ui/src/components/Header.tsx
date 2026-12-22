import { useState } from "react";
import { BookMarked, History, Radio, RefreshCw } from "lucide-react";
import type { PlaybookSummary, View, Workspace } from "../types";
import { WorkspaceSelect } from "./WorkspaceSelect";
import { BrandMark } from "./BrandMark";

/** 工作区筛选与主视图共享，手动刷新状态与后台轮询独立 */
interface HeaderProps {
  workspaces: Workspace[];
  workspace: string;
  count?: number;
  summary?: PlaybookSummary;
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
  workspaces, workspace, count, summary, anyRunning, view, refreshing, onWorkspace, onView, onRefresh,
}: HeaderProps): JSX.Element {
  const [turn, setTurn] = useState(0);
  const pending = summary?.pending_count ?? 0;
  const notes = pending || summary?.enabled_count || 0;
  const memoryLabel = notes ? `项目记忆，${notes} 条${pending ? "待审核" : "已启用"}` : "项目记忆";
  return (
    <header className="topbar">
      <div className="shell toolbar">
        <div className="row brand">
          <BrandMark />
          <h1>YuXian &amp; Codex</h1>
          <span className="brand-tag" data-tone="blue">PAIR</span>
        </div>
        <WorkspaceSelect workspaces={workspaces} value={workspace} onChange={onWorkspace} />
        <nav className="segments" aria-label="看板视图">
          <button aria-pressed={view === "live"} onClick={() => onView("live")}
            aria-label={anyRunning ? "实时协作，Codex 正在运行" : "实时协作"}
            title={anyRunning ? "有工作区正在运行 Codex" : undefined}>
            <Radio className={anyRunning ? "running-radio" : undefined} strokeWidth={1.75} /><span>实时协作</span>
          </button>
          <button aria-label="历史回放" aria-pressed={view === "history"} onClick={() => onView("history")}>
            <History strokeWidth={1.75} /><span>历史回放</span>{count != null && <span className="count">{count}</span>}
          </button>
          <button aria-label={memoryLabel} title={memoryLabel} aria-pressed={view === "playbook"} onClick={() => onView("playbook")}>
            <BookMarked strokeWidth={1.75} /><span>项目记忆</span>
            {notes > 0 && <span className="count" data-tone={pending ? "amber" : undefined}>{notes}</span>}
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
