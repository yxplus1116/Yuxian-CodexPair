import { createContext, useContext, type Dispatch, type SetStateAction } from "react";
import type { HostCapabilities, TaskKey } from "@/schemas/dashboard";
import type { ReviewAnchor, ReviewDraft, ReviewFile } from "@/domain/review";

/** 发送状态随面板保留，切换工作台不能重复发起同一次请求 */
export type Delivery = "send" | "attach" | "detach" | undefined;

/** 全部数据只驻留在当前 React 根节点，时间轴弹窗也使用同一份草稿 */
export interface ReviewState {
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

/** 草稿编辑器只能在应用会话内使用，避免缺少提供方时静默丢失输入 */
export function useReview(): ReviewState {
  const value = useContext(ReviewDrafts);
  if (!value) throw new Error("缺少审查批注上下文");
  return value;
}
