import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft, ChevronDown, Clock3, Coins, FileCode2, FileText, Folder, GitBranch, History, Layers,
  Repeat, Search, ShieldCheck, Timer, X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { taskFiles } from "@/domain/files/changes";
import { useListMotion } from "@/hooks/useListMotion";
import type { StageModals } from "@/hooks/useStageModals";
import { cn } from "@/lib/utils";
import { getTask } from "@/services/mcp";
import type { DashboardState, ModelUsage, Phase, TaskCard, TaskKey, TaskRecord } from "@/schemas/dashboard";
import {
  exactTokens, fmtDuration, fmtRelativeTime, fmtShortTime, fmtTokens, sumConsumedTokens,
} from "@/lib/format";
import { CodexSpecs, ModelUsagePanel } from "@/components/shared/ModelUsagePanel";
import { Notice } from "@/components/shared/Feedback";
import { CompletionReportModal } from "@/components/shared/CompletionReportModal";
import { FileChangesSection } from "@/components/files/FileDiffWorkbench";
import { DepthBadge, PhaseBadge, TaskHeading } from "@/components/shared/TaskHeading";
import { TimelineList } from "@/components/timeline/TimelineList";

/** 相同任务号可出现在不同项目中，选择和请求均按复合键区分 */
function taskId({ workspace_key, task_id }: TaskKey): string {
  return JSON.stringify([workspace_key, task_id]);
}

/** 优先展示总消耗 Token（含缓存输入），旧归档缺失时逐级回退 */
function resolveTotalTokens(
  totalTokens: number | null | undefined,
  billableTokens: number | null | undefined,
  models: readonly ModelUsage[],
): number | undefined {
  if (totalTokens != null && totalTokens > 0) return totalTokens;
  if (!models.some(row => row.tokens_available)) return undefined;
  if (totalTokens != null) return totalTokens;
  const summed = sumConsumedTokens(models);
  return summed > 0 ? summed : (billableTokens ?? undefined);
}

/** 汇总始终对应工作区快照，平均耗时只计入有计时记录的任务 */
function Metrics({ stats }: { stats: DashboardState["stats"] }): JSX.Element {
  const { done_tasks: done, first_pass_count: passed, avg_codex_sec: seconds, model_usage: models } = stats;
  const total = resolveTotalTokens(stats.total_tokens, stats.total_billable_tokens, models);
  const tokenTooltip = total != null && stats.total_billable_tokens != null && stats.total_billable_tokens !== total
    ? `总消耗 ${exactTokens(total)}（计费 ${exactTokens(stats.total_billable_tokens)}）`
    : exactTokens(total);

  const items = [
    { icon: Layers, tone: "blue", label: "协作任务", value: stats.total_tasks, note: `已完成 ${done} 个` },
    { icon: Repeat, tone: "amber", label: "Codex 轮次", value: stats.total_runs, note: `含返工 ${stats.total_fix_rounds} 轮` },
    {
      icon: ShieldCheck, tone: "green", label: "一次通过率",
      value: done ? `${Math.round(passed / done * 100)}%` : "暂无",
      note: done ? `${passed} / ${done} 一次通过` : "尚无已完成任务",
    },
    {
      icon: Timer, tone: "neutral", label: "平均耗时",
      value: seconds ? fmtDuration(seconds) : "暂无", note: seconds ? "仅计有耗时的任务" : "尚无耗时记录",
    },
  ] as const;

  return (
    <Collapsible render={<Card className="overview flex-none overflow-hidden" role="region" aria-label="工作区协作概览" />}>
      <dl className="metrics">
        {items.map(({ icon: Icon, tone, label, value, note }) => (
          <div key={label} className="flex flex-col justify-center">
            <dt className="row" data-tone={tone}>
              <Icon strokeWidth={1.75} aria-hidden="true" />
              <span>{label}</span>
            </dt>
            <dd className="tabular-nums text-foreground">{value}</dd>
            <dd className="muted truncate">{note}</dd>
          </div>
        ))}
        <div className="token-metric flex flex-row flex-wrap items-center gap-x-2.5 gap-y-1 min-[731px]:flex-col min-[731px]:items-start min-[731px]:justify-center min-[731px]:gap-0">
          <dt className="row" data-tone="blue">
            <Coins strokeWidth={1.75} aria-hidden="true" />
            <span>累计总消耗 Token</span>
          </dt>
          <dd className="tabular-nums text-foreground">
            <Tooltip>
              <TooltipTrigger delay={200} aria-label={tokenTooltip} render={
                <span tabIndex={0}
                  className="inline-block cursor-help rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              }>
                {fmtTokens(total)}
              </TooltipTrigger>
              <TooltipContent side="bottom" align="start" className="whitespace-pre-line tabular-nums">
                {tokenTooltip}
              </TooltipContent>
            </Tooltip>
          </dd>
          <dd className="muted max-[730px]:ml-auto">
            {models.length ? (
              <CollapsibleTrigger
                render={<Button variant="link" size="xs" className="group/usage h-5 gap-1 px-0 text-xs font-medium" />}>
                分模型用量
                <ChevronDown aria-hidden="true"
                  className="size-3.5 transition-transform group-data-[panel-open]/usage:rotate-180 motion-reduce:transition-none" />
              </CollapsibleTrigger>
            ) : "尚无模型记录"}
          </dd>
        </div>
      </dl>
      <CollapsibleContent className="max-h-[34vh] overflow-y-auto overscroll-contain">
        <ModelUsagePanel rows={models} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/** 仅按明确的业务阶段分组，空闲及未识别的阶段只计入全部 */
const statuses = [
  { id: "all", label: "全部" },
  { id: "active", label: "进行中" },
  { id: "done", label: "已完成" },
  { id: "blocked", label: "需介入" },
] as const;
type Status = typeof statuses[number]["id"];
const activePhases = new Set<Phase>([
  "planning", "consulting", "awaiting_approval", "codex_coding", "clarifying",
  "reviewing", "cross_reviewing", "codex_fixing",
]);

/** 计数和列表共用同一组阶段判断 */
function hasStatus(card: TaskCard, status: Status): boolean {
  if (status === "all") return true;
  return status === "active" ? activePhases.has(card.phase) : card.phase === status;
}

/** 搜索沿用标题、工作区、分支、会话和摘要 */
function matches(card: TaskCard, query: string): boolean {
  return [card.title, card.workspace_name, card.git_branch, card.codex_session_id, card.summary]
    .some(value => value?.toLowerCase().includes(query));
}

/** 状态计数以当前工作区的历史快照为准，搜索只收窄下方列表 */
interface FiltersProps {
  history: TaskCard[];
  query: string;
  status: Status;
  listId: string;
  onQuery: (query: string) => void;
  onStatus: (status: Status) => void;
}

/** 清除关键词时保留状态选项，并将焦点交回搜索框 */
function Filters({ history, query, status, listId, onQuery, onStatus }: FiltersProps): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="history-filters static flex flex-none flex-col gap-2 bg-transparent p-0 min-[640px]:max-[1119px]:flex-row min-[640px]:max-[1119px]:items-center min-[640px]:max-[1119px]:gap-2.5">
      <div className="relative flex min-w-0 flex-1 items-center">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
        <Input ref={input} type="search" placeholder="搜索任务、项目、分支或会话" aria-label="搜索历史任务"
          className="h-9 pl-8 pr-8 text-[13px] [&::-webkit-search-cancel-button]:appearance-none"
          value={query} onChange={event => onQuery(event.target.value)} />
        {query && (
          <Button variant="ghost" size="icon-sm" className="absolute right-1 size-7"
            aria-label="清除搜索" title="清除搜索" onClick={() => {
              onQuery("");
              input.current?.focus();
            }}>
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
      <Tabs value={status} onValueChange={next => {
        if (next === "all" || next === "active" || next === "done" || next === "blocked") {
          onStatus(next);
        }
      }} className="w-full min-[640px]:max-[1119px]:w-auto min-[640px]:max-[1119px]:shrink-0">
        <TabsList variant="segmented" aria-label="按任务状态筛选"
          className="grid w-full grid-cols-4 gap-1 p-1 max-[340px]:grid-cols-2 min-[640px]:max-[1119px]:inline-flex min-[640px]:max-[1119px]:w-auto">
          {statuses.map(({ id, label }) => {
            const active = id === status;
            const count = history.filter(card => hasStatus(card, id)).length;
            const countTone = active
              ? "blue"
              : id === "blocked" && count > 0
                ? "red"
                : id === "active" && count > 0
                  ? "green"
                  : undefined;
            return (
              <TabsTrigger key={id} value={id} aria-controls={listId}
                className="h-8 min-w-0 gap-1 px-1.5 text-xs min-[640px]:max-[1119px]:px-2.5">
                <span className="truncate">{label}</span>
                <Badge
                  tone={countTone}
                  variant={countTone ? "tone" : "secondary"}
                  className={cn(
                    "h-4 min-w-[18px] shrink-0 justify-center border-transparent px-1 py-0 text-[11px] leading-none tabular-nums",
                    countTone
                      ? "font-semibold"
                      : "bg-[color-mix(in_srgb,var(--foreground)_7%,transparent)] font-medium text-muted-foreground",
                  )}>
                  {count}
                </Badge>
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>
    </div>
  );
}

// summarize_task_card 最多返回 25 条路径，触及上限时只能给出下界
const filePreviewLimit = 25;

/** 任务卡仅包含摘要，详情按需加载 */
function HistoryCard({ card, selected, onOpen }: { card: TaskCard; selected: boolean; onOpen: () => void }): JSX.Element {
  const count = Math.max(card.changed_files.length, card.file_changes.length);
  const capped = count === filePreviewLimit;
  const totalTokens = resolveTotalTokens(card.total_tokens, card.total_billable_tokens, card.model_usage);
  return (
    <Button
      data-motion-key={taskId(card)}
      variant="outline"
      className={cn(
        "history-item flex h-auto w-full shrink-0 flex-col items-stretch justify-start gap-2 whitespace-normal rounded-[var(--radius-card)] bg-card p-3 text-left font-normal transition-[border-color,background-color,box-shadow] hover:text-foreground min-[640px]:max-[1119px]:px-4 min-[640px]:max-[1119px]:py-3.5",
        selected
          ? "border-[var(--accent-border)] bg-accent shadow-sm ring-1 ring-[var(--accent-border)] hover:bg-accent"
          : "border-border hover:border-[var(--accent-border)] hover:bg-[color-mix(in_srgb,var(--canvas)_50%,var(--surface))]",
      )}
      aria-pressed={selected}
      onClick={onOpen}>
      <span className="flex w-full items-center justify-between gap-2">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <PhaseBadge phase={card.phase} />
          <DepthBadge depth={card.collab_depth} />
        </span>
        <time dateTime={card.updated_at} title={fmtShortTime(card.updated_at)}
          className="shrink-0 text-[11.5px] tabular-nums text-muted-foreground">
          {fmtRelativeTime(card.updated_at)}
        </time>
      </span>
      <strong className="line-clamp-2 w-full text-[13.5px] font-semibold leading-snug text-foreground" title={card.title}>
        {card.title}
      </strong>
      <span className="wrap history-meta w-full gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
        <span className="max-w-[140px] truncate min-[640px]:max-[1119px]:max-w-[240px]" title={card.workspace_name}>
          <Folder strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate">{card.workspace_name}</span>
        </span>
        {card.git_branch && (
          <span className="max-w-[140px] truncate font-mono text-[11.5px] min-[640px]:max-[1119px]:max-w-[240px]" title={card.git_branch}>
            <GitBranch strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">{card.git_branch}</span>
          </span>
        )}
        <span>
          <Repeat strokeWidth={1.75} aria-hidden="true" />
          轮次 {card.round_num}
        </span>
        {count > 0 && (
          <Badge variant="secondary" shape="chip" className="px-1.5 py-0 text-[11px]"
            title={capped ? `至少 ${count} 个文件，完整数量见详情` : "改动文件"}>
            <FileCode2 className="size-3" strokeWidth={1.75} aria-hidden="true" />
            {count}{capped && "+"} 文件
          </Badge>
        )}
        {totalTokens != null && (
          <span className="tabular-nums" title={exactTokens(totalTokens)}>
            <Coins strokeWidth={1.75} aria-hidden="true" />
            {fmtTokens(totalTokens)} tok
          </span>
        )}
        {card.fix_rounds > 0 && <span>返工 {card.fix_rounds} 次</span>}
        {card.total_codex_sec > 0 && (
          <span className="tabular-nums">
            <Clock3 strokeWidth={1.75} aria-hidden="true" />
            {fmtDuration(card.total_codex_sec)}
          </span>
        )}
      </span>
    </Button>
  );
}

/** 同一任务更新时保留已展开的抽屉，不同任务切换时由父级按键重新挂载 */
function Detail({ target, preview, revision, onBack, modals }: {
  target: TaskKey;
  modals: StageModals;
  preview?: TaskCard;
  revision: string;
  onBack: () => void;
}): JSX.Element {
  const { workspace_key, task_id } = target;
  const [task, setTask] = useState<TaskRecord>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [filesOpen, setFilesOpen] = useState(false);
  const filesRef = useRef<HTMLDivElement>(null);
  const modal = task && modals.forTask(task);

  useEffect(() => modals.close, [modals.close]);

  useEffect(() => {
    let active = true;
    setError("");
    void getTask({ workspace_key, task_id }).then(result => {
      if (active) setTask(result);
    }).catch(() => {
      if (active) setError("无法加载任务详情，请确认归档仍然可用");
    });
    return () => { active = false; };
  }, [workspace_key, task_id, revision, retry]);

  const barTitle = task?.title ?? preview?.title ?? task_id;
  const barPhase = task?.phase ?? preview?.phase;

  return (
    <Card className="history-detail flex min-h-0 flex-col overflow-hidden" role="region" aria-label="历史任务详情">
      <div className="flex flex-none items-center gap-2 bg-card px-3 py-2 min-[1120px]:hidden">
        <Button variant="ghost" size="sm"
          className="-ml-1.5 h-8 shrink-0 gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
          onClick={onBack}>
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          <span>返回任务列表</span>
        </Button>
        <Separator orientation="vertical" className="h-4 bg-[var(--rule)]" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground" title={barTitle}>
          {barTitle}
        </span>
        {barPhase && <span className="shrink-0"><PhaseBadge phase={barPhase} /></span>}
      </div>
      <Separator className="bg-[var(--rule)] min-[1120px]:hidden" />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {error ? <Notice error={error} retry={() => setRetry(value => value + 1)} />
          : !task ? <Notice loading="正在读取历史任务" /> : <>
            <div className="bg-[color-mix(in_srgb,var(--canvas)_45%,var(--surface))] [&_.codex-specs]:gap-2 [&_.codex-specs]:px-[var(--pad)] [&_.codex-specs]:pb-3">
              <TaskHeading task={task} phase={task.phase}>
                {task.phase === "done" && <Button size="sm" variant="outline" onClick={() => modals.open(task)}>
                  <FileText aria-hidden="true" />查看总汇报
                </Button>}
              </TaskHeading>
              <div className="detail-context">
                <Tooltip>
                  <TooltipTrigger delay={250} render={
                    <p tabIndex={0} className="muted mono min-w-0 max-w-full cursor-default truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                  }>
                    {task.cwd}
                  </TooltipTrigger>
                  <TooltipContent side="bottom" align="start" className="max-w-md break-all font-mono">
                    {task.cwd}
                  </TooltipContent>
                </Tooltip>
                <time dateTime={task.started_at}>{fmtShortTime(task.started_at)} 开始</time>
              </div>
              <CodexSpecs rows={task.model_usage} model={task.codex_model}
                effort={task.codex_effort || task.effort_override} withLogo />
            </div>
            <div ref={filesRef}>
              <FileChangesSection task={task} files={taskFiles(task)} revision={revision}
                open={filesOpen} onOpenChange={setFilesOpen} />
            </div>
            <TimelineList task={task} revision={revision} />
            {modal?.kind === "completed" && <CompletionReportModal key={modal.key} task={task}
              celebrate={false} onClose={modals.close} onOpenFiles={() => {
                setFilesOpen(true);
                requestAnimationFrame(() => filesRef.current?.scrollIntoView({ block: "start" }));
              }} />}
          </>}
      </div>
    </Card>
  );
}

/** 回放可直接定位当前任务，即使它已不在最近 50 条摘要中 */
interface HistoryProps {
  state: DashboardState;
  modals: StageModals;
  initial?: TaskKey;
  revision: number;
}

/** 窄/中栏按列表和详情逐级查看，宽屏 (>=1120px) 保留双栏独立滚动 */
export function HistoryView({ state, initial, revision, modals }: HistoryProps): JSX.Element {
  const [selection, setSelection] = useState(initial);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<Status>("all");
  const [showDetail, setShowDetail] = useState(Boolean(initial));
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 1120px)").matches);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  useListMotion({ ref: list, mode: "insert", resetKey: JSON.stringify([state.active_workspace_key, query, status]) });
  const listScroll = useRef<{ top: number; windowY: number } | null>(initial ? { top: 0, windowY: 0 } : null);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1120px)");
    const resize = (): void => setWide(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);

  // 只在主动筛选后定位到首条结果，轮询更新不改变阅读位置
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [query, status]);

  // 窄栏列表重新挂载后、首帧绘制前恢复键盘焦点和阅读位置
  useLayoutEffect(() => {
    if (wide || showDetail || listScroll.current == null || !list.current) return;
    const saved = listScroll.current;
    const item = list.current.querySelector<HTMLButtonElement>('.history-item[aria-pressed="true"]');
    item?.focus({ preventScroll: true });
    list.current.scrollTop = saved.top;
    window.scrollTo(0, saved.windowY);
    listScroll.current = null;
  }, [wide, showDetail]);

  useEffect(() => {
    if (wide || !showDetail) return;
    /** 输入法、文本编辑和弹层优先处理 Escape，包括挂载到详情外的弹层 */
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof HTMLElement && (event.target.matches("input, textarea, select") || event.target.isContentEditable)) return;
      if (event.target instanceof Element && event.target.closest(
        '[role="combobox"], [role="dialog"], [role="listbox"], [aria-haspopup="dialog"], [data-slot="popover-content"], [data-slot="tooltip-content"]',
      )) return;
      event.preventDefault();
      setShowDetail(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [wide, showDetail]);

  const search = query.trim().toLowerCase();
  const filtered = Boolean(search) || status !== "all";
  const cards = state.history.filter(card => hasStatus(card, status) && (!search || matches(card, search)));
  // 窄栏回放期间，即使任务状态随轮询变化，也不自动跳转到另一条任务
  const pinned = !wide && showDetail;
  const selected = selection && state.history.find(card => taskId(card) === taskId(selection));
  const keepSelection = selection && (pinned || !filtered || (selected && cards.includes(selected)));
  const current = keepSelection ? selected : cards[0];
  const target = keepSelection ? selection : current;
  const listVisible = !pinned || !target;
  const detailVersion = `${revision}/${current?.updated_at}/${current?.event_count}`;

  /** 仅窄栏打开详情时记录列表滚动位置 */
  function open(card: TaskCard): void {
    setSelection({ workspace_key: card.workspace_key, task_id: card.task_id });
    setShowDetail(!wide);
    if (!wide) {
      listScroll.current = { top: list.current?.scrollTop ?? 0, windowY: window.scrollY };
      window.scrollTo(0, 0);
    }
  }

  /** 清空两项条件，恢复工作区中所有任务 */
  function resetFilters(): void {
    setQuery("");
    setStatus("all");
  }

  return (
    <>
      {listVisible && <Metrics stats={state.stats} />}
      <div className="history-layout grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] items-stretch gap-3 overflow-hidden min-[1120px]:grid-cols-[clamp(320px,30%,380px)_minmax(0,1fr)]">
        {listVisible && (
          <section className="history-list static m-0 flex max-h-none min-h-0 flex-col gap-2.5 overflow-hidden p-0"
            aria-label="任务列表">
            <Filters history={state.history} query={query} status={status} listId={listId} onQuery={setQuery} onStatus={setStatus} />
            <div id={listId} ref={list} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-0.5 pb-1">
              {cards.map(card => (
                <HistoryCard key={taskId(card)} card={card} onOpen={() => open(card)}
                  selected={Boolean(target && taskId(card) === taskId(target))} />
              ))}
              {!cards.length && (
                <Card className="empty">
                  <History strokeWidth={1.75} aria-hidden="true" />
                  <span>{filtered ? "没有匹配的任务" : "暂无历史任务"}</span>
                  {filtered && <Button variant="link" size="sm" onClick={resetFilters}>重置筛选</Button>}
                </Card>
              )}
            </div>
          </section>
        )}
        {(wide || showDetail) && target && (
          <Detail key={taskId(target)} target={target} preview={current} revision={detailVersion} modals={modals}
            onBack={() => setShowDetail(false)} />
        )}
        {wide && !target && (
          <Card className="history-detail flex min-h-0 flex-col items-center justify-center p-8 text-center text-muted-foreground"
            role="region" aria-label="历史任务详情">
            <History className="mb-2 size-6 opacity-60" strokeWidth={1.75} aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">{filtered ? "当前筛选下暂无任务" : "暂无可回放的历史任务"}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {filtered ? "调整左侧关键词或状态筛选即可查看其他任务" : "完成首次协作后，任务时间轴与代码变更会归档在此处"}
            </p>
          </Card>
        )}
      </div>
    </>
  );
}

