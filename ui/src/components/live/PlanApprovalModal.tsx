import { GitBranch } from "lucide-react";
import { BranchName, StageDialog } from "@/components/shared/CompletionReportModal";
import { DepthBadge } from "@/components/shared/TaskHeading";
import { Badge } from "@/components/ui/badge";
import { useStageDocument, type TaskArchive } from "@/hooks/useStageModals";
import { structuredStatusMeta } from "@/lib/format";
import type { TaskRecord } from "@/schemas/dashboard";
import { PlanActions } from "./ControlBar";

function PlanMeta({ task }: { task: TaskRecord }): JSX.Element {
  const consult = task.events.slice().reverse().find(event => event.kind === "codex_done" && event.mode === "consult");
  const verdict = consult?.structured_status || consult?.structured_result?.verdict;
  const status = typeof verdict === "string" && verdict ? structuredStatusMeta(verdict) : undefined;
  return <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-lg border border-border/80 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 min-[640px]:max-w-[40%]">
      <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
      {task.git_branch ? <BranchName branch={task.git_branch} /> : "分支未记录"}
    </span>
    <Badge variant="secondary">{task.track === "track_b" ? "大需求里程碑" : "小改动直跑"}</Badge>
    <DepthBadge depth={task.collab_depth} />
    <span className="tabular-nums">轮次 {task.round_num} / {task.max_rounds}</span>
    {status && <Badge tone={status.tone} className="whitespace-normal">Codex · {status.label}</Badge>}
  </div>;
}

export function PlanApprovalModal({ task, archive, canSendMessage, onClose }: {
  task: TaskRecord; archive?: TaskArchive; canSendMessage: boolean; onClose: () => void;
}): JSX.Element {
  const document = useStageDocument(task, "plan", archive);
  return <StageDialog title={task.title} document={document} label="方案" onClose={onClose}
    eyebrow="实施方案审批" stamp="待批准"
    meta={<PlanMeta task={document.archived ?? task} />}
    footer={close => <PlanActions task={task} canSendMessage={canSendMessage} documentText={document.text} onClose={close} />} />;
}
