import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Clock3, FileCode2, FileJson2, FileText, MessageSquareText, Terminal, X } from "lucide-react";
import { getArtifact } from "../mcp";
import type { Artifact, TaskRecord, TimelineEvent } from "../types";
import { useOverlay, type Overlay } from "../useOverlay";
import { fmtDuration, fmtShortTime, formatDurationInText } from "../utils/format";
import { CopyButton, Notice } from "./Feedback";
import { FileDiffWorkbench } from "./FileDiffWorkbench";
import { Delta, eventFiles, fileTotals, type ChangedFile } from "./FileListView";
import { MarkdownView } from "./MarkdownView";
import { TerminalLogView } from "./TerminalLogView";

/** 同一组定义驱动时间轴按钮和弹窗标签，缺失的材料不提供入口 */
const tabs = [
  { id: "files", label: "改动文件", icon: FileCode2 },
  { id: "prompt", label: "派工单原文", icon: FileText },
  { id: "report", label: "Codex 汇报", icon: MessageSquareText },
  { id: "result", label: "结构化结果", icon: FileJson2 },
  { id: "log", label: "终端日志", icon: Terminal },
] as const;
type Tab = typeof tabs[number];
type TextTab = Exclude<Tab["id"], "files">;

/** 绑定事件的任务和轮次，避免回放时获取当前工作区的其他记录 */
interface EventProps {
  event: TimelineEvent;
  task: TaskRecord;
  revision: number | string;
  actor: ReactNode;
}

/** 短预览可直接展示，截断预览仍须向归档请求完整内容 */
interface TextSource {
  path?: string | null;
  preview?: string | null;
  truncated?: boolean;
}

/** 只读取当前事件、当前标签的材料，避免将结构化摘要误作完整文件 */
function textSource(event: TimelineEvent, kind: TextTab): TextSource {
  switch (kind) {
    case "log": return { path: event.log_file };
    case "prompt": return { path: event.prompt_file, preview: event.prompt_preview, truncated: event.prompt_truncated };
    case "report": return {
      path: event.last_message_file, preview: event.last_message_preview, truncated: event.last_message_truncated,
    };
    case "result": return { path: event.result_file, preview: event.result_preview, truncated: event.result_truncated };
  }
}

/** 合法 JSON 统一缩进，截断或无法解析的归档按原文安全显示和复制 */
function ResultJson({ text }: { text: string }): JSX.Element {
  const formatted = useMemo((): string => {
    try {
      const value: unknown = JSON.parse(text);
      return JSON.stringify(value, null, 2);
    } catch {
      return text;
    }
  }, [text]);
  if (!formatted.trim()) return <div className="empty">结构化结果为空</div>;
  return <>
    <div className="artifact-tools">
      <CopyButton className="action" label=" JSON" text={formatted}>复制 JSON</CopyButton>
    </div>
    <pre className="result-json" tabIndex={0} aria-label="结构化结果"><code>{formatted}</code></pre>
  </>;
}

/** 复用详情自带的完整短文，只有日志、缺失预览及截断内容才读取归档 */
function ArtifactText({ event, kind }: { event: TimelineEvent; kind: TextTab }): JSX.Element {
  const { path, preview, truncated } = textSource(event, kind);
  const [loaded, setLoaded] = useState<Artifact>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const needsArchive = preview == null || truncated;
  useEffect(() => {
    if (!needsArchive || !path) return;
    let active = true;
    void getArtifact(path).then(file => {
      if (active) setLoaded(file);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [needsArchive, path, revision]);

  const reload = (): void => {
    setFailed(false);
    setLoaded(undefined);
    setRevision(n => n + 1);
  };
  if (needsArchive && path && !loaded && !failed) return <Notice loading="正在读取归档" />;
  const text = loaded?.content ?? preview;
  const inline = kind === "result" && text == null && event.structured_result != null;
  return <div className="artifact">
    {failed && <Notice error="归档读取失败，请检查文件是否仍然存在" retry={reload} />}
    {inline ? <p className="archive-hint">当前显示事件中的结构化摘要</p>
      : (loaded?.truncated ?? truncated) && <p className="archive-hint">文件较长，仅显示末尾内容</p>}
    {kind === "result" && (text != null || inline) &&
      <ResultJson text={text ?? JSON.stringify(event.structured_result, null, 2)} />}
    {kind !== "result" && text != null && (kind === "log" ? <TerminalLogView text={text} onReload={reload} /> : <>
      <div className="artifact-tools">
        <CopyButton className="action" label={kind === "prompt" ? "派工单" : "汇报"} text={text}>复制全文</CopyButton>
      </div>
      <MarkdownView text={text} />
    </>)}
  </div>;
}

/** 仅有原始统计的旧记录也能打开查看，不凭统计行猜测相对路径 */
function ArtifactFiles({ task, event, files, revision }: Omit<EventProps, "actor"> & { files: ChangedFile[] }): JSX.Element {
  return <>
    {event.diff_stat.trim() && <details className="diff-stat" open={!files.length}>
      <summary className="row">Git 变更统计<ChevronDown strokeWidth={1.75} /></summary>
      <pre tabIndex={0} aria-label="Git 变更统计">{event.diff_stat.trimEnd()}</pre>
    </details>}
    {!!files.length && <FileDiffWorkbench task={task} files={files} runId={event.run_id} revision={revision} />}
  </>;
}

/** 退场时保留选中材料和内部滚动位置，直到对话框自身动画结束 */
interface ModalProps extends EventProps, Pick<Overlay<Tab>, "state" | "close" | "onAnimationEnd"> {
  files: ChangedFile[];
  available: Tab[];
  initial: Tab;
}

/** 独立挂载到 body，避免时间轴裁切。卸载后恢复进入弹窗前的焦点和滚动设置 */
function ArtifactModal({
  task, event, actor, files, revision, available, initial, state, close, onAnimationEnd,
}: ModalProps): JSX.Element {
  const [current, setCurrent] = useState(initial);
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const active = available.find(tab => tab.id === current.id) ?? available[0];

  useLayoutEffect(() => {
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = overflow;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  /** 展开的组合框先处理 Escape，其余情况由弹窗先于历史回放处理，Tab 只在弹窗内循环 */
  useEffect(() => {
    function navigate(e: globalThis.KeyboardEvent): void {
      if (e.isComposing || !panel.current) return;
      if (e.key === "Escape") {
        if (e.target instanceof Element && e.target.closest('[role="combobox"][aria-expanded="true"]')) return;
        e.preventDefault();
        close();
      } else if (e.key === "Tab") {
        const items = Array.from(panel.current.querySelectorAll<HTMLElement>(
          'button:enabled, input:enabled, textarea:enabled, summary, [tabindex="0"]',
        )).filter(item => item.tabIndex >= 0 && item.getClientRects().length);
        const index = items.findIndex(item => item === document.activeElement);
        if (index === -1 || index === (e.shiftKey ? 0 : items.length - 1)) {
          e.preventDefault();
          items[e.shiftKey ? items.length - 1 : 0]?.focus();
        }
      }
    }
    window.addEventListener("keydown", navigate, true);
    return () => window.removeEventListener("keydown", navigate, true);
  }, [close]);

  /** 方向键在当前事件实际具备的材料之间循环 */
  function switchTab(e: KeyboardEvent<HTMLDivElement>): void {
    let index = available.indexOf(active);
    if (e.key === "ArrowRight") index = (index + 1) % available.length;
    else if (e.key === "ArrowLeft") index = (index + available.length - 1) % available.length;
    else if (e.key === "Home") index = 0;
    else if (e.key === "End") index = available.length - 1;
    else return;
    e.preventDefault();
    setCurrent(available[index]);
    e.currentTarget.querySelectorAll("button")[index].focus();
  }

  return createPortal(<div className="modal-shade" data-state={state} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="artifact-modal" data-state={state} onAnimationEnd={onAnimationEnd}
      role="dialog" aria-modal="true" aria-labelledby={id + "-title"} ref={panel}>
      <header className="modal-title">
        <h2 id={id + "-title"}>{formatDurationInText(event.title)}</h2>
        <button ref={closeButton} className="icon" aria-label="关闭查看器" title="关闭查看器" onClick={close}>
          <X strokeWidth={1.75} />
        </button>
        <div className="modal-meta wrap">
          {actor}<time dateTime={event.timestamp}>{fmtShortTime(event.timestamp)}</time>
          {event.duration_sec != null && <span className="row"><Clock3 strokeWidth={1.75} />{fmtDuration(event.duration_sec)}</span>}
        </div>
      </header>
      <div className="artifact-tabs" role="tablist" aria-label="本轮材料" onKeyDown={switchTab}>
        {available.map(tab => <button key={tab.id} id={id + tab.id} role="tab" aria-selected={active === tab}
          tabIndex={active === tab ? 0 : -1} aria-controls={id + "-body"} onClick={() => setCurrent(tab)}>
          <tab.icon strokeWidth={1.75} />{tab.label}{tab.id === "files" && <span className="tab-suffix">Diff</span>}
        </button>)}
      </div>
      <div key={active.id} className="modal-body" role="tabpanel" id={id + "-body"} aria-labelledby={id + active.id}
        tabIndex={0}>
        {active.id === "files" ? <ArtifactFiles task={task} event={event} files={files} revision={revision} />
          : <ArtifactText event={event} kind={active.id} />}
      </div>
    </div>
  </div>, document.body);
}

/** 每轮只展示一个文件入口，材料在用户选择时才打开并读取 */
export function EventActions(props: EventProps): JSX.Element | null {
  const { event } = props;
  const { value: selected, show, state, close, onAnimationEnd } = useOverlay<Tab>("dialog-out");
  const files = eventFiles(event);
  const totals = fileTotals(files, event.diff_stat);
  const present = {
    files: files.length || event.diff_stat.trim(),
    prompt: event.prompt_file || event.prompt_preview != null,
    report: event.last_message_file || event.last_message_preview != null,
    result: event.result_file || event.result_preview != null || event.structured_result != null,
    log: event.log_file,
  };
  const available = tabs.filter(tab => present[tab.id]);
  if (!available.length) return null;
  return <div className="event-actions">
    {available.map(tab => <button key={tab.id} aria-haspopup="dialog" onClick={e => {
      e.currentTarget.focus({ preventScroll: true });
      show(tab);
    }}>
      <tab.icon strokeWidth={1.75} />{tab.label}
      {tab.id === "files" && <>
        {totals.count != null && <span className="count">{totals.count}</span>}
        <Delta {...totals} />
      </>}
    </button>)}
    {selected && <ArtifactModal {...props} initial={selected} available={available} files={files}
      state={state} close={close} onAnimationEnd={onAnimationEnd} />}
  </div>;
}
