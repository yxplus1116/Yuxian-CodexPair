import { eventFiles, fileTotals, taskFiles, type ChangedFile } from "@/domain/files/changes";
import type { LiveRun, LiveStatus, TaskRecord, TimelineEvent, TokenUsage, Worker } from "@/schemas/dashboard";
import { consumedTokens } from "../utils/format";
import {
  buildDispatchKindMap, deriveBatchTitle, deriveEventTitle, deriveLiveRunTitle, resolveRoundNum,
} from "./timelineTitles";

export interface WorkerTurn {
  runId: string;
  roundNum?: number;
  dispatch?: TimelineEvent;
  done?: TimelineEvent;
  liveRun?: LiveRun;
  isRunning: boolean;
  artifactEvent?: TimelineEvent;
}

export interface WorkerRowData {
  key: string;
  workerId: string;
  workerLabel?: string;
  worker: Worker;
  rounds: number[];
  turns: WorkerTurn[];
  latestTurn?: WorkerTurn;
  latestDone?: TimelineEvent;
  liveRun?: LiveRun;
  isRunning: boolean;
  durationSec?: number;
  tokens?: number;
  tokenUsage?: TokenUsage;
  files: ChangedFile[];
  fileCount: number;
  added?: number;
  deleted?: number;
  inspectRunId?: string;
}

interface EntryBase {
  id: string;
  timestamp: string;
  title: string;
  eventIds: string[];
}

export interface SingleEventEntry extends EntryBase {
  kind: "event";
  event: TimelineEvent;
}

export interface LiveRunEntry extends EntryBase {
  kind: "live_run";
  run: LiveRun;
}

export interface WorkerBatchEntry extends EntryBase {
  kind: "worker_batch";
  batchKey: string;
  baseCommit?: string;
  rounds: number[];
  workers: WorkerRowData[];
  isRunning: boolean;
  runningCount: number;
  completedCount: number;
  mergedCount: number;
  blockedCount: number;
  totalDurationSec?: number;
  maxWorkerDurationSec?: number;
  totalTokens?: number;
  totalFileCount: number;
  totalAdded?: number;
  totalDeleted?: number;
  earliestRunningEpoch?: number;
}

export type TimelineEntry = SingleEventEntry | LiveRunEntry | WorkerBatchEntry;
export type TimelineSource = Pick<TaskRecord, "events"> &
  Partial<Pick<TaskRecord, "workspace_key" | "task_id" | "workers" | "updated_at">>;

export function collectActiveRuns(
  live?: LiveStatus,
  task?: Pick<TaskRecord, "workspace_key" | "task_id"> | null,
  completedRunIds?: ReadonlySet<string>,
): LiveRun[] {
  if (!live) return [];
  const merged = new Map<string, LiveRun>();
  for (const run of [...(live.active_runs ?? []), live]) {
    if (!run.running || (run.run_id && completedRunIds?.has(run.run_id))) continue;
    if (task?.workspace_key && run.workspace_key && task.workspace_key !== run.workspace_key) continue;
    if (task?.task_id && run.task_id && task.task_id !== run.task_id) continue;
    const key = run.run_id || run.worker_id || "__primary__";
    const prev = merged.get(key);
    merged.set(key, !prev ? run : {
      ...prev, ...run,
      worker_label: run.worker_label?.trim() ? run.worker_label : prev.worker_label,
      base_commit: run.base_commit?.trim() || prev.base_commit,
      base_ref: run.base_ref?.trim() || prev.base_ref,
      worker_id: run.worker_id || prev.worker_id,
      worktree_branch: run.worktree_branch || prev.worktree_branch,
      worktree_path: run.worktree_path || prev.worktree_path,
      last_action: run.last_action?.trim() ? run.last_action : prev.last_action,
      started_epoch: run.started_epoch ?? prev.started_epoch,
      elapsed_sec: run.elapsed_sec ?? prev.elapsed_sec,
      model: run.model || prev.model,
      effort: run.effort || prev.effort,
      mode: run.mode || prev.mode,
      commits_ahead: run.commits_ahead ?? prev.commits_ahead,
      dirty: run.dirty ?? prev.dirty,
    });
  }
  if (merged.size > 1) merged.delete("__primary__");
  return [...merged.values()];
}

export function isWorkerLaneRun(run: LiveRun, workers?: readonly Worker[]): boolean {
  return Boolean(run.worker_id || run.worktree_branch || workers?.some(worker =>
    (worker.worker_id && worker.worker_id === run.worker_id) || (worker.run_id && worker.run_id === run.run_id),
  ));
}

interface WorkerSource {
  workerId: string;
  record?: Worker;
  events: TimelineEvent[];
  runs: LiveRun[];
}

function turnArtifacts({ dispatch, done, isRunning }: WorkerTurn, record?: Worker): TimelineEvent | undefined {
  if (!dispatch) return done;
  if (done) return {
    ...done,
    prompt_file: dispatch.prompt_file ?? done.prompt_file,
    prompt_preview: dispatch.prompt_preview ?? done.prompt_preview,
    prompt_truncated: dispatch.prompt_truncated ?? done.prompt_truncated,
    log_file: dispatch.log_file ?? done.log_file,
  };
  if (isRunning && record?.run_id && record.run_id === dispatch.run_id) {
    return { ...dispatch, file_changes: record.file_changes, diff_stat: record.diff_stat };
  }
  return dispatch;
}

/** 旧归档没有编号时只配对本工人最近一条无编号派发，空编号不参与归档查询。 */
function buildTurns({ events, runs, record }: WorkerSource): WorkerTurn[] {
  const turns: WorkerTurn[] = [];
  const byId = new Map<string, WorkerTurn>();
  let pending: WorkerTurn | undefined;
  function turnFor(runId: string, dispatch = false): WorkerTurn {
    const existing = runId ? byId.get(runId) : !dispatch ? pending : undefined;
    if (existing) return existing;
    const turn: WorkerTurn = { runId, isRunning: false };
    turns.push(turn);
    if (runId) byId.set(runId, turn);
    else pending = turn;
    return turn;
  }

  for (const event of events) {
    const done = event.kind === "codex_done";
    const turn = turnFor(event.run_id || "", !done);
    turn.roundNum = resolveRoundNum(event) ?? turn.roundNum;
    if (done) {
      turn.done = event;
      if (turn === pending) pending = undefined;
    } else turn.dispatch = event;
  }
  for (const run of runs) {
    const turn = turnFor(run.run_id || "");
    turn.liveRun = run;
    if (run.round_num && run.round_num > 0) turn.roundNum = run.round_num;
    turn.isRunning = true;
  }
  // 派发已入档但首个实时心跳可能尚未到达。
  if (!runs.length && record?.status === "running") {
    const turn = record.run_id ? turnFor(record.run_id) : turns[turns.length - 1];
    if (turn && !turn.done) turn.isRunning = true;
  }
  for (const turn of turns) turn.artifactEvent = turnArtifacts(turn, record);
  return turns.sort((a, b) => Number(a.isRunning) - Number(b.isRunning));
}

function sum(values: (number | undefined)[]): number | undefined {
  return values.reduce<number | undefined>((total, n) => n == null ? total : (total ?? 0) + n, undefined);
}

function aggregateUsage(usages: TokenUsage[]): TokenUsage | undefined {
  if (usages.length <= 1) return usages[0];
  const result: TokenUsage = {};
  for (const key of [
    "total_tokens", "input_tokens", "cached_input_tokens", "uncached_input_tokens",
    "output_tokens", "reasoning_output_tokens", "billable_tokens",
  ] as const) {
    const value = sum(usages.map(usage => usage[key]));
    if (value != null) result[key] = value;
  }
  return result;
}

function uniqueRounds(rounds: number[]): number[] {
  return [...new Set(rounds)].sort((a, b) => a - b);
}

function buildWorkerRow(source: WorkerSource): WorkerRowData {
  const { workerId, events, record } = source;
  const turns = buildTurns(source);
  const latestTurn = turns[turns.length - 1];
  const latestEvent = events[events.length - 1];
  const liveRun = latestTurn?.liveRun;
  const isRunning = latestTurn?.isRunning ?? record?.status === "running";
  const completed = turns.flatMap(turn => turn.done ? [turn.done] : []);
  const latestDone = events.reduce<TimelineEvent | undefined>(
    (last, event) => event.kind === "codex_done" ? event : last, undefined,
  );
  const usages = completed.flatMap(event => event.token_usage ? [event.token_usage] : []);
  let workerLabel = liveRun?.worker_label?.trim() || record?.worker_label?.trim() || undefined;
  for (let i = events.length - 1; !workerLabel && i >= 0; i--) {
    workerLabel = events[i].worker_label?.trim() || undefined;
  }
  // 工作区差异相对基线累计，必须在覆盖运行编号前用原始快照校验归属。
  const sameRun = record?.run_id && record.run_id === latestTurn?.runId;
  const current = !isRunning || sameRun ? record : undefined;
  const snapshot = current && (current.file_changes.length || current.changed_files.length || current.diff_stat.trim())
    ? current : undefined;
  const doneStatus = latestDone?.interrupted ? "interrupted" : latestDone?.exit_code ? "failed"
    : latestDone?.structured_status || (latestDone ? "completed" : "");
  const status = record?.status && record.status !== "running" ? record.status : doneStatus;
  const worker: Worker = {
    ...record,
    changed_files: current?.changed_files ?? [],
    file_changes: current?.file_changes ?? [],
    diff_stat: current?.diff_stat ?? "",
    diff_file: current?.diff_file,
    structured_status: current?.structured_status,
    worker_id: workerId,
    worker_label: workerLabel,
    status: isRunning ? "running" : status,
    run_id: liveRun?.run_id || record?.run_id || latestEvent?.run_id,
    phase: liveRun?.phase ?? record?.phase ?? latestEvent?.phase,
    base_commit: liveRun?.base_commit || record?.base_commit || latestEvent?.base_commit,
    base_ref: liveRun?.base_ref || record?.base_ref || latestEvent?.base_ref,
    worktree_branch: liveRun?.worktree_branch || record?.worktree_branch || latestEvent?.worktree_branch,
    worktree_path: liveRun?.worktree_path || record?.worktree_path || latestEvent?.worktree_path,
    commits_ahead: liveRun?.commits_ahead ?? record?.commits_ahead ?? latestEvent?.commits_ahead,
    dirty: liveRun?.dirty ?? record?.dirty ?? latestEvent?.dirty,
  };

  const files = snapshot ? taskFiles(snapshot) : latestDone ? eventFiles(latestDone) : [];
  const totals = fileTotals(files, (snapshot ?? latestDone)?.diff_stat);
  const inspectRunId = (snapshot ?? latestDone)?.run_id;
  return {
    key: workerId, workerId, workerLabel, worker, turns, latestTurn, latestDone, liveRun, isRunning,
    rounds: uniqueRounds(turns.flatMap(turn => turn.roundNum ? [turn.roundNum] : [])),
    durationSec: sum(completed.map(event => event.duration_sec)),
    tokens: sum(usages.map(consumedTokens)),
    tokenUsage: aggregateUsage(usages),
    files, fileCount: totals.count ?? files.length, added: totals.added, deleted: totals.deleted,
    inspectRunId: inspectRunId?.trim() ? inspectRunId : undefined,
  };
}

interface Cohort {
  batchKey: string;
  baseCommit?: string;
  workers: Map<string, WorkerSource>;
  eventIndexes: number[];
}

type Base = Pick<Worker, "base_commit" | "base_ref">;

function baseKey(source: Base): string | undefined {
  return source.base_commit?.trim() || source.base_ref?.trim() || undefined;
}

function groupWorkers(events: TimelineEvent[], workers: Worker[], runs: LiveRun[]): Cohort[] {
  const cohorts = new Map<string, Cohort>();
  const byWorker = new Map<string, string>();
  const byRun = new Map<string, string>();
  const workerByRun = new Map<string, string>();
  for (const item of [...workers, ...events, ...runs]) {
    if (!item.worker_id) continue;
    const key = baseKey(item);
    if (key && !byWorker.has(item.worker_id)) byWorker.set(item.worker_id, key);
    if (item.run_id) {
      workerByRun.set(item.run_id, item.worker_id);
      if (key) byRun.set(item.run_id, key);
    }
  }

  function group(workerId: string, item: Base & { run_id?: string | null }, index?: number): WorkerSource {
    const batchKey = baseKey(item) || (item.run_id && byRun.get(item.run_id)) || byWorker.get(workerId) || "__legacy__";
    let cohort = cohorts.get(batchKey);
    if (!cohort) {
      cohort = { batchKey, workers: new Map(), eventIndexes: [] };
      cohorts.set(batchKey, cohort);
    }
    cohort.baseCommit ||= item.base_commit?.trim() || undefined;
    if (index != null) cohort.eventIndexes.push(index);
    byWorker.set(workerId, batchKey);
    let source = cohort.workers.get(workerId);
    if (!source) {
      source = { workerId, events: [], runs: [] };
      cohort.workers.set(workerId, source);
    }
    return source;
  }

  events.forEach((event, index) => {
    if (event.worker_id) group(event.worker_id, event, index).events.push(event);
  });
  for (const worker of workers) {
    group(worker.worker_id, worker).record = worker;
  }
  for (const run of runs) {
    if (!isWorkerLaneRun(run, workers)) continue;
    const workerId = run.worker_id || (run.run_id && workerByRun.get(run.run_id));
    if (workerId) group(workerId, run).runs.push(run);
  }
  return [...cohorts.values()].filter(cohort => cohort.workers.size >= 2);
}

function buildBatch(cohort: Cohort, events: TimelineEvent[]): WorkerBatchEntry {
  const { batchKey, baseCommit, eventIndexes } = cohort;
  const workers = [...cohort.workers.values()].map(buildWorkerRow);
  const rounds = uniqueRounds(workers.flatMap(row => row.rounds));
  const runningCount = workers.filter(row => row.isRunning).length;
  const durations = workers.flatMap(row => row.durationSec != null ? [row.durationSec] : []);
  const starts = workers.flatMap(row => row.liveRun?.started_epoch != null ? [row.liveRun.started_epoch] : []);
  const lastEvent = events[eventIndexes[eventIndexes.length - 1]];
  const timestamp = lastEvent?.timestamp || workers.map(({ worker }) => worker.updated_at || worker.created_at || "").sort().pop();
  return {
    kind: "worker_batch", id: `batch-${batchKey}`, batchKey, baseCommit,
    timestamp: timestamp || "",
    title: deriveBatchTitle(rounds, workers.length), rounds, workers,
    isRunning: runningCount > 0, runningCount, completedCount: workers.length - runningCount,
    mergedCount: workers.filter(row => row.worker.status === "merged").length,
    blockedCount: workers.filter(({ isRunning, worker, latestDone }) => {
      if (isRunning || worker.status === "merged" || worker.status === "removed") return false;
      return worker.status === "blocked" || worker.status === "failed" || worker.status === "interrupted"
        || worker.structured_status === "blocked" || latestDone?.structured_status === "blocked"
        || latestDone?.interrupted === true || (latestDone?.exit_code != null && latestDone.exit_code !== 0);
    }).length,
    totalDurationSec: sum(durations),
    maxWorkerDurationSec: durations.length ? Math.max(...durations) : undefined,
    totalTokens: sum(workers.map(row => row.tokens)),
    totalFileCount: workers.reduce((count, row) => count + row.fileCount, 0),
    totalAdded: sum(workers.map(row => row.added)),
    totalDeleted: sum(workers.map(row => row.deleted)),
    earliestRunningEpoch: starts.length ? Math.min(...starts) : undefined,
    eventIds: eventIndexes.map(index => events[index].event_id),
  };
}

/** 以归档位置为锚，避免同秒事件被时间排序打乱。运行中的批次固定在末尾。 */
export function buildTimelineEntries(task?: TimelineSource | null, live?: LiveStatus): TimelineEntry[] {
  const events = task?.events ?? [];
  const kinds = buildDispatchKindMap(events);
  const completed = new Set(events.flatMap(e => e.kind === "codex_done" && e.run_id ? [e.run_id] : []));
  const runs = collectActiveRuns(live, task && {
    workspace_key: task.workspace_key ?? "", task_id: task.task_id ?? "",
  }, completed);
  const fallbackTime = task?.updated_at || events[events.length - 1]?.timestamp || "";
  const groupedEvents = new Set<number>();
  const groupedRuns = new Set<LiveRun>();
  const anchors = new Map<number, WorkerBatchEntry | LiveRunEntry>();
  const unanchored: WorkerBatchEntry[] = [];
  const running: WorkerBatchEntry[] = [];
  for (const cohort of groupWorkers(events, task?.workers ?? [], runs)) {
    const batch = buildBatch(cohort, events);
    const last = cohort.eventIndexes[cohort.eventIndexes.length - 1];
    // 仅用工人自身的时间判断是否已滚出实时快照，任务时间只用于展示。
    if (!batch.isRunning && last == null && events.length >= 30
      && batch.timestamp && batch.timestamp < events[0].timestamp) continue;
    batch.timestamp ||= fallbackTime;
    for (const index of cohort.eventIndexes) groupedEvents.add(index);
    for (const source of cohort.workers.values()) {
      for (const run of source.runs) groupedRuns.add(run);
    }
    if (batch.isRunning) running.push(batch);
    else if (last != null) anchors.set(last, batch);
    else unanchored.push(batch);
  }

  const dispatchIndexes = new Map<string, number>();
  events.forEach((event, index) => {
    if (event.run_id && !groupedEvents.has(index) && event.kind !== "codex_done") {
      dispatchIndexes.set(event.run_id, index);
    }
  });
  const trailing: LiveRunEntry[] = [];
  runs.forEach((run, index) => {
    if (groupedRuns.has(run)) return;
    const entry: LiveRunEntry = {
      kind: "live_run", id: `live-${run.run_id || run.round_num || index}`,
      timestamp: run.updated_at || fallbackTime, title: deriveLiveRunTitle(run), run, eventIds: [],
    };
    const dispatch = run.run_id ? dispatchIndexes.get(run.run_id) : undefined;
    if (dispatch != null) anchors.set(dispatch, entry);
    else trailing.push(entry);
  });

  const entries: TimelineEntry[] = [];
  unanchored.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  let next = 0;
  for (const [index, event] of events.entries()) {
    while (next < unanchored.length && unanchored[next].timestamp < event.timestamp) entries.push(unanchored[next++]);
    if (!groupedEvents.has(index)) entries.push({
      kind: "event", id: event.event_id, timestamp: event.timestamp,
      title: deriveEventTitle(event, kinds), event, eventIds: [event.event_id],
    });
    const anchored = anchors.get(index);
    if (anchored) entries.push(anchored);
  }
  return [...entries, ...unanchored.slice(next), ...trailing, ...running];
}
