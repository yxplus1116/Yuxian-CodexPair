import { useCallback, useEffect, useRef, useState } from "react";
import { controlEvent } from "@/domain/control";
import { getTask } from "@/services/mcp";
import type { TaskRecord, TimelineEvent, View } from "@/schemas/dashboard";

type StageKind = "plan" | "completed";

function latestEvent(task: TaskRecord, kind: StageKind): TimelineEvent | undefined {
  return task.events.slice().reverse().find(event => event.kind === kind);
}

function stageIdentity(task: TaskRecord) {
  const kind: StageKind | undefined = task.phase === "done" ? "completed"
    : task.phase === "awaiting_approval" ? "plan" : undefined;
  const completedId = latestEvent(task, "completed")?.event_id;
  const eventId = kind === "plan" ? controlEvent(task) : completedId;
  return {
    kind, eventId,
    taskKey: JSON.stringify([task.workspace_key, task.task_id]),
    key: JSON.stringify([task.workspace_key, task.task_id, eventId]),
    completedKey: completedId && JSON.stringify([task.workspace_key, task.task_id, completedId]),
  };
}

interface StageModal {
  view: View;
  kind: StageKind;
  key: string;
  celebrate: boolean;
}

/** 只在同一任务连续可见期间自动打开。切页或切工作区后，首个快照只建立基线。 */
export function useStageModals(view: View, displayed?: TaskRecord | null) {
  const [modal, setModal] = useState<StageModal>();
  const seen = useRef(new Set<string>());
  const previous = useRef<{ taskKey: string; completionArmed: boolean }>();
  const live = view === "live" && displayed ? stageIdentity(displayed) : undefined;
  const { taskKey, kind, eventId, key, completedKey } = live ?? {};
  const close = useCallback(() => setModal(undefined), []);

  useEffect(() => {
    const prior = previous.current;
    if (!taskKey || !key) {
      previous.current = undefined;
      close();
      return;
    }
    const continuous = prior?.taskKey === taskKey;
    const armed = continuous && (kind === "plan" || prior.completionArmed);
    const fresh = !!eventId && !seen.current.has(key);
    // 首次看到的旧交付也须去重，重开任务时它可能仍在事件窗口里。
    if (!continuous && completedKey) seen.current.add(completedKey);
    if (eventId && kind) seen.current.add(key);
    const shouldOpen = !!kind && armed && fresh;
    previous.current = {
      taskKey,
      completionArmed: kind !== "completed" || (armed && !shouldOpen),
    };
    if (shouldOpen) setModal({ view, kind, key, celebrate: kind === "completed" });
    else setModal(current => current?.view === view && current.key === key && current.kind === kind ? current : undefined);
  }, [view, taskKey, kind, eventId, key, completedKey, close]);

  function open(task: TaskRecord): void {
    const { kind, key } = stageIdentity(task);
    if (kind) setModal({ view, kind, key, celebrate: false });
  }

  function forTask(task: TaskRecord | null): StageModal | undefined {
    if (!modal || modal.view !== view || !task) return undefined;
    const current = stageIdentity(task);
    return current.kind === modal.kind && current.key === modal.key ? modal : undefined;
  }

  return { open, close, forTask };
}

export type StageModals = ReturnType<typeof useStageModals>;

export function isClipped(event: TimelineEvent): boolean {
  return event.detail.endsWith("\n... (点击查看完整内容)");
}

/** 时间轴和阶段弹窗共用一次归档读取，轮询相同事件窗口不重复请求。 */
export function useTaskArchive(task: TaskRecord | null, requestKey?: string) {
  const workspace_key = task?.workspace_key;
  const task_id = task?.task_id;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; full?: TaskRecord; failed?: boolean }>();
  const key = requestKey && JSON.stringify([workspace_key, task_id, requestKey, attempt]);
  useEffect(() => {
    if (!key || !workspace_key || !task_id) {
      setResult(undefined);
      return;
    }
    let active = true;
    const fail = () => {
      if (active) setResult(previous => ({ key, failed: true, full: previous?.full }));
    };
    void getTask({ workspace_key, task_id }).then(full => {
      if (!active) return;
      if (full.workspace_key === workspace_key && full.task_id === task_id) setResult({ key, full });
      else fail();
    }).catch(fail);
    return () => { active = false; };
  }, [workspace_key, task_id, key]);
  const full = result?.full;
  return key ? {
    full: full && full.workspace_key === workspace_key && full.task_id === task_id ? full : undefined,
    loading: result?.key !== key, failed: result?.key === key && !!result.failed,
    retry: () => setAttempt(value => value + 1),
  } : undefined;
}

export type TaskArchive = ReturnType<typeof useTaskArchive>;

export function useStageDocument(task: TaskRecord, kind: StageKind, archive?: TaskArchive) {
  const event = latestEvent(task, kind);
  const needsArchive = !event || isClipped(event);
  const own = useTaskArchive(task, needsArchive && !archive ? JSON.stringify([kind, event?.event_id]) : undefined);
  const source = archive ?? own;
  const archived = source && !source.loading && !source.failed ? source.full : undefined;
  const full = archived && latestEvent(archived, kind);
  const loading = needsArchive && !!source?.loading;
  const failed = needsArchive && !loading && (source?.failed || (full && isClipped(full))
    || (event && (event.event_id !== full?.event_id || !full.detail.trim())));
  const detail = (needsArchive ? full?.detail : event.detail) ?? "";
  const fallback = !!failed || !detail.trim();
  return {
    loading, retry: failed ? source?.retry : undefined, fallback,
    archived: failed ? undefined : archived,
    text: loading ? "" : fallback ? task.summary : detail,
  };
}
