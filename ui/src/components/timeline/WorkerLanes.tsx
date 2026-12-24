import { useEffect, useState } from "react";
import {
  ChevronDown, Clock3, Coins, Cpu, FileCode2, GitBranch, GitCommitHorizontal, Loader2, Timer,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useListMotion } from "@/hooks/useListMotion";
import { workerOpenBasePath } from "@/domain/files/changes";
import { cn, focusRing, reducedMotion } from "@/lib/utils";
import type { TaskRecord, TimelineEvent } from "@/schemas/dashboard";
import {
  fmtDuration, fmtShortTime, fmtTokens, readableSummary, shortBranchName, structuredStatusMeta, usageTitle, type Tone,
} from "@/lib/format";
import { EventActions } from "./ArtifactModal";
import { AntigravityLogo, CodexLogo } from "@/components/shell/BrandLogos";
import { EventDetail } from "./EventDetail";
import { SessionButton } from "@/components/shared/Feedback";
import { FileDiffWorkbench } from "@/components/files/FileDiffWorkbench";
import { Delta } from "@/components/files/FileListView";
import { timelineActor } from "./timelineActors";
import type { WorkerBatchEntry, WorkerRowData, WorkerTurn } from "@/domain/timeline/entries";
import { deriveEventTitle } from "@/domain/timeline/titles";

export interface WorkerAvatarProps {
  seed: string;
  index?: number;
  status: "running" | "done" | "issue";
  size?: "sm" | "md";
}

const workerColors = ["#0ea5e9", "#f97316", "#8b5cf6", "#10b981", "#ec4899", "#f59e0b"];

function seedHash(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return hash;
}

export function WorkerAvatar({ seed, index, status, size = "md" }: WorkerAvatarProps): JSX.Element {
  const count = workerColors.length;
  const accent = workerColors[(((index ?? seedHash(seed)) % count) + count) % count];
  const flying = status === "running" && !reducedMotion();
  const small = size === "sm";
  return <span aria-hidden="true" className={cn(
    "relative inline-grid shrink-0 place-items-center border",
    small ? "size-5 rounded-md" : "size-7 rounded-lg",
  )} style={{
    background: `color-mix(in srgb, ${accent} 16%, var(--surface))`,
    borderColor: `color-mix(in srgb, ${accent} 34%, var(--border))`,
  }}>
    <svg aria-hidden="true" viewBox="0 0 24 24" className={small ? "size-3.5" : "size-5"}
      fill="#29243b" stroke="#29243b" strokeWidth="1.4" strokeLinecap="round">
      <g>
        {flying && <animateTransform attributeName="transform" type="translate"
          values="0 0;0 -1;0 0" dur="1.4s" repeatCount="indefinite" />}
        <g fill="#f0fcff" fillOpacity=".9" stroke={accent}>
          {[-1, 1].map(side => (
            <g key={side} transform={`translate(12 14) scale(${side} 1)`}>
              <path d="M4 2C15 4 12-12 5-5L2 0Z">
                {flying && <animateTransform attributeName="transform" type="rotate"
                  values="-8 3 0;16 3 0;-8 3 0" dur=".32s" repeatCount="indefinite" />}
              </path>
            </g>
          ))}
        </g>
        <path d="M9 8Q9 5 6 4M15 8Q15 5 18 4" fill="none" />
        <circle cx="6" cy="4" r=".8" /><circle cx="18" cy="4" r=".8" />
        <rect x="6" y="7" width="12" height="15" rx="6" fill={accent} />
        <path d="M6.5 14Q12 16 17.5 14M7.5 18Q12 20 16.5 18" fill="none" strokeWidth="2" />
        <rect x="5" y="6" width="14" height="9" rx="4.5" fill="#ffda68" />
        <circle cx="8.5" cy="10.5" r="1.2" stroke="none" />
        <circle cx="15.5" cy="10.5" r="1.2" stroke="none" />
        <path d="M11 12Q12 13 13 12" fill="none" strokeWidth="1.1" />
      </g>
    </svg>
    <span className={cn(
      "absolute bottom-0 right-0 rounded-full ring-1 ring-[var(--surface)]",
      small ? "size-1.5" : "size-2",
      status === "running" ? "bg-[var(--blue)]" : status === "done" ? "bg-[var(--green)]" : "bg-[var(--amber)]",
    )} />
  </span>;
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

export interface WorkerBatchNodeProps {
  batch: WorkerBatchEntry;
  task: TaskRecord;
  revision: string | number;
  resetKey?: string;
  backfilling?: boolean;
  onOpenLog?: () => void;
}

export function workerStatus({ isRunning, worker, latestDone }: Pick<WorkerRowData, "isRunning" | "worker" | "latestDone">): {
  label: string; tone: Tone;
} {
  if (isRunning) return { label: "运行中", tone: "blue" };
  if (worker.status === "merged") return { label: "已合并", tone: "green" };
  if (worker.status === "removed") return { label: "已清理", tone: "neutral" };
  if (worker.status === "interrupted" || latestDone?.interrupted) return { label: "已中止", tone: "amber" };
  if (worker.status === "failed" || (latestDone?.exit_code != null && latestDone.exit_code !== 0)) {
    return { label: "运行失败", tone: "red" };
  }
  const status = worker.structured_status || latestDone?.structured_status || worker.status || "completed";
  return structuredStatusMeta(status === "clarifying" ? "need_clarification" : status);
}

function workerSummary(event?: TimelineEvent): string {
  const summary = event?.structured_result?.summary;
  return readableSummary((typeof summary === "string" && summary.trim()) || event?.detail.trim() || event?.last_message_preview);
}

function isResumeTurn({ dispatch, done, liveRun }: WorkerTurn): boolean {
  return dispatch?.mode === "resume" || done?.mode === "resume" || liveRun?.mode === "resume";
}

function isReworkTurn(turn: WorkerTurn, prevTurn: WorkerTurn | undefined, index: number): boolean {
  const { dispatch, done, liveRun } = turn;
  if (dispatch?.kind === "review_fix" || dispatch?.phase === "codex_fixing" ||
      done?.phase === "codex_fixing" || liveRun?.phase === "codex_fixing") return true;
  const previous = prevTurn?.done;
  return index > 0 && isResumeTurn(turn) && (
    previous?.structured_status === "blocked" || previous?.interrupted === true ||
    (previous?.exit_code != null && previous.exit_code !== 0)
  );
}

function workerRoundLabel({ rounds, turns }: WorkerRowData): string {
  const min = rounds[0];
  const max = rounds[rounds.length - 1];
  const roundRange = rounds.length ? `第 ${min === max ? min : `${min}–${max}`} 轮` : "";
  if (turns.length <= 1) return roundRange;
  const reworkCount = turns.filter((turn, index) => isReworkTurn(turn, turns[index - 1], index)).length;
  const baseLabel = roundRange || `共 ${turns.length} 轮`;
  return reworkCount ? `${baseLabel} · 返工 ${reworkCount} 次` : `${baseLabel} · 补充 ${turns.length - 1} 次`;
}

function turnPurpose(turn: WorkerTurn, prevTurn: WorkerTurn | undefined, index: number): string {
  const { dispatch, done, liveRun } = turn;
  if (dispatch?.kind === "consult" || dispatch?.phase === "consulting" || done?.mode === "consult" ||
      done?.phase === "consulting" || liveRun?.phase === "consulting") return "方案共议";
  if (dispatch?.kind === "cross_review" || dispatch?.phase === "cross_reviewing" || done?.mode === "review" ||
      done?.phase === "cross_reviewing" || liveRun?.phase === "cross_reviewing") return "反向审查";
  if (isReworkTurn(turn, prevTurn, index)) return "返工修复";
  return index > 0 || isResumeTurn(turn) ? "补充指令" : "首次开发";
}

function turnResult({ isRunning, done }: WorkerTurn): string {
  if (isRunning) return "运行中";
  if (done?.interrupted) return "已中止";
  if (done?.exit_code != null && done.exit_code !== 0) return "运行失败";
  const status = done?.structured_status?.trim();
  if (status) return structuredStatusMeta(status).label;
  return done ? "已完成" : "已派发";
}

function avatarStatus({ isRunning, worker, latestDone }: WorkerRowData): WorkerAvatarProps["status"] {
  if (isRunning) return "running";
  if (worker.status === "merged" || worker.status === "removed") return "done";
  const status = worker.structured_status?.trim() || latestDone?.structured_status?.trim();
  if (worker.status === "failed" || worker.status === "interrupted" || worker.status === "blocked" ||
      worker.status === "clarifying" || latestDone?.interrupted ||
      (latestDone?.exit_code != null && latestDone.exit_code !== 0) || (status && status !== "completed")) return "issue";
  return "done";
}

function WorkerTrigger({ row, index }: { row: WorkerRowData; index: number }): JSX.Element {
  const { worker, isRunning, liveRun } = row;
  const status = workerStatus(row);
  const branch = (worker.worktree_branch || worker.branch)?.trim() || undefined;
  const shortBranch = branch ? shortBranchName(branch) : undefined;
  const roundLabel = workerRoundLabel(row);
  const summary = !isRunning && workerSummary(row.latestTurn?.done ?? row.latestDone);
  return <CollapsibleTrigger type="button" className={cn(
    "group/worker flex w-full flex-col items-stretch gap-1.5 rounded-none px-3.5 pt-2.5 pb-2 text-left",
    isRunning ? "bg-[color-mix(in_srgb,var(--blue)_4%,var(--surface))] hover:bg-[color-mix(in_srgb,var(--blue)_6%,var(--surface))]"
      : "bg-card hover:bg-[color-mix(in_srgb,var(--accent)_24%,var(--card))]",
    focusRing, "focus-visible:ring-inset focus-visible:ring-offset-0",
  )}>
    <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <span className="flex min-w-0 flex-1 basis-52 flex-wrap items-center gap-1.5">
        <WorkerAvatar seed={row.workerId} index={index} status={avatarStatus(row)} />
        <strong className="truncate text-[14px] font-semibold text-foreground">{row.workerLabel ?? row.workerId}</strong>
        {branch && shortBranch && (Boolean(row.workerLabel) || shortBranch !== row.workerId) ? (
          <Badge variant="secondary" shape="chip" className="max-w-full font-mono text-[11.5px]" title={branch}>
            <GitBranch aria-hidden="true" className="size-3 shrink-0" />
            <span className="truncate">{shortBranch}</span>
          </Badge>
        ) : !branch && row.workerLabel && (
          <Badge variant="secondary" shape="chip" className="font-mono text-[11.5px]">
            <span className="truncate">{row.workerId}</span>
          </Badge>
        )}
        {roundLabel && <Badge variant="secondary" shape="chip" className="whitespace-normal tabular-nums">
          {roundLabel}
        </Badge>}
        <Badge tone={status.tone} className={isRunning ? "gap-1" : undefined}>
          {isRunning && <Loader2 className="size-3 shrink-0 animate-spin motion-reduce:animate-none" strokeWidth={2} aria-hidden="true" />}
          <span className="truncate">{status.label}</span>
        </Badge>
        {Boolean(worker.dirty) && !isRunning && worker.status !== "merged" && worker.status !== "removed" &&
          <Badge tone="amber" shape="chip">有未提交改动</Badge>}
      </span>
      <span className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-x-2.5 gap-y-1 text-xs tabular-nums text-muted-foreground">
        {isRunning && liveRun ? (
          <LiveElapsed key={liveRun.run_id} startedEpoch={liveRun.started_epoch} elapsedSec={liveRun.elapsed_sec} />
        ) : row.durationSec != null && (
          <span className="inline-flex items-center gap-1">
            <Clock3 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{fmtDuration(row.durationSec)}
          </span>
        )}
        {(row.fileCount > 0 || row.added != null) && <span className="inline-flex items-center gap-1">
          <FileCode2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{row.fileCount} 文件
          <Delta added={row.added} deleted={row.deleted} />
        </span>}
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded/worker:rotate-180 motion-reduce:transition-none" />
      </span>
    </span>
    {isRunning ? (
      <span className="flex items-start gap-2 rounded-md border border-[color:color-mix(in_srgb,var(--blue)_18%,var(--border))] bg-[color-mix(in_srgb,var(--blue)_6%,var(--surface))] px-2.5 py-1.5 text-[13px] leading-[1.58] text-foreground">
        <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-[var(--blue)] motion-reduce:animate-none" strokeWidth={1.75} aria-hidden="true" />
        <span className="min-w-0 break-words">{liveRun?.last_action?.trim() || "正在独立工作区执行任务…"}</span>
      </span>
    ) : summary && <span className="line-clamp-2 text-left text-[13px] leading-[1.58] text-muted-foreground">{summary}</span>}
  </CollapsibleTrigger>;
}

function TurnDetail({ event, role }: { event?: TimelineEvent; role: "dispatch" | "done" }): JSX.Element | null {
  if (!event?.detail.trim()) return null;
  const dispatch = role === "dispatch";
  const Logo = dispatch ? AntigravityLogo : CodexLogo;
  return <div className="mt-3.5 first:mt-0">
    <div data-tone={dispatch ? "blue" : "green"}
      className="mb-2 flex flex-wrap items-center justify-between gap-2 border-l-[3px] border-l-[var(--tone-accent)] pl-2.5 py-0.5">
      <span className="inline-flex min-w-0 items-center gap-1.5 text-[var(--accent-text)]">
        <span className="inline-grid size-[18px] shrink-0 place-items-center [&_svg]:size-[18px]" aria-hidden="true">
          <Logo />
        </span>
        <strong className="text-[15px] font-semibold leading-snug">{dispatch ? "Antigravity" : "Codex"}</strong>
        <span aria-hidden="true" className="opacity-45">·</span>
        <span className="text-[13px] font-medium opacity-85">{dispatch ? "派工单" : "汇报"}</span>
      </span>
      <time dateTime={event.timestamp} title={event.timestamp} className="text-xs tabular-nums text-muted-foreground">
        {fmtShortTime(event.timestamp)}
      </time>
    </div>
    <EventDetail text={event.detail} />
  </div>;
}

type WorkerContext = Pick<WorkerBatchNodeProps, "task" | "revision">;

function TurnActions({ turn, task, revision }: WorkerContext & { turn: WorkerTurn }): JSX.Element | null {
  const event = turn.artifactEvent;
  if (!event) return null;
  const { name, icon: Icon, tone } = timelineActor(event.actor, event.kind);
  return <EventActions event={{ ...event, title: deriveEventTitle(event) }} task={task}
    revision={turn.isRunning && turn.liveRun?.updated_at ? `${revision}/${turn.liveRun.updated_at}` : revision}
    actor={<span className="row" data-tone={tone}><Icon strokeWidth={1.75} />{name}</span>} />;
}

function WorkerRow({ row, index, task, revision }: WorkerContext & { row: WorkerRowData; index: number }): JSX.Element {
  const [showDiff, setShowDiff] = useState(false);
  const { worker, liveRun, latestTurn } = row;
  const mode = liveRun?.mode || latestTurn?.done?.mode || latestTurn?.dispatch?.mode;
  const model = liveRun?.model || latestTurn?.done?.model || latestTurn?.dispatch?.model;
  const effort = liveRun?.effort || latestTurn?.done?.effort || latestTurn?.dispatch?.effort;
  const modelLabel = [model, effort].filter(Boolean).join(" · ");
  const tokenDetails = row.tokenUsage && usageTitle(row.tokenUsage,
    modelLabel || [task.codex_model, task.effort_override || task.codex_effort].filter(Boolean).join(" · ") || undefined);
  const sessionId = liveRun?.session_id || latestTurn?.done?.session_id || latestTurn?.dispatch?.session_id || worker.session_id;
  const canInspect = Boolean(row.inspectRunId && (row.files.length > 0 || worker.diff_stat.trim()));

  return <Collapsible data-motion-key={row.key} className="min-w-0 border-0">
    <WorkerTrigger row={row} index={index} />
    <CollapsibleContent className="border-t border-[var(--rule)] bg-[color-mix(in_srgb,var(--canvas)_45%,var(--surface))] px-3.5 py-3">
      <div className="mb-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground empty:hidden">
        {mode && <Badge variant="outline" shape="chip" className="tracking-wide">{mode.toUpperCase()}</Badge>}
        {modelLabel && <span className="inline-flex min-w-0 items-center gap-1">
          <Cpu className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{modelLabel}
        </span>}
        {worker.commits_ahead != null && (worker.commits_ahead > 0 || worker.status !== "merged") && (
          <span className="inline-flex items-center gap-1 tabular-nums">
            <GitCommitHorizontal className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{worker.commits_ahead} 提交
          </span>
        )}
        {row.tokens != null && (tokenDetails ? (
          <Tooltip>
            <TooltipTrigger render={
              <span tabIndex={0} className={cn("inline-flex cursor-help items-center gap-1 rounded-sm tabular-nums", focusRing)} />
            }>
              <Coins className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{fmtTokens(row.tokens)} tok
            </TooltipTrigger>
            <TooltipContent className="whitespace-pre-line tabular-nums">{tokenDetails}</TooltipContent>
          </Tooltip>
        ) : (
          <span className="inline-flex items-center gap-1 tabular-nums">
            <Coins className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{fmtTokens(row.tokens)} tok
          </span>
        ))}
        {sessionId && <SessionButton id={sessionId} />}
        {canInspect && <Button variant={showDiff ? "secondary" : "outline"} size="xs" aria-expanded={showDiff}
          className="ml-auto" onClick={() => setShowDiff(v => !v)}>
          <FileCode2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{showDiff ? "收起变更" : "查看变更"}
        </Button>}
      </div>
      {!row.turns.some(turn => turn.dispatch || turn.done) && (
        <p className="text-xs text-muted-foreground">暂无派工单或汇报记录</p>
      )}
      {row.turns.map((turn, index) => (
        <div key={turn.runId || turn.dispatch?.event_id || turn.done?.event_id || row.key} className="mt-3 empty:hidden">
          {row.turns.length > 1 && (
            <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
              {turn.roundNum != null ? `第 ${turn.roundNum} 轮` : `第 ${index + 1} 次执行`} · {turnPurpose(turn, row.turns[index - 1], index)} · {turnResult(turn)}
              <span className="h-px flex-1 bg-[var(--rule)]" />
            </div>
          )}
          <TurnDetail event={turn.dispatch} role="dispatch" />
          <TurnDetail event={turn.done} role="done" />
          <TurnActions turn={turn} task={task} revision={revision} />
        </div>
      ))}
      {canInspect && showDiff && row.inspectRunId && (
        <div className="mt-3 border-t border-[var(--rule)]">
          <FileDiffWorkbench key={row.inspectRunId} task={task} files={row.files} runId={row.inspectRunId}
            openBasePath={workerOpenBasePath(worker)}
            diffStat={worker.diff_stat}
            revision={row.isRunning && liveRun?.updated_at ? `${revision}/${liveRun.updated_at}` : revision}
            live={row.isRunning} />
        </div>
      )}
    </CollapsibleContent>
  </Collapsible>;
}

function BatchStatus({ batch }: { batch: WorkerBatchEntry }): JSX.Element {
  const count = batch.workers.length;
  if (batch.isRunning) return (
    <Badge tone="blue" className="gap-1.5">
      <Loader2 className="size-3 shrink-0 animate-spin motion-reduce:animate-none" strokeWidth={2} aria-hidden="true" />
      运行中 {batch.runningCount}/{count}
    </Badge>
  );
  if (batch.mergedCount === count) return <Badge tone="green">{batch.mergedCount}/{count} · 已合并</Badge>;
  return <>
    <Badge tone={batch.blockedCount > 0 ? "amber" : "green"}>已完成 {batch.completedCount}/{count}</Badge>
    {batch.mergedCount > 0 && <Badge tone="green">已合并 {batch.mergedCount}</Badge>}
    {batch.blockedCount > 0 && <Badge tone="red">受阻 {batch.blockedCount}</Badge>}
  </>;
}

function BatchProgress({ batch }: { batch: WorkerBatchEntry }): JSX.Element {
  const count = batch.workers.length;
  return <>
    <Progress value={batch.completedCount} max={count} aria-label={`多路协同开发进度：已完成 ${batch.completedCount}/${count}`}
      trackClassName="h-1.5 bg-[color-mix(in_srgb,var(--blue)_12%,var(--muted))]" />
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
      <span>已完成 {batch.completedCount}/{count}</span>
      {batch.totalDurationSec != null && <Tooltip>
        <TooltipTrigger render={<span tabIndex={0} className={cn(
          "inline-flex cursor-help items-center gap-1 rounded-sm", focusRing,
        )} />}>
          <Clock3 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{fmtDuration(batch.totalDurationSec)}
        </TooltipTrigger>
        <TooltipContent>
          累计执行 {fmtDuration(batch.totalDurationSec)}
          {batch.maxWorkerDurationSec != null && count > 1 && ` · 最长单路 ${fmtDuration(batch.maxWorkerDurationSec)}`}
        </TooltipContent>
      </Tooltip>}
      {batch.totalTokens != null && <span className="inline-flex items-center gap-1">
        <Coins className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{fmtTokens(batch.totalTokens)} tok
      </span>}
      {(batch.totalFileCount > 0 || batch.totalAdded != null) && <span className="inline-flex items-center gap-1">
        <FileCode2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{batch.totalFileCount} 个文件
        <Delta added={batch.totalAdded} deleted={batch.totalDeleted} />
      </span>}
    </div>
  </>;
}

export function WorkerBatchNode({ batch, task, revision, resetKey, backfilling }: WorkerBatchNodeProps): JSX.Element {
  const listRef = useListMotion({
    mode: "worker", scopeId: `worker-batch:${task.workspace_key}:${task.task_id}:${batch.id}`,
    resetKey, suppress: backfilling,
  });
  return <Card role="region" aria-label={batch.title} className={cn(
    "overflow-hidden bg-card shadow-[var(--shadow)]",
    batch.isRunning ? "border-[color:color-mix(in_srgb,var(--blue)_42%,var(--border))]" : "border-border",
  )}>
    <CardHeader className="gap-1.5 px-3.5 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <h3 className="m-0 text-[14px] font-semibold leading-snug text-foreground">{batch.title}</h3>
          <BatchStatus batch={batch} />
        </div>
        {batch.isRunning ? (
          batch.earliestRunningEpoch != null && <LiveElapsed startedEpoch={batch.earliestRunningEpoch}
            className="rounded-md bg-[color-mix(in_srgb,var(--blue)_9%,var(--surface))] px-2 py-0.5 text-xs text-foreground" />
        ) : batch.timestamp && (
          <time dateTime={batch.timestamp} title={batch.timestamp} className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {fmtShortTime(batch.timestamp)}
          </time>
        )}
      </div>
      <BatchProgress batch={batch} />
    </CardHeader>
    <div ref={listRef} className="divide-y divide-[var(--rule)] border-t border-[var(--rule)]">
      {batch.workers.map((row, index) => <WorkerRow key={row.key} row={row} index={index} task={task} revision={revision} />)}
    </div>
  </Card>;
}
