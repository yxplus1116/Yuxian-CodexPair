import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight, FileCode2, FileText, GitCommitHorizontal,
  ShieldCheck, Terminal,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { taskFiles } from "@/domain/files/changes";
import { isClipped, useTaskArchive, type StageModals } from "@/hooks/useStageModals";
import { AntigravityLogo, CodexLogo } from "@/components/shell/BrandLogos";
import type { DashboardState, LiveStatus, TaskRecord } from "@/schemas/dashboard";
import { CollaborationStage, type StageProps } from "./CollaborationStage";
import { PlanApprovalModal } from "./PlanApprovalModal";
import { CompletionReportModal } from "@/components/shared/CompletionReportModal";
import { CopyButton } from "@/components/shared/Feedback";
import { FileDiffWorkbench } from "@/components/files/FileDiffWorkbench";
import { MarkdownView } from "@/components/shared/MarkdownView";
import { TerminalLogView } from "@/components/shared/TerminalLogView";
import { buildTimelineEntries, collectActiveRuns } from "@/domain/timeline/entries";
import { TimelineList, TimelineSort, type TimelineJump } from "@/components/timeline/TimelineList";
import { TimelineOverviewTrigger } from "@/components/timeline/TimelineOverview";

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

/** 保留归档顺序，重叠部分以实时快照为准，末尾追加归档尚未收录的新事件。 */
function mergeLiveTask(task: TaskRecord, full: TaskRecord): TaskRecord {
  const pending = new Map(task.events.map(event => [event.event_id, event]));
  const events = full.events.map(event => {
    const live = pending.get(event.event_id);
    if (!live) return event;
    pending.delete(event.event_id);
    return {
      ...event, ...live,
      detail: isClipped(live) ? event.detail : live.detail,
      prompt_preview: live.prompt_preview ?? event.prompt_preview,
      prompt_truncated: live.prompt_truncated ?? event.prompt_truncated,
      last_message_preview: live.last_message_preview ?? event.last_message_preview,
      last_message_truncated: live.last_message_truncated ?? event.last_message_truncated,
      result_preview: live.result_preview ?? event.result_preview,
      result_truncated: live.result_truncated ?? event.result_truncated,
    };
  });
  events.push(...pending.values());
  return { ...task, events, workers: task.workers?.length ? task.workers : full.workers };
}

/** 各页签共用归档，只在任务或事件窗口变化时补齐，避免每次轮询都请求详情。 */
function useEnrichedLiveTask(task: TaskRecord | null, history: DashboardState["history"]) {
  const workspaceKey = task?.workspace_key ?? "";
  const taskId = task?.task_id ?? "";
  const events = task?.events ?? [];
  const card = history.find(item => item.workspace_key === workspaceKey && item.task_id === taskId);
  const eventCount = card?.event_count ?? events.length;
  const clippedIds = events.filter(isClipped).map(event => event.event_id);
  const needsFetch = Boolean(workspaceKey && taskId)
    && (eventCount > events.length || events.length >= 30 || clippedIds.length > 0);
  const firstId = events[0]?.event_id;
  const lastId = events[events.length - 1]?.event_id;
  const archive = useTaskArchive(task, needsFetch
    ? JSON.stringify([task?.updated_at, eventCount, firstId, lastId, clippedIds]) : undefined);
  const full = archive?.full;
  const enrichedTask = useMemo(() => task && full ? mergeLiveTask(task, full) : task, [task, full]);
  const truncatedHistory = eventCount > (enrichedTask?.events.length ?? 0)
    || (!card && events.length === 30 && !full);
  return { archive, enrichedTask, truncatedHistory, failed: Boolean(archive?.failed) };
}

/** 排序和跳转属于当前任务，切换页签后仍沿用用户选择的顺序 */
interface LiveTimelineProps {
  task: TaskRecord | null;
  archived?: TaskRecord;
  live: LiveStatus;
  revision: number;
  jump?: TimelineJump;
  descending: boolean;
  truncatedHistory: boolean;
  failed: boolean;
  onOpenLog: () => void;
  onOpenFiles: () => void;
}

function LiveTimeline({
  task, archived, live, revision, jump, descending, truncatedHistory, failed, onOpenLog, onOpenFiles,
}: LiveTimelineProps): JSX.Element {
  // 请求期间仍可能有实时事件到达，只在归档真正换入的那一帧静默补齐。
  const previousArchive = useRef(archived);
  const backfilling = !!archived && archived !== previousArchive.current;
  useLayoutEffect(() => { previousArchive.current = archived; }, [archived]);
  return <>
    {truncatedHistory && <p className="archive-hint">{task?.events.length === 30
      ? "显示最近 30 条记录，完整时间轴可在历史回放中查看"
      : "记录尚未补齐，完整时间轴可在历史回放中查看"}</p>}
    {failed && <p className="archive-hint" role="alert">未能补齐时间轴记录或正文，请重新打开实时视图重试</p>}
    <TimelineList task={task} live={live} revision={revision} hideHeader backfilling={backfilling}
      descending={descending} jump={jump} onOpenLog={onOpenLog} onOpenFiles={onOpenFiles} />
  </>;
}

type Panel = typeof panels[number]["id"];

/** 轮询仅更新轻量快照，终端按轮次和归档路径隔离按需读取的日志 */
function Inspector({ state, revision, archive, enrichedTask, truncatedHistory, failed, jumpRequest, active, setActive }:
  ReturnType<typeof useEnrichedLiveTask> & {
    state: DashboardState; revision: number; jumpRequest?: TimelineJump; active: Panel; setActive: (id: Panel) => void;
  }
): JSX.Element {
  const [descending, setDescending] = useState(true);
  const [jump, setJump] = useState<TimelineJump>();
  const { active_task: task, live, live_prompt_preview: prompt } = state;
  const effectiveTask = enrichedTask ?? task;
  const entries = useMemo(() => buildTimelineEntries(enrichedTask, live), [enrichedTask, live]);
  const enrichedEvents = enrichedTask?.events ?? [];
  const files = effectiveTask ? taskFiles(effectiveTask) : [];
  const activeRuns = collectActiveRuns(live, task);
  const isRunning = activeRuns.length > 0;
  const hasTimeline = entries.length > 0 || Boolean(enrichedTask || isRunning);
  const counts = { log: null, prompt: null, files: files.length, timeline: entries.length };
  /** 切换到时间轴和定位同批提交，连续选择同一事件也会重新定位 */
  function selectEvent(id: string): void {
    setActive("timeline");
    setJump(previous => ({ id, nonce: (previous?.nonce ?? 0) + 1 }));
  }

  useEffect(() => {
    if (jumpRequest) selectEvent(jumpRequest.id);
  }, [jumpRequest]);

  return (
    <Tabs value={active} onValueChange={id => { setJump(undefined); setActive(id); }}
      render={<Card className="inspector" role="region" aria-label="实时详情" />}>
      <div className="inspector-tabs items-center gap-2 overflow-x-auto bg-card px-3 max-[600px]:gap-1 max-[600px]:px-1.5 max-[480px]:gap-0.5 max-[480px]:px-1">
        {entries.length > 0 && (
          <div className="shrink-0">
            <TimelineOverviewTrigger events={enrichedEvents} entries={entries} onSelectEvent={selectEvent} />
          </div>
        )}
        <TabsList variant="underline" aria-label="检查内容"
          className="min-w-0 shrink-0 gap-1 border-b-0 max-[720px]:flex-1 max-[480px]:gap-0.5">
          {panels.map(({ id, prefix, name, icon: Icon }) => (
            <TabsTrigger key={id} value={id}
              className="focus-visible:ring-inset max-[720px]:flex-auto max-[720px]:px-2 max-[480px]:gap-1 max-[480px]:px-1.5 max-[480px]:text-xs">
              <Icon aria-hidden="true" className="size-4 shrink-0 max-[720px]:hidden" />
              <span><span className="max-[720px]:hidden">{prefix}</span>{name}</span>
              {counts[id] != null && (
                <Badge variant="secondary" className="px-1.5 py-0 text-[11px] tabular-nums max-[720px]:hidden">
                  {counts[id]}
                </Badge>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        {active === "timeline" && entries.length >= 2 && (
          <TimelineSort descending={descending} onToggleDescending={() => setDescending(value => !value)} />
        )}
      </div>
      <TabsContent value="timeline" className="inspector-pane focus-visible:ring-inset">
        {hasTimeline ? (
          <LiveTimeline task={enrichedTask} archived={archive?.full} live={live} revision={revision} jump={jump} descending={descending}
            truncatedHistory={truncatedHistory} failed={failed}
            onOpenLog={() => setActive("log")} onOpenFiles={() => setActive("files")} />
        ) : (
          <div className="empty"><GitCommitHorizontal strokeWidth={1.75} />暂无事件记录</div>
        )}
      </TabsContent>
      <TabsContent value="files" className="inspector-pane focus-visible:ring-inset">
        {effectiveTask ? (
          <FileDiffWorkbench task={effectiveTask} files={files}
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

/** 归档轮换时服务端可能回退到其他任务，弹窗与舞台必须看到同一个快照。 */
export function liveViewState(state: DashboardState): DashboardState {
  const { active_task: task, live } = state;
  if (live.task_id && task && task.task_id !== live.task_id) {
    return live.running ? { ...state, active_task: null }
      : { ...state, live: { last_action: "", active_runs: live.active_runs } };
  }
  return state;
}

type LiveProps = Omit<StageProps, "onOpenStage"> & { revision: number; modals: StageModals };

/** 新任务切换时重置查看器，轮询同一任务时保持页签和抽屉 */
export function LiveView(props: LiveProps): JSX.Element {
  const { state } = props;
  const { active_task: task, live, active_workspace_key: workspace } = state;
  if (!task && !live.running && !live.active_runs?.some(run => run.running)) return <Onboarding />;
  return <LiveTask key={JSON.stringify([workspace, state.active_task?.task_id ?? live.task_id])}
    {...props} />;
}

function LiveTask({ state, revision, modals, ...stage }: LiveProps): JSX.Element {
  const task = state.active_task;
  const modal = modals.forTask(task);
  const details = useEnrichedLiveTask(task, state.history);
  const [active, setActive] = useState<Panel>("timeline");
  const [jumpRequest, setJumpRequest] = useState<TimelineJump>();
  function onJumpToBatch(id: string): void {
    setJumpRequest(previous => ({ id, nonce: (previous?.nonce ?? 0) + 1 }));
  }
  return <>
    <CollaborationStage {...stage} state={state} enrichedTask={details.enrichedTask}
      onOpenStage={modals.open} onJumpToBatch={onJumpToBatch} />
    <Inspector state={state} revision={revision} {...details} jumpRequest={jumpRequest} active={active} setActive={setActive} />
    {task && modal?.kind === "plan" && <PlanApprovalModal key={modal.key} task={task} archive={details.archive}
      canSendMessage={stage.canSendMessage} onClose={modals.close} />}
    {task && modal?.kind === "completed" && <CompletionReportModal key={modal.key} task={task} archive={details.archive}
      celebrate={modal.celebrate} onClose={modals.close} onOpenFiles={() => setActive("files")} />}
  </>;
}
