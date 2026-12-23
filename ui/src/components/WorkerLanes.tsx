import { useEffect, useRef, useState } from "react";
import {
  ChevronDown, Clock3, Coins, Cpu, FileCode2, GitBranch, GitCommitHorizontal, GitFork, Loader2, Terminal, Timer,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn, focusRing } from "@/lib/utils";
import type { LiveStatus, TaskRecord, TimelineEvent, Worker } from "../types";
import {
  consumedTokens, fmtDuration, fmtTokens, readableSummary, structuredStatusMeta, usageTitle, type Tone,
} from "../utils/format";
import { FileDiffWorkbench } from "./FileDiffWorkbench";
import { Delta, fileTotals, taskFiles } from "./FileListView";

/** 单条实时运行快照类型 */
export type LiveRun = NonNullable<LiveStatus["active_runs"]>[number];

/** 从 live 快照中收集属于当前任务的活跃运行，并按 run_id / worker_id 去重合并 */
export function collectActiveRuns(
  live?: LiveStatus,
  task?: Pick<TaskRecord, "workspace_key" | "task_id"> | null,
): LiveRun[] {
  if (!live) return [];
  const candidates: LiveRun[] = [
    ...(live.active_runs ?? []),
    ...(live.running ? [live] : []),
  ];
  const merged = new Map<string, LiveRun>();
  for (const run of candidates) {
    if (!run.running) continue;
    if (task) {
      if (run.workspace_key && run.workspace_key !== task.workspace_key) continue;
      if (run.task_id && run.task_id !== task.task_id) continue;
    }
    const key = run.run_id || run.worker_id || "__primary__";
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, run);
    } else {
      merged.set(key, {
        ...prev,
        ...run,
        last_action: run.last_action?.trim() ? run.last_action : prev.last_action,
        started_epoch: run.started_epoch ?? prev.started_epoch,
        elapsed_sec: run.elapsed_sec ?? prev.elapsed_sec,
        model: run.model || prev.model,
        effort: run.effort || prev.effort,
        mode: run.mode || prev.mode,
        worker_id: run.worker_id || prev.worker_id,
        worktree_branch: run.worktree_branch || prev.worktree_branch,
        worktree_path: run.worktree_path || prev.worktree_path,
        commits_ahead: run.commits_ahead ?? prev.commits_ahead,
        dirty: run.dirty ?? prev.dirty,
      });
    }
  }
  if (merged.size > 1 && merged.has("__primary__")) {
    merged.delete("__primary__");
  }
  return [...merged.values()];
}

/** 判断某条实时运行是否应归入并行工作区卡片（而非独立单任务执行卡片） */
export function isLaneRun(run: LiveRun, activeRuns: LiveRun[], workers?: Worker[]): boolean {
  if (run.worker_id || run.worktree_branch) return true;
  if (activeRuns.length > 1) return true;
  if (workers?.some(worker =>
    (worker.run_id && worker.run_id === run.run_id) || (worker.worker_id && worker.worker_id === run.worker_id),
  )) return true;
  return false;
}

/** 柔和脉冲状态指示点，尊重系统的减少动效偏好 */
export function PulsingDot({ tone = "blue" }: { tone?: "blue" | "green" }): JSX.Element {
  const color = tone === "green" ? "bg-[var(--green)]" : "bg-[var(--blue)]";
  return (
    <span className="relative inline-flex size-2 shrink-0" aria-hidden="true">
      <span className={cn("absolute inline-flex h-full w-full rounded-full opacity-60 animate-ping motion-reduce:animate-none", color)} />
      <span className={cn("relative inline-flex size-2 rounded-full", color)} />
    </span>
  );
}

/** 仅在叶子计时器内每秒刷新，避免触发时间轴与 Diff 工作台重绘 */
export function LiveElapsed({ startedEpoch, elapsedSec, className }: {
  startedEpoch?: number;
  elapsedSec?: number;
  className?: string;
}): JSX.Element {
  const [fallbackStart] = useState(() => Date.now() / 1000 - (elapsedSec ?? 0));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const start = startedEpoch ?? fallbackStart;
  const seconds = Math.max(0, Math.floor(now / 1000 - start));
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap font-medium tabular-nums text-muted-foreground", className)}>
      <Timer className="size-3.5 shrink-0 text-[var(--blue)]" strokeWidth={1.75} aria-hidden="true" />
      {fmtDuration(seconds)}
    </span>
  );
}

/** 将旧版超长 codex-pair 托管分支名简写为 cp/<tag>/<worker>，新版短分支直接原样展示 */
function shortBranchName(branch: string): string {
  const legacyDated = /^codex-pair\/\d{8}-\d{6}-([0-9a-fA-F]+)\/(.+)$/.exec(branch);
  if (legacyDated) return `cp/${legacyDated[1]}/${legacyDated[2]}`;
  const legacyManaged = /^codex-pair\/([^/]+)\/(.+)$/.exec(branch);
  if (legacyManaged) {
    const compact = `cp/${legacyManaged[1]}/${legacyManaged[2]}`;
    return compact.length > 24 ? `…/${legacyManaged[2]}` : compact;
  }
  if (/^cp\/[^/]+\/[^/]+$/.test(branch)) return branch;
  if (branch.length > 24 && branch.includes("/")) {
    return `…/${branch.slice(branch.lastIndexOf("/") + 1)}`;
  }
  return branch;
}

/** 简明分支芯片，悬停或键盘聚焦通过 Base UI Tooltip 展示完整分支路径 */
function BranchChip({ branch }: { branch: string }): JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger render={
        <Badge variant="secondary" shape="chip" tabIndex={0}
          className={cn("max-w-full cursor-help font-mono text-[11.5px]", focusRing)} />
      }>
        <GitBranch aria-hidden="true" className="size-3 shrink-0" />
        <span className="truncate">{shortBranchName(branch)}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-md break-all font-mono text-[11.5px]">{branch}</TooltipContent>
    </Tooltip>
  );
}

/** 仅在正文实际被省略或完整内容更长时弹出 Base UI Tooltip，不叠加原生 title */
function ClampedTooltipText({ as = "p", displayText, fullText, className }: {
  as?: "p" | "span";
  displayText: string;
  fullText: string;
  className?: string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const pRef = useRef<HTMLParagraphElement>(null);
  const spanRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [displayText, fullText]);

  function handleOpenChange(next: boolean): void {
    if (!next) {
      setOpen(false);
      return;
    }
    const el = as === "span" ? spanRef.current : pRef.current;
    const overflowed = Boolean(el && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1))
      || fullText.trim() !== displayText.trim();
    if (overflowed) setOpen(true);
  }

  return (
    <Tooltip open={open} onOpenChange={handleOpenChange}>
      <TooltipTrigger render={
        as === "span"
          ? <span ref={spanRef} tabIndex={0} className={cn("line-clamp-2 min-w-0 flex-1 break-words rounded-sm", focusRing, className)} />
          : <p ref={pRef} tabIndex={0} className={cn("line-clamp-2 w-full rounded-sm", focusRing, className)} />
      }>
        {displayText}
      </TooltipTrigger>
      <TooltipContent className="max-w-sm whitespace-pre-wrap break-words leading-relaxed">
        {fullText}
      </TooltipContent>
    </Tooltip>
  );
}

/** 实现阶段的结果沿用时间轴文案，工作区生命周期另行标识 */
const laneStatuses = new Map<string, { label: string; tone: Tone }>([
  ["running", { label: "运行中", tone: "blue" }],
  ["clarifying", { label: "待澄清", tone: "amber" }],
  ["failed", { label: "运行失败", tone: "red" }],
  ["interrupted", { label: "已中止", tone: "amber" }],
  ["merged", { label: "已合并", tone: "green" }],
  ["removed", { label: "已清理", tone: "neutral" }],
]);

interface ResolvedLane {
  key: string;
  worker: Worker;
  liveRun?: LiveRun;
  isRunning: boolean;
  event?: TimelineEvent;
}

/** 将 task.workers 归档快照与 live.active_runs 实时运行态按 worker_id / run_id 统一合并 */
function resolveLanes(task: TaskRecord, live?: LiveStatus): ResolvedLane[] {
  const activeRuns = collectActiveRuns(live, task);
  const byRunId = new Map<string, TimelineEvent>();
  const byWorkerId = new Map<string, TimelineEvent>();
  for (let i = task.events.length - 1; i >= 0; i--) {
    const event = task.events[i];
    if (event.kind !== "codex_done") continue;
    if (event.run_id && !byRunId.has(event.run_id)) byRunId.set(event.run_id, event);
    if (event.worker_id && !byWorkerId.has(event.worker_id)) byWorkerId.set(event.worker_id, event);
  }

  const matchedRuns = new Set<LiveRun>();
  const lanes: ResolvedLane[] = [];
  for (const worker of task.workers ?? []) {
    const liveRun = activeRuns.find(run =>
      !matchedRuns.has(run) && (
        (worker.worker_id && run.worker_id === worker.worker_id)
        || (worker.run_id && run.run_id === worker.run_id)
      ),
    );
    if (liveRun) matchedRuns.add(liveRun);
    const mergedWorker: Worker = liveRun ? {
      ...worker,
      status: "running",
      phase: liveRun.phase ?? worker.phase,
      run_id: liveRun.run_id || worker.run_id,
      worktree_branch: liveRun.worktree_branch || worker.worktree_branch,
      worktree_path: liveRun.worktree_path || worker.worktree_path,
      commits_ahead: liveRun.commits_ahead ?? worker.commits_ahead,
      dirty: liveRun.dirty ?? worker.dirty,
    } : worker;
    const event = (mergedWorker.run_id && byRunId.get(mergedWorker.run_id))
      || byWorkerId.get(mergedWorker.worker_id);
    lanes.push({
      key: mergedWorker.worker_id || mergedWorker.run_id || `worker-${lanes.length}`,
      worker: mergedWorker,
      liveRun,
      isRunning: Boolean(liveRun) || mergedWorker.status === "running",
      event,
    });
  }

  let virtualIndex = 1;
  for (const run of activeRuns) {
    if (matchedRuns.has(run)) continue;
    if (!isLaneRun(run, activeRuns, task.workers)) continue;
    const workerId = run.worker_id || `worker-${virtualIndex++}`;
    const virtualWorker: Worker = {
      worker_id: workerId,
      task_id: run.task_id ?? task.task_id,
      workspace_key: run.workspace_key ?? task.workspace_key,
      branch: run.worktree_branch ?? null,
      worktree_branch: run.worktree_branch ?? null,
      worktree_path: run.worktree_path ?? null,
      base_commit: run.base_commit ?? null,
      commits_ahead: run.commits_ahead ?? null,
      dirty: run.dirty ?? null,
      status: "running",
      phase: run.phase,
      pid: run.pid ?? null,
      session_id: run.session_id ?? null,
      run_id: run.run_id ?? null,
      changed_files: [],
      file_changes: [],
      diff_stat: "",
    };
    lanes.push({
      key: run.run_id || workerId,
      worker: virtualWorker,
      liveRun: run,
      isRunning: true,
    });
  }
  return lanes;
}

/** 清理 Markdown 语法并保留完整正文，供被省略的摘要在浮层中完整阅读 */
function cleanFullSummary(raw?: string | null): string {
  if (!raw) return "";
  const lines: string[] = [];
  let fence = "";
  for (const source of raw.split(/\r?\n/)) {
    const line = source.trim();
    if (fence) {
      if (line.startsWith(fence)) fence = "";
      continue;
    }
    if (line.startsWith("```") || line.startsWith("~~~")) {
      fence = line.slice(0, 3);
      continue;
    }
    if (!line || line.startsWith("|") || /^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) continue;
    const text = line
      .replace(/^(?:#{1,6}|[-*+>]|\d+[.)])\s+/, "")
      .replace(/\*\*|__|`/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim();
    if (text) lines.push(text);
  }
  return lines.join("\n").trim();
}

/** 同时提炼两行展示摘要与用于 Tooltip 展示的完整正文 */
function laneSummaryText(event?: TimelineEvent): { display: string; full: string } {
  if (!event) return { display: "", full: "" };
  const raw = typeof event.structured_result?.summary === "string"
    ? event.structured_result.summary
    : event.last_message_preview;
  const display = readableSummary(raw).replace(/\n+/g, " ").trim();
  const full = typeof event.structured_result?.summary === "string"
    ? event.structured_result.summary.trim()
    : cleanFullSummary(event.last_message_preview);
  return { display, full: full || display };
}

/** 文件统计仅来自候选快照，不将缺失的提交数或脏状态当成零 */
function LaneCard({ lane, expanded, toggle }: {
  lane: ResolvedLane; expanded: boolean; toggle: () => void;
}): JSX.Element {
  const { worker, liveRun, isRunning, event } = lane;
  const status = isRunning
    ? { label: "运行中", tone: "blue" as Tone }
    : laneStatuses.get(worker.status) ?? structuredStatusMeta(worker.status || "状态未知");
  const result = !isRunning && worker.structured_status ? structuredStatusMeta(worker.structured_status) : undefined;
  const showDirty = Boolean(worker.dirty) && worker.status !== "merged" && worker.status !== "removed";
  const showCommits = worker.commits_ahead != null && (worker.commits_ahead > 0 || worker.status !== "merged");
  const branch = worker.worktree_branch || worker.branch;
  const totals = fileTotals(worker.file_changes, worker.diff_stat);
  const count = Math.max(worker.changed_files.length, totals.count ?? 0);
  const canInspect = Boolean(worker.run_id && (worker.file_changes.length || worker.diff_stat.trim()));
  const model = [liveRun?.model || event?.model, liveRun?.effort || event?.effort].filter(Boolean).join(" · ");
  const mode = liveRun?.mode || event?.mode;
  const actionText = liveRun?.last_action?.trim() || "正在独立工作区执行任务…";
  const summary = !isRunning ? laneSummaryText(event) : { display: "", full: "" };
  const tokens = !isRunning ? consumedTokens(event?.token_usage) : undefined;
  const tokenTooltip = !isRunning && (tokens != null || event?.token_usage)
    ? [
      tokens != null ? `Token 消耗：${fmtTokens(tokens)} tok` : "",
      event?.token_usage ? usageTitle(event.token_usage) : "",
    ].filter(Boolean).join("\n")
    : "";

  return (
    <Card role="article" aria-label={worker.worker_id} data-expanded={expanded}
      className={cn(
        "worker-lane flex min-w-0 flex-col items-stretch gap-0 p-0 transition-colors",
        isRunning && "border-[color:color-mix(in_srgb,var(--blue)_45%,var(--border))] bg-[color-mix(in_srgb,var(--blue)_4%,var(--surface))]",
        expanded && "border-[var(--blue)] shadow-[0_0_0_1px_var(--blue)]",
      )}>
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0 p-3.5 pb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {isRunning && <PulsingDot tone="blue" />}
          <CardTitle className="m-0 min-w-0 truncate text-[13.5px] font-semibold text-foreground" title={worker.worker_id}>
            {worker.worker_id}
          </CardTitle>
          <Badge tone={status.tone} title={worker.status}>
            <span className="truncate">{status.label}</span>
          </Badge>
          {result && result.label !== status.label && (
            <Badge tone={result.tone} title={worker.structured_status ?? undefined}>
              <span className="truncate">{result.label}</span>
            </Badge>
          )}
          {showDirty && <Badge tone="amber" shape="chip">有未提交改动</Badge>}
        </div>
        <div className="shrink-0">
          {isRunning && liveRun ? (
            <LiveElapsed key={liveRun.run_id ?? worker.worker_id}
              startedEpoch={liveRun.started_epoch} elapsedSec={liveRun.elapsed_sec}
              className="rounded-md bg-[color-mix(in_srgb,var(--blue)_9%,var(--surface))] px-1.5 py-0.5 text-xs text-foreground" />
          ) : event?.duration_sec != null ? (
            <span className="inline-flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
              <Clock3 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              {fmtDuration(event.duration_sec)}
            </span>
          ) : null}
        </div>
      </CardHeader>

      <CardContent className="flex min-w-0 flex-col gap-2 px-3.5 pb-2.5 pt-0">
        {(branch || mode || model || tokenTooltip) && (
          <div className="flex w-full flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {branch && <BranchChip branch={branch} />}
            {mode && (
              <Badge variant="outline" shape="chip" className="text-[11px] tracking-wide">
                {mode.toUpperCase()}
              </Badge>
            )}
            {model ? (
              tokenTooltip ? (
                <Tooltip>
                  <TooltipTrigger render={
                    <span tabIndex={0} className={cn(
                      "inline-flex min-w-0 max-w-full cursor-help items-center gap-1 rounded-sm text-xs text-muted-foreground underline decoration-dotted decoration-[var(--line)] underline-offset-2 transition-colors hover:text-foreground",
                      focusRing,
                    )} />
                  }>
                    <Cpu className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{model}</span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs whitespace-pre-line tabular-nums">{tokenTooltip}</TooltipContent>
                </Tooltip>
              ) : (
                <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground" title={model}>
                  <Cpu className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">{model}</span>
                </span>
              )
            ) : tokenTooltip ? (
              <Tooltip>
                <TooltipTrigger render={
                  <span tabIndex={0} className={cn(
                    "inline-flex min-w-0 max-w-full cursor-help items-center gap-1 rounded-sm text-xs text-muted-foreground underline decoration-dotted decoration-[var(--line)] underline-offset-2 transition-colors hover:text-foreground",
                    focusRing,
                  )} />
                }>
                  <Coins className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span>Token 消耗</span>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs whitespace-pre-line tabular-nums">{tokenTooltip}</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        )}

        {isRunning ? (
          <div className="flex w-full items-start gap-2 rounded-md border border-[color:color-mix(in_srgb,var(--blue)_20%,var(--border))] bg-[color-mix(in_srgb,var(--blue)_6%,var(--canvas))] px-2.5 py-1.5 text-xs leading-relaxed text-foreground">
            <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-[var(--blue)] motion-reduce:animate-none" strokeWidth={2} aria-hidden="true" />
            <ClampedTooltipText as="span" displayText={actionText} fullText={actionText} />
          </div>
        ) : summary.display ? (
          <ClampedTooltipText as="p" displayText={summary.display} fullText={summary.full}
            className="m-0 text-xs font-normal leading-relaxed text-foreground" />
        ) : null}
      </CardContent>

      <Separator className="mt-auto bg-[var(--rule)]" />

      <CardFooter className="lane-stats flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-1.5 text-xs text-muted-foreground">
        {showCommits && (
          <span className="inline-flex items-center gap-1 tabular-nums">
            <GitCommitHorizontal className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            {worker.commits_ahead} 提交
          </span>
        )}
        {(count > 0 || (worker.dirty === false && !worker.diff_stat)) && (
          <span className="inline-flex items-center gap-1 tabular-nums">
            <FileCode2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            {count} 个文件
          </span>
        )}
        <Delta {...totals} />
        {canInspect && (
          <Button variant={expanded ? "secondary" : "outline"} size="xs"
            className="ml-auto gap-1 [&[aria-expanded=true]>svg]:rotate-180"
            aria-label={expanded ? "收起变更" : "查看变更"}
            aria-expanded={expanded} onClick={toggle}>
            {expanded ? "收起" : "查看变更"}
            <ChevronDown aria-hidden="true" className="size-3.5 transition-transform motion-reduce:transition-none" />
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

export interface WorkerLanesProps {
  task: TaskRecord;
  revision: string | number;
  live?: LiveStatus;
  /** 嵌入时间轴流时提供分组底板与顶部快捷操作，历史详情沿用原有分段样式 */
  embedded?: boolean;
  onOpenLog?: () => void;
}

/** 多个候选共享下方整行对比空间，同时合并实时运行态与历史归档快照 */
export function WorkerLanes({ task, revision, live, embedded = false, onOpenLog }: WorkerLanesProps): JSX.Element | null {
  const [selected, setSelected] = useState<string>();
  const lanes = resolveLanes(task, live);
  if (!lanes.length) return null;

  const runningCount = lanes.filter(lane => lane.isRunning).length;
  const completedCount = lanes.length - runningCount;
  const mergedCount = lanes.filter(lane => !lane.isRunning && lane.worker.status === "merged").length;
  const active = selected ? lanes.find(lane => lane.worker.run_id === selected) : undefined;
  const activeBranch = active ? (active.worker.worktree_branch || active.worker.branch) : null;
  const heading = runningCount > 0 ? "并行工作区 · 实时执行" : lanes.length > 1 ? "并行工作区" : "候选工作区";

  const body = (
    <>
      <div className="mb-3 flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <GitFork className="size-4 shrink-0 text-[var(--blue)]" strokeWidth={1.75} aria-hidden="true" />
            <h2 className="m-0 text-sm font-semibold text-foreground">{heading}</h2>
            <Badge variant="secondary" className="px-1.5 py-0 tabular-nums">{lanes.length}</Badge>
            {runningCount > 0 && (
              <Badge tone="blue" className="gap-1.5">
                <PulsingDot tone="blue" />
                运行中 {runningCount}/{lanes.length}
              </Badge>
            )}
            {runningCount === 0 && mergedCount > 0 && (
              <Badge tone="green">已合并 {mergedCount}</Badge>
            )}
          </div>
          {runningCount > 0 && onOpenLog && (
            <Button variant="outline" size="xs" onClick={onOpenLog}
              className="border-[color:color-mix(in_srgb,var(--blue)_30%,var(--border))] hover:border-[var(--blue)]">
              <Terminal className="size-3.5 text-[var(--blue)]" strokeWidth={1.75} aria-hidden="true" />
              查看实时日志
            </Button>
          )}
        </div>
        {runningCount > 0 && lanes.length > 1 && (
          <Progress value={completedCount} max={lanes.length} aria-label={`并行工作区进度：已完成 ${completedCount}/${lanes.length}`}
            trackClassName="h-1 bg-[color-mix(in_srgb,var(--blue)_12%,var(--muted))]" />
        )}
      </div>

      <div className="lane-grid grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))]">
        {lanes.map(lane => (
          <LaneCard key={lane.key} lane={lane}
            expanded={Boolean(selected && selected === lane.worker.run_id)}
            toggle={() => setSelected(selected === lane.worker.run_id ? undefined : lane.worker.run_id ?? undefined)} />
        ))}
      </div>

      {active && active.worker.run_id && (
        <Card className="lane-diff mt-3 overflow-hidden border-[color:color-mix(in_srgb,var(--blue)_35%,var(--border))] shadow-none">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 border-b border-[var(--rule)] bg-[color-mix(in_srgb,var(--canvas)_65%,var(--surface))] px-3.5 py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {active.isRunning && <PulsingDot tone="blue" />}
              <CardTitle className="m-0 truncate text-[13.5px] font-semibold text-foreground">{active.worker.worker_id} · 改动文件</CardTitle>
              {activeBranch && <BranchChip branch={activeBranch} />}
            </div>
            <Button variant="ghost" size="xs" onClick={() => setSelected(undefined)}>收起</Button>
          </CardHeader>
          <CardContent className="p-0">
            <FileDiffWorkbench key={active.worker.run_id} task={task} files={taskFiles(active.worker)}
              runId={active.worker.run_id}
              openBasePath={active.worker.status === "removed" ? undefined : active.worker.worktree_path ?? undefined}
              diffStat={active.worker.diff_stat}
              revision={active.isRunning && active.liveRun?.updated_at ? `${revision}/${active.liveRun.updated_at}` : revision}
              live={active.isRunning} />
          </CardContent>
        </Card>
      )}
    </>
  );

  if (embedded) {
    return (
      <Card role="region" aria-label="并行工作区"
        className="worker-lanes min-w-0 border-[color:color-mix(in_srgb,var(--blue)_22%,var(--border))] bg-[color-mix(in_srgb,var(--canvas)_58%,var(--surface))] p-3.5 shadow-none">
        {body}
      </Card>
    );
  }
  return <section aria-label="并行工作区" className="worker-lanes min-w-0">{body}</section>;
}
