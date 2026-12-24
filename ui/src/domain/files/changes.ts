import type { FileStat, TaskRecord, TimelineEvent, Worker } from "@/schemas/dashboard";
import { parseGitLine, type FileChange } from "./gitStatus";

export interface FileSource extends Partial<Pick<FileStat, "added" | "deleted" | "is_binary">> {
  key: string;
  label: string;
  workerId?: string;
  runId?: string;
  openBasePath?: string;
  status: string;
  hasParentDiff?: boolean;
  runOrder?: number;
}

/** 旧归档未计数的文件保留未知状态 */
export type ChangedFile = FileChange & Partial<Pick<FileStat, "added" | "deleted" | "is_binary">> & { sources?: FileSource[] };

/** 结构化路径是字面量，不能再次解码其中的引号、反斜线或重命名标记 */
function fileFromStat(stat: FileStat): ChangedFile {
  const split = stat.path.lastIndexOf("/") + 1;
  return { ...stat, directory: stat.path.slice(0, split), basename: stat.path.slice(split) };
}

/** 旧版只有 git_status，目录摘要不作为文件发送到单文件接口 */
export function eventFiles(event: TimelineEvent): ChangedFile[] {
  const rows = event.file_changes.length ? event.file_changes.map(fileFromStat)
    : (event.git_status ?? []).map(line => parseGitLine(line));
  return rows.filter(row => row.path && !row.path.endsWith("/"));
}

/** 优先使用包含未跟踪文件的结构化统计，旧轮次只从 Git 最后一行读取总数 */
export function fileTotals(files: Pick<ChangedFile, "added" | "deleted">[], stat = ""): {
  count?: number; added?: number; deleted?: number;
} {
  if (files.length && files.every(file => file.added != null && file.deleted != null)) {
    return {
      count: files.length,
      added: files.reduce((sum, file) => sum + (file.added ?? 0), 0),
      deleted: files.reduce((sum, file) => sum + (file.deleted ?? 0), 0),
    };
  }
  const summary = stat.trim().split("\n").pop() ?? "";
  const changed = /^(\d+) files? changed\b/.exec(summary.trimStart());
  if (!changed) return { count: files.length || undefined };
  return {
    count: Math.max(files.length, Number(changed[1])),
    added: Number(/(\d+) insertions?\(\+\)/.exec(summary)?.[1] ?? 0),
    deleted: Number(/(\d+) deletions?\(-\)/.exec(summary)?.[1] ?? 0),
  };
}

function snapshotFiles(task: TaskRecord | Worker, events = new Map<string, ChangedFile>()) {
  const files = new Map<string, ChangedFile>();
  const stats = new Map(task.file_changes.filter(stat => stat.path && !stat.path.endsWith("/"))
    .map(stat => [stat.path, fileFromStat(stat)]));
  for (const path of task.changed_files) {
    const row = stats.get(path) ?? parseGitLine(path, false);
    if (row.path && !row.path.endsWith("/")) files.set(row.path, events.get(row.path) ?? row);
  }
  for (const [path, stat] of stats) files.set(path, stat);
  for (const [path, file] of events) if (!files.has(path)) files.set(path, file);
  return files;
}

/** 交付只计父任务的采纳清单，不把各路候选补丁或缺失的行数计入总量。 */
export function acceptedFileTotals(task: TaskRecord) {
  const files = [...snapshotFiles(task).values()];
  const totals = files.some(file => file.is_binary) ? {} : fileTotals(files);
  return { ...totals, count: files.length };
}

export function workerOpenBasePath(
  worker?: Pick<Worker, "status" | "worktree_path" | "worktree_removed">, fallbackPath?: string,
): string | undefined {
  if (worker?.status === "removed" || worker?.worktree_removed === true) return undefined;
  return worker?.worktree_path || fallbackPath || undefined;
}

/** 列表顺序保持稳定，默认补丁优先真实父任务改动，其次按事件顺序选择候选。 */
export function primarySource(sources: FileSource[]): FileSource {
  let latest: FileSource | undefined;
  for (const source of sources) {
    if (source.hasParentDiff) return source;
    if (source.runId && (source.runOrder ?? -1) >= (latest?.runOrder ?? -1)) latest = source;
  }
  return latest ?? sources[0];
}

export function projectFile(file: ChangedFile, source: FileSource): ChangedFile {
  const { status, added, deleted, is_binary } = source;
  return { ...file, status, added, deleted, is_binary, sources: [source] };
}

export function taskFiles(task: TaskRecord | Worker): ChangedFile[] {
  if (!("events" in task)) return [...snapshotFiles(task).values()];

  const workers = new Map(task.workers?.map(worker => [worker.worker_id, worker]));
  const workerEvents = new Map<string, TimelineEvent[]>();
  for (const id of workers.keys()) workerEvents.set(id, []);
  const parentFiles = new Map<string, ChangedFile>();
  const parentDiffs = new Set(task.phase === "done" ? [] : task.file_changes.map(file => file.path));
  const runOrder = new Map<string, number>();
  task.events.forEach((event, index) => {
    if (event.worker_id) {
      const events = workerEvents.get(event.worker_id) ?? [];
      events.push(event);
      workerEvents.set(event.worker_id, events);
      if (event.run_id) runOrder.set(event.run_id, index);
    } else if (!event.worktree_path) {
      for (const file of eventFiles(event)) {
        parentFiles.set(file.path, file);
        if (event.kind === "codex_done") parentDiffs.add(file.path);
      }
    }
  });

  const files = snapshotFiles(task, parentFiles);
  const mainPaths = new Set(files.keys());
  const candidates = new Map<string, FileSource[]>();
  for (const [workerId, events] of workerEvents) {
    const worker = workers.get(workerId);
    events.reverse();
    const done = events.find(event => event.kind === "codex_done");
    const latest = events.find(event => event.run_id?.trim());
    // 恢复运行时 changed_files 可能仍属上一轮，实时 file_changes 才能确认新快照。
    const resumed = worker?.status === "running" && worker.run_id !== done?.run_id && !worker.file_changes.length;
    const snapshot = worker && !resumed ? snapshotFiles(worker) : undefined;
    const workerFiles = snapshot?.size ? snapshot : new Map(done && eventFiles(done).map(file => [file.path, file]));
    const snapshotRun = snapshot?.size ? worker?.run_id?.trim() || latest?.run_id : done?.run_id;
    const runId = [snapshotRun, done?.run_id, latest?.run_id, worker?.run_id].find(id => id?.trim()) || undefined;
    const label = worker?.worker_label?.trim() || events.find(event => event.worker_label?.trim())?.worker_label?.trim() || workerId;
    const openBasePath = workerOpenBasePath(worker, latest?.worktree_path ?? undefined);
    for (const file of workerFiles.values()) {
      const { path, status, added, deleted, is_binary } = file;
      if (!files.has(path)) files.set(path, file);
      const sources = candidates.get(path) ?? [];
      sources.push({ key: `worker:${workerId}`, workerId, label, runId, openBasePath,
        runOrder: runId ? runOrder.get(runId) : undefined, status, added, deleted, is_binary });
      candidates.set(path, sources);
    }
  }

  return [...files.values()].map(file => {
    const { path } = file;
    const sources = candidates.get(path) ?? [];
    // 完成时 changed_files 可能只是合并清单，不代表主工作区另有补丁。
    if (!sources.length || parentFiles.has(path) || (task.phase !== "done" && mainPaths.has(path))) {
      const { status, added, deleted, is_binary } = file;
      sources.unshift({ key: "main", label: "主工作区", openBasePath: task.cwd,
        hasParentDiff: parentDiffs.has(path), status, added, deleted, is_binary });
    }
    const primary = primarySource(sources);
    const counted = (source: FileSource) => source.added != null && source.deleted != null;
    const representative = counted(primary) ? primary : sources.find(counted) ?? sources[0];
    return { ...projectFile(file, representative), sources };
  });
}
