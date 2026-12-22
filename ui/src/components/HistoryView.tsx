import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft, ChevronDown, Clock3, Coins, FileCode2, Folder, GitBranch, History, Layers,
  Repeat, Search, ShieldCheck, Timer, X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { getTask } from "../mcp";
import type { DashboardState, Phase, TaskCard, TaskKey, TaskRecord } from "../types";
import { exactTokens, fmtDuration, fmtRelativeTime, fmtShortTime, fmtTokens } from "../utils/format";
import { CodexSpecs, ModelUsagePanel } from "./ModelUsagePanel";
import { Notice } from "./Feedback";
import { taskFiles } from "./FileListView";
import { FileChangesSection } from "./FileDiffWorkbench";
import { DepthBadge, PhaseBadge, TaskHeading } from "./TaskHeading";
import { TimelineList } from "./TimelineList";
import { WorkerLanes } from "./WorkerLanes";

/** 相同任务号可出现在不同项目中，选择和请求均按复合键区分 */
function taskId({ workspace_key, task_id }: TaskKey): string {
  return JSON.stringify([workspace_key, task_id]);
}

/** 汇总始终对应工作区快照，平均耗时只计入有计时记录的任务 */
function Metrics({ stats }: { stats: DashboardState["stats"] }): JSX.Element {
  const { done_tasks: done, first_pass_count: passed, avg_codex_sec: seconds, model_usage: models } = stats;
  const total = models.some(row => row.tokens_available) ? stats.total_billable_tokens : undefined;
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
  ];
  return <Collapsible render={<Card className="overview" role="region" aria-label="工作区协作概览" />}>
    <dl className="metrics">
      {items.map(({ icon: Icon, tone, label, value, note }) => (
        <div key={label}>
          <dt className="row" data-tone={tone}><Icon strokeWidth={1.75} />{label}</dt>
          <dd>{value}</dd>
          <dd className="muted">{note}</dd>
        </div>
      ))}
      <div className="token-metric">
        <dt className="row" data-tone="green"><Coins strokeWidth={1.75} />累计计费 Token</dt>
        <dd title={exactTokens(total)}>{fmtTokens(total)}</dd>
        <dd className="muted">{models.length ? (
          <CollapsibleTrigger render={<Button variant="link" size="xs" className="group/usage gap-1 px-0" />}>
            分模型用量<ChevronDown aria-hidden="true"
              className="size-3.5 transition-transform group-data-[panel-open]/usage:rotate-180 motion-reduce:transition-none" />
          </CollapsibleTrigger>
        ) : "尚无模型记录"}</dd>
      </div>
    </dl>
    <CollapsibleContent><ModelUsagePanel rows={models} /></CollapsibleContent>
  </Collapsible>;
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
  onQuery: (query: string) => void;
  onStatus: (status: Status) => void;
}

/** 清除关键词时保留状态选项，并将焦点交回搜索框 */
function Filters({ history, query, status, onQuery, onStatus }: FiltersProps): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  return <div className="history-filters">
    <div className="relative flex min-w-0 items-center">
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 text-muted-foreground" />
      <Input ref={input} type="search" placeholder="搜索任务、项目、分支或会话" aria-label="搜索历史任务"
        className="px-8 [&::-webkit-search-cancel-button]:appearance-none"
        value={query} onChange={event => onQuery(event.target.value)} />
      {query && <Button variant="ghost" size="icon-sm" className="absolute right-0.5"
        aria-label="清除搜索" title="清除搜索" onClick={() => {
          onQuery("");
          input.current?.focus();
        }}><X aria-hidden="true" /></Button>}
    </div>
    <div className="flex flex-wrap gap-1" role="group" aria-label="按任务状态筛选">
      {statuses.map(({ id, label }) => (
        <Button key={id} size="sm" variant={id === status ? "default" : "outline"} className="grow gap-1 px-1.5"
          aria-pressed={id === status} onClick={() => onStatus(id)}>
          {label}<Badge variant="secondary" className="min-w-5 justify-center px-1 py-0">
            {history.filter(card => hasStatus(card, id)).length}
          </Badge>
        </Button>
      ))}
    </div>
  </div>;
}

// summarize_task_card 最多返回 25 条路径，触及上限时只能给出下界
const filePreviewLimit = 25;

/** 任务卡仅包含摘要，详情按需加载 */
function HistoryCard({ card, selected, onOpen }: { card: TaskCard; selected: boolean; onOpen: () => void }): JSX.Element {
  const count = Math.max(card.changed_files.length, card.file_changes.length);
  const capped = count === filePreviewLimit;
  return (
    <button className="history-item" aria-pressed={selected} onClick={onOpen}>
      <span className="group">
        <PhaseBadge phase={card.phase} />
        <time dateTime={card.updated_at} title={fmtShortTime(card.updated_at)}>{fmtRelativeTime(card.updated_at)}</time>
      </span>
      <strong>{card.title}</strong>
      <span className="wrap history-meta">
        <span><Folder strokeWidth={1.75} />{card.workspace_name}</span>
        <DepthBadge depth={card.collab_depth} />
        {card.git_branch && <span><GitBranch strokeWidth={1.75} />{card.git_branch}</span>}
        <span><Repeat strokeWidth={1.75} />轮次 {card.round_num}</span>
        {count > 0 && <Badge variant="secondary" shape="chip" title={capped ? `至少 ${count} 个文件，完整数量见详情` : "改动文件"}>
          <FileCode2 strokeWidth={1.75} />{count}{capped && "+"} 个文件
        </Badge>}
        {card.total_billable_tokens != null && card.model_usage.some(row => row.tokens_available) &&
          <span title={exactTokens(card.total_billable_tokens)}><Coins strokeWidth={1.75} />{fmtTokens(card.total_billable_tokens)} tok</span>}
        {card.fix_rounds > 0 && <span>返工 {card.fix_rounds} 次</span>}
        {card.total_codex_sec > 0 && <span><Clock3 strokeWidth={1.75} />{fmtDuration(card.total_codex_sec)}</span>}
      </span>
    </button>
  );
}

/** 同一任务更新时保留已展开的抽屉，不同任务切换时由父级按键重新挂载 */
function Detail({ target, revision, onBack }: { target: TaskKey; revision: string; onBack: () => void }): JSX.Element {
  const { workspace_key, task_id } = target;
  const [task, setTask] = useState<TaskRecord>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");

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

  return (
    <Card className="history-detail" role="region" aria-label="历史任务详情">
      <Button variant="link" size="sm" className="back min-[800px]:hidden" onClick={onBack}>
        <ArrowLeft aria-hidden="true" />返回任务列表
      </Button>
      {error ? <Notice error={error} retry={() => setRetry(value => value + 1)} />
        : !task ? <Notice loading="正在读取历史任务" /> : <>
          <TaskHeading task={task} phase={task.phase} />
          <div className="detail-context">
            <p className="muted mono" title={task.cwd}>{task.cwd}</p>
            <time dateTime={task.started_at}>{fmtShortTime(task.started_at)} 开始</time>
          </div>
          <CodexSpecs rows={task.model_usage} model={task.codex_model} effort={task.codex_effort || task.effort_override} withLogo />
          <WorkerLanes task={task} revision={revision} />
          <FileChangesSection task={task} files={taskFiles(task)} revision={revision} />
          <TimelineList task={task} revision={revision} />
        </>}
    </Card>
  );
}

/** 回放可直接定位当前任务，即使它已不在最近 50 条摘要中 */
interface HistoryProps {
  state: DashboardState;
  initial?: TaskKey;
  revision: number;
}

/** 窄侧栏按列表和详情逐级查看，宽屏保留双栏 */
export function HistoryView({ state, initial, revision }: HistoryProps): JSX.Element {
  const [selection, setSelection] = useState(initial);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<Status>("all");
  const [showDetail, setShowDetail] = useState(Boolean(initial));
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 800px)").matches);
  const list = useRef<HTMLElement>(null);
  const listScroll = useRef<number | null>(initial ? 0 : null);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 800px)");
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
    const item = list.current.querySelector<HTMLButtonElement>('.history-item[aria-pressed="true"]');
    item?.focus({ preventScroll: true });
    window.scrollTo(0, listScroll.current);
    listScroll.current = null;
  }, [wide, showDetail]);

  useEffect(() => {
    if (wide || !showDetail) return;
    /** 输入法、文本编辑和弹层优先处理 Escape，包括挂载到详情外的弹层 */
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof HTMLElement && (event.target.matches("input, textarea, select") || event.target.isContentEditable)) return;
      if (event.target instanceof Element && event.target.closest(
        '[role="combobox"], [role="dialog"], [role="listbox"], [aria-haspopup="dialog"], [data-slot="popover-content"]',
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

  /** 仅窄栏打开详情时记录列表位置 */
  function open(card: TaskCard): void {
    setSelection({ workspace_key: card.workspace_key, task_id: card.task_id });
    setShowDetail(!wide);
    if (!wide) {
      listScroll.current = window.scrollY;
      window.scrollTo(0, 0);
    }
  }

  /** 清空两项条件，恢复工作区中所有任务 */
  function resetFilters(): void {
    setQuery("");
    setStatus("all");
  }

  return <>
    {listVisible && <Metrics stats={state.stats} />}
    <div className="history-layout">
      {listVisible && <section ref={list} className="history-list" aria-label="任务列表">
        <Filters history={state.history} query={query} status={status} onQuery={setQuery} onStatus={setStatus} />
        {cards.map(card => <HistoryCard key={taskId(card)} card={card} onOpen={() => open(card)}
          selected={Boolean(target && taskId(card) === taskId(target))} />)}
        {!cards.length && <Card className="empty">
          <History strokeWidth={1.75} />
          {filtered ? "没有匹配的任务" : "暂无历史任务"}
          {filtered && <Button variant="link" size="sm" onClick={resetFilters}>重置筛选</Button>}
        </Card>}
      </section>}
      {(wide || showDetail) && target && <Detail key={taskId(target)} target={target} revision={detailVersion}
        onBack={() => setShowDetail(false)} />}
    </div>
  </>;
}
