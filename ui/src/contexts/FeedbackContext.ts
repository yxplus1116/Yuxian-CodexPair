import { createContext } from "react";

/** 统一反馈出口，异步操作完成后才提示成功 */
export type Notify = (text: string, error?: boolean, manualCopy?: string) => void;
export const Feedback = createContext<Notify>(() => {});
