import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Feedback, Notice, Toast, type Message, type Notify } from "./components/Feedback";
import { Header } from "./components/Header";
import { LiveView } from "./components/LiveView";
import { HistoryView } from "./components/HistoryView";
import { PlaybookPanel } from "./components/PlaybookPanel";
import { ControlSession } from "./components/ControlBar";
import type { TaskKey, View } from "./types";
import { useDashboard } from "./useDashboard";
import { ReviewDrafts, useReviewDrafts } from "./ReviewDrafts";

/** 草稿与导航共用面板生命周期，工作区业务数据仍由 MCP 快照提供 */
export function App(): JSX.Element {
  const [view, setView] = useState<View>("live");
  const [replay, setReplay] = useState<TaskKey>();
  const [toast, setToast] = useState<Message>();
  const notify = useCallback<Notify>((text, error = false, manualCopy) => setToast({ text, error, manualCopy }), []);
  const dashboard = useDashboard(notify);
  const review = useReviewDrafts(dashboard.capabilities);
  const { state, error, workspace, workspaces, refresh } = dashboard;
  const project = workspaces.find(item => item.workspace_key === (workspace || state?.active_workspace_key));
  const anyRunning = Boolean(state?.live.running) || workspaces.some(item => item.running);

  /** 显式切换视图才返回顶部，后台更新保持当前滚动位置 */
  function navigate(next: View, target?: TaskKey): void {
    if (next === view && !target) return;
    setReplay(target);
    setView(next);
    window.scrollTo(0, 0);
  }

  useEffect(() => {
    if (!toast || toast.manualCopy !== undefined) return;
    const timer = window.setTimeout(() => setToast(undefined), 2300);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return (
    <Feedback.Provider value={notify}>
      <Header workspaces={workspaces} workspace={workspace} count={state?.stats.total_tasks} anyRunning={anyRunning}
        summary={state?.playbook_summary}
        view={view} onView={navigate} onWorkspace={key => { setReplay(undefined); dashboard.select(key); }}
        refreshing={dashboard.refreshing} onRefresh={refresh} />
      <ReviewDrafts.Provider value={review}>
        <main id="dashboard-view" className="shell">
          {error && <div className="feedback group" role="alert">
            {error}<Button variant="link" size="xs" onClick={refresh}>重试</Button>
          </div>}
          {!state && !error && <Notice loading="正在连接协作工作区" />}
          <ControlSession>
            {state && view === "live" && <LiveView state={state} revision={dashboard.revision}
              canSendMessage={dashboard.capabilities.canSendMessage}
              onReplay={({ workspace_key, task_id }) => navigate("history", { workspace_key, task_id })} />}
          </ControlSession>
          {state && view === "history" && <HistoryView key={workspace} state={state} revision={dashboard.revision}
            initial={!workspace || replay?.workspace_key === workspace ? replay : undefined} />}
          {state && view === "playbook" && <PlaybookPanel key={project?.workspace_key} workspace={project}
            revision={dashboard.revision} onSummary={dashboard.updateSummary} />}
        </main>
      </ReviewDrafts.Provider>
      {toast && <Toast {...toast} close={() => setToast(undefined)} />}
    </Feedback.Provider>
  );
}
