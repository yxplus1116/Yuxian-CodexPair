import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle, ArrowDownWideNarrow, ArrowUpNarrowWide, CheckCircle2, Clock3, Coins, Cpu,
  FileCode2, GitBranch, GitCommitHorizontal, Loader2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { taskFiles } from "@/domain/files/changes";
import { useListMotion } from "@/hooks/useListMotion";
import { cn, focusRing, reducedMotion } from "@/lib/utils";
import { EventActions } from "./ArtifactModal";
import { CodexLogo } from "@/components/shell/BrandLogos";
import { isDeliveryCompleted, timelineActor } from "./timelineActors";
import { buildTimelineEntries } from "@/domain/timeline/entries";
import type { LiveRun, LiveStatus, TaskRecord, TimelineEvent } from "@/schemas/dashboard";
import {
  consumedTokens, fmtDuration, fmtShortTime, fmtTokens, phases, shortBranchName, structuredStatusMeta, usageTitle,
} from "@/lib/format";
import { TimelineOverviewTrigger } from "./TimelineOverview";
import { EventDetail } from "./EventDetail";
import { SessionButton } from "@/components/shared/Feedback";
import { LiveElapsed, WorkerAvatar, WorkerBatchNode } from "./WorkerLanes";

/** 轮次元数据保持单行高度，只有确实提供计量或退出码时才显示相应字段 */
function EventMeta({ event }: { event: TimelineEvent }): JSX.Element {
  const usage = event.token_usage;
  const tokens = consumedTokens(usage);
  const status = event.structured_status?.trim();
  const result = status && structuredStatusMeta(status);
  const success = event.exit_code === 0;
  const Result = success ? CheckCircle2 : AlertCircle;
  const model = [event.model, event.effort].filter(Boolean).join(" · ");
  return <div className="wrap event-meta">
    {event.mode && <Badge variant="secondary" shape="chip" className="tracking-wide">{event.mode.toUpperCase()}</Badge>}
    {result && <Badge tone={result.tone} title={status}><span className="truncate">{result.label}</span></Badge>}
    {event.duration_sec != null && <span><Clock3 strokeWidth={1.75} />{fmtDuration(event.duration_sec)}</span>}
    {tokens != null && (usage ? (
      <Tooltip>
        <TooltipTrigger render={
          <span tabIndex={0} className={cn("cursor-help rounded-sm", focusRing)} />
        }>
          <Coins strokeWidth={1.75} />{fmtTokens(tokens)} tok
        </TooltipTrigger>
        <TooltipContent className="whitespace-pre-line tabular-nums">{usageTitle(usage, model || undefined)}</TooltipContent>
      </Tooltip>
    ) : <span><Coins strokeWidth={1.75} />{fmtTokens(tokens)} tok</span>)}
    {model && <span className="round-model" title={model}><Cpu strokeWidth={1.75} /><b>{model}</b></span>}
    {/* 成功退出也可能在等待澄清，非零退出时仍展示进程错误 */}
    {event.exit_code != null && (!success || !result) && <Badge variant="secondary" shape="chip">
      <Result strokeWidth={1.75} data-tone={success ? "green" : "red"} className="text-[var(--accent-text)]" />
      {success ? "成功" : `失败 (exit ${event.exit_code})`}
    </Badge>}
    {event.session_id && <SessionButton id={event.session_id} />}
  </div>;
}

function LiveRunNode({ run, title, task, fileCount, onOpenFiles }: {
  run: LiveRun;
  title: string;
  task?: TaskRecord | null;
  fileCount: number;
  onOpenFiles?: () => void;
}): JSX.Element {
  const phaseMeta = run.phase && run.phase !== "idle" ? phases[run.phase] : undefined;
  const model = run.model || task?.codex_model;
  const effort = run.effort || run.effort_override || task?.effort_override || task?.codex_effort;
  const modelLabel = [model, effort].filter(Boolean).join(" · ");
  const branch = (run.worktree_branch || task?.git_branch)?.trim();
  const actionText = run.last_action?.trim() || "Codex 正在执行当前任务，进度与改动将实时同步…";

  return (
    <Card role="region" aria-label={title}
      className="border-[color:color-mix(in_srgb,var(--blue)_42%,var(--border))] bg-[color-mix(in_srgb,var(--blue)_5.5%,var(--surface))] shadow-[var(--shadow)]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3.5 pt-3">
        <div className="flex min-w-0 flex-1 basis-52 flex-wrap items-center gap-1.5">
          <WorkerAvatar seed={run.worker_id || run.run_id || "codex"} status="running" />
          <strong className="truncate text-[14px] font-semibold text-foreground">{title}</strong>
          {branch && (
            <Badge variant="secondary" shape="chip" className="max-w-full font-mono text-[11.5px]" title={branch}>
              <GitBranch aria-hidden="true" className="size-3 shrink-0" />
              <span className="truncate">{shortBranchName(branch)}</span>
            </Badge>
          )}
          {run.mode && <Badge variant="secondary" shape="chip" className="tracking-wide">{run.mode.toUpperCase()}</Badge>}
          {modelLabel && (
            <Badge variant="outline" shape="chip" className="max-w-full gap-1 font-normal text-foreground" title={modelLabel}>
              <Cpu className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">{modelLabel}</span>
            </Badge>
          )}
          <Badge tone="blue" className="gap-1">
            <Loader2 className="size-3 shrink-0 animate-spin motion-reduce:animate-none" strokeWidth={2} aria-hidden="true" />
            运行中
          </Badge>
          {phaseMeta && <Badge tone={phaseMeta.tone}>{phaseMeta.label}</Badge>}
        </div>
        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2 text-xs tabular-nums">
          <LiveElapsed key={run.run_id ?? run.worker_id ?? run.started_epoch ?? "live"}
            startedEpoch={run.started_epoch} elapsedSec={run.elapsed_sec}
            className="rounded-md bg-[color-mix(in_srgb,var(--blue)_9%,var(--surface))] px-2 py-0.5 text-xs text-foreground" />
          {fileCount > 0 && onOpenFiles && task && (
            <Button variant="outline" size="xs" onClick={onOpenFiles}>
              <FileCode2 className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              查看改动文件
              <Badge variant="secondary" className="ml-0.5 px-1.5 py-0 text-[11px] tabular-nums">{fileCount}</Badge>
            </Button>
          )}
        </div>
      </div>
      <div className="mx-3.5 mb-3 mt-2 flex items-start gap-2 rounded-md border border-[color:color-mix(in_srgb,var(--blue)_18%,var(--border))] bg-[color-mix(in_srgb,var(--blue)_6%,var(--surface))] px-2.5 py-1.5 text-[13px] leading-[1.58] text-foreground">
        <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-[var(--blue)] motion-reduce:animate-none" strokeWidth={1.75} aria-hidden="true" />
        <p className="m-0 min-w-0 flex-1 break-words">{actionText}</p>
      </div>
    </Card>
  );
}

/** 同一步骤每次选择都产生新的跳转，轮询不会再次触发 */
export interface TimelineJump {
  id: string;
  nonce: number;
}

/** 实时与历史页共用排序操作，按钮文案表示当前顺序 */
interface SortProps {
  descending: boolean;
  onToggleDescending: () => void;
}

/** 窄栏缩短可见文案，读屏与悬停提示保留完整语义 */
export function TimelineSort({ descending, onToggleDescending }: SortProps): JSX.Element {
  const Sort = descending ? ArrowDownWideNarrow : ArrowUpNarrowWide;
  const label = descending ? "最新在前" : "正序查看";
  return (
    <Tooltip>
      <TooltipTrigger render={
        <Button variant="outline" size="sm"
          className="sort-events max-[600px]:gap-1 max-[600px]:px-1.5 max-[480px]:mr-0 max-[480px]:w-7 max-[480px]:px-0"
          aria-pressed={descending} aria-label={label} onClick={onToggleDescending} />
      }>
        <Sort strokeWidth={1.75} /><span className="max-[480px]:hidden">{label.slice(0, 2)}<span>{label.slice(2)}</span></span>
      </TooltipTrigger>
      <TooltipContent>{descending ? "切换到正序查看" : "切换到最新在前"}</TooltipContent>
    </Tooltip>
  );
}

/** 实时视图的入口在上方页签，历史视图在正文标题旁提供入口 */
interface TimelineProps extends Partial<SortProps> {
  task?: TaskRecord | null;
  live?: LiveStatus;
  revision: string | number;
  hideHeader?: boolean;
  backfilling?: boolean;
  jump?: TimelineJump;
  onOpenLog?: () => void;
  onOpenFiles?: () => void;
}

/** 正文默认最新在前，总览始终使用归档顺序。 */
export function TimelineList({
  task, live, revision, hideHeader, jump, backfilling,
  descending: controlled, onToggleDescending, onOpenFiles,
}: TimelineProps): JSX.Element {
  const events = task?.events ?? [];
  const entries = useMemo(() => buildTimelineEntries(task, live), [task, live]);
  const entriesRef = useRef(entries);
  useLayoutEffect(() => { entriesRef.current = entries; }, [entries]);
  const [localDescending, setLocalDescending] = useState(true);
  const descending = controlled ?? localDescending;
  const resetKey = JSON.stringify([task?.workspace_key, task?.task_id, descending]);
  const listRef = useListMotion<HTMLOListElement>({
    mode: "insert", targetSelector: ":scope > .event", resetKey, suppress: backfilling,
  });
  const [highlight, setHighlight] = useState<string>();
  const timer = useRef<number>();
  const prefix = useId();
  useEffect(() => () => window.clearTimeout(timer.current), []);

  /** 总览也可能传入批次内的原始事件 ID。轮询只更新映射，不重复触发跳转。 */
  const jumpTo = useCallback((targetId: string): void => {
    const resolvedId = entriesRef.current.find(entry => entry.id === targetId || entry.eventIds.includes(targetId))?.id ?? targetId;
    const target = document.getElementById(prefix + resolvedId);
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: reducedMotion() ? "instant" : "smooth", block: "start" });
    window.clearTimeout(timer.current);
    setHighlight(resolvedId);
    timer.current = window.setTimeout(() => setHighlight(undefined), 1400);
  }, [prefix]);
  useLayoutEffect(() => {
    if (jump) jumpTo(jump.id);
  }, [jump, jumpTo]);

  if (!entries.length) {
    return <div className="empty"><GitCommitHorizontal strokeWidth={1.75} />暂无事件记录</div>;
  }

  const ordered = descending ? [...entries].reverse() : entries;
  const fileCount = task && onOpenFiles ? taskFiles(task).length : 0;
  return <>
    {!hideHeader && <header className="timeline-heading group">
      <div className="row">
        <h3 className="row">任务时间轴<Badge variant="secondary" className="px-1.5 py-0 tabular-nums">{entries.length}</Badge></h3>
        <TimelineOverviewTrigger events={events} entries={entries} onSelectEvent={jumpTo} />
      </div>
      {entries.length >= 2 && <TimelineSort descending={descending}
        onToggleDescending={onToggleDescending ?? (() => setLocalDescending(value => !value))} />}
    </header>}

    <ol ref={listRef} className="timeline" reversed={descending}>
      {ordered.map(entry => {
        if (entry.kind !== "event") {
          return <li key={entry.id} data-motion-key={entry.id} id={prefix + entry.id} tabIndex={-1} data-highlight={highlight === entry.id}>
            <div className="actor-node" data-tone={entry.kind === "live_run" || entry.isRunning ? "blue" : "green"}>
              <CodexLogo />
            </div>
            <div className="event">
              {entry.kind === "live_run" ? (
                <LiveRunNode run={entry.run} title={entry.title} task={task} fileCount={fileCount}
                  onOpenFiles={onOpenFiles} />
              ) : task && <WorkerBatchNode batch={entry} task={task} revision={revision}
                resetKey={resetKey} backfilling={backfilling} />}
            </div>
          </li>;
        }
        const { event, title } = entry;
        const { name, icon: Icon, tone } = timelineActor(event.actor, event.kind);
        const delivered = isDeliveryCompleted(event);
        return <li key={entry.id} data-motion-key={entry.id} id={prefix + entry.id} tabIndex={-1} data-highlight={highlight === entry.id}>
          <div className="actor-node" data-tone={tone}><Icon strokeWidth={1.75} /></div>
          <div className="event">
            <div className="group flex-wrap">
              <div className="row">
                <strong data-tone={tone}>{name}</strong>
                {delivered && <Badge tone="green">已交付</Badge>}
              </div>
              <time dateTime={event.timestamp} title={event.timestamp}>{fmtShortTime(event.timestamp)}</time>
            </div>
            <h3>{title}</h3>
            <EventMeta event={event} />
            {event.detail.trim() && <EventDetail text={event.detail} />}
            {task && <EventActions event={{ ...event, title }} task={task} revision={revision}
              actor={<span className="row" data-tone={tone}><Icon strokeWidth={1.75} />{name}</span>} />}
          </div>
        </li>;
      })}
    </ol>
  </>;
}
