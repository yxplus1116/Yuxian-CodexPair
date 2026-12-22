import { useState } from "react";
import { ChevronDown, GitBranch, GitFork } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { TaskRecord, Worker } from "../types";
import { structuredStatusMeta, type Tone } from "../utils/format";
import { FileDiffWorkbench } from "./FileDiffWorkbench";
import { Delta, fileTotals, taskFiles } from "./FileListView";

/** 实现阶段的结果沿用时间轴文案，工作区生命周期另行标识 */
const laneStatuses = new Map<string, { label: string; tone: Tone }>([
  ["running", { label: "运行中", tone: "blue" }],
  ["clarifying", { label: "待澄清", tone: "amber" }],
  ["failed", { label: "运行失败", tone: "red" }],
  ["interrupted", { label: "已中止", tone: "amber" }],
  ["merged", { label: "已合并", tone: "green" }],
  ["removed", { label: "已清理", tone: "neutral" }],
]);

/** 文件统计仅来自候选快照，不将缺失的提交数或脏状态当成零 */
function LaneCard({ worker, expanded, toggle }: {
  worker: Worker; expanded: boolean; toggle: () => void;
}): JSX.Element {
  const status = laneStatuses.get(worker.status) ?? structuredStatusMeta(worker.status || "状态未知");
  const result = worker.structured_status && structuredStatusMeta(worker.structured_status);
  const branch = worker.worktree_branch || worker.branch;
  const totals = fileTotals(worker.file_changes, worker.diff_stat);
  const count = Math.max(worker.changed_files.length, totals.count ?? 0);
  const canInspect = Boolean(worker.run_id && (worker.file_changes.length || worker.diff_stat.trim()));
  return <Card role="article" className="worker-lane data-[expanded=true]:border-ring"
    aria-label={worker.worker_id} data-expanded={expanded}>
    <div className="wrap">
      <h3 className="min-w-0">{worker.worker_id}</h3>
      <Badge tone={status.tone} title={worker.status}><span className="truncate">{status.label}</span></Badge>
      {result && result.label !== status.label &&
        <Badge tone={result.tone} title={worker.structured_status ?? undefined}>
          <span className="truncate">{result.label}</span>
        </Badge>}
    </div>
    {branch && <Badge variant="secondary" shape="chip" className="font-mono" title={branch}>
      <GitBranch aria-hidden="true" className="size-3.5" /><span className="truncate">{branch}</span>
    </Badge>}
    <div className="wrap lane-stats">
      {worker.commits_ahead != null && <span>{worker.commits_ahead} 提交</span>}
      {worker.dirty && <Badge tone="amber" shape="chip">有未提交改动</Badge>}
      {(count > 0 || (worker.dirty === false && !worker.diff_stat)) && <span>{count} 个文件</span>}
      <Delta {...totals} />
      {canInspect && <Button variant="link" size="xs" className="ml-auto gap-1 px-1 [&[aria-expanded=true]>svg]:rotate-180"
        aria-expanded={expanded} onClick={toggle}>
        {expanded ? "收起改动" : "查看改动"}<ChevronDown aria-hidden="true" className="size-3.5" />
      </Button>}
    </div>
  </Card>;
}

/** 多个候选共享下方整行对比空间，轮次变化时不沿用旧的文件选择 */
export function WorkerLanes({ task, revision }: {
  task: TaskRecord; revision: string | number;
}): JSX.Element | null {
  const [selected, setSelected] = useState<string>();
  if (!task.workers?.length) return null;
  const active = selected && task.workers.find(worker => worker.run_id === selected);
  return <section className="worker-lanes" aria-label="候选工作区">
    <h2 className="row"><GitFork />候选工作区<Badge variant="secondary" className="px-1.5 py-0">{task.workers.length}</Badge></h2>
    <div className="lane-grid">
      {task.workers.map(worker => <LaneCard key={worker.worker_id} worker={worker}
        expanded={!!selected && selected === worker.run_id}
        toggle={() => setSelected(selected === worker.run_id ? undefined : worker.run_id ?? undefined)} />)}
    </div>
    {active && active.run_id && <div className="lane-diff">
      <h3>{active.worker_id} · 改动文件</h3>
      <FileDiffWorkbench key={active.run_id} task={task} files={taskFiles(active)} runId={active.run_id}
        openBasePath={active.status === "removed" ? undefined : active.worktree_path ?? undefined}
        diffStat={active.diff_stat} revision={revision} live={active.status === "running"} />
    </div>}
  </section>;
}
