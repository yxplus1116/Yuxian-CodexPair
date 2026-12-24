import { FileCode2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { ChangedFile } from "@/domain/files/changes";
import { fileKind } from "@/domain/files/gitStatus";
import type { Tone } from "@/utils/format";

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
    <span className="delta-counts">
      <span className="insertions">+{added}</span>
      <span className="deletions">-{deleted}</span>
    </span>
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
