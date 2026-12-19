import { useEffect, useState } from "react";
import {
  Activity, AlertCircle, CheckCircle2, ChevronDown, Clock3, Coins, Compass, Cpu, FileDiff, FileText, GitCommitHorizontal,
  MessageSquareText, RefreshCw, Terminal, User, type LucideIcon,
} from "lucide-react";
import { getArtifact } from "../mcp";
import type { Artifact, TaskRecord, TimelineEvent } from "../types";
import { fmtDuration, fmtShortTime, fmtTokens, formatDurationInText, usageTitle } from "../utils/format";
import { EventDetail } from "./EventDetail";
import { Notice, SessionButton } from "./Feedback";
import { FileChangesSection } from "./FileDiffWorkbench";
import { eventFiles } from "./FileListView";
import { MarkdownView } from "./MarkdownView";
import { TerminalLogView } from "./TerminalLogView";

const actors = {
  antigravity: { name: "Antigravity", icon: Compass, tone: "blue" },
  codex: { name: "Codex CLI", icon: Terminal, tone: "green" },
  user: { name: "你", icon: User, tone: "amber" },
  system: { name: "系统", icon: Activity, tone: "neutral" },
  idle: { name: "系统", icon: Activity, tone: "neutral" },
};

/** 详情接口可直接提供完整 Markdown 短文，日志和被截断的预览需要读取归档 */
interface DrawerProps {
  label: string;
  icon: LucideIcon;
  path?: string | null;
  preview?: string | null;
  truncated?: boolean;
  terminal?: boolean;
}

/** 展开后才读取文件，收起或切换事件时丢弃迟到结果 */
function ArtifactContent({ path, preview, truncated, terminal }: DrawerProps): JSX.Element {
  const [loaded, setLoaded] = useState<Artifact>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const needsArchive = preview == null || truncated;
  useEffect(() => {
    if (!needsArchive || !path) return;
    let active = true;
    setError("");
    setLoaded(undefined);
    void getArtifact(path).then(file => {
      if (active) setLoaded(file);
    }).catch(() => {
      if (active) setError("归档读取失败，请检查文件是否仍然存在");
    });
    return () => { active = false; };
  }, [needsArchive, path, revision]);

  const retry = (): void => setRevision(value => value + 1);
  const text = loaded?.content ?? preview;
  if (needsArchive && path && !loaded && !error) return <Notice loading="正在读取归档" />;
  return (
    <div className="artifact">
      {error && <Notice error={error} retry={retry} />}
      {(loaded?.truncated ?? truncated) && <p className="archive-hint">文件较长，仅显示末尾内容</p>}
      {text != null && (terminal ? <TerminalLogView text={text} /> : <MarkdownView text={text} />)}
      {terminal && loaded && <button className="link reload-file" onClick={retry}><RefreshCw strokeWidth={1.75} />重新读取日志</button>}
    </div>
  );
}

/** 抽屉状态按事件和归档路径隔离，轮询更新时保留展开状态 */
function ArtifactDrawer(props: DrawerProps): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const { icon: Icon, label, path, preview } = props;
  if (!path && preview == null) return null;
  return (
    <div className="drawer">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon strokeWidth={1.75} />{label}<ChevronDown strokeWidth={1.75} />
      </button>
      {open && <ArtifactContent key={path} {...props} />}
    </div>
  );
}

/** 轮次元数据保持单行高度，只有确实提供计量或退出码时才显示相应字段 */
function EventMeta({ event }: { event: TimelineEvent }): JSX.Element {
  const usage = event.token_usage;
  const success = event.exit_code === 0;
  const Result = success ? CheckCircle2 : AlertCircle;
  const model = [event.model, event.effort].filter(Boolean).join(" · ");
  return <div className="wrap event-meta">
    {event.mode && <span className="mode mono">{event.mode.toUpperCase()}</span>}
    {event.duration_sec != null && <span><Clock3 strokeWidth={1.75} />{fmtDuration(event.duration_sec)}</span>}
    {usage?.billable_tokens != null && <span title={usageTitle(usage)}>
      <Coins strokeWidth={1.75} />{fmtTokens(usage.billable_tokens)} tok
    </span>}
    {model && <span className="round-model" title={model}><Cpu strokeWidth={1.75} /><b>{model}</b></span>}
    {event.exit_code != null && <span className="outcome" data-tone={success ? "green" : "red"}>
      <Result strokeWidth={1.75} />{success ? "成功" : `失败 (exit ${event.exit_code})`}
    </span>}
    {event.session_id && <SessionButton id={event.session_id} />}
  </div>;
}

/** Git 的末行已包含本轮统计，按原文展示，避免从截断的文件列表推算 */
function DiffStat({ text }: { text: string }): JSX.Element {
  const stat = text.trimEnd();
  const lastBreak = stat.lastIndexOf("\n");
  const summary = stat.slice(lastBreak + 1).trim();
  const label = <><FileDiff strokeWidth={1.75} /><span>{summary}</span></>;
  if (lastBreak === -1) return <div className="diff-stat row">{label}</div>;
  return (
    <details className="diff-stat">
      <summary className="row">{label}<ChevronDown strokeWidth={1.75} /></summary>
      <pre tabIndex={0} aria-label="Git 变更统计">{stat}</pre>
    </details>
  );
}

/** 时间轴遵循服务端事件顺序，文件以任务所属路径为基准 */
export function TimelineList({ task, revision }: { task: TaskRecord; revision: string | number }): JSX.Element {
  const { events } = task;
  if (!events.length) return <div className="empty"><GitCommitHorizontal strokeWidth={1.75} />暂无事件记录</div>;
  return (
    <ol className="timeline">
      {events.map(event => {
        const { name, icon: Icon, tone } = actors[event.actor] ?? actors.system;
        return (
          <li key={event.event_id}>
            <div className="actor-node" data-tone={tone}><Icon strokeWidth={1.75} /></div>
            <div className="event">
              <div className="group">
                <strong data-tone={tone}>{name}</strong>
                <time dateTime={event.timestamp} title={event.timestamp}>{fmtShortTime(event.timestamp)}</time>
              </div>
              <h3>{formatDurationInText(event.title)}</h3>
              <EventMeta event={event} />
              {event.detail.trim() && <EventDetail text={event.detail} />}
              {event.diff_stat.trim() && <DiffStat text={event.diff_stat} />}
              <FileChangesSection task={task} files={eventFiles(event)} runId={event.run_id} revision={revision} />
              <div className="drawers">
                <ArtifactDrawer icon={FileText} label="派工单原文" path={event.prompt_file}
                  preview={event.prompt_preview} truncated={event.prompt_truncated} />
                <ArtifactDrawer icon={MessageSquareText} label="Codex 交差汇报" path={event.last_message_file}
                  preview={event.last_message_preview} truncated={event.last_message_truncated} />
                <ArtifactDrawer icon={Terminal} label="完整终端日志" path={event.log_file} terminal />
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
