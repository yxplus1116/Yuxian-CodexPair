import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronDown, Clock3, FileCode2, FileText, MessageSquareText, Terminal, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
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
  { id: "log", label: "终端日志", icon: Terminal },
] as const;
type Tab = typeof tabs[number];
type TextKind = Exclude<Tab["id"], "files"> | "result";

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
function textSource(event: TimelineEvent, kind: TextKind): TextSource {
  switch (kind) {
    case "log": return { path: event.log_file };
    case "prompt": return { path: event.prompt_file, preview: event.prompt_preview, truncated: event.prompt_truncated };
    case "report": return {
      path: event.last_message_file, preview: event.last_message_preview, truncated: event.last_message_truncated,
    };
    case "result": return { path: event.result_file, preview: event.result_preview, truncated: event.result_truncated };
  }
}

/** 复用详情自带的完整短文，只有日志、缺失预览及截断内容才读取归档 */
function useArtifact(event: TimelineEvent, kind: TextKind) {
  const { path, preview, truncated } = textSource(event, kind);
  const [response, setResponse] = useState<{ key: string; file?: Artifact }>();
  const [revision, setRevision] = useState(0);
  const key = path && (preview == null || truncated) ? JSON.stringify([event.event_id, kind, path, revision]) : undefined;
  useEffect(() => {
    if (!key || !path) return;
    let active = true;
    void getArtifact(path).then(file => {
      if (active) setResponse({ key, file });
    }).catch(() => { if (active) setResponse({ key }); });
    return () => { active = false; };
  }, [key, path]);

  const current = response?.key === key ? response : undefined;
  return {
    text: current?.file?.content ?? preview,
    truncated: current?.file?.truncated ?? truncated,
    loading: !!key && !current,
    failed: !!current && !current.file,
    reload: () => setRevision(n => n + 1),
  };
}

function ArtifactText({ event, kind }: { event: TimelineEvent; kind: "prompt" | "log" }): JSX.Element {
  const { text, truncated, loading, failed, reload } = useArtifact(event, kind);
  if (loading) return <Notice loading="正在读取归档" />;
  return <div className="artifact">
    {failed && <Notice error="归档读取失败，请检查文件是否仍然存在" retry={reload} />}
    {truncated && <p className="archive-hint">文件较长，仅显示末尾内容</p>}
    {text != null && (kind === "log" ? <TerminalLogView text={text} onReload={reload} /> : <>
      <div className="artifact-tools">
        <CopyButton label="派工单" text={text}>复制全文</CopyButton>
      </div>
      <MarkdownView text={text} />
    </>)}
  </div>;
}

/** 截断内容不参与解析。JSON 标量保留原文，只有对象和数组提供格式化视图。 */
function useArchiveJson({ text, truncated }: ReturnType<typeof useArtifact>) {
  return useMemo(() => {
    if (truncated || text == null) return;
    try {
      const value: unknown = JSON.parse(text);
      const structured = value !== null && typeof value === "object";
      return { formatted: structured ? JSON.stringify(value, null, 2) : undefined };
    } catch {
      return undefined;
    }
  }, [text, truncated]);
}

type ReportMode = "formatted" | "original";

/** 有两种视图时，仅将带 Markdown 标记的汇报交给阅读器，普通文本保留空白。 */
function hasMarkdown(text: string): boolean {
  return /^(?:#{1,3}\s|>|[ \t]*(?:```|(?:[-*+]|\d+[.)])\s|---|___|\*\*\*))/m.test(text)
    || /\*\*.+?\*\*|`[^`\n]+`/.test(text)
    || /^(?=[|: \t-]*\|)[|: \t-]+$/m.test(text);
}

const pageSize = 500;

function ReportCode({ lines, label }: { lines: string[]; label: string }) {
  const [page, setPage] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => { setPage(0); }, [lines]);
  useEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
  }, [lines, page]);

  const start = page * pageSize;
  const pages = Math.ceil(lines.length / pageSize);
  return <>
    <div ref={viewport} className="result-json log-body" tabIndex={0} aria-label={label}>
      {lines.slice(start, start + pageSize).map((line, i) => (
        <div key={start + i} className="log-line" data-tone="neutral">
          <span aria-hidden="true">{start + i + 1}</span><code>{line}</code>
        </div>
      ))}
    </div>
    {pages > 1 && <div className="group log-pages">
      <Button variant="link" size="xs" disabled={!page} onClick={() => setPage(page - 1)}>上一页</Button>
      <span>{page + 1} / {pages}</span>
      <Button variant="link" size="xs" disabled={page === pages - 1} onClick={() => setPage(page + 1)}>下一页</Button>
    </div>}
  </>;
}

function ReportPanel({ event }: { event: TimelineEvent }): JSX.Element {
  const report = useArtifact(event, "report");
  const result = useArtifact(event, "result");
  const reportJson = useArchiveJson(report);
  const resultJson = useArchiveJson(result)?.formatted;
  const [mode, setMode] = useState<ReportMode>("formatted");
  const json = resultJson ?? reportJson?.formatted;
  const formatted = json != null ? {
    text: json, label: "格式化 JSON", hint: resultJson ? "来自结果归档" : "由汇报原文格式化",
  } : event.structured_result != null ? {
    text: JSON.stringify(event.structured_result, null, 2), label: "结构化摘要", hint: "当前显示事件中的结构化摘要",
  } : undefined;

  const rawResult = result.text != null ? {
    text: result.text, label: result.truncated ? "结果归档末尾" : "结果归档原文",
    hint: result.truncated ? "结果归档较长，仅显示末尾内容"
      : resultJson ? "来自结果归档"
      : result.text.trim() ? "结果归档无法解析为 JSON 对象或数组" : "结果归档为空",
  } : undefined;
  const resultOnly = !event.last_message_file && report.text == null;
  const original = report.text != null ? {
    text: report.text, label: report.truncated ? "汇报末尾" : formatted ? "汇报原文" : "汇报",
    hint: report.truncated ? "汇报较长，仅显示末尾内容" : formatted ? "来自 Codex 汇报原文" : undefined,
  } : resultOnly && resultJson != null && result.text !== resultJson ? rawResult : undefined;
  const view = mode === "original" && original ? original : formatted ?? original ?? rawResult;
  // 结果归档损坏或被截断时，仍可单独查看它，避免覆盖汇报原文或摘要。
  const extra = !resultJson && (formatted || original) ? rawResult : undefined;
  const markdown = view === original && report.text != null && !report.truncated && !reportJson &&
    (!formatted || hasMarkdown(report.text));

  const code = markdown ? undefined : view?.text;
  const lines = useMemo(() => code?.replace(/\r?\n$/, "").split(/\r?\n/), [code]);

  return <div className="artifact [&>.empty]:flex [&>.empty]:flex-wrap [&>.empty]:items-center
    [&>.empty]:justify-center [&>.empty]:py-2">
    {report.loading && <Notice loading="正在读取汇报原文" />}
    {result.loading && <Notice loading="正在读取结果归档" />}
    {report.failed && <Notice error="汇报原文读取失败" retry={report.reload} />}
    {result.failed && <Notice error="结果归档读取失败" retry={result.reload} />}
    {extra && <Collapsible className="shrink-0 border-b border-border px-3 py-1">
      <CollapsibleTrigger render={<Button variant="ghost" size="sm" />} className="group/collapse">
        {extra.hint}<ChevronDown className="size-3.5 group-aria-expanded/collapse:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <CopyButton label={extra.label} text={extra.text}>复制{extra.label}</CopyButton>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap p-3 [overflow-wrap:anywhere]" tabIndex={0} aria-label={extra.label}>{extra.text}</pre>
      </CollapsibleContent>
    </Collapsible>}
    {view && <>
      <div className="artifact-tools flex-wrap items-center gap-2">
        {formatted && original && <ToggleGroup<ReportMode> value={[mode]} aria-label="汇报视图" className="mr-auto"
          onValueChange={next => { if (next[0]) setMode(next[0]); }}>
          <ToggleGroupItem value="formatted">格式化</ToggleGroupItem>
          <ToggleGroupItem value="original">原文</ToggleGroupItem>
        </ToggleGroup>}
        {lines && <Badge variant="secondary" className="tabular-nums">{lines.length} 行</Badge>}
        <CopyButton key={view.hint ?? view.label} label={view.label} text={view.text}>
          复制{markdown && !formatted ? "全文" : view.label}
        </CopyButton>
      </div>
      {view.hint && <p className="archive-hint">{view.hint}</p>}
      {lines ? <ReportCode key={mode} lines={lines} label={view.label} />
        : <MarkdownView text={view.text} />}
    </>}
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
          : tab.id === "report" ? <ReportPanel key={event.event_id} event={event} />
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
    report: event.last_message_file || event.last_message_preview != null ||
      event.result_file || event.result_preview != null || event.structured_result != null,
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
