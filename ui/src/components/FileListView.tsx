import { useContext, useState } from "react";
import { ExternalLink, FileCode2, FolderOpen } from "lucide-react";
import { openFile } from "../mcp";
import type { TaskRecord } from "../types";
import { parseGitLine, type FileChange, type Tone } from "../utils/format";
import { copyText, Feedback } from "./Feedback";

/** 以任务路径为准，按事件顺序补充每个文件最后记录的状态 */
export function taskFiles(task: TaskRecord): FileChange[] {
  const known = new Map<string, FileChange>();
  for (const event of task.events) {
    for (const line of event.git_status ?? []) {
      const file = parseGitLine(line);
      known.set(file.path, file);
    }
  }
  return task.changed_files.map(path => {
    const file = parseGitLine(path, false);
    return known.get(file.path) ?? file;
  });
}

/** 保留 Git 的双列冲突代码，颜色只作辅助 */
function statusTone(code: string): Tone {
  if (code.includes("D") || code.includes("U")) return "red";
  if (code === "??" || code.startsWith("A")) return "green";
  return code.startsWith("R") ? "blue" : "amber";
}

/** 路径仅相对于记录的工作区解析，不拼接到当前选中的其他项目 */
interface FileListProps {
  cwd: string;
  files: FileChange[];
}

/** 优先请宿主打开文件，失败时复制完整路径，剪贴板不可用时保留可选择的文本 */
export function FileListView({ cwd, files }: FileListProps): JSX.Element {
  const notify = useContext(Feedback);
  const [busy, setBusy] = useState<string>();

  async function reveal(path: string): Promise<void> {
    if (busy) return;
    const absolute = path.startsWith("/") ? path : cwd.replace(/\/+$/, "") + "/" + path;
    setBusy(path);
    try {
      await openFile(absolute);
    } catch {
      await copyText(absolute, "无法打开文件，已复制完整路径", notify);
    } finally {
      setBusy(undefined);
    }
  }

  if (!files.length) return <div className="empty"><FolderOpen strokeWidth={1.75} />当前任务暂无改动文件</div>;
  return <div className="files">
    {files.map(({ status, directory, basename, path }, index) => (
      <button className="file" key={path + index} title={path} disabled={busy === path}
        aria-label={`打开文件 ${path}`} onClick={() => void reveal(path)}>
        {status ? <span className="git mono" data-tone={statusTone(status)}>{status}</span> : <FileCode2 strokeWidth={1.75} />}
        <span className="file-name">
          <strong>{basename}</strong>
          {directory && <span className="muted mono">{directory}</span>}
        </span>
        <ExternalLink strokeWidth={1.75} />
      </button>
    ))}
  </div>;
}
