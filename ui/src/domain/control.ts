import { taskReference } from "@/lib/format";
import type { TaskRecord } from "@/schemas/dashboard";

/** 只在用户明确操作后发起请求，避免将一次追问解释为批准 */
const instructions = {
  approve: "我批准这项任务当前的实施方案，请按已确认的范围和约束开始实施。",
  consult: "我要求 Codex 再进行一轮只读 consult，复核当前方案的风险和遗漏。请更新方案后再等我批准。",
  revise: "请根据以下意见修改当前方案，重新提交给我确认，暂不实施。",
  reply: "这是我对当前问题或阻塞项的回复，请按以下指引继续处理。",
};

export type ControlAction = keyof typeof instructions;

/** 从时间轴末端定位本次待确认的方案、问题或阻塞记录 */
export function controlEvent(task: TaskRecord): string | undefined {
  const kinds = task.phase === "awaiting_approval" ? ["plan", "consult", "approval"]
    : task.phase === "blocked" ? ["blocked", "codex_done", "clarify"] : ["clarify", "codex_done"];
  const events = task.events.slice().reverse();
  return (events.find(event => kinds.includes(event.kind)
    || (task.phase === "awaiting_approval" && event.kind === "codex_done" && event.mode === "consult"))
    ?? events[0])?.event_id;
}

/** 绑定发送时的目标，用户切换工作区后仍可核对消息属于哪一轮 */
export function controlMessage(task: TaskRecord, action: ControlAction, text = ""): string {
  return [
    `YuXian & Codex · ${task.title}`,
    taskReference(task, controlEvent(task)),
    instructions[action], text.trim(),
  ].filter(Boolean).join("\n");
}
