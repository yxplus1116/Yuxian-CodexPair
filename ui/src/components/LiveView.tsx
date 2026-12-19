import { useState } from "react";
import {
  ArrowRight, Code2, Compass, FileCode2, FileText, GitCommitHorizontal,
  ShieldCheck, Terminal,
} from "lucide-react";
import type { DashboardState } from "../types";
import { CollaborationStage, type StageProps } from "./CollaborationStage";
import { CopyButton } from "./Feedback";
import { FileListView, taskFiles } from "./FileListView";
import { MarkdownView } from "./MarkdownView";
import { TerminalLogView } from "./TerminalLogView";
import { TimelineList } from "./TimelineList";

const examples = [
  "/codex-pair 帮我排查并修复当前项目里的一个 Bug",
  "/codex-pair 评估当前代码库并制定分阶段重构方案",
];

/** 沿用插件建议提示词，点击只复制，由用户在项目对话中发起协作 */
function Onboarding(): JSX.Element {
  return (
    <section className="card onboarding">
      <div className="intro">
        <h2>开始第一次协作</h2>
        <p>在项目对话中输入 <code>/codex-pair</code> 并描述需求，即可在这里跟进进度、查看代码改动和审查结果。</p>
        <div className="diagram" aria-label="协作流程">
          <div data-tone="blue"><span><Compass strokeWidth={1.75} /></span>规划</div>
          <ArrowRight strokeWidth={1.75} />
          <div data-tone="green"><span><Code2 strokeWidth={1.75} /></span>编码</div>
          <ArrowRight strokeWidth={1.75} />
          <div data-tone="blue"><span><ShieldCheck strokeWidth={1.75} /></span>独立审查</div>
        </div>
        <div className="examples">
          <h3>复制示例指令</h3>
          {examples.map((example, index) => (
            <CopyButton key={example} className="example" text={example} label={`示例指令 ${index + 1}`}>
              <span><code>/codex-pair</code>{example.slice("/codex-pair".length)}</span>
            </CopyButton>
          ))}
        </div>
      </div>
    </section>
  );
}

const panels = [
  { id: "log", name: "实时日志", icon: Terminal },
  { id: "prompt", name: "本轮派工单", icon: FileText },
  { id: "files", name: "改动文件", icon: FileCode2 },
  { id: "timeline", name: "本任务时间轴", icon: GitCommitHorizontal },
] as const;

/** 运行期间仅使用轻量快照，完整材料由时间轴按需读取 */
function Inspector({ state }: { state: DashboardState }): JSX.Element {
  const [active, setActive] = useState<typeof panels[number]["id"]>("log");
  const { active_task: task, live, live_prompt_preview: prompt } = state;
  const events = task?.events ?? [];
  const counts = { log: null, prompt: null, files: task?.changed_files.length ?? 0, timeline: events.length };
  return (
    <section className="card inspector" aria-label="实时详情">
      <nav aria-label="检查内容" className="inspector-tabs">
        {panels.map(({ id, name, icon: Icon }) => (
          <button key={id} aria-pressed={active === id} onClick={() => setActive(id)}>
            <Icon strokeWidth={1.75} />{name}
            {counts[id] != null && <span className="count">{counts[id]}</span>}
          </button>
        ))}
      </nav>
      {active === "log" && <TerminalLogView key={live.run_id} text={state.live_log_tail} live={live.running} />}
      {active === "prompt" && (prompt ? <>
        <div className="group preview-toolbar">
          <span>派工单预览</span><CopyButton label="派工单预览" text={prompt} />
        </div>
        <MarkdownView text={prompt} />
      </> : <div className="empty"><FileText strokeWidth={1.75} />本轮尚未下发派工单</div>)}
      {active === "files" && <FileListView files={task ? taskFiles(task) : []} cwd={task?.cwd ?? ""} />}
      {active === "timeline" && <>
        {events.length === 30 && <p className="archive-hint">显示最近 30 条记录，完整时间轴可在历史回放中查看</p>}
        <TimelineList events={events} cwd={task?.cwd ?? ""} />
      </>}
    </section>
  );
}

/** 新任务切换时重置查看器，轮询同一任务时保持页签和抽屉 */
export function LiveView(props: StageProps): JSX.Element {
  const { active_task: task, live, active_workspace_key: workspace } = props.state;
  if (!task && !live.running) return <Onboarding />;
  // 任务被归档轮换移除时，服务端可能回退到同一工作区的其他记录
  const mismatch = live.running && live.task_id && task && task.task_id !== live.task_id;
  const state = mismatch ? { ...props.state, active_task: null } : props.state;
  return <>
    <CollaborationStage {...props} state={state} />
    <Inspector key={JSON.stringify([workspace, state.active_task?.task_id ?? live.task_id])} state={state} />
  </>;
}
