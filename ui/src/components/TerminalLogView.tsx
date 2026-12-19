import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, RefreshCw, Terminal } from "lucide-react";
import type { Tone } from "../utils/format";
import { CopyButton } from "./Feedback";

/** 实时尾部默认跟随新行，历史归档默认从第一行开始 */
interface TerminalProps {
  text: string;
  live?: boolean;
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
export const TerminalLogView = memo(function TerminalLogView({ text, live = false, onReload }: TerminalProps): JSX.Element {
  const [follow, setFollow] = useState(live);
  const [page, setPage] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => text ? text.replace(/\r?\n$/, "").split(/\r?\n/) : [], [text]);
  const lastPage = Math.max(0, Math.ceil(lines.length / pageSize) - 1);
  const current = follow ? lastPage : Math.min(page, lastPage);
  const start = current * pageSize;

  useLayoutEffect(() => {
    const pane = viewport.current;
    if (pane && follow) pane.scrollTop = pane.scrollHeight;
  }, [text, follow]);

  function goToPage(next: number): void {
    setFollow(false);
    setPage(next);
    if (viewport.current) viewport.current.scrollTop = 0;
  }

  return (
    <section className="terminal" aria-label="终端日志">
      <div className="group log-toolbar">
        <div className="row">
          <Terminal strokeWidth={1.75} /><strong>{live ? "实时终端" : "终端日志"}</strong>
          <span className="count">{lines.length} 行</span>
        </div>
        <div className="row">
          <button className="icon" title="自动滚动到底部" aria-label="自动滚动" aria-pressed={follow}
            onClick={() => { setPage(current); setFollow(!follow); }}>
            <ArrowDownToLine strokeWidth={1.75} />
          </button>
          <CopyButton label="日志" text={text} />
          {onReload && <button className="icon" title="重新读取日志" aria-label="重新读取日志" onClick={onReload}>
            <RefreshCw strokeWidth={1.75} />
          </button>}
        </div>
      </div>
      {!lines.length ? <div className="empty"><Terminal strokeWidth={1.75} />{live ? "等待本轮终端输出" : "日志文件为空"}</div> : (
        <div ref={viewport} className="log-body" tabIndex={0} aria-label="日志内容">
          {lines.slice(start, start + pageSize).map((line, i) => (
            <div key={start + i} className="log-line" data-tone={lineTone(line)}>
              <span aria-hidden="true">{start + i + 1}</span><code>{line}</code>
            </div>
          ))}
        </div>
      )}
      {lastPage > 0 && <div className="group log-pages">
        <button className="link" disabled={!current} onClick={() => goToPage(current - 1)}>上一页</button>
        <span>{current + 1} / {lastPage + 1}</span>
        <button className="link" disabled={current === lastPage} onClick={() => goToPage(current + 1)}>下一页</button>
      </div>}
    </section>
  );
});
