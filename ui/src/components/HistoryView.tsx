import { useEffect, useState } from "react";
import {
  ArrowLeft, ChevronDown, Clock3, Cpu, FileCode2, Folder, Gauge, GitBranch, History, Repeat, Search,
} from "lucide-react";
import { getTask } from "../mcp";
import type { DashboardState, TaskCard, TaskKey, TaskRecord } from "../types";
import { fmtRelativeTime, fmtShortTime } from "../utils/format";
import { Notice } from "./Feedback";
import { FileListView, taskFiles } from "./FileListView";
import { PhaseBadge, TaskHeading } from "./TaskHeading";
import { TimelineList } from "./TimelineList";

/** 相同任务号可出现在不同项目中，选择和请求均按复合键区分 */
function taskId({ workspace_key, task_id }: TaskKey): string {
  return JSON.stringify([workspace_key, task_id]);
}

/** 与存储层统计口径一致，未发生验收或计时的指标不显示为零 */
function Metrics({ stats }: { stats: DashboardState["stats"] }): JSX.Element {
  const rate = stats.done_tasks ? Math.round(stats.first_pass_count / stats.done_tasks * 100) + "%" : "暂无";
  return <dl className="card metrics">
    <div><dt>协作任务</dt><dd>{stats.total_tasks}</dd></div>
    <div><dt>执行轮次</dt><dd>{stats.total_runs}</dd></div>
    <div><dt>一次验收通过率</dt><dd>{rate}</dd></div>
    <div><dt>平均编码耗时</dt><dd>{stats.avg_codex_sec ? `${stats.avg_codex_sec}s` : "暂无"}</dd></div>
  </dl>;
}

/** 搜索沿用标题、工作区、分支、会话和摘要 */
function matches(card: TaskCard, query: string): boolean {
  return [card.title, card.workspace_name, card.git_branch, card.codex_session_id, card.summary]
    .some(value => value?.toLowerCase().includes(query));
}

/** 任务卡仅包含摘要，详情按需加载 */
function HistoryCard({ card, selected, onOpen }: { card: TaskCard; selected: boolean; onOpen: () => void }): JSX.Element {
  return (
    <button className="history-item" aria-pressed={selected} onClick={onOpen}>
      <span className="group">
        <PhaseBadge phase={card.phase} />
        <time dateTime={card.updated_at} title={fmtShortTime(card.updated_at)}>{fmtRelativeTime(card.updated_at)}</time>
      </span>
      <strong>{card.title}</strong>
      <span className="wrap history-meta">
        <span><Folder strokeWidth={1.75} />{card.workspace_name}</span>
        {card.git_branch && <span><GitBranch strokeWidth={1.75} />{card.git_branch}</span>}
        <span><Repeat strokeWidth={1.75} />轮次 {card.round_num}</span>
        {card.fix_rounds > 0 && <span>返工 {card.fix_rounds} 次</span>}
        {card.total_codex_sec > 0 && <span><Clock3 strokeWidth={1.75} />{card.total_codex_sec}s</span>}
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
    <section className="card history-detail" aria-label="历史任务详情">
      <button className="link back" onClick={onBack}><ArrowLeft strokeWidth={1.75} />返回任务列表</button>
      {error ? <Notice error={error} retry={() => setRetry(value => value + 1)} />
        : !task ? <Notice loading="正在读取历史任务" /> : <>
          <TaskHeading task={task} phase={task.phase} />
          <div className="detail-context">
            <p className="muted mono">{task.cwd}</p>
            <div className="wrap history-meta">
              {task.codex_model && <span><Cpu strokeWidth={1.75} />{task.codex_model}</span>}
              {task.codex_effort && <span><Gauge strokeWidth={1.75} />{task.codex_effort}</span>}
              <time dateTime={task.started_at}>{fmtShortTime(task.started_at)} 开始</time>
            </div>
          </div>
          {task.changed_files.length > 0 && <details className="history-files">
            <summary className="row"><FileCode2 strokeWidth={1.75} />改动文件
              <span className="count">{task.changed_files.length}</span><ChevronDown strokeWidth={1.75} />
            </summary>
            <FileListView files={taskFiles(task)} cwd={task.cwd} />
          </details>}
          <h3 className="row timeline-title">任务时间轴<span className="count">{task.events.length}</span></h3>
          <TimelineList events={task.events} cwd={task.cwd} />
        </>}
    </section>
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
  const [showDetail, setShowDetail] = useState(Boolean(initial));
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 800px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 800px)");
    const resize = (): void => setWide(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);

  const search = query.trim().toLowerCase();
  const cards = search ? state.history.filter(card => matches(card, search)) : state.history;
  const selected = selection && cards.find(card => taskId(card) === taskId(selection));
  const current = selected ?? (selection && !search ? undefined : cards[0]);
  const target = current ?? (!search ? selection : undefined);
  const listVisible = wide || !showDetail || !target;
  const detailVersion = `${revision}/${current?.updated_at}/${current?.event_count}`;

  function open(card: TaskCard): void {
    setSelection(card);
    setShowDetail(true);
    if (!wide) window.scrollTo(0, 0);
  }

  return <>
    {listVisible && <Metrics stats={state.stats} />}
    <div className="history-layout">
      {listVisible && <section className="history-list" aria-label="任务列表">
        <label className="row search">
          <Search strokeWidth={1.75} />
          <input type="search" placeholder="搜索任务、项目、分支或会话" aria-label="搜索历史任务"
            value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        {cards.map(card => <HistoryCard key={taskId(card)} card={card} onOpen={() => open(card)}
          selected={Boolean(target && taskId(card) === taskId(target))} />)}
        {!cards.length && <div className="card empty">
          <History strokeWidth={1.75} />
          {search ? "没有匹配的任务" : "暂无历史任务"}
          {search && <button className="link" onClick={() => setQuery("")}>清除搜索</button>}
        </div>}
      </section>}
      {(wide || showDetail) && target && <Detail key={taskId(target)} target={target} revision={detailVersion}
        onBack={() => { setShowDetail(false); window.scrollTo(0, 0); }} />}
    </div>
  </>;
}
