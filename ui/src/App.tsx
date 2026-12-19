import { useCallback, useEffect, useState } from "react";
import { Feedback, Notice, Toast, type Message, type Notify } from "./components/Feedback";
import { Header } from "./components/Header";
import { LiveView } from "./components/LiveView";
import { HistoryView } from "./components/HistoryView";
import type { TaskKey, View } from "./types";
import { useDashboard } from "./useDashboard";

/** 面板只保存当前导航与短反馈，业务状态由 MCP 快照提供 */
export function App(): JSX.Element {
  const [view, setView] = useState<View>("live");
  const [replay, setReplay] = useState<TaskKey>();
  const [toast, setToast] = useState<Message>();
  const notify = useCallback<Notify>((text, error = false, manualCopy) => setToast({ text, error, manualCopy }), []);
  const dashboard = useDashboard(notify);
  const { state, error, workspace, workspaces, refresh } = dashboard;
  const anyRunning = Boolean(state?.live.running) || workspaces.some(item => item.running);

  /** 显式切换视图才返回顶部，后台更新保持当前滚动位置 */
  function navigate(next: View, target?: TaskKey): void {
    if (next === view && !target) return;
    setReplay(target);
    setView(next);
    window.scrollTo(0, 0);
  }

  useEffect(() => {
    if (!toast || toast.manualCopy) return;
    const timer = window.setTimeout(() => setToast(undefined), 2300);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return (
    <Feedback.Provider value={notify}>
      <Header workspaces={workspaces} workspace={workspace} count={state?.stats.total_tasks} anyRunning={anyRunning}
        view={view} onView={navigate} onWorkspace={key => { setReplay(undefined); dashboard.select(key); }}
        refreshing={dashboard.refreshing} onRefresh={refresh} />
      <main className="shell">
        {error && <div className="feedback group" role="alert">{error}<button className="link" onClick={refresh}>重试</button></div>}
        {!state && !error && <Notice loading="正在连接协作工作区" />}
        {state && (view === "live"
          ? <LiveView state={state} revision={dashboard.revision} resetting={dashboard.resetting} onReset={dashboard.reset}
              onReplay={({ workspace_key, task_id }) => navigate("history", { workspace_key, task_id })} />
          : <HistoryView key={workspace} state={state} revision={dashboard.revision}
              initial={!workspace || replay?.workspace_key === workspace ? replay : undefined} />)}
      </main>
      {toast && <Toast {...toast} close={() => setToast(undefined)} />}
    </Feedback.Provider>
  );
}
