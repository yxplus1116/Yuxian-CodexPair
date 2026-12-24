import type { DiffLine } from "@/schemas/dashboard";

/** 双栏中一行占用相同高度，缺少对应行时用空格位对齐 */
export interface Pair {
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
