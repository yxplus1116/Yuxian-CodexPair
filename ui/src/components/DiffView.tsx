import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { AlertCircle, Binary, Plus } from "lucide-react";
import type { DiffLine, FileDiff } from "@/schemas/dashboard";
import { useReview } from "@/contexts/ReviewDraftsContext";
import { checkDrafts, lineKey, patchAnchors, sameFile, type ReviewDraft, type ReviewFile } from "../utils/review";
import { ReviewNote } from "./ReviewNotes";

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

/** 索引只包含本文件通过签名核验的批注，避免逐行扫描全部草稿 */
interface LineReview {
  notes: Map<string, ReviewDraft[]>;
  add: (key: string) => void;
  busy: boolean;
}

/** 单栏的两侧行号可分别批注；缺失行号、元信息和占位行不可操作 */
function Line({ row, side, review }: { row: Pair; side?: keyof Pair; review: LineReview }): JSX.Element {
  const line = side ? row[side] : row.before;
  const before = row.before?.old_line;
  const after = row.after?.new_line;
  const left = before != null ? review.notes.get(lineKey("before", before)) : undefined;
  const right = after != null ? review.notes.get(lineKey("after", after)) : undefined;

  /** 将加号限制在对应行号的命中范围内，保留键盘焦点和完整可访问名称 */
  function gutter(position: keyof Pair, number: number | null | undefined): JSX.Element {
    const label = `在修改${position === "before" ? "前" : "后"}第 ${number} 行添加批注`;
    return <span><b aria-hidden="true">{number}</b>
      {number != null && <button className="add-note" aria-label={label} title={label} disabled={review.busy}
        onClick={() => review.add(lineKey(position, number))}><Plus /></button>}
    </span>;
  }

  return <>
    {!line ? <div className="code-row gap-row" aria-hidden="true" /> : <div className="code-row" data-kind={line.type}>
      <span className="gutter">
        {side !== "after" && gutter("before", before)}
        {side !== "before" && gutter("after", after)}
        <i aria-hidden="true">{line.type === "add" ? "+" : line.type === "del" ? "-" : ""}</i>
      </span>
      <code>{line.text}</code>
    </div>}
    {(left || right) && <div className="note-space"><div className="note-stack">
      {side !== "after" && left?.map(draft => <ReviewNote key={draft.id} draft={draft} />)}
      {side !== "before" && right?.map(draft => <ReviewNote key={draft.id} draft={draft} />)}
    </div></div>}
  </>;
}

/** 两栏分别横向滚动，垂直滚动始终定位到同一个变更块 */
function Split({ diff, review }: { diff: FileDiff; review: LineReview }): JSX.Element {
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const hunks = useMemo(() => diff.hunks.map(hunk => ({
    header: hunk.header, rows: alignChanges(hunk.lines),
  })), [diff]);
  // 只测量有批注的行，文本换行或拖动输入框后另一栏仍对齐
  useLayoutEffect(() => {
    if (!review.notes.size || !left.current || !right.current) return;
    const before = left.current.querySelectorAll<HTMLElement>(".note-stack");
    const after = right.current.querySelectorAll<HTMLElement>(".note-stack");
    function alignNotes(): void {
      before.forEach((a, index) => {
        const b = after[index];
        const height = Math.max(a.offsetHeight, b.offsetHeight) + "px";
        for (const stack of [a, b]) stack.parentElement?.style.setProperty("min-height", height);
      });
    }
    const observer = new ResizeObserver(alignNotes);
    for (const stack of [...before, ...after]) observer.observe(stack);
    alignNotes();
    return () => observer.disconnect();
  }, [hunks, review.notes]);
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
              {hunk.rows.map((row, n) => <Line key={n} row={row} side={side} review={review} />)}
            </div>)}
          </div>
        </div>
      </div>;
    })}
  </div>;
}

/** 元数据变更可能只有文件头，空文件、重命名和裁剪也保留可读信息 */
export const DiffView = memo(function DiffView({ diff, split, file }: {
  diff: FileDiff; split: boolean; file: ReviewFile;
}): JSX.Element {
  const { drafts, setDrafts, add, busy } = useReview();
  const anchors = useMemo(() => patchAnchors(diff), [diff]);
  useLayoutEffect(() => {
    setDrafts(rows => checkDrafts(rows, file, anchors));
  }, [anchors, file, setDrafts]);
  const notes = useMemo(() => {
    const index = new Map<string, ReviewDraft[]>();
    for (const draft of drafts) {
      if (!sameFile(draft, file)) continue;
      const key = lineKey(draft.side, draft.line_number);
      if (anchors.get(key)?.patch_fingerprint !== draft.patch_fingerprint) continue;
      index.set(key, [...(index.get(key) ?? []), draft]);
    }
    return index;
  }, [drafts, file, anchors]);
  const review: LineReview = {
    notes, busy: !!busy,
    add(key): void {
      const anchor = anchors.get(key);
      if (anchor) add(file, anchor);
    },
  };
  if (diff.is_binary) return <div className="empty"><Binary strokeWidth={1.75} />二进制文件，不展示文本对比</div>;
  return <>
    {diff.truncated && <p className="diff-warning row"><AlertCircle strokeWidth={1.75} />差异过大，仅显示可用片段，复制内容也会受限</p>}
    {!diff.hunks.length ? <pre className="code-scroll patch-only">{diff.raw_diff || "没有文本改动"}</pre>
      : split ? <Split diff={diff} review={review} /> : <div className="code-scroll" tabIndex={0} aria-label="单栏代码差异">
        <div className="code-sheet">
          {diff.hunks.map((hunk, i) => <div key={i}>
            <div className="hunk">{hunk.header}</div>
            {hunk.lines.map((line, n) => <Line row={{ before: line, after: line }} review={review} key={n} />)}
          </div>)}
        </div>
      </div>}
  </>;
});
