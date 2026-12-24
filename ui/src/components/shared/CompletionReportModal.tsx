import { useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, CheckCircle2, Clock3, Coins, FileCode2, FileText, GitBranch, GitCommitHorizontal,
  Layers, ShieldCheck, Users, type LucideIcon,
} from "lucide-react";
import stampDelivered from "@/assets/stamps/stamp-delivered.webp";
import stampPending from "@/assets/stamps/stamp-pending.webp";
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
import { inline, MarkdownView } from "./MarkdownView";

interface StageDialogProps {
  title: string;
  eyebrow?: string;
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
export function StageDialog({ title, eyebrow, stamp, meta, celebrate, document, label, children, footer, onClose }: StageDialogProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(true);
  return <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={visible => { if (!visible) onClose(); }}>
    <DialogContent initialFocus={heading}
      className="stage-dialog max-h-[calc(100dvh-2rem)] w-[calc(100vw-24px)] max-w-[min(1040px,calc(100vw-24px))] gap-0 overflow-hidden p-0 [overflow-wrap:anywhere]">
      <DialogHeader className="relative isolate max-h-[35dvh] shrink-0 gap-3 overflow-y-auto border-b p-4">
        {celebrate && <Celebration />}
        <div className="relative flex min-h-[56px] shrink-0 flex-col justify-center pr-28 max-[480px]:mr-3 max-[480px]:min-h-[48px] max-[480px]:pr-20">
          {eyebrow && <span className="text-xs font-medium tracking-wider text-muted-foreground">{eyebrow}</span>}
          <DialogTitle ref={heading} tabIndex={-1} className="text-base leading-snug outline-none">{title}</DialogTitle>
        </div>
        <img src={stamp === "待批准" ? stampPending : stampDelivered} alt={stamp} draggable={false}
          className={cn(
            "pointer-events-none absolute right-11 top-2 z-10 size-[66px] -rotate-[10deg] select-none opacity-95",
            "max-[480px]:right-9 max-[480px]:[--stamp-shift:-9px] max-[480px]:top-2 max-[480px]:size-[52px]",
            celebrate && "report-stamp",
          )} />
        {meta}
      </DialogHeader>
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain bg-muted/25 p-4 dark:bg-muted/15">
        {document.loading ? <Notice loading={`正在加载完整${label}`} /> : <>
          {document.retry && <div role="alert" className="wrap text-[var(--red)]">
            完整{label}没加载出来<Button size="sm" variant="outline" onClick={document.retry}>重试</Button>
          </div>}
          {document.fallback && <p className="text-xs text-muted-foreground">
            {document.text ? `完整${label}暂时没拉到，先给你看简要说明。` : `暂时还没有${label}内容。`}
          </p>}
          {document.text && (stamp === "已交付" ? <StructuredReport text={document.text} /> :
            <div className="stage-prose rounded-xl border border-border/80 bg-card"><MarkdownView text={document.text} /></div>)}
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
  const label = "flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground";
  const icon = "size-3.5 shrink-0 text-muted-foreground";
  const value = "m-0 mt-0.5 text-[13.5px] font-semibold text-foreground";
  return <dl className="m-0 grid shrink-0 grid-cols-2 overflow-hidden rounded-lg border border-border/80 bg-muted/35 tabular-nums
    min-[640px]:grid-cols-[minmax(0,1.65fr)_repeat(3,minmax(0,1fr))]">
    <div className="min-w-0 px-3 py-2">
      <dt className={label}><GitBranch className={icon} aria-hidden="true" />分支</dt>
      <dd className={value}>{task.git_branch ? <BranchName branch={task.git_branch} /> : "未记录"}</dd>
    </div>
    <div className="min-w-0 px-3 py-2 border-l">
      <dt className={label}><Clock3 className={icon} aria-hidden="true" />总耗时</dt>
      <dd className={value}>{fmtDuration(seconds)}</dd>
    </div>
    <div className="min-w-0 px-3 py-2 border-t min-[640px]:border-l min-[640px]:border-t-0">
      <dt className={label}><Coins className={icon} aria-hidden="true" />总消耗 Token</dt>
      <dd className={value}>{tokenTooltip ? <Tooltip>
        <TooltipTrigger delay={200} aria-label={tokenTooltip} render={<span tabIndex={0} className="cursor-help" />}>
          {fmtTokens(tokens)}
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start" className="tabular-nums">{tokenTooltip}</TooltipContent>
      </Tooltip> : fmtTokens(tokens)}</dd>
    </div>
    <div className="min-w-0 px-3 py-2 border-l border-t min-[640px]:border-t-0">
      <dt className={label}><FileCode2 className={icon} aria-hidden="true" />改动文件</dt>
      <dd className={cn(value, "flex flex-wrap items-center gap-x-2")}>
        {totals.count}<Delta added={totals.added} deleted={totals.deleted} />
      </dd>
    </div>
  </dl>;
}

export function BranchName({ branch }: { branch: string }) {
  return <Tooltip>
    <TooltipTrigger delay={200} title={branch}
      render={<span tabIndex={0} className="block truncate font-mono cursor-help" />}>
      {branch}
    </TooltipTrigger>
    <TooltipContent side="bottom" align="start" className="font-mono">
      <span className="break-all">{branch}</span>
    </TooltipContent>
  </Tooltip>;
}

const card = "overflow-hidden rounded-xl border border-border/80 bg-card shadow-[0_1px_2px_rgba(15,23,42,0.03)]";

function ReportCard({ title, icon: Icon, color = "text-muted-foreground", count, children }: {
  title: string; icon: LucideIcon; color?: string; count?: string; children: ReactNode;
}) {
  return <section className={card}>
    <header className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-4 py-2.5">
      <h3 className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-foreground">
        <Icon className={cn("size-4 shrink-0", color)} aria-hidden="true" />
        <span>{inline(title)}</span>
      </h3>
      {count && <Badge variant="secondary">{count}</Badge>}
    </header>
    {children}
  </section>;
}

function reportSections(text: string) {
  const sections = [{ title: "", lines: [] as string[] }];
  let fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    const heading = !fenced && /^##\s+(\S.*)/.exec(line);
    if (heading) sections.push({ title: heading[1].trim(), lines: [] });
    else sections[sections.length - 1].lines.push(line);
  }
  return sections;
}

const sectionStyles = {
  delivery: { icon: CheckCircle2, color: "text-[var(--green)]" },
  verification: { icon: ShieldCheck, color: "text-[var(--blue)]" },
  changes: { icon: Layers },
  trace: { icon: GitCommitHorizontal },
  custom: { icon: FileText },
};

function sectionKind(title: string): keyof typeof sectionStyles {
  switch (title) {
    case "这次完成了什么": case "交付结论":
      return "delivery";
    case "验证与注意事项": case "怎么验证的": case "独立验收证据": case "还要注意什么":
    case "审查时发现了什么": case "交叉审查与返工": case "风险、清理与下一步":
      return "verification";
    case "关键改动": case "改了哪些地方": case "改动清单":
      return "changes";
    case "追溯与回滚": case "如何查记录和回滚":
      return "trace";
    default:
      return "custom";
  }
}

function reportItems(lines: string[]) {
  const items: { lead: string; details: string[] }[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const bullet = /^(?:[-*+]|\d+[.)])\s+(.+)/.exec(line);
    if (bullet) items.push({ lead: bullet[1].trim(), details: [] });
    else if (items.length && /^\s/.test(line)) items[items.length - 1].details.push(line);
    else return [];
  }
  return items;
}

function ItemText({ text }: { text: string }) {
  const parts = /^\*\*(.+?)\*\*\s*[:：]\s*(.+)$/.exec(text);
  if (!parts) return <div className="text-[13.5px] leading-relaxed text-foreground">{inline(text)}</div>;
  return <div className={parts[2].length > 20 ? "flex flex-col gap-0.5" : "flex flex-wrap items-baseline gap-x-2"}>
    <strong className="text-[13.5px] font-semibold text-foreground">{inline(parts[1])}</strong>
    <span className="text-[13px] leading-relaxed text-muted-foreground">{inline(parts[2])}</span>
  </div>;
}

function traceRows(lines: string[]) {
  const rows = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const pair = line.trim().replace(/^[-*+]\s+/, "").match(/^([^：:]+?)\s*[:：]\s*(.+)$/);
    if (!pair) return;
    const [, label, value] = pair;
    const codes = value.match(/`[^`]+`/g);
    const token = codes?.length === 1 ? codes[0].slice(1, -1) : /^[\w./-]+$/.test(value) ? value : undefined;
    rows.push(<div key={rows.length} className="flex items-center gap-2 px-4 py-2">
      <dt className="w-24 shrink-0 text-xs font-medium text-muted-foreground">{inline(label)}</dt>
      <dd className="m-0 min-w-0 flex-1 select-text font-mono text-xs leading-relaxed text-foreground">{inline(value)}</dd>
      {token && <dd className="m-0"><CopyButton label={label.replace(/[`*]/g, "")} text={token} /></dd>}
    </div>);
  }
  if (rows.length) return <dl className="m-0 divide-y divide-border/50">{rows}</dl>;
}

function ReportSection({ title, lines }: { title: string; lines: string[] }) {
  const kind = sectionKind(title);
  const style = sectionStyles[kind];
  const trace = kind === "trace";
  const items = trace || kind === "custom" ? [] : reportItems(lines);
  if (!items.length) return <ReportCard title={title} {...style}>
    {(trace ? traceRows(lines) : undefined) ??
      <div className="px-4 py-3"><MarkdownView compact text={lines.join("\n")} /></div>}
  </ReportCard>;

  const last = items[items.length - 1];
  const branch = kind === "delivery" && items.length > 1 && !last.details.length
    && /^(?:\*\*)?(?:分支(?=\*\*|[：:\s`])|改动在|`[^`]+`[，,].*(?:提交|main|[a-f\d]{7}))/i.test(last.lead)
    ? items.pop()?.lead : undefined;
  return <ReportCard title={title} {...style} count={`${items.length} 项`}>
    <div className="divide-y divide-border/50">
      {items.map(({ lead, details }, index) => {
        const warning = kind === "verification" && /未验证|风险|注意|失败|跳过|待确认|尚未|残留|阻塞/.test([lead, ...details].join("\n"));
        return <div key={index} data-tone={warning ? "amber" : undefined}
          className={cn("flex items-start gap-2.5 px-4 py-2.5", warning && "bg-[var(--tint)]")}>
          {kind === "changes" ? <FileCode2 className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            : warning ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--amber)]" aria-hidden="true" />
            : <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[var(--green)]" aria-hidden="true" />}
          <div className="min-w-0 flex-1">
            <ItemText text={lead} />
            {!!details.length && <div className="mt-1 text-muted-foreground"><MarkdownView compact text={details.join("\n")} /></div>}
          </div>
        </div>;
      })}
    </div>
    {branch && <footer className="flex items-center gap-1.5 border-t border-border/60 bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
      <GitBranch className="size-3.5 shrink-0" aria-hidden="true" /><span>{inline(branch)}</span>
    </footer>}
  </ReportCard>;
}

function StructuredReport({ text }: { text: string }) {
  const [preamble, ...sections] = reportSections(text);
  const intro = sections.length ? preamble.lines.join("\n") : text;
  return <>
    {intro.trim() && <div className={card}><MarkdownView text={intro} /></div>}
    {sections.map((section, index) => <ReportSection key={index} {...section} />)}
  </>;
}

function WorkerSummary({ workers }: { workers: Worker[] }) {
  return <ReportCard title="本次参与的 Codex 工人" icon={Users} count={`${workers.length} 名`}>
    <div className="divide-y divide-border/50">
      {workers.map(worker => {
        const status = workerStatus({ worker, isRunning: worker.status === "running" });
        const branch = worker.worktree_branch || worker.branch;
        return <div key={worker.worker_id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2.5 text-xs text-muted-foreground">
          <strong className="text-[13px] text-foreground">{worker.worker_label || worker.worker_id}</strong>
          <Badge tone={status.tone}>{status.label}</Badge>
          {branch && <span className="inline-flex min-w-0 flex-auto basis-32 items-center gap-1">
            <GitBranch className="size-3 shrink-0" aria-hidden="true" /><BranchName branch={branch} />
          </span>}
          <span className="ml-auto tabular-nums">
            {worker.commits_ahead != null && `${worker.commits_ahead} 提交 · `}{taskFiles(worker).length} 文件
          </span>
        </div>;
      })}
    </div>
  </ReportCard>;
}

export function CompletionReportModal({ task, archive, onClose, onOpenFiles }: {
  task: TaskRecord; archive?: TaskArchive; celebrate: boolean; onClose: () => void; onOpenFiles?: () => void;
}): JSX.Element {
  const document = useStageDocument(task, "completed", archive);
  const totals = acceptedFileTotals(task);
  const animated = !reducedMotion();
  return <StageDialog title={task.title} document={document} label="总汇报" onClose={onClose}
    eyebrow="交付总汇报" stamp="已交付" celebrate={animated}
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
