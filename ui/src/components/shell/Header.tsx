import { useState } from "react";
import { BookMarked, History, Radio, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { PlaybookSummary, View, Workspace } from "@/schemas/dashboard";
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
    <header className="topbar shrink-0">
      <div className="shell toolbar">
        <div className="row brand">
          <BrandMark />
          <h1 className="min-[601px]:max-[680px]:sr-only">YuXian &amp; Codex</h1>
          <Badge tone="blue" shape="pill"
            className="px-1.5 py-0 text-[11px] font-semibold tracking-wide max-[400px]:hidden min-[681px]:max-[860px]:hidden">
            PAIR
          </Badge>
        </div>
        <WorkspaceSelect workspaces={workspaces} value={workspace} onChange={onWorkspace} />
        <Tabs value={view} onValueChange={next => onView(next)}
          className="flex min-w-max max-[600px]:col-span-full max-[600px]:row-start-2 max-[600px]:min-w-0">
          <TabsList variant="segmented" aria-label="看板视图"
            className="w-full max-[860px]:[&>button]:gap-1 max-[860px]:[&>button]:px-2 max-[600px]:[&>button]:flex-auto">
            <TabsTrigger value="live" aria-controls="dashboard-view"
              aria-label={anyRunning ? "实时协作，Codex 正在运行" : "实时协作"}
              title={anyRunning ? "有工作区正在运行 Codex" : undefined}>
              <Radio aria-hidden="true" className={anyRunning
                ? "running-radio animate-[radio-pulse_2.8s_ease-in-out_infinite] rounded-full text-[var(--green)]" : undefined} />
              实时协作
            </TabsTrigger>
            <TabsTrigger value="history" aria-controls="dashboard-view" aria-label="历史回放">
              <History aria-hidden="true" className="max-[400px]:hidden min-[601px]:max-[760px]:hidden" />历史回放
              {count != null && <Badge variant={view === "history" ? "tone" : "outline"}
                tone={view === "history" ? "blue" : undefined}
                className="px-1.5 py-0 tabular-nums">{count}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="playbook" aria-controls="dashboard-view" aria-label={memoryLabel} title={memoryLabel}>
              <BookMarked aria-hidden="true" className="max-[400px]:hidden min-[601px]:max-[760px]:hidden" />项目记忆
              {notes > 0 && <Badge variant={pending || view === "playbook" ? "tone" : "outline"}
                tone={pending ? "amber" : view === "playbook" ? "blue" : undefined}
                className="px-1.5 py-0 tabular-nums">{notes}</Badge>}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <Button variant="outline" size="icon" aria-label="刷新看板" title="刷新看板" disabled={refreshing}
          className="max-[760px]:w-[30px] max-[600px]:col-start-3 max-[600px]:row-start-1"
          onClick={() => { setTurn(value => value + 1); onRefresh(); }}>
          <RefreshCw key={turn} aria-hidden="true" className={refreshing ? "spin" : turn ? "turn" : ""} />
        </Button>
      </div>
    </header>
  );
}
