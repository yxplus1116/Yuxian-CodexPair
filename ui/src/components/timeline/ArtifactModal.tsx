import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronDown, Clock3, FileCode2, FileJson2, FileText, MessageSquareText, Terminal, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { eventFiles, fileTotals, type ChangedFile } from "@/domain/files/changes";
import { getArtifact } from "@/services/mcp";
import type { Artifact, TaskRecord, TimelineEvent } from "@/schemas/dashboard";
import { fmtDuration, fmtShortTime } from "@/lib/format";
import { CopyButton, Notice } from "@/components/shared/Feedback";
import { FileDiffWorkbench } from "@/components/files/FileDiffWorkbench";
import { Delta } from "@/components/files/FileListView";
import { MarkdownView } from "@/components/shared/MarkdownView";
import { TerminalLogView } from "@/components/shared/TerminalLogView";
import { buildDispatchKindMap, deriveEventTitle } from "@/domain/timeline/titles";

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
      <CopyButton label=" JSON" text={formatted}>复制 JSON</CopyButton>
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
        <CopyButton label={kind === "prompt" ? "派工单" : "汇报"} text={text}>复制全文</CopyButton>
      </div>
      <MarkdownView text={text} />
    </>)}
  </div>;
}

/** 仅有原始统计的旧记录也能打开查看，不凭统计行猜测相对路径 */
function ArtifactFiles({ task, event, files, revision }: Omit<EventProps, "actor"> & { files: ChangedFile[] }): JSX.Element {
  return <>
    {event.diff_stat.trim() && <Collapsible className="diff-stat" defaultOpen={!files.length}>
      <CollapsibleTrigger render={<Button variant="ghost" size="sm" />}
        className="group/collapse w-full justify-start rounded-none px-3 focus-visible:ring-inset">
        Git 变更统计<ChevronDown className="size-3.5 group-aria-expanded/collapse:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <pre tabIndex={0} aria-label="Git 变更统计">{event.diff_stat.trimEnd()}</pre>
      </CollapsibleContent>
    </Collapsible>}
    {!!files.length && <FileDiffWorkbench task={task} files={files} runId={event.run_id} revision={revision} />}
  </>;
}

interface ModalProps extends EventProps {
  files: ChangedFile[];
  available: Tab[];
  initial: Tab;
  finalFocus: RefObject<HTMLButtonElement>;
}

function ArtifactModal({
  task, event, actor, files, revision, available, initial, finalFocus,
}: ModalProps): JSX.Element {
  const closeButton = useRef<HTMLButtonElement>(null);
  const dispatchKinds = useMemo(() => buildDispatchKindMap(task.events), [task.events]);
  return <DialogContent initialFocus={closeButton} finalFocus={finalFocus} showCloseButton={false}
    className="max-w-[min(1180px,calc(100vw-24px))] h-[min(86dvh,860px)] w-full p-0 gap-0 overflow-hidden">
    <DialogHeader className="relative shrink-0 pb-2 pl-4 pr-12 pt-3">
      <DialogTitle className="line-clamp-2">{deriveEventTitle(event, dispatchKinds)}</DialogTitle>
      <DialogClose ref={closeButton} aria-label="关闭查看器" title="关闭查看器"
        render={<Button variant="ghost" size="icon-sm" className="absolute right-2 top-2" />}>
        <X strokeWidth={1.75} />
      </DialogClose>
      <div className="modal-meta wrap">
        {actor}<time dateTime={event.timestamp}>{fmtShortTime(event.timestamp)}</time>
        {event.duration_sec != null && <span className="row"><Clock3 strokeWidth={1.75} />{fmtDuration(event.duration_sec)}</span>}
      </div>
    </DialogHeader>
    <Tabs defaultValue={initial.id} className="flex min-h-0 flex-1 flex-col">
      <TabsList variant="underline" activateOnFocus aria-label="本轮材料"
        className="shrink-0 overflow-x-auto px-2 max-[620px]:gap-0 max-[620px]:px-1">
        {available.map(tab => <TabsTrigger key={tab.id} value={tab.id}
          className="shrink-0 focus-visible:ring-inset max-[620px]:grow max-[620px]:px-2">
          <tab.icon className="max-[620px]:hidden" strokeWidth={1.75} />{tab.label}
          {tab.id === "files" && <span className="max-[620px]:hidden">Diff</span>}
        </TabsTrigger>)}
      </TabsList>
      {available.map(tab => <TabsContent key={tab.id} value={tab.id} className="modal-body min-h-0 flex-1 focus-visible:ring-inset">
        {tab.id === "files" ? <ArtifactFiles task={task} event={event} files={files} revision={revision} />
          : <ArtifactText event={event} kind={tab.id} />}
      </TabsContent>)}
    </Tabs>
  </DialogContent>;
}

/** 每轮只展示一个文件入口，材料在用户选择时才打开并读取 */
export function EventActions(props: EventProps): JSX.Element | null {
  const { event } = props;
  const [selected, setSelected] = useState<Tab>();
  const origin = useRef<HTMLButtonElement | null>(null);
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
  // 退场完成后再释放材料，保留当前页签、滚动位置和原入口。
  return <Dialog onOpenChangeComplete={open => { if (!open) setSelected(undefined); }}>
    <div className="mt-2.5 flex flex-wrap gap-2">
      {available.map(tab => <DialogTrigger key={tab.id} render={<Button variant="outline" size="sm" className="max-w-full" />}
        onClick={e => {
          origin.current = e.currentTarget;
          setSelected(tab);
        }}>
        <tab.icon strokeWidth={1.75} />{tab.label}
        {tab.id === "files" && <>
          {totals.count != null && <Badge variant="secondary" className="px-1.5 py-0">{totals.count}</Badge>}
          <Delta {...totals} />
        </>}
      </DialogTrigger>)}
    </div>
    {selected && <ArtifactModal {...props} initial={selected} available={available} files={files} finalFocus={origin} />}
  </Dialog>;
}
