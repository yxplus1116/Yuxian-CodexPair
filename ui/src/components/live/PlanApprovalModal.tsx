import { ClipboardCheck, GitBranch } from "lucide-react";
import { CopyButton } from "@/components/shared/Feedback";
import { StageDialog } from "@/components/shared/CompletionReportModal";
import { DepthBadge } from "@/components/shared/TaskHeading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useStageDocument, type TaskArchive } from "@/hooks/useStageModals";
import { structuredStatusMeta } from "@/lib/format";
import type { TaskRecord } from "@/schemas/dashboard";
import { PlanActions } from "./ControlBar";

function PlanMeta({ task }: { task: TaskRecord }): JSX.Element {
  const consult = task.events.slice().reverse().find(event => event.kind === "codex_done" && event.mode === "consult");
  const verdict = consult?.structured_status || consult?.structured_result?.verdict;
  const status = typeof verdict === "string" && verdict ? structuredStatusMeta(verdict) : undefined;
  return <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
    <span className="inline-flex min-w-0 items-center gap-1 font-mono">
      <GitBranch className="size-3.5" aria-hidden="true" />{task.git_branch || "分支未记录"}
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
    badge={<Badge tone="amber" className="gap-1.5 py-1">
      <ClipboardCheck className="size-4" aria-hidden="true" />待确认实施方案
    </Badge>}
    meta={<PlanMeta task={document.archived ?? task} />}
    footer={<>
      <PlanActions task={task} canSendMessage={canSendMessage} />
      <CopyButton text={document.text} label="方案" className="mr-auto">复制方案</CopyButton>
      <Button size="sm" variant="ghost" onClick={onClose}>稍后处理</Button>
    </>} />;
}
