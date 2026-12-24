import { useContext, useState } from "react";
import { ChevronDown, MessageSquareText, Paperclip, Pencil, Send, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/textarea";
import { Feedback } from "@/contexts/FeedbackContext";
import { attachModelContext, clearModelContext, sendChatMessage } from "@/services/mcp";
import { useReview } from "@/contexts/ReviewDraftsContext";
import type { TaskRecord } from "@/schemas/dashboard";
import { formatDrafts, sameTask, type ReviewDraft } from "@/domain/review";
import { CopyButton } from "@/components/shared/Feedback";

/** 代码行和过期批注使用同一编辑器，取消修改时保留上次保存的内容 */
export function ReviewNote({ draft }: { draft: ReviewDraft }): JSX.Element {
  const { inputs, setDrafts, remove, busy } = useReview();
  const { id, comment, side, line_number } = draft;
  const initial = inputs.get(id) ?? comment;
  const [blank, setBlank] = useState(!initial.trim());
  const label = `${side === "before" ? "修改前" : "修改后"}第 ${line_number} 行`;

  /** 只更新编辑字段，保留轮询期间变化的定位状态 */
  function update(editing: boolean, next = comment): void {
    inputs.delete(id);
    setBlank(!next.trim());
    if (!editing && !next) remove([draft]);
    else setDrafts(rows => rows.map(row => row.id === id ? { ...row, editing, comment: next } : row));
  }

  return <div className="review-note" data-note={id} tabIndex={-1}>
    <div className="group">
      <strong>{label}</strong>
      {!draft.editing && <div className="row">
        <Button variant="ghost" size="icon-sm" title="编辑批注" aria-label="编辑批注" disabled={!!busy} onClick={() => update(true)}>
          <Pencil />
        </Button>
        <Button variant="ghost" size="icon-sm" title="删除批注" aria-label="删除批注" disabled={!!busy} onClick={() => remove([draft])}>
          <Trash2 />
        </Button>
      </div>}
    </div>
    {draft.editing ? <>
      <Textarea autoFocus className="block resize-y" rows={2} aria-label={label + "批注"} placeholder="写下修改建议…"
        defaultValue={initial} onChange={event => {
          inputs.set(id, event.target.value);
          setBlank(!event.target.value.trim());
        }} />
      <div className="wrap">
        <Button variant="link" size="xs" onClick={() => update(false)}>取消</Button>
        <Button size="sm" disabled={blank || !!busy}
          onClick={() => update(false, (inputs.get(id) ?? comment).trim())}>保存批注</Button>
      </div>
    </> : <p>{comment}</p>}
  </div>;
}

/** 汇总当前任务所有文件和轮次，保留已变更代码的原文以便复核 */
export function DraftBar({ task, onJump }: { task: TaskRecord; onJump: (draft: ReviewDraft) => void }): JSX.Element | null {
  const { capabilities, drafts, remove, busy, setBusy, attached, setAttached } = useReview();
  const notify = useContext(Feedback);
  const [confirm, setConfirm] = useState(false);
  const rows = drafts.filter(row => sameTask(row, task));
  const linked = attached && sameTask(attached, task);
  if (!rows.length && !linked) return null;
  const stale = rows.filter(row => row.stale).length;
  const editing = rows.some(row => row.editing);
  const body = editing ? "" : formatDrafts(task, rows);

  /** 附加只替换上下文，发送成功才移除本次提交的草稿，失败由用户决定是否重试 */
  async function deliver(action: "send" | "attach" | "detach"): Promise<void> {
    if (busy || (action !== "detach" && !body)) return;
    setBusy(action);
    try {
      if (action === "attach") {
        await attachModelContext(`Diff 审查批注 (${rows.length})`, body);
        setAttached({ workspace_key: task.workspace_key, task_id: task.task_id });
        notify("已将全部批注附加到下条消息");
      } else if (action === "detach") {
        await clearModelContext();
        setAttached(undefined);
        notify("已撤回附加的批注");
      } else {
        await sendChatMessage("请逐条核对以下审查批注，确认当前代码位置后修复并验证，汇报处理结果。\n\n" + body);
        remove(rows);
        notify("已发送修复请求");
      }
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "提交失败，批注已保留", true);
    } finally {
      setBusy(undefined);
    }
  }

  return <Collapsible render={<section />} className="draft-bar" aria-label="批注草稿栏" onOpenChange={() => setConfirm(false)}>
    <div className="wrap draft-tools">
      {!!rows.length && <>
        <CollapsibleTrigger render={<Button variant="ghost" size="sm" />} className="group/collapse mr-auto">
          <MessageSquareText />批注草稿<Badge variant="secondary" className="px-1.5 py-0">{rows.length}</Badge>
          <ChevronDown className="group-aria-expanded/collapse:rotate-180" />
        </CollapsibleTrigger>
        {!!stale && <Badge tone="amber" shape="chip">代码已变更 {stale}</Badge>}
        <CopyButton label="批注" text={body}>复制批注</CopyButton>
        {capabilities.canUpdateContext && <Button variant="outline" size="sm" disabled={!!busy || editing}
          onClick={() => void deliver("attach")}><Paperclip />附加到下条消息</Button>}
        {capabilities.canSendMessage && <Button size="sm" disabled={!!busy || editing}
          onClick={() => void deliver("send")}><Send />{busy === "send" ? "正在发送…" : "一键发送修复"}</Button>}
      </>}
      {linked && capabilities.canUpdateContext && <Button variant="link" size="xs" disabled={!!busy}
        onClick={() => void deliver("detach")}>撤回附加</Button>}
    </div>
    {editing && <p className="muted">请先保存或取消正在编辑的批注，再提交全部批注。</p>}
    {!!rows.length && <CollapsibleContent>
      <ol className="draft-list">
        {rows.map(row => <li key={row.id}>
          <div className="group">
            <Button variant="link" size="xs" className="h-auto min-h-6 shrink whitespace-normal px-0 text-left [overflow-wrap:anywhere]"
              onClick={() => onJump(row)}>
              {row.file_path}:{row.line_number} · {row.side === "before" ? "修改前" : "修改后"}
              {row.run_id && " · " + row.run_id}
            </Button>
            <Button variant="ghost" size="icon-sm" title="删除批注" aria-label="删除批注" disabled={!!busy}
              onClick={() => remove([row])}><Trash2 /></Button>
          </div>
          <code>{row.code_line || "（空行）"}</code>
          {row.stale && <Badge tone="amber" shape="chip" className="my-1">代码已变更</Badge>}
          {row.stale && row.editing ? <ReviewNote draft={row} /> : <p>{row.editing ? "编辑中" : row.comment}</p>}
        </li>)}
      </ol>
      <div className="wrap">
        {confirm && <Button variant="outline" size="sm" disabled={!!busy}
          onClick={() => { remove(rows); setConfirm(false); }}>确认清空本任务全部批注</Button>}
        <Button variant="link" size="xs" disabled={!!busy} onClick={() => setConfirm(!confirm)}>{confirm ? "取消" : "清空批注"}</Button>
      </div>
    </CollapsibleContent>}
  </Collapsible>;
}
