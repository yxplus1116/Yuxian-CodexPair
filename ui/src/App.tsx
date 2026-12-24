import { useContext, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { FeedbackProvider, Notice } from "@/components/shared/Feedback";
import { Header } from "@/components/shell/Header";
import { LiveView, liveViewState } from "@/components/live/LiveView";
import { HistoryView } from "@/components/history/HistoryView";
import { PlaybookPanel } from "@/components/playbook/PlaybookPanel";
import { ControlSession } from "@/components/live/ControlBar";
import { Feedback } from "@/contexts/FeedbackContext";
import { ReviewDrafts } from "@/contexts/ReviewDraftsContext";
import { useDashboard } from "@/hooks/useDashboard";
import { useReviewDrafts } from "@/hooks/useReviewDrafts";
import { useStageModals } from "@/hooks/useStageModals";
import type { TaskKey, View } from "@/schemas/dashboard";

/** 草稿与导航共用面板生命周期，工作区业务数据仍由 MCP 快照提供 */
function DashboardShell(): JSX.Element {
  const [view, setView] = useState<View>("live");
  const [replay, setReplay] = useState<TaskKey>();
  const mainRef = useRef<HTMLElement>(null);
  const notify = useContext(Feedback);
  const dashboard = useDashboard(notify);
  const review = useReviewDrafts(dashboard.capabilities);
  const { state, error, workspace, workspaces, refresh } = dashboard;
  const liveState = state && view === "live" ? liveViewState(state) : null;
  const modals = useStageModals(view, liveState?.active_task);
  const project = workspaces.find(item => item.workspace_key === (workspace || state?.active_workspace_key));
  const anyRunning = Boolean(state?.live.running) || workspaces.some(item => item.running);

  /** 显式切换视图才返回顶部，后台更新保持当前滚动位置 */
  function navigate(next: View, target?: TaskKey): void {
    if (next === view && !target) return;
    setReplay(target);
    setView(next);
    mainRef.current?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  }

  return (
    <>
      <Header workspaces={workspaces} workspace={workspace} count={state?.stats.total_tasks} anyRunning={anyRunning}
        summary={state?.playbook_summary}
        view={view} onView={navigate} onWorkspace={key => { setReplay(undefined); dashboard.select(key); }}
        refreshing={dashboard.refreshing} onRefresh={refresh} />
      <ReviewDrafts.Provider value={review}>
        <main ref={mainRef} id="dashboard-view" className="shell">
          {error && <div className="feedback group" role="alert">
            {error}<Button variant="link" size="xs" onClick={refresh}>重试</Button>
          </div>}
          {!state && !error && <Notice loading="正在连接协作工作区" />}
          <ControlSession>
            {liveState && <LiveView state={liveState} modals={modals} revision={dashboard.revision}
              canSendMessage={dashboard.capabilities.canSendMessage}
              onReplay={({ workspace_key, task_id }) => navigate("history", { workspace_key, task_id })} />}
          </ControlSession>
          {state && view === "history" && <HistoryView key={workspace} state={state} modals={modals} revision={dashboard.revision}
            initial={!workspace || replay?.workspace_key === workspace ? replay : undefined} />}
          {state && view === "playbook" && <PlaybookPanel key={project?.workspace_key} workspace={project}
            revision={dashboard.revision} onSummary={dashboard.updateSummary} />}
        </main>
      </ReviewDrafts.Provider>
    </>
  );
}

/** 顶层挂载 Tooltip 协调器与 Base UI Toast 通知容器 */
export function App(): JSX.Element {
  return (
    <TooltipProvider delay={300}>
      <FeedbackProvider>
        <DashboardShell />
      </FeedbackProvider>
    </TooltipProvider>
  );
}
