import { useRef, useState, type ReactNode } from "react";
import { Clock3, Coins, FileCode2, GitBranch, Users } from "lucide-react";
import { Delta } from "@/components/files/FileListView";
import { workerStatus } from "@/components/timeline/WorkerLanes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { acceptedFileTotals, taskFiles } from "@/domain/files/changes";
import { useStageDocument, type TaskArchive } from "@/hooks/useStageModals";
import { consumedTokens, exactTokens, fmtDuration, fmtTokens, sumConsumedTokens } from "@/lib/format";
import { cn, reducedMotion } from "@/lib/utils";
import type { TaskRecord, Worker } from "@/schemas/dashboard";
import { CopyButton, Notice } from "./Feedback";
import { MarkdownView } from "./MarkdownView";

interface StageDialogProps {
  title: string;
  stamp: "待批准" | "已交付";
  meta: ReactNode;
  celebrate?: boolean;
  document: ReturnType<typeof useStageDocument>;
  label: string;
  children?: ReactNode;
  footer: (close: () => void) => ReactNode;
  onClose: () => void;
}

/** 两个阶段共用正文、复制来源和降级提示，初始焦点避开审批操作。 */
export function StageDialog({ title, stamp, meta, celebrate, document, label, children, footer, onClose }: StageDialogProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(true);
  return <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={visible => { if (!visible) onClose(); }}>
    <DialogContent initialFocus={heading}
      className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-24px)] max-w-[min(1040px,calc(100vw-24px))] gap-0 overflow-hidden p-0 [overflow-wrap:anywhere]">
      <DialogHeader className="relative isolate max-h-[35dvh] shrink-0 gap-2 overflow-y-auto border-b p-4">
        {celebrate && <Celebration />}
        <DialogTitle ref={heading} tabIndex={-1}
          className="mr-2 min-h-7 shrink-0 pr-32 text-base leading-snug outline-none max-[480px]:pr-24">{title}</DialogTitle>
        <span data-tone={stamp === "待批准" ? "amber" : "green"} className={cn(
          "pointer-events-none absolute right-12 top-3 -rotate-[8deg] select-none whitespace-nowrap rounded-md",
          "border-[3px] border-double border-current bg-[var(--tint)] px-2 py-0.5 text-sm font-bold leading-5 tracking-[0.18em] text-[var(--accent-text)]",
          "max-[480px]:right-10 max-[480px]:top-2.5 max-[480px]:px-0.5 max-[480px]:text-xs",
          celebrate && "report-stamp",
        )}>{stamp}</span>
        {meta}
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        {document.loading ? <Notice loading={`正在加载完整${label}`} /> : <>
          {document.retry && <div role="alert" className="wrap px-4 pt-3 text-[var(--red)]">
            完整{label}没加载出来<Button size="sm" variant="outline" onClick={document.retry}>重试</Button>
          </div>}
          {document.fallback && <p className="px-4 pt-3 text-xs text-muted-foreground">
            {document.text ? `完整${label}暂时没拉到，先给你看简要说明。` : `暂时还没有${label}内容。`}
          </p>}
          {document.text && <MarkdownView text={document.text} />}
          {children}
        </>}
      </div>
      <DialogFooter className="max-h-[42dvh] shrink-0 overflow-y-auto border-t px-4 py-3">
        {footer(() => setOpen(false))}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function Celebration(): JSX.Element {
  return <div className="report-confetti pointer-events-none absolute inset-0 -z-10 overflow-hidden" aria-hidden="true">
    {["left", "center-left", "center-right", "right"].map(side =>
      <svg key={side} viewBox="0 0 200 120" className={side}>
        <g fill="var(--amber)">
          <path fill="none" stroke="var(--blue)" strokeWidth="2.5" strokeLinecap="round" d="M18 24q19 -14 9 -20t6 16q9 13 19 3" />
          <path d="M102 45l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z" />
          <path fill="var(--teal)" d="M158 12l6 7-4 3-6-7z" />
          <circle fill="var(--red)" cx="56" cy="69" r="3" />
        </g>
        <g fill="var(--cyan)">
          <path fill="none" stroke="var(--green)" strokeWidth="2.5" strokeLinecap="round" d="M174 41q-3 20 8 16t-2 -9q-12 -4 8 23" />
          <path d="M75 8q1 10 10 11-9 1-10 11-1-10-10-11 9-1 10-11" />
          <path fill="var(--amber)" d="M28 47l8 4-2 4-8-4zm99 23 5-7 4 3-5 7z" />
          <circle fill="var(--blue)" cx="124" cy="24" r="3" />
        </g>
      </svg>)}
  </div>;
}

function ReportMetrics({ task, totals }: { task: TaskRecord; totals: ReturnType<typeof acceptedFileTotals> }) {
  const durations = task.model_usage.filter(row => row.actor === "codex" && row.duration_sec != null);
  const seconds = task.wall_duration_sec ?? task.total_codex_sec
    ?? (durations.length ? durations.reduce((sum, row) => sum + (row.duration_sec ?? 0), 0) : undefined);
  const tokens = task.model_usage.some(row => consumedTokens(row) != null)
    ? sumConsumedTokens(task.model_usage) : task.total_tokens || undefined;
  const tokenTooltip = exactTokens(tokens);
  const label = "inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-muted-foreground";
  return <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-2 text-xs tabular-nums text-muted-foreground
    min-[640px]:grid-cols-[minmax(0,1.55fr)_repeat(3,minmax(0,1fr))] [&_dd]:m-0 [&_dd]:text-sm [&_dd]:font-semibold [&_dd]:text-foreground">
    <div className="min-w-0">
      <dt className={label}><GitBranch className="size-3.5 shrink-0" aria-hidden="true" />分支</dt>
      <dd>{task.git_branch ? <Tooltip>
        <TooltipTrigger delay={200} title={task.git_branch}
          render={<span tabIndex={0} className="block truncate font-mono cursor-help" />}>
          {task.git_branch}
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start" className="font-mono">
          <span className="break-all">{task.git_branch}</span>
        </TooltipContent>
      </Tooltip> : "未记录"}</dd>
    </div>
    <div className="min-w-0">
      <dt className={label}><Clock3 className="size-3.5 shrink-0" aria-hidden="true" />总耗时</dt>
      <dd className="whitespace-nowrap">{fmtDuration(seconds)}</dd>
    </div>
    <div className="min-w-0">
      <dt className={label}><Coins className="size-3.5 shrink-0" aria-hidden="true" />总消耗 Token</dt>
      <dd>{tokenTooltip ? <Tooltip>
        <TooltipTrigger delay={200} aria-label={tokenTooltip} render={<span tabIndex={0} className="cursor-help" />}>
          {fmtTokens(tokens)}
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start" className="tabular-nums">{tokenTooltip}</TooltipContent>
      </Tooltip> : fmtTokens(tokens)}</dd>
    </div>
    <div className="min-w-0">
      <dt className={label}><FileCode2 className="size-3.5 shrink-0" aria-hidden="true" />改动文件</dt>
      <dd className="flex items-center gap-x-2 whitespace-nowrap">
        {totals.count}<Delta added={totals.added} deleted={totals.deleted} />
      </dd>
    </div>
  </dl>;
}

function WorkerSummary({ workers }: { workers: Worker[] }) {
  return <section className="border-t px-4 py-3">
    <h3 className="mb-1 flex items-center gap-2"><Users className="size-4" aria-hidden="true" />本次参与的 Codex 工人</h3>
    {workers.map(worker => {
      const status = workerStatus({ worker, isRunning: worker.status === "running" });
      const branch = worker.worktree_branch || worker.branch;
      return <div key={worker.worker_id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-xs text-muted-foreground">
        <strong className="text-[13px] text-foreground">{worker.worker_label || worker.worker_id}</strong>
        <Badge tone={status.tone}>{status.label}</Badge>
        {branch && <span className="inline-flex min-w-0 items-center gap-1 font-mono">
          <GitBranch className="size-3" aria-hidden="true" />{branch}
        </span>}
        <span className="ml-auto tabular-nums">
          {worker.commits_ahead != null && `${worker.commits_ahead} 提交 · `}{taskFiles(worker).length} 文件
        </span>
      </div>;
    })}
  </section>;
}

export function CompletionReportModal({ task, archive, onClose, onOpenFiles }: {
  task: TaskRecord; archive?: TaskArchive; celebrate: boolean; onClose: () => void; onOpenFiles?: () => void;
}): JSX.Element {
  const document = useStageDocument(task, "completed", archive);
  const totals = acceptedFileTotals(task);
  const animated = !reducedMotion();
  return <StageDialog title={task.title} document={document} label="总汇报" onClose={onClose}
    stamp="已交付" celebrate={animated}
    meta={<ReportMetrics task={task} totals={totals} />}
    footer={close => <>
      <CopyButton text={document.text} label="总汇报" className="mr-auto">复制总汇报</CopyButton>
      {onOpenFiles && totals.count > 0 && <Button size="sm" variant="outline" onClick={() => {
        close();
        onOpenFiles();
      }}><FileCode2 aria-hidden="true" />查看改动文件</Button>}
      <Button size="sm" onClick={close}>关闭</Button>
    </>}>
    {!!task.workers?.length && <WorkerSummary workers={task.workers} />}
  </StageDialog>;
}
