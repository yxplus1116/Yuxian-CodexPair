import { FileCode2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { FileStat, TaskRecord, TimelineEvent, Worker } from "../types";
import { parseGitLine, type FileChange, type Tone } from "../utils/format";

/** 旧归档未计数的文件保留未知状态 */
export type ChangedFile = FileChange & Partial<Pick<FileStat, "added" | "deleted" | "is_binary">>;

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

/** 按各自归档合并路径和统计，候选与父任务不能互相借用同名文件的状态 */
export function taskFiles(task: TaskRecord | Worker): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  const stats = new Map(task.file_changes.filter(stat => stat.path && !stat.path.endsWith("/"))
    .map(stat => [stat.path, fileFromStat(stat)]));
  let legacy: Map<string, ChangedFile> | undefined;
  for (const path of task.changed_files) {
    const stat = stats.get(path);
    if (stat) {
      files.set(path, stat);
      continue;
    }
    const row = parseGitLine(path, false);
    if (!row.path || row.path.endsWith("/")) continue;
    const events = "events" in task ? task.events : [];
    legacy ??= new Map(events.filter(event => !event.worker_id && !event.worktree_path)
      .flatMap(eventFiles).map(file => [file.path, file]));
    files.set(row.path, legacy.get(row.path) ?? row);
  }
  for (const [path, stat] of stats) files.set(path, stat);
  return [...files.values()];
}

/** 归并筛选类型，重命名和冲突仍保留原始 Git 短状态 */
export function fileKind(status: string): "added" | "deleted" | "modified" {
  if (status.includes("D")) return "deleted";
  if (status === "??" || status.startsWith("A")) return "added";
  return "modified";
}

/** 列表和差异标题沿用同一个 Git 徽标 */
export function GitStatus({ status }: { status: string }): JSX.Element {
  const kind = fileKind(status);
  const tone: Tone = kind === "deleted" || status.includes("U") ? "red"
    : kind === "added" ? "green" : status.startsWith("R") ? "blue" : "amber";
  return status ? <Badge tone={tone} shape="chip"
    className="min-w-[22px] shrink-0 justify-center px-[3px] py-0 font-mono font-semibold leading-[18px]">
    {status}
  </Badge> : <FileCode2 strokeWidth={1.75} />;
}

/** 非零的增删均保留至少一格，纯二进制或空文件不绘制变动比例 */
export function Delta({ added, deleted, bar = false }: {
  added?: number; deleted?: number; bar?: boolean;
}): JSX.Element | null {
  if (added == null || deleted == null) return null;
  const total = added + deleted;
  const green = !deleted ? 5 : !added ? 0 : Math.max(1, Math.min(4, Math.round(5 * added / total)));
  return <span className="delta">
    <span className="insertions">+{added}</span><span className="deletions">-{deleted}</span>
    {bar && <span className="diff-bar" aria-hidden="true">
      {[0, 1, 2, 3, 4].map(n => <i key={n} data-part={!total ? "empty" : n < green ? "add" : "del"} />)}
    </span>}
  </span>;
}

/** 文件行只切换面板内对比对象，编辑器与复制操作由查看器提供 */
export function FileListView({ files, selected, onSelect }: {
  files: ChangedFile[]; selected?: string; onSelect: (path: string) => void;
}): JSX.Element {
  return <div className="files" role="group" aria-label="选择改动文件">
    {files.map(({ status, directory, basename, path, added, deleted, is_binary }) => (
      <button className="file" key={path} title={path} aria-pressed={path === selected}
        aria-label={`查看差异 ${path}`} onClick={() => onSelect(path)}>
        <GitStatus status={status} />
        <span className="file-name">
          <strong>{basename}</strong>
          {directory && <span className="muted mono">{directory}</span>}
        </span>
        {is_binary ? <span className="muted">二进制</span> : <Delta added={added} deleted={deleted} bar />}
      </button>
    ))}
  </div>;
}
