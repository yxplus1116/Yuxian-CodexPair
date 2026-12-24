import { useMemo, useRef, useState } from "react";
import type { Delivery, ReviewState } from "@/contexts/ReviewDraftsContext";
import type { HostCapabilities, TaskKey } from "@/schemas/dashboard";
import type { ReviewAnchor, ReviewDraft, ReviewFile } from "@/domain/review";

/** 输入缓冲跟随 App 生存，逐字输入不必重绘整份代码和时间轴 */
export function useReviewDrafts(capabilities: HostCapabilities): ReviewState {
  const [drafts, setDrafts] = useState<ReviewDraft[]>([]);
  const [busy, setBusy] = useState<Delivery>();
  const [attached, setAttached] = useState<TaskKey>();
  const inputs = useRef(new Map<string, string>());
  const sequence = useRef(0);

  return useMemo(() => ({
    capabilities, drafts, setDrafts, inputs: inputs.current, busy, setBusy, attached, setAttached,
    add(file: ReviewFile, anchor: ReviewAnchor): void {
      const draft = {
        ...file, ...anchor, id: `draft-${++sequence.current}`, created_at: new Date().toISOString(),
        comment: "", editing: true, stale: false,
      };
      setDrafts(previous => [...previous, draft]);
    },
    remove(rows: ReviewDraft[]): void {
      const selected = new Set(rows.map(row => row.id));
      for (const id of selected) inputs.current.delete(id);
      setDrafts(previous => previous.filter(row => !selected.has(row.id)));
    },
  }), [capabilities, drafts, busy, attached]);
}
