import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown, ClipboardCopy, Columns2, ExternalLink, FileCode2, FolderOpen, LoaderCircle, Rows2, Search, X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getFileDiff, openFile } from "../mcp";
import { useReview } from "../ReviewDrafts";
import { sameTask, type ReviewDraft } from "../utils/review";
import type { FileDiff, TaskRecord } from "../types";
import { DiffView } from "./DiffView";
import { DraftBar } from "./ReviewNotes";
import { CopyButton, Feedback, Notice, copyText } from "./Feedback";
import { Delta, FileListView, GitStatus, fileKind, fileTotals, type ChangedFile } from "./FileListView";

const sources = { archive: "归档快照", working_tree: "工作区实时", commit: "提交", untracked: "新增文件" };
const modeButton = "gap-1 px-1.5 text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm";
const filters = [
  ["all", "全部"], ["added", "新增"], ["modified", "修改"], ["deleted", "删除"],
] as const;
/** 文件状态筛选沿用列表的 Git 分类，全部不限制状态 */
type Filter = typeof filters[number][0];

/** 数量只受当前搜索词约束，便于切换到其他有结果的状态 */
function FileFilterSelect({ value, counts, onChange }: {
  value: Filter; counts: Record<Filter, number>; onChange: (filter: Filter) => void;
}): JSX.Element {
  const label = filters.find(([key]) => key === value)?.[1];
  return <Select<Filter> value={value} onValueChange={next => {
    if (next && next !== value) onChange(next);
  }}>
    <SelectTrigger size="sm" className="w-[86px] shrink-0 text-xs" aria-label={`按文件状态筛选，${label}`}>
      <SelectValue>{label}</SelectValue>
    </SelectTrigger>
    <SelectContent aria-label="文件状态" className="w-36">
      {filters.map(([key, name]) => <SelectItem key={key} value={key} label={name}>
        {name}<Badge variant="secondary" className="ml-auto px-1.5 py-0 tabular-nums">{counts[key]}</Badge>
      </SelectItem>)}
    </SelectContent>
  </Select>;
}

/** 任务级对比查找最近快照，时间轴对比限定在指定轮次 */
interface WorkbenchProps {
  task: TaskRecord;
  files: ChangedFile[];
  runId?: string;
  /** 仅用于编辑器和路径复制，不能参与差异请求或批注键 */
  openBasePath?: string;
  /** 仅存统计的归档不能从 Git 摘要推断文件路径 */
  diffStat?: string;
  live?: boolean;
  revision?: string | number;
}

/** 跳转仅保留定位信息，草稿正文只由上层会话保存 */
type DraftJump = Pick<ReviewDraft, "id" | "file_path" | "run_id">;

/** 路径只在有效响应后用于可选的宿主操作，打开失败不影响代码阅读 */
function DiffHeader({ diff, cwd }: { diff: FileDiff; cwd: string }): JSX.Element {
  const [opening, setOpening] = useState(false);
  const notify = useContext(Feedback);
  const relative = diff.file_path;
  const safe = cwd.startsWith("/") && !relative.startsWith("/") && !relative.split("/").includes("..");
  const path = safe ? cwd.replace(/\/+$/, "") + "/" + relative : relative;
  async function reveal(button: HTMLButtonElement): Promise<void> {
    if (opening || !safe) return;
    setOpening(true);
    try {
      await openFile(path);
    } catch {
      // 编辑器延迟拒绝时，用户可能已切换文件并复制了其他内容
      if (button.isConnected) await copyText(path, "已复制完整路径", notify);
    } finally {
      setOpening(false);
    }
  }
  return <header className="diff-header">
    <div className="row diff-path"><GitStatus status={diff.status} /><strong title={relative}>{relative}</strong></div>
    <Badge variant="outline" shape="chip">{sources[diff.source]}{diff.commit_ref && " " + diff.commit_ref}</Badge>
    <Delta added={diff.added} deleted={diff.deleted} />
    <div className="row diff-tools">
      <CopyButton className={buttonVariants({ variant: "outline", size: "sm", className: "copy-diff" })}
        text={diff.raw_diff} label=" Diff" icon={ClipboardCopy}>
        <span>复制 Diff</span>
      </CopyButton>
      <CopyButton className={buttonVariants({ variant: "ghost", size: "icon-sm" })} label="路径" text={path} />
      {safe && <Button variant="ghost" size="icon-sm" title="在编辑器打开" aria-label="在编辑器打开" disabled={opening}
        onClick={event => void reveal(event.currentTarget)}>
        {opening ? <LoaderCircle strokeWidth={1.75} className="spin" /> : <ExternalLink strokeWidth={1.75} />}
      </Button>}
    </div>
  </header>;
}

/** 刷新期间保留当前补丁和编辑器，卸载和重试后忽略上一次响应 */
function Viewer({ task, path, runId, split, revision, reload, live, jump, openBasePath }: Omit<WorkbenchProps, "files"> & {
  path: string; split: boolean; reload: number; jump?: DraftJump;
}): JSX.Element {
  const { workspace_key, task_id } = task;
  const file = useMemo(() => ({ workspace_key, task_id, run_id: runId ?? "", file_path: path }),
    [workspace_key, task_id, runId, path]);
  const content = useRef<HTMLDivElement>(null);
  const located = useRef<DraftJump>();
  const notify = useContext(Feedback);
  const [diff, setDiff] = useState<FileDiff>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    void getFileDiff({ workspace_key, task_id, file_path: path, ...(runId ? { run_id: runId } : {}) })
      .then(data => {
        if (!active) return;
        setFailed(false);
        // 心跳可能未改变任何代码，复用正文避免数千行随每次轮询重绘
        setDiff(previous => previous && previous.raw_diff === data.raw_diff && previous.source === data.source
          && previous.status === data.status && previous.commit_ref === data.commit_ref
          && previous.truncated === data.truncated && previous.is_binary === data.is_binary
          && previous.added === data.added && previous.deleted === data.deleted ? previous : data);
      })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [workspace_key, task_id, runId, path, retry, task.updated_at, revision, live, reload]);
  useEffect(() => {
    if (!jump || !diff || located.current === jump) return;
    located.current = jump;
    const target = content.current?.querySelector<HTMLElement>(`[data-note="${jump.id}"]`);
    if (!target) {
      notify("代码已变更，请在批注草稿栏核对原文", true);
      return;
    }
    target.scrollIntoView({ block: "center", inline: "nearest" });
    (target.querySelector("textarea") ?? target).focus({ preventScroll: true });
  }, [diff, jump, notify]);
  const retryLoad = (): void => { setFailed(false); setRetry(value => value + 1); };
  if (!diff && failed) return <Notice error={`无法加载 ${path} 的差异，请检查归档或工作区文件`} retry={retryLoad} />;
  if (!diff) return <Notice loading="正在读取文件差异" />;
  return <div className="diff-content" ref={content}>
    {failed && <p className="diff-warning wrap" role="alert">刷新失败，仍显示上次差异
      <Button variant="link" size="xs" onClick={retryLoad}>重试</Button></p>}
    <DiffHeader diff={diff} cwd={openBasePath ?? task.cwd} />
    <DiffView diff={diff} split={split} file={file} />
  </div>;
}

/** 跨轮批注和时间轴也要按实际运行定位工作区，已清理的候选仅允许阅读归档 */
function editorBase(task: TaskRecord, runId?: string): string {
  if (!runId) return task.cwd;
  const event = task.events.find(row => row.run_id === runId);
  const worker = task.workers?.find(row => row.run_id === runId || row.worker_id === event?.worker_id);
  if (worker) return worker.status === "removed" ? "" : worker.worktree_path ?? "";
  return event?.worker_id || event?.worktree_path ? "" : task.cwd;
}

/** 草稿跳转可临时查看其他轮次；手动选择文件后回到原工作台范围 */
export function FileDiffWorkbench({
  task, files, runId: baseRun, revision, live = false, openBasePath, diffStat,
}: WorkbenchProps): JSX.Element {
  const { drafts, setDrafts } = useReview();
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [wide, setWide] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [jump, setJump] = useState<DraftJump>();
  const [reload, setReload] = useState(0);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [manualSplit, setManualSplit] = useState<boolean>();
  const split = manualSplit ?? wide;
  // 文件完全移出本轮列表时可能没有新的补丁可读，仍保留原文和编辑入口
  useEffect(() => {
    const missing = drafts.filter(row => sameTask(row, task) && row.run_id === (baseRun ?? "") && !row.stale
      && row.file_path !== jump?.file_path && !files.some(file => file.path === row.file_path));
    if (missing.length) setDrafts(rows => rows.map(row => missing.includes(row) ? { ...row, stale: true } : row));
  }, [drafts, task, files, baseRun, jump, setDrafts]);
  useLayoutEffect(() => {
    const pane = root.current;
    if (!pane) return;
    const splitWidth = 820;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= splitWidth));
    observer.observe(pane);
    setWide(pane.clientWidth >= splitWidth);
    return () => observer.disconnect();
  }, []);

  const needle = query.trim().toLowerCase();
  const counts: Record<Filter, number> = { all: 0, added: 0, modified: 0, deleted: 0 };
  const matches: ChangedFile[] = [];
  for (const file of files) {
    if (!file.path.toLowerCase().includes(needle)) continue;
    const kind = fileKind(file.status);
    counts.all++;
    counts[kind]++;
    if (filter === "all" || filter === kind) matches.push(file);
  }
  const path = jump?.file_path ?? matches.find(file => file.path === selected)?.path ?? matches[0]?.path;
  const runId = jump ? jump.run_id || undefined : baseRun;
  const otherScope = jump && (runId !== baseRun || !matches.some(file => file.path === path));
  const totals = fileTotals(files);
  return <div className="workbench" ref={root}>
    <DraftBar task={task} onJump={({ id, file_path, run_id }) => {
      setFilter("all"); setQuery(""); setSelected(file_path); setJump({ id, file_path, run_id });
    }} />
    {!files.length && !jump ? (diffStat
      ? <div className="diff-stat"><pre tabIndex={0} aria-label="Git 变更统计">{diffStat}</pre></div>
      : <div className="empty"><FolderOpen strokeWidth={1.75} />当前任务暂无改动文件</div>) : <>
      <div className="diff-toolbar">
        <div className="row diff-total"><FileCode2 strokeWidth={1.75} />共 {files.length} 个文件
          <Delta {...totals} />
        </div>
        <div className="row diff-filters">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
            <Input ref={search} type="search" placeholder="搜索文件路径" aria-label="搜索文件路径" value={query}
              className="h-7 pl-7 pr-7 [&::-webkit-search-cancel-button]:appearance-none"
              onChange={event => { setJump(undefined); setQuery(event.target.value); }} />
            {query && <Button variant="ghost" size="icon-sm" className="absolute right-0" aria-label="清除文件搜索"
              onClick={() => { setQuery(""); search.current?.focus(); }}><X className="size-3.5" /></Button>}
          </div>
          <FileFilterSelect value={filter} counts={counts} onChange={value => { setJump(undefined); setFilter(value); }} />
        </div>
        <div className="modes inline-flex gap-0.5 rounded-lg bg-muted p-0.5" role="group" aria-label="差异视图">
          <Button variant="ghost" size="sm" aria-label="Unified 单栏" title="Unified 单栏" aria-pressed={!split}
            className={modeButton} onClick={() => setManualSplit(false)}>
            <Rows2 strokeWidth={1.75} />单栏
          </Button>
          <Button variant="ghost" size="sm" aria-label="Split 双栏对比" title="Split 双栏对比" aria-pressed={split}
            className={modeButton} onClick={() => setManualSplit(true)}>
            <Columns2 strokeWidth={1.75} />双栏对比
          </Button>
        </div>
      </div>
      {otherScope && <div className="wrap diff-warning">
        正在查看批注来源 · {runId || "任务级差异"}
        <Button variant="link" size="xs" onClick={() => setJump(undefined)}>返回原对比</Button>
      </div>}
      {!matches.length && !jump ? <div className="empty">没有匹配的文件
        <Button variant="link" size="xs" onClick={() => { setFilter("all"); setQuery(""); }}>重置筛选</Button>
      </div> : <div className="diff-layout" data-dual="true">
        <FileListView files={matches} selected={path} onSelect={name => {
          // 运行时再次点击同一文件也要读取磁盘上的最新内容
          if (live && name === path) setReload(value => value + 1);
          setJump(undefined);
          setSelected(name);
        }} />
        {path && <div className="viewer" key={JSON.stringify([task.workspace_key, task.task_id, runId ?? "", path])}>
          <Viewer task={task} path={path} runId={runId} split={split} revision={revision} live={live}
            openBasePath={runId === baseRun && openBasePath ? openBasePath : editorBase(task, runId)}
            reload={reload} jump={jump} />
        </div>}
      </div>}
    </>}
  </div>;
}

/** 历史任务的全量改动按需展开，避免加载尚未查看的补丁 */
export function FileChangesSection(props: WorkbenchProps): JSX.Element | null {
  const { drafts } = useReview();
  if (!props.files.length && !drafts.some(draft => sameTask(draft, props.task))) return null;
  return <Collapsible render={<section />} className="changes-section">
    <CollapsibleTrigger render={<Button variant="ghost" />}
      className="group/collapse w-full justify-start rounded-none focus-visible:ring-inset aria-expanded:border-b">
      <FileCode2 strokeWidth={1.75} />改动文件
      <Badge variant="secondary" className="px-1.5 py-0">{props.files.length}</Badge>
      <ChevronDown className="ml-auto group-aria-expanded/collapse:rotate-180" />
    </CollapsibleTrigger>
    <CollapsibleContent><FileDiffWorkbench {...props} /></CollapsibleContent>
  </Collapsible>;
}
