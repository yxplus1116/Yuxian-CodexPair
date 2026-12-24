import type { FileDiff, TaskKey, TaskRecord } from "@/schemas/dashboard";
import { taskReference } from "@/lib/format";

/** 任务视图没有轮次，空串与按轮次读取的快照严格隔离 */
export interface ReviewFile extends TaskKey {
  run_id: string;
  file_path: string;
}

/** 以原始补丁为锚点，不受单栏、双栏的显示顺序影响 */
export interface ReviewAnchor {
  side: "before" | "after";
  line_number: number;
  code_line: string;
  patch_fingerprint: string;
}

/** 已保存内容与编辑状态独立，取消编辑可恢复原批注 */
export interface ReviewDraft extends ReviewFile, ReviewAnchor {
  id: string;
  comment: string;
  created_at: string;
  editing: boolean;
  stale: boolean;
}

/** 跨文件汇总仍须同时匹配项目与任务编号 */
export function sameTask(a: TaskKey, b: TaskKey): boolean {
  return a.workspace_key === b.workspace_key && a.task_id === b.task_id;
}

/** 同一路径在历史轮次和实时工作区可对应不同版本 */
export function sameFile(a: ReviewFile, b: ReviewFile): boolean {
  return sameTask(a, b) && a.run_id === b.run_id && a.file_path === b.file_path;
}

/** 两侧行号可能重合，元信息和空白占位没有定位键 */
export function lineKey(side: ReviewAnchor["side"], line: number): string {
  return `${side}:${line}`;
}

/** 保留分块头、目标与相邻原文的精确签名，缩进变化也需要重新核对 */
export function patchAnchors(diff: FileDiff): Map<string, ReviewAnchor> {
  const anchors = new Map<string, ReviewAnchor>();
  for (const { header, lines } of diff.hunks) {
    lines.forEach((line, index) => {
      if (line.type === "meta") return;
      const patch_fingerprint = JSON.stringify([header, ...[lines[index - 1], line, lines[index + 1]]
        .map(item => item && [item.type, item.text])]);
      for (const side of ["before", "after"] as const) {
        const line_number = side === "before" ? line.old_line : line.new_line;
        if (line_number != null) anchors.set(lineKey(side, line_number), {
          side, line_number, code_line: line.text.trim(), patch_fingerprint,
        });
      }
    });
  }
  return anchors;
}

/** 只更新已读取文件的核对结果，切换文件后保留之前发现的失效批注 */
export function checkDrafts(drafts: ReviewDraft[], file: ReviewFile, anchors: Map<string, ReviewAnchor>): ReviewDraft[] {
  let changed = false;
  const updated = drafts.map(draft => {
    if (!sameFile(draft, file)) return draft;
    const stale = anchors.get(lineKey(draft.side, draft.line_number))?.patch_fingerprint !== draft.patch_fingerprint;
    if (draft.stale === stale) return draft;
    changed = true;
    return { ...draft, stale };
  });
  return changed ? updated : drafts;
}

/** 复制、附加和发送共用完整任务批注，旧位置明确要求先核对 */
export function formatDrafts(task: TaskRecord, drafts: ReviewDraft[]): string {
  const notes = drafts.filter(draft => sameTask(task, draft) && draft.comment);
  const events = task.events.slice().reverse();
  const latest = events.find(event => event.kind === "review" || event.kind === "codex_done") ?? events[0];
  const heading = `## Diff 审查批注 (${notes.length})\n${taskReference(task, latest?.event_id)}`;
  return [heading, ...notes.map((draft, i) => {
    const location = `${draft.file_path}:${draft.line_number}`;
    const side = draft.side === "before" ? "修改前" : "修改后";
    const run = draft.run_id ? ` · run_id=${draft.run_id}` : "";
    const warning = draft.stale ? " · 代码已变更，请先核对原位置" : "";
    return `### ${i + 1}. ${location}（${side}${run}${warning}）\n\n    ${draft.code_line || "（空行）"}\n\n${draft.comment}`;
  })].join("\n\n");
}
