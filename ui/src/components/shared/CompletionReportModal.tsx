import { useRef, type ReactNode } from "react";
import { CircleCheck, FileCode2, GitBranch, Users } from "lucide-react";
import { Delta } from "@/components/files/FileListView";
import { workerStatus } from "@/components/timeline/WorkerLanes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { acceptedFileTotals, taskFiles } from "@/domain/files/changes";
import { useStageDocument, type TaskArchive } from "@/hooks/useStageModals";
import { consumedTokens, exactTokens, fmtDuration, fmtTokens, sumConsumedTokens } from "@/lib/format";
import { reducedMotion } from "@/lib/utils";
import type { TaskRecord, Worker } from "@/schemas/dashboard";
import { CopyButton, Notice } from "./Feedback";
import { MarkdownView } from "./MarkdownView";

interface StageDialogProps {
  title: string;
  badge: ReactNode;
  meta: ReactNode;
  decoration?: ReactNode;
  document: ReturnType<typeof useStageDocument>;
  label: string;
  children?: ReactNode;
  footer: ReactNode;
  onClose: () => void;
}

/** 两个阶段共用正文、复制来源和降级提示，初始焦点避开审批操作。 */
export function StageDialog({ title, badge, meta, decoration, document, label, children, footer, onClose }: StageDialogProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent initialFocus={heading}
      className="max-h-[calc(100dvh-2rem)] max-w-2xl gap-0 overflow-hidden p-0 [overflow-wrap:anywhere]">
      <DialogHeader className="relative isolate max-h-[35dvh] shrink-0 gap-2 overflow-y-auto border-b p-4">
        {decoration}
        <div className="flex items-center pr-7">{badge}</div>
        <DialogTitle ref={heading} tabIndex={-1} className="text-base leading-snug outline-none">{title}</DialogTitle>
        {meta}
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        {document.loading ? <Notice loading={`正在读取完整${label}`} /> : <>
          {document.retry && <div role="alert" className="wrap px-4 pt-3 text-[var(--red)]">
            未能读取完整{label}<Button size="sm" variant="outline" onClick={document.retry}>重试</Button>
          </div>}
          {document.fallback && <p className="px-4 pt-3 text-xs text-muted-foreground">
            {document.text ? `完整${label}暂不可用，以下为任务摘要。` : `暂无${label}正文或任务摘要。`}
          </p>}
          {document.text && <MarkdownView text={document.text} />}
          {children}
        </>}
      </div>
      <DialogFooter className="max-h-[42dvh] shrink-0 overflow-y-auto border-t px-4 py-3">
        {footer}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function Celebration(): JSX.Element {
  return <div className="report-confetti pointer-events-none absolute inset-0 -z-10 overflow-hidden" aria-hidden="true">
    {["left", "right"].map(side => <svg key={side} viewBox="0 0 180 140" className={side}>
      <g fill="none" strokeWidth="3" strokeLinecap="round">
        <path stroke="var(--blue)" d="M17 53q19 -14 9 -20t6 16q9 13 19 3" />
        <path stroke="var(--green)" d="M94 10q-3 20 8 16t-2 -9q-12 -4 8 23" />
        <path stroke="var(--amber)" d="M61 73l8 4m-34 14l-5 8m112 -67l6 -5" />
      </g>
      <g fill="var(--amber)">
        <path d="M65 10q1 11 11 12q-10 1 -11 12q-1 -11 -11 -12q10 -1 11 -12" />
        <circle cx="89" cy="61" r="3" />
        <path fill="var(--cyan)" d="M127 55l3 7 7 3-7 3-3 7-3-7-7-3 7-3zM48 114l5 -7 5 7-5 7z" />
        <circle fill="var(--blue)" cx="21" cy="71" r="3" />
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
  return <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-2 text-xs tabular-nums text-muted-foreground min-[640px]:grid-cols-4 [&_dd]:m-0 [&_dd]:text-sm [&_dd]:font-semibold [&_dd]:text-foreground">
    <div><dt>分支</dt><dd className="font-mono">{task.git_branch || "未记录"}</dd></div>
    <div><dt>总耗时</dt><dd>{fmtDuration(seconds)}</dd></div>
    <div><dt>总消耗 Token</dt><dd title={exactTokens(tokens)}>{fmtTokens(tokens)}</dd></div>
    <div><dt>已采纳改动文件数</dt><dd className="flex flex-wrap items-center gap-x-2">
      {totals.count}<Delta added={totals.added} deleted={totals.deleted} />
    </dd></div>
  </dl>;
}

function WorkerSummary({ workers }: { workers: Worker[] }) {
  return <section className="border-t px-4 py-3">
    <h3 className="mb-1 flex items-center gap-2"><Users className="size-4" aria-hidden="true" />协作工人交付摘要</h3>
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

export function CompletionReportModal({ task, archive, celebrate, onClose, onOpenFiles }: {
  task: TaskRecord; archive?: TaskArchive; celebrate: boolean; onClose: () => void; onOpenFiles?: () => void;
}): JSX.Element {
  const document = useStageDocument(task, "completed", archive);
  const totals = acceptedFileTotals(task);
  const animated = celebrate && !reducedMotion();
  return <StageDialog title={task.title} document={document} label="总汇报" onClose={onClose}
    decoration={animated && <Celebration />}
    badge={<Badge tone="green" className="gap-1.5 py-1">
      <CircleCheck className={animated ? "report-emblem size-4" : "size-4"} aria-hidden="true" />任务已交付
    </Badge>}
    meta={<ReportMetrics task={task} totals={totals} />}
    footer={<>
      <CopyButton text={document.text} label="总汇报" className="mr-auto">复制总汇报</CopyButton>
      {onOpenFiles && totals.count > 0 && <Button size="sm" variant="outline" onClick={() => {
        onClose();
        onOpenFiles();
      }}><FileCode2 aria-hidden="true" />查看改动文件</Button>}
      <Button size="sm" onClick={onClose}>关闭</Button>
    </>}>
    {!!task.workers?.length && <WorkerSummary workers={task.workers} />}
  </StageDialog>;
}
