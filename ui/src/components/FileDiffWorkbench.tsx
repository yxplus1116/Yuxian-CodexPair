import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft, ChevronDown, ClipboardCopy, Columns2, ExternalLink, FileCode2, FolderOpen, LoaderCircle, Rows2, Search, X,
} from "lucide-react";
import { getFileDiff, openFile } from "../mcp";
import type { FileDiff, TaskRecord } from "../types";
import { DiffView } from "./DiffView";
import { CopyButton, Feedback, Notice, copyText } from "./Feedback";
import { Delta, FileListView, GitStatus, fileKind, type ChangedFile } from "./FileListView";

const sources = { archive: "归档快照", working_tree: "工作区实时", commit: "提交", untracked: "新增文件" };
const filters = [
  ["all", "全部"], ["added", "新增"], ["modified", "修改"], ["deleted", "删除"],
] as const;
type Filter = typeof filters[number][0];

/** 任务级对比查找最近快照，时间轴对比限定在指定轮次 */
interface WorkbenchProps {
  task: TaskRecord;
  files: ChangedFile[];
  runId?: string;
  revision?: string | number;
}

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
    <div className="row diff-path"><GitStatus status={diff.status} /><strong>{relative}</strong></div>
    <span className="source mono">{sources[diff.source]}{diff.commit_ref && " " + diff.commit_ref}</span>
    <Delta added={diff.added} deleted={diff.deleted} />
    <div className="row diff-tools">
      <CopyButton className="action copy-diff" text={diff.raw_diff} label=" Diff" icon={ClipboardCopy}>
        <span>复制 Diff</span>
      </CopyButton>
      <CopyButton label="路径" text={path} />
      {safe && <button className="icon" title="在编辑器打开" aria-label="在编辑器打开" disabled={opening}
        onClick={event => void reveal(event.currentTarget)}>
        {opening ? <LoaderCircle strokeWidth={1.75} className="spin" /> : <ExternalLink strokeWidth={1.75} />}
      </button>}
    </div>
  </header>;
}

/** 只按稳定的任务与文件标识读取，卸载和重试后忽略上一次响应 */
function Viewer({ task, path, runId, split }: Omit<WorkbenchProps, "files"> & {
  path: string; split: boolean;
}): JSX.Element {
  const { workspace_key, task_id } = task;
  const [diff, setDiff] = useState<FileDiff>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    void getFileDiff({ workspace_key, task_id, file_path: path, ...(runId ? { run_id: runId } : {}) })
      .then(data => { if (active) setDiff(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [workspace_key, task_id, runId, path, retry]);
  if (failed) return <Notice error={`无法加载 ${path} 的差异，请检查归档或工作区文件`}
    retry={() => { setFailed(false); setRetry(value => value + 1); }} />;
  if (!diff) return <Notice loading="正在读取文件差异" />;
  return <>
    <DiffHeader diff={diff} cwd={task.cwd} />
    <DiffView diff={diff} split={split} />
  </>;
}

/** 以实际可用宽度判断列表布局和对比模式，适配嵌入的时间轴与历史面板 */
export function FileDiffWorkbench({ task, files, runId, revision }: WorkbenchProps): JSX.Element {
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const pendingFocus = useRef<string>();
  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [manualSplit, setManualSplit] = useState<boolean>();
  const narrow = width < 760;
  const split = manualSplit ?? width >= 820;
  useLayoutEffect(() => {
    const pane = root.current;
    if (!pane) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(pane);
    setWidth(pane.clientWidth);
    return () => observer.disconnect();
  }, []);

  const needle = query.trim().toLowerCase();
  const matches = files.filter(file => (filter === "all" || fileKind(file.status) === filter)
    && file.path.toLowerCase().includes(needle));
  const path = matches.find(file => file.path === selected)?.path ?? (narrow ? undefined : matches[0]?.path);
  const totals = files.reduce((sum, file) => ({
    added: sum.added + (file.added ?? 0), deleted: sum.deleted + (file.deleted ?? 0),
  }), { added: 0, deleted: 0 });
  const hasStats = files.some(file => file.added != null);
  // 仅用户主动进入或返回时转移焦点，缩放和轮询不会打断阅读或搜索
  useLayoutEffect(() => {
    const pane = root.current;
    const name = pendingFocus.current;
    pendingFocus.current = undefined;
    if (!pane || !name || !narrow) return;
    if (path) {
      pane.scrollIntoView({ block: "nearest" });
      pane.querySelector<HTMLButtonElement>(".diff-toolbar .link")?.focus({ preventScroll: true });
    } else {
      const buttons = Array.from(pane.querySelectorAll<HTMLButtonElement>(".file"));
      const target = buttons.find(button => button.title === name) ?? buttons[0];
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    }
  }, [narrow, path]);
  const back = (): void => {
    pendingFocus.current = path;
    setSelected(undefined);
  };
  const showList = !narrow || !path;
  const showViewer = Boolean(path);
  const modeToggle = <div className="segments modes" role="group" aria-label="差异视图">
    <button aria-label="Unified 单栏" title="Unified 单栏" aria-pressed={!split} onClick={() => setManualSplit(false)}>
      <Rows2 strokeWidth={1.75} />单栏
    </button>
    <button aria-label="Split 双栏对比" title="Split 双栏对比" aria-pressed={split} onClick={() => setManualSplit(true)}>
      <Columns2 strokeWidth={1.75} />双栏对比
    </button>
  </div>;
  return <div className="workbench" ref={root} onKeyDown={event => {
    if (narrow && path && event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      back();
    }
  }}>
    {!files.length ? <div className="empty"><FolderOpen strokeWidth={1.75} />当前任务暂无改动文件</div> : <>
      <div className="diff-toolbar">
        {showList ? <>
          <div className="row diff-total"><FileCode2 strokeWidth={1.75} />共 {files.length} 个文件
            {hasStats && <Delta {...totals} />}
          </div>
          <div className="row search">
            <Search strokeWidth={1.75} />
            <input ref={search} type="search" placeholder="搜索文件路径" aria-label="搜索文件路径" value={query}
              onChange={event => setQuery(event.target.value)} />
            {query && <button className="icon" aria-label="清除文件搜索" onClick={() => {
              setQuery(""); search.current?.focus();
            }}><X strokeWidth={1.75} /></button>}
          </div>
          <div className="status-filters" role="group" aria-label="按文件状态筛选">
            {filters.map(([value, label]) => <button key={value} aria-pressed={filter === value}
              onClick={() => setFilter(value)}>{label}</button>)}
          </div>
        </> : <button className="link" onClick={back}><ArrowLeft strokeWidth={1.75} />返回文件列表</button>}
        {showViewer && modeToggle}
      </div>
      {!matches.length ? <div className="empty">没有匹配的文件
        <button className="link" onClick={() => { setFilter("all"); setQuery(""); }}>重置筛选</button>
      </div> : <div className="diff-layout" data-dual={!narrow}>
        {showList && <FileListView files={matches} selected={path} onSelect={name => {
          if (narrow) pendingFocus.current = name;
          setSelected(name);
        }} />}
        {path && <div className="viewer" key={JSON.stringify([task.workspace_key, task.task_id, runId, path, revision, task.updated_at])}>
          <Viewer task={task} path={path} runId={runId} split={split} />
        </div>}
      </div>}
    </>}
  </div>;
}

/** 历史与轮次按需展开，避免加载尚未查看的补丁 */
export function FileChangesSection(props: WorkbenchProps): JSX.Element | null {
  const [open, setOpen] = useState(false);
  if (!props.files.length) return null;
  return <section className="changes-section">
    <button className="changes-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <FileCode2 strokeWidth={1.75} />{props.runId ? "本轮改动文件" : "改动文件"}
      <span className="count">{props.files.length}</span><ChevronDown strokeWidth={1.75} />
    </button>
    {open && <FileDiffWorkbench {...props} />}
  </section>;
}
