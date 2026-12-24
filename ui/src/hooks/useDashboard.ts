import { useCallback, useEffect, useRef, useState } from "react";
import { applyTheme, getState, host, readResult, textCapabilities } from "@/services/mcp";
import { dashboardSchema, type DashboardState, type HostCapabilities, type LiveStatus, type PlaybookSummary, type Workspace } from "@/schemas/dashboard";
import type { Notify } from "@/contexts/FeedbackContext";

/** 当前筛选和最近一次有效快照，手动刷新同时更新历史详情 */
interface Dashboard {
  state: DashboardState | null;
  capabilities: HostCapabilities;
  workspace: string;
  workspaces: Workspace[];
  error: string;
  refreshing: boolean;
  revision: number;
  updateSummary: (key: string, summary: PlaybookSummary) => void;
  select: (workspace: string) => void;
  refresh: () => void;
}

/** 最近一次更新可能是并行任务之一退出，全部结束后再降低轮询频率 */
function schedulePoll(poll: () => void, live?: LiveStatus): number {
  const running = live?.running || live?.active_runs?.some(run => run.running);
  return window.setTimeout(poll, running ? 1500 : 5000);
}

/** 以请求序号阻止旧轮询覆盖宿主推送或新工作区 */
export function useDashboard(notify: Notify): Dashboard {
  const [state, setState] = useState<DashboardState | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [error, setError] = useState("");
  const [connected, setConnected] = useState(false);
  const [capabilities, setCapabilities] = useState<HostCapabilities>(() => textCapabilities());
  const [refreshing, setRefreshing] = useState(false);
  const [revision, setRevision] = useState(0);
  const request = useRef(0);
  const filter = useRef("");
  const timer = useRef<number>();
  const latest = useRef<DashboardState | null>(null);

  /** 只有已完成的请求才能安排下一次轮询，错误时也保留恢复机会 */
  const poll = useCallback(async function poll(manual = false): Promise<void> {
    window.clearTimeout(timer.current);
    const id = ++request.current;
    setRefreshing(manual);
    try {
      const next = await getState(filter.current);
      if (request.current !== id) return;
      latest.current = next;
      setState(next);
      setError("");
      if (manual) {
        setRevision(value => value + 1);
        notify("看板已刷新");
      }
    } catch {
      if (request.current === id) setError("暂时无法同步工作区，正在自动重试");
    } finally {
      if (request.current === id) {
        setRefreshing(false);
        timer.current = schedulePoll(poll, latest.current?.live);
      }
    }
  }, [notify]);

  /** 清除上一工作区快照，避免把其任务展示在新筛选下 */
  const switchScope = useCallback((key: string): void => {
    filter.current = key;
    setWorkspace(key);
    setError("");
    setRefreshing(false);
    setState(null);
  }, []);

  useEffect(() => {
    let disposed = false;
    let inputCwd: unknown;
    host.ontoolinput = ({ arguments: args }) => { inputCwd = args?.cwd; };
    host.onhostcontextchanged = applyTheme;
    host.ontoolresult = (result: unknown) => {
      if (disposed) return;
      try {
        const next = readResult(result, dashboardSchema);
        const key = inputCwd ? next.active_workspace_key ?? "" : "";
        switchScope(key);
        ++request.current;
        window.clearTimeout(timer.current);
        latest.current = next;
        setState(next);
        timer.current = schedulePoll(poll, next.live);
      } catch {
        setError("未能读取宿主推送的任务，请刷新重试");
      } finally {
        inputCwd = undefined;
      }
    };
    // 先安装全部回调，避免丢失初始化期间到达的 open_codex_pair 结果
    void host.connect(undefined, { timeout: 10000 }).then(() => {
      if (disposed) return;
      applyTheme(host.getHostContext());
      setCapabilities(textCapabilities(host.getHostCapabilities()));
      setConnected(true);
      if (!latest.current) void poll();
    }).catch(() => {
      if (!disposed) setError("无法连接 Antigravity，请在宿主中重新打开看板");
    });
    return () => {
      disposed = true;
      ++request.current;
      window.clearTimeout(timer.current);
      void host.close();
    };
  }, [poll, switchScope]);

  /** 应用端读写后立即同步当前工作区角标，不把规则正文合入看板 */
  const updateSummary = useCallback((key: string, summary: PlaybookSummary): void => {
    setState(current => current?.active_workspace_key === key ? { ...current, playbook_summary: summary } : current);
  }, []);

  return {
    state, capabilities, workspace, workspaces: latest.current?.workspaces ?? [], error, refreshing, revision,
    updateSummary,
    select: (key: string): void => { switchScope(key); void poll(); },
    refresh: (): void => {
      if (!connected) window.location.reload();
      else if (!refreshing) void poll(true);
    },
  };
}
