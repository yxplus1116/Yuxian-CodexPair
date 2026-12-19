import { memo, useMemo, useRef } from "react";
import { AlertCircle, Binary } from "lucide-react";
import type { DiffLine, FileDiff } from "../types";

/** 双栏中一行占用相同高度，缺少对应行时用空格位对齐 */
interface Pair {
  before?: DiffLine;
  after?: DiffLine;
}

/** 只在同一变更块内对齐增删，遇到上下文或新一批删除时结束当前块 */
export function alignChanges(lines: DiffLine[]): Pair[] {
  const rows: Pair[] = [];
  let deleted: DiffLine[] = [];
  let added: DiffLine[] = [];
  let notes: Pair = {};
  function flush(): void {
    for (let i = 0; i < Math.max(deleted.length, added.length); i++) {
      rows.push({ before: deleted[i], after: added[i] });
    }
    if (notes.before || notes.after) rows.push(notes);
    notes = {};
    deleted = [];
    added = [];
  }
  for (const line of lines) {
    // Git 在缺少末尾换行的那一侧插入标记，保留标记但不中断相邻增删行的配对
    if (line.type === "meta" && line.text.startsWith("\\ ") && (added.length || deleted.length)) {
      notes[added.length ? "after" : "before"] = line;
    } else if (line.type === "context" || line.type === "meta") {
      flush();
      rows.push({ before: line, after: line });
    } else if (line.type === "del") {
      if (added.length) flush();
      deleted.push(line);
    } else {
      added.push(line);
    }
  }
  flush();
  return rows;
}

/** 行号和符号不进入复制选区，源代码作为纯文本渲染 */
function Line({ line, side }: { line?: DiffLine; side?: keyof Pair }): JSX.Element {
  if (!line) return <div className="code-row gap-row" aria-hidden="true" />;
  return <div className="code-row" data-kind={line.type}>
    <span className="gutter" aria-hidden="true">
      {side !== "after" && <span>{line.old_line}</span>}
      {side !== "before" && <span>{line.new_line}</span>}
      <i>{line.type === "add" ? "+" : line.type === "del" ? "-" : ""}</i>
    </span>
    <code>{line.text}</code>
  </div>;
}

/** 两栏分别横向滚动，垂直滚动始终定位到同一个变更块 */
function Split({ diff }: { diff: FileDiff }): JSX.Element {
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const hunks = useMemo(() => diff.hunks.map(hunk => ({
    header: hunk.header, rows: alignChanges(hunk.lines),
  })), [diff]);
  return <div className="split-view">
    {(["before", "after"] as const).map(side => {
      const before = side === "before";
      const label = before ? "修改前" : "修改后";
      return <div className="diff-side" key={side}>
        <div className="side-title">{label}</div>
        <div className="code-scroll" tabIndex={0} ref={before ? left : right} aria-label={label}
          onScroll={event => {
            const other = (before ? right : left).current;
            if (other && other.scrollTop !== event.currentTarget.scrollTop) other.scrollTop = event.currentTarget.scrollTop;
          }}>
          <div className="code-sheet">
            {hunks.map((hunk, i) => <div key={i}>
              <div className="hunk">{hunk.header}</div>
              {hunk.rows.map((row, n) => <Line key={n} line={row[side]} side={side} />)}
            </div>)}
          </div>
        </div>
      </div>;
    })}
  </div>;
}

/** 元数据变更可能只有文件头，空文件、重命名和裁剪也保留可读信息 */
export const DiffView = memo(function DiffView({ diff, split }: { diff: FileDiff; split: boolean }): JSX.Element {
  if (diff.is_binary) return <div className="empty"><Binary strokeWidth={1.75} />二进制文件，不展示文本对比</div>;
  return <>
    {diff.truncated && <p className="diff-warning row"><AlertCircle strokeWidth={1.75} />差异过大，仅显示可用片段，复制内容也会受限</p>}
    {!diff.hunks.length ? <pre className="code-scroll patch-only">{diff.raw_diff || "没有文本改动"}</pre>
      : split ? <Split diff={diff} /> : <div className="code-scroll" tabIndex={0} aria-label="单栏代码差异">
        <div className="code-sheet">
          {diff.hunks.map((hunk, i) => <div key={i}>
            <div className="hunk">{hunk.header}</div>
            {hunk.lines.map((line, n) => <Line line={line} key={n} />)}
          </div>)}
        </div>
      </div>}
  </>;
});
