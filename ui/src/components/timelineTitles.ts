import type { LiveRun, TimelineEvent } from "@/schemas/dashboard";
import { formatDurationInText } from "../utils/format";

export type DispatchKindMap = ReadonlyMap<string, string>;

export function resolveRoundNum(event: Pick<TimelineEvent, "round_num" | "title">): number | undefined {
  if (event.round_num != null && event.round_num > 0) return event.round_num;
  const round = Number(/第\s*(\d+)\s*轮/.exec(event.title)?.[1]);
  return Number.isInteger(round) && round > 0 ? round : undefined;
}

export function buildDispatchKindMap(events: readonly TimelineEvent[]): Map<string, string> {
  const kinds = new Map<string, string>();
  for (const event of events) {
    if (event.kind !== "codex_done" && event.run_id) kinds.set(event.run_id, event.kind);
  }
  return kinds;
}

export function deriveEventTitle(event: TimelineEvent, dispatchKindByRunId?: DispatchKindMap): string {
  const round = resolveRoundNum(event);
  const { kind, phase, mode } = event;
  if (kind !== "codex_done") {
    const prefix = round != null ? `第 ${round} 轮 · ` : "";
    if (kind === "consult" && (round != null || mode || phase === "consulting")) {
      return prefix + "邀请 Codex 共议方案";
    }
    if (kind === "review_fix" && (round != null || mode || phase === "codex_fixing")) {
      return prefix + "请 Codex 按审查意见返工";
    }
    if (kind === "cross_review" && (round != null || mode || phase === "cross_reviewing")) {
      return prefix + "邀请 Codex 反向审查";
    }
    if (kind === "dispatch") {
      if (mode === "resume") return prefix + "向 Codex 补充指令";
      if (mode === "exec" || mode === "fork") return prefix + "向 Codex 下达开发任务";
    }
    return formatDurationInText(event.title);
  }

  // 与桥接端 _handoff 保持相同优先级，进程结果优先于结构化报告。
  const turn = round != null ? `第 ${round} 轮` : "本轮";
  if (event.interrupted === true) return `Codex ${turn}已中止`;
  if (event.exit_code != null && event.exit_code !== 0) {
    return `Codex ${turn}异常退出（exit ${event.exit_code}）`;
  }
  const pairedKind = event.run_id ? dispatchKindByRunId?.get(event.run_id) : undefined;
  const isConsult = mode === "consult" || phase === "consulting" || pairedKind === "consult";
  const isCrossReview = mode === "review" || phase === "cross_reviewing" || pairedKind === "cross_review";
  const isCodingMode = mode ? mode === "exec" || mode === "resume" || mode === "fork" : !isConsult && !isCrossReview;
  if (isCodingMode) {
    const label = round != null ? turn : "";
    switch (event.structured_status) {
      case "request_review": return `Codex 提交${label}骨架，申请审查`;
      case "need_clarification":
      case "proposal_deviation":
      case "need_external_help": return `Codex ${label}请求确认`;
      case "blocked": return `Codex ${label}受阻，等待处理`;
    }
  }
  if (isConsult) return "Codex 反馈共议意见";
  if (isCrossReview) return "Codex 反馈审查意见";
  if (phase === "codex_fixing" || pairedKind === "review_fix") return "Codex 完成返工修复";
  return `Codex 完成${turn}开发`;
}

export function deriveLiveRunTitle(run: Pick<LiveRun, "round_num" | "phase" | "mode">): string {
  const activity = run.phase === "consulting" || run.mode === "consult" ? "方案共议"
    : run.phase === "cross_reviewing" || run.mode === "review" ? "反向审查"
    : run.phase === "codex_fixing" ? "返工修复" : "开发";
  const label = run.round_num != null && run.round_num > 0 ? `第 ${run.round_num} 轮` : "";
  return `进行中 · Codex ${label}${activity}`;
}

export function deriveBatchTitle(rounds: readonly number[], workerCount: number): string {
  const valid = rounds.filter(round => Number.isInteger(round) && round > 0);
  const title = `多路协同开发 · ${workerCount} 名 Codex 工人`;
  if (!valid.length) return title;
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  return `第 ${min === max ? min : `${min}–${max}`} 轮 · ${title}`;
}
