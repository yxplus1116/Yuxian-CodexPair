import { useEffect, useState } from "react";
import {
  ArrowRight, FileCode2, FileText, GitCommitHorizontal,
  ShieldCheck, Terminal,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getTask } from "../mcp";
import { AntigravityLogo, CodexLogo } from "./BrandLogos";
import type { DashboardState, LiveStatus, TaskRecord } from "../types";
import { CollaborationStage, type StageProps } from "./CollaborationStage";
import { CopyButton } from "./Feedback";
import { taskFiles } from "./FileListView";
import { FileDiffWorkbench } from "./FileDiffWorkbench";
import { MarkdownView } from "./MarkdownView";
import { TerminalLogView } from "./TerminalLogView";
import { TimelineList, TimelineSort, type TimelineJump } from "./TimelineList";
import { TimelineOverviewTrigger } from "./TimelineOverview";
import { collectActiveRuns, PulsingDot } from "./WorkerLanes";

const examples = [
  "/codex-pair 帮我排查并修复当前项目里的一个 Bug",
  "/codex-pair --effort xhigh 评估当前代码库并制定分阶段重构方案",
];

/** 沿用插件建议提示词，点击只复制，由用户在项目对话中发起协作 */
function Onboarding(): JSX.Element {
  return (
    <Card className="onboarding" role="region" aria-label="开始第一次协作">
      <div className="intro">
        <h2>开始第一次协作</h2>
        <p>在项目对话中输入 <code>/codex-pair</code> 并描述需求，即可在这里跟进进度、查看代码改动和审查结果。</p>
        <div className="diagram" aria-label="协作流程">
          <div data-tone="blue"><span><AntigravityLogo /></span>规划</div>
          <ArrowRight strokeWidth={1.75} />
          <div data-tone="green"><span><CodexLogo /></span>编码</div>
          <ArrowRight strokeWidth={1.75} />
          <div data-tone="blue"><span><ShieldCheck strokeWidth={1.75} /></span>独立审查</div>
        </div>
        <div className="examples">
          <h3>复制示例指令</h3>
          {examples.map((example, index) => (
            <CopyButton key={example} variant="outline" text={example} label={`示例指令 ${index + 1}`}
              className="h-auto w-full justify-between gap-3 whitespace-normal p-3 text-left text-[13px] leading-relaxed max-[520px]:[&_code]:block">
              <span className="min-w-0"><code className="text-primary">/codex-pair</code>{example.slice("/codex-pair".length)}</span>
            </CopyButton>
          ))}
        </div>
      </div>
    </Card>
  );
}

const panels = [
  { id: "timeline", prefix: "本任务", name: "时间轴", icon: GitCommitHorizontal },
  { id: "files", prefix: "", name: "改动文件", icon: FileCode2 },
  { id: "prompt", prefix: "本轮", name: "派工单", icon: FileText },
  { id: "log", prefix: "", name: "实时日志", icon: Terminal },
] as const;

/** 排序和跳转属于当前任务，切换页签后仍沿用用户选择的顺序 */
interface LiveTimelineProps {
  task: TaskRecord | null;
  live: LiveStatus;
  revision: number;
  jump?: TimelineJump;
  descending: boolean;
  onOpenLog: () => void;
  onOpenFiles: () => void;
}

/** 仅在查看含裁剪正文的实时轴时补齐原文，不用历史详情覆盖更新的实时事件 */
function LiveTimeline({ task, live, revision, jump, descending, onOpenLog, onOpenFiles }: LiveTimelineProps): JSX.Element {
  const workspaceKey = task?.workspace_key ?? "";
  const taskId = task?.task_id ?? "";
  const events = task?.events ?? [];
  const [details, setDetails] = useState<Map<string, string>>();
  const [failed, setFailed] = useState(false);
  const clipped = events.filter(event => event.detail.endsWith("\n... (点击查看完整内容)"));
  const ids = task && clipped.length ? JSON.stringify(clipped.map(event => event.event_id)) : undefined;
  useEffect(() => {
    if (!ids || !workspaceKey || !taskId) return;
    let active = true;
    setFailed(false);
    void getTask({ workspace_key: workspaceKey, task_id: taskId }).then(full => {
      if (active) setDetails(new Map(full.events.map(event => [event.event_id, event.detail])));
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [workspaceKey, taskId, ids, revision]);
  const timeline = task && details && clipped.length ? {
    ...task, events: events.map(event => clipped.includes(event)
      ? { ...event, detail: details.get(event.event_id) ?? event.detail } : event),
  } : task;
  return <>
    {events.length === 30 && <p className="archive-hint">显示最近 30 条记录，完整时间轴可在历史回放中查看</p>}
    {ids && failed && <p className="archive-hint" role="alert">部分正文仅显示摘要，请刷新看板重试</p>}
    <TimelineList task={timeline} live={live} revision={revision} hideHeader showWorkers
      descending={descending} jump={jump} onOpenLog={onOpenLog} onOpenFiles={onOpenFiles} />
  </>;
}

/** 轮询仅更新轻量快照，终端按轮次和归档路径隔离按需读取的日志 */
function Inspector({ state, revision }: { state: DashboardState; revision: number }): JSX.Element {
  const [active, setActive] = useState<typeof panels[number]["id"]>("timeline");
  const [descending, setDescending] = useState(true);
  const [jump, setJump] = useState<TimelineJump>();
  const { active_task: task, live, live_prompt_preview: prompt } = state;
  const events = task?.events ?? [];
  const files = task ? taskFiles(task) : [];
  const activeRuns = collectActiveRuns(live, task);
  const isRunning = activeRuns.length > 0;
  const hasTimeline = Boolean(task || isRunning);
  const counts = { log: null, prompt: null, files: files.length, timeline: events.length };
  /** 切换到时间轴和定位同批提交，连续选择同一事件也会重新定位 */
  function selectEvent(id: string): void {
    setActive("timeline");
    setJump(previous => ({ id, nonce: (previous?.nonce ?? 0) + 1 }));
  }

  return (
    <Tabs value={active} onValueChange={id => { setJump(undefined); setActive(id); }}
      render={<Card className="inspector" role="region" aria-label="实时详情" />}>
      <div className="inspector-tabs items-center gap-2 overflow-x-auto bg-card px-3 max-[600px]:gap-1 max-[600px]:px-1.5 max-[480px]:gap-0.5 max-[480px]:px-1">
        {events.length > 0 && (
          <div className="shrink-0">
            <TimelineOverviewTrigger events={events} onSelectEvent={selectEvent} />
          </div>
        )}
        <TabsList variant="underline" aria-label="检查内容"
          className="min-w-0 shrink-0 gap-1 border-b-0 max-[720px]:flex-1 max-[480px]:gap-0.5">
          {panels.map(({ id, prefix, name, icon: Icon }) => (
            <TabsTrigger key={id} value={id}
              className="focus-visible:ring-inset max-[720px]:flex-auto max-[720px]:px-2 max-[480px]:gap-1 max-[480px]:px-1.5 max-[480px]:text-xs">
              <Icon aria-hidden="true" className="size-4 shrink-0 max-[720px]:hidden" />
              <span><span className="max-[720px]:hidden">{prefix}</span>{name}</span>
              {isRunning && (id === "timeline" || id === "log") && <PulsingDot tone="blue" />}
              {counts[id] != null && (
                <Badge variant="secondary" className="px-1.5 py-0 text-[11px] tabular-nums max-[720px]:hidden">
                  {counts[id]}
                </Badge>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        {active === "timeline" && events.length >= 2 && (
          <TimelineSort descending={descending} onToggleDescending={() => setDescending(value => !value)} />
        )}
      </div>
      <TabsContent value="timeline" className="inspector-pane focus-visible:ring-inset">
        {hasTimeline ? (
          <LiveTimeline task={task} live={live} revision={revision} jump={jump} descending={descending}
            onOpenLog={() => setActive("log")} onOpenFiles={() => setActive("files")} />
        ) : (
          <div className="empty"><GitCommitHorizontal strokeWidth={1.75} />暂无事件记录</div>
        )}
      </TabsContent>
      <TabsContent value="files" className="inspector-pane focus-visible:ring-inset">
        {task ? (
          <FileDiffWorkbench task={task} files={files}
            revision={isRunning ? `${revision}/${live.updated_at}` : revision} live={isRunning} />
        ) : (
          <div className="empty"><FileCode2 strokeWidth={1.75} />暂无任务文件记录</div>
        )}
      </TabsContent>
      <TabsContent value="prompt" className="inspector-pane focus-visible:ring-inset">
        {prompt ? <>
          <div className="group preview-toolbar sticky top-0 z-[1] bg-card">
            <span>派工单预览</span><CopyButton label="派工单预览" text={prompt} />
          </div>
          <MarkdownView text={prompt} />
        </> : <div className="empty"><FileText strokeWidth={1.75} />本轮尚未下发派工单</div>}
      </TabsContent>
      <TabsContent value="log" className="inspector-pane focus-visible:ring-inset">
        <TerminalLogView key={JSON.stringify([live.run_id, state.live_log_file])}
          text={state.live_log_tail} live={isRunning} fullLog={state.live_log_file} truncated={state.live_log_truncated} />
      </TabsContent>
    </Tabs>
  );
}

/** 新任务切换时重置查看器，轮询同一任务时保持页签和抽屉 */
export function LiveView(props: StageProps & { revision: number }): JSX.Element {
  const { active_task: task, live, active_workspace_key: workspace } = props.state;
  if (!task && !live.running && !live.active_runs?.some(run => run.running)) return <Onboarding />;
  // 任务被归档轮换移除时，服务端可能回退到同一工作区的其他记录
  let state = props.state;
  if (live.task_id && task && task.task_id !== live.task_id) {
    state = live.running ? { ...state, active_task: null }
      : { ...state, live: { last_action: "", active_runs: live.active_runs } };
  }
  return <>
    <CollaborationStage {...props} state={state} />
    <Inspector revision={props.revision} key={JSON.stringify([workspace, state.active_task?.task_id ?? live.task_id])} state={state} />
  </>;
}
