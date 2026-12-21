import { createContext, useContext, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { HostCapabilities, TaskKey } from "./types";
import type { ReviewAnchor, ReviewDraft, ReviewFile } from "./utils/review";

/** 发送状态随面板保留，切换工作台不能重复发起同一次请求 */
type Delivery = "send" | "attach" | "detach" | undefined;

/** 全部数据只驻留在当前 React 根节点，时间轴弹窗也使用同一份草稿 */
interface ReviewState {
  capabilities: HostCapabilities;
  drafts: ReviewDraft[];
  setDrafts: Dispatch<SetStateAction<ReviewDraft[]>>;
  add: (file: ReviewFile, anchor: ReviewAnchor) => void;
  remove: (rows: ReviewDraft[]) => void;
  inputs: Map<string, string>;
  busy: Delivery;
  setBusy: Dispatch<SetStateAction<Delivery>>;
  attached?: TaskKey;
  setAttached: Dispatch<SetStateAction<TaskKey | undefined>>;
}

export const ReviewDrafts = createContext<ReviewState | null>(null);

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

/** 草稿编辑器只能在应用会话内使用，避免缺少提供方时静默丢失输入 */
export function useReview(): ReviewState {
  const value = useContext(ReviewDrafts);
  if (!value) throw new Error("缺少审查批注上下文");
  return value;
}
