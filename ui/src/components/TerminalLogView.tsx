import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, LoaderCircle, RefreshCw, Terminal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { getArtifact } from "../mcp";
import type { Artifact } from "../types";
import type { Tone } from "../utils/format";
import { CopyButton } from "./Feedback";

/** 实时尾部默认跟随新行，历史归档默认从第一行开始 */
interface TerminalProps {
  text: string;
  live?: boolean;
  /** 实时页按需加载的归档路径，历史弹窗继续由调用方读取 */
  fullLog?: string;
  truncated?: boolean;
  onReload?: () => void;
}

/** 依据 CLI 和桥接器输出的行首标识分类，避免将命令参数中的 error 标记为运行错误 */
function lineTone(line: string): Tone | "result" {
  const value = line.trimStart();
  if (/^===\s*CODEX PAIR BRIDGE RESULT/i.test(value)) return "result";
  if (/^(?:\$ |>\s|\/(?:usr\/)?bin\/|(?:bash|zsh|sh) -|apply patch)/.test(value)) return "blue";
  if (/^(?:\[?(?:err(?:or)?|fail(?:ed)?|fatal|panic)\b|npm err!|错误|失败)/i.test(value)) return "red";
  if (/^(?:\[?warn(?:ing)?\b|npm warn|警告)/i.test(value)) return "amber";
  if (/^(?:codex\b|exec$|thinking$|file update|tokens used|succeeded in|diff --git)/i.test(value)) return "green";
  return "neutral";
}

/** 单个归档可能接近 30 万字符，限制一屏中的 DOM 行数 */
const pageSize = 500;

/** 日志跟随仅滚动内部视口，不改变页面、抽屉或选区的位置 */
export const TerminalLogView = memo(function TerminalLogView({
  text: tail, live = false, fullLog, truncated, onReload,
}: TerminalProps): JSX.Element {
  const [archive, setArchive] = useState<Artifact>();
  const [request, setRequest] = useState<"idle" | "loading" | "failed">("idle");
  const [follow, setFollow] = useState(live);
  const [page, setPage] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const loading = request === "loading";
  const text = archive?.content ?? tail;
  const lines = useMemo(() => text ? text.replace(/\r?\n$/, "").split(/\r?\n/) : [], [text]);
  const lastPage = Math.max(0, Math.ceil(lines.length / pageSize) - 1);
  const current = follow ? lastPage : Math.min(page, lastPage);
  const start = current * pageSize;

  useLayoutEffect(() => {
    const pane = viewport.current;
    if (pane && follow) pane.scrollTop = pane.scrollHeight;
  }, [text, follow]);

  /** 手动翻页时从页首阅读，切回正在运行的尾部时恢复跟随 */
  function goToPage(next: number, autoFollow = false): void {
    setFollow(autoFollow);
    setPage(next);
    if (viewport.current) viewport.current.scrollTop = 0;
  }

  /** 首次加载从头阅读，刷新保留页码和已读内容，轮询不覆盖手动加载的快照 */
  async function loadArchive(): Promise<void> {
    if (!fullLog || loading) return;
    setRequest("loading");
    try {
      const result = await getArtifact(fullLog);
      if (!archive) goToPage(0);
      setArchive(result);
      setRequest("idle");
    } catch {
      setRequest("failed");
    }
  }

  /** 直接使用最近一次轮询的尾部，运行中恢复自动跟随 */
  function showTail(): void {
    setArchive(undefined);
    setRequest("idle");
    goToPage(0, live);
  }

  const reload = archive ? loadArchive : onReload;
  const isTail = archive ? archive.truncated : truncated;
  return (
    <section className="terminal" aria-label="终端日志">
      <div className="group log-toolbar">
        <div className="row">
          <Terminal strokeWidth={1.75} /><strong>{archive ? "日志快照" : live ? "实时终端" : "终端日志"}</strong>
          <Badge variant="secondary" className="tabular-nums">{isTail && "末尾 "}{lines.length} 行</Badge>
        </div>
        <div className="row">
          {fullLog && (truncated || archive) && <Button variant="outline" size="sm" disabled={loading}
            aria-busy={loading} onClick={archive ? showTail : loadArchive}>
            {loading && !archive && <LoaderCircle className="spin" aria-hidden="true" />}
            {archive ? "切回尾部" : loading ? "加载中" : "加载完整日志"}
          </Button>}
          <Button variant="ghost" size="icon-sm" title="自动滚动到底部" aria-label="自动滚动" aria-pressed={follow}
            className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
            onClick={() => { setPage(current); setFollow(!follow); }}>
            <ArrowDownToLine strokeWidth={1.75} />
          </Button>
          <CopyButton className={buttonVariants({ variant: "ghost", size: "icon-sm" })} label="日志" text={text} />
          {reload && <Button variant="ghost" size="icon-sm" title="刷新日志" aria-label="刷新日志" disabled={loading} onClick={reload}>
            <RefreshCw strokeWidth={1.75} className={loading ? "spin" : undefined} />
          </Button>}
        </div>
      </div>
      {request === "failed" && <p role="alert" className="archive-hint">日志读取失败，请检查归档文件后重试</p>}
      {archive?.truncated && <p role="status" className="archive-hint">日志超过归档读取上限，仅显示末尾内容</p>}
      {!lines.length ? <div className="empty"><Terminal strokeWidth={1.75} />{live && !archive ? "等待本轮终端输出" : "日志文件为空"}</div> : (
        <div ref={viewport} className="log-body" tabIndex={0} aria-label="日志内容">
          {lines.slice(start, start + pageSize).map((line, i) => (
            <div key={start + i} className="log-line" data-tone={lineTone(line)}>
              <span aria-hidden="true">{start + i + 1}</span><code>{line}</code>
            </div>
          ))}
        </div>
      )}
      {lastPage > 0 && <div className="group log-pages">
        <Button variant="link" size="xs" disabled={!current} onClick={() => goToPage(current - 1)}>上一页</Button>
        <span>{current + 1} / {lastPage + 1}</span>
        <Button variant="link" size="xs" disabled={current === lastPage} onClick={() => goToPage(current + 1)}>下一页</Button>
      </div>}
    </section>
  );
});
