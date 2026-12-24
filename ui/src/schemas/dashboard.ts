import { z } from "zod";

/** 宿主分别授权文本消息和下轮上下文，连接前两者均关闭 */
export interface HostCapabilities {
  canSendMessage: boolean;
  canUpdateContext: boolean;
}

/** 服务端可记录的流程阶段和参与者，空闲状态也用于实时重置 */
const phase = z.enum([
  "planning", "consulting", "awaiting_approval", "codex_coding", "clarifying", "reviewing",
  "cross_reviewing", "codex_fixing", "done", "blocked", "idle",
]).catch("idle");
const collabMode = z.enum(["standard", "council", "review"]).catch("standard");
const actor = z.enum(["antigravity", "codex", "user", "idle", "system"]).catch("system");
export type Phase = z.infer<typeof phase>;
/** 任务级协作模式，独立于单次运行的命令 */
export type CollabMode = z.infer<typeof collabMode>;
/** 协作深度独立于审批轨道和协作模式，未知值按未指定处理 */
export const collabDepths = ["fast", "pair", "deep", "critical"] as const;
export type CollabDepth = typeof collabDepths[number];

/** 旧归档缺省或置空的展示文本不影响其余记录的解析 */
const optionalText = z.string().nullish().transform(value => value ?? "");

const count = z.number().int().nonnegative();

/** 项目记忆的分类、审批状态及来源与工作区存储保持一致 */
export const playbookCategory = z.enum(["convention", "command", "pitfall", "boundary"]);
export const playbookStatus = z.enum(["pending", "enabled"]);
export const playbookItemSchema = z.object({
  id: z.string().min(1),
  category: playbookCategory,
  rule: z.string().min(1),
  status: playbookStatus,
  enabled: z.boolean(),
  provenance: z.enum(["user", "model"]),
  source_task_id: z.string().nullish(),
  created_at: z.string(),
  updated_at: z.string(),
}).refine(item => item.enabled === (item.status === "enabled") && (!item.enabled || item.provenance === "user"));
export type PlaybookItem = z.infer<typeof playbookItemSchema>;

/** 轮询只带计数，规则正文仅在用户打开项目记忆时获取 */
export const playbookSummarySchema = z.object({ enabled_count: count, pending_count: count, total_count: count });
export type PlaybookSummary = z.infer<typeof playbookSummarySchema>;
export const playbookResponseSchema = z.object({
  workspace_key: z.string().min(1),
  items: z.array(playbookItemSchema),
  summary: playbookSummarySchema,
  item: playbookItemSchema.optional(),
  deleted: z.boolean().optional(),
});
export type PlaybookResponse = z.infer<typeof playbookResponseSchema>;

/** 应用端保存时只提交可编辑字段，来源和审计时间由服务端维护 */
export interface SavePlaybookParams {
  workspace_key: string;
  item_id?: string;
  category: PlaybookItem["category"];
  rule: string;
  enabled?: boolean;
  status?: PlaybookItem["status"];
  source_task_id?: string;
}

/** 新版终端可直接提供逐轮明细，旧记录可能只有计费总量 */
const tokenUsage = z.object({
  source: z.enum(["stdout", "rollout", "rollout+stdout"]).optional(),
  billable_tokens: count.optional(),
  input_tokens: count.optional(),
  cached_input_tokens: count.optional(),
  cache_write_input_tokens: count.optional(),
  uncached_input_tokens: count.optional(),
  output_tokens: count.optional(),
  reasoning_output_tokens: count.optional(),
  total_tokens: count.optional(),
  cache_hit_rate: z.number().nonnegative().optional(),
});
export type TokenUsage = z.infer<typeof tokenUsage>;

/** 同一参与者按模型汇总，宿主可能只报告协作轮次 */
const modelUsage = tokenUsage.extend({
  actor: z.enum(["antigravity", "codex"]),
  model: z.string(),
  effort: z.string().nullish(),
  runs: count,
  duration_sec: z.number().nonnegative().optional(),
  tokens_available: z.boolean(),
  note: z.string().optional(),
});
export type ModelUsage = z.infer<typeof modelUsage>;
const totals = {
  model_usage: z.array(modelUsage).default([]),
  total_billable_tokens: count.nullish(),
  total_tokens: count.nullish(),
};

/** 推理来源独立于 CLI 实际报告的强度，旧记录可缺省 */
const effortFields = {
  effort_override: z.string().nullish(),
  effort_source: z.enum(["default", "override"]).optional(),
};

/** 事件快照和任务级合并结果都使用工作区相对路径 */
const fileChanges = z.array(z.object({
  path: z.string(), status: z.string(), added: count, deleted: count, is_binary: z.boolean(),
})).default([]);
export type FileStat = z.infer<typeof fileChanges>[number];
const changedFiles = z.array(z.string()).nullish().transform(files => files ?? []);

/** 候选工作区随运行归档，快照失败时提交数和改动状态均未知 */
const workerFields = {
  worker_label: z.string().nullish(),
  worktree_branch: z.string().nullish(),
  worktree_path: z.string().nullish(),
  base_commit: z.string().nullish(),
  base_ref: z.string().nullish(),
  commits_ahead: count.nullish(),
  dirty: z.boolean().nullish(),
};

/** 历史卡片只返回候选摘要，运行中也可能尚无文件统计 */
export const workerSchema = z.object({
  ...workerFields,
  worktree_removed: z.boolean().optional(),
  worker_id: z.string().min(1),
  task_id: z.string().optional(),
  workspace_key: z.string().optional(),
  branch: z.string().nullish(),
  head: z.string().nullish(),
  status: optionalText,
  phase: phase.optional(),
  pid: z.number().nullish(),
  session_id: z.string().nullish(),
  run_id: z.string().nullish(),
  changed_files: changedFiles,
  file_changes: fileChanges.nullable().transform(files => files ?? []),
  diff_stat: optionalText,
  diff_file: z.string().nullish(),
  structured_status: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});
export type Worker = z.infer<typeof workerSchema>;

/** 中止回执只确认请求已受理，未指定轮次的失败回执可能没有运行编号 */
export const liveControlResultSchema = z.object({
  ok: z.boolean(),
  accepted: z.boolean(),
  status: z.string(),
  detail: z.string(),
  run_id: z.string().nullable(),
});
export type LiveControlResult = z.infer<typeof liveControlResultSchema>;

/** 单文件查询只允许归档键和相对路径，工作目录由服务端解析 */
export const diffRequest = z.object({
  workspace_key: z.string().min(1), file_path: z.string().min(1),
  task_id: z.string().min(1).optional(), run_id: z.string().min(1).optional(),
}).strict();
export type DiffRequest = z.infer<typeof diffRequest>;

/** 增删行只有一侧有行号，无换行符等元信息保留原文 */
const diffLine = z.object({
  type: z.enum(["context", "add", "del", "meta"]),
  old_line: count.nullable(), new_line: count.nullable(), text: z.string(),
}).strict();
export type DiffLine = z.infer<typeof diffLine>;
export const diffSchema = z.object({
  file_path: z.string(), status: z.string(),
  source: z.enum(["archive", "working_tree", "commit", "untracked"]),
  commit_ref: z.string().optional(),
  added: count, deleted: count, is_binary: z.boolean(), truncated: z.boolean(),
  raw_diff: z.string(),
  hunks: z.array(z.object({
    header: z.string(), old_start: count, old_count: count, new_start: count, new_count: count,
    lines: z.array(diffLine),
  }).strict()),
}).strict();
export type FileDiff = z.infer<typeof diffSchema>;

/** 派发与交差事件共用的归档路径和运行参数 */
const runFields = {
  ...effortFields,
  ...workerFields,
  worker_id: z.string().nullish(),
  interrupted: z.boolean().optional(),
  run_id: z.string().optional(),
  mode: z.string().nullish(),
  session_id: z.string().nullish(),
  sandbox: z.string().nullish(),
  model: z.string().nullish(),
  effort: z.string().nullish(),
  prompt_file: z.string().nullish(),
  log_file: z.string().nullish(),
  last_message_file: z.string().nullish(),
};

/** 详情接口补充原文预览，结构化摘要可在实时事件中独立存在 */
const eventSchema = z.object({
  ...runFields,
  phase: phase.optional(),
  round_num: count.optional(),
  event_id: z.string(),
  timestamp: z.string(),
  actor,
  kind: z.string(),
  title: z.string(),
  detail: optionalText,
  duration_sec: z.number().optional(),
  token_usage: tokenUsage.nullish(),
  file_changes: fileChanges,
  diff_file: z.string().nullish(),
  git_head_before: z.string().nullish(),
  git_head_after: z.string().nullish(),
  exit_code: z.number().nullable().optional(),
  git_status: z.array(z.string()).nullish(),
  diff_stat: optionalText,
  prompt_preview: z.string().nullish(),
  prompt_truncated: z.boolean().optional(),
  last_message_preview: z.string().nullish(),
  last_message_truncated: z.boolean().optional(),
  structured_status: z.string().nullish(),
  structured_result: z.record(z.unknown()).nullish(),
  result_file: z.string().nullish(),
  result_preview: z.string().nullish(),
  result_truncated: z.boolean().optional(),
});
export interface TimelineEvent extends z.infer<typeof eventSchema> {}

/** 工作区内唯一的任务引用 */
export interface TaskKey {
  workspace_key: string;
  task_id: string;
}

/** 列表和详情共有的任务属性，历史摘要最多含 25 个文件 */
const taskBase = z.object({
  ...totals,
  ...effortFields,
  antigravity_model: z.string().nullish(),
  file_changes: fileChanges,
  task_id: z.string(),
  workspace_key: z.string(),
  workspace_name: z.string(),
  cwd: z.string(),
  title: z.string(),
  track: z.enum(["track_a", "track_b"]),
  collab_mode: collabMode.optional(),
  collab_depth: z.enum(collabDepths).nullish().catch(undefined),
  phase,
  active_actor: actor,
  milestone: optionalText,
  round_num: z.number(),
  max_rounds: z.number(),
  started_at: z.string(),
  updated_at: z.string(),
  finished_at: z.string().nullable(),
  wall_duration_sec: z.number().nonnegative().nullish(),
  total_codex_sec: z.number().nonnegative().optional(),
  codex_session_id: z.string().nullish(),
  codex_model: z.string().nullish(),
  codex_effort: z.string().nullish(),
  git_branch: z.string().nullish(),
  changed_files: changedFiles,
  workers: z.array(workerSchema).optional(),
  worker_count: count.optional(),
  summary: optionalText,
});

/** 任务正文含事件，实时状态只保留最近 30 条 */
export const taskSchema = taskBase.extend({
  events: z.array(eventSchema).nullable().default([]).transform(events => events ?? []),
});
export interface TaskRecord extends z.infer<typeof taskSchema> {}

/** 历史卡片由 summarize_task_card 聚合，不含事件正文 */
const cardSchema = taskBase.extend({
  event_count: z.number(),
  codex_run_count: z.number(),
  dispatch_count: z.number(),
  fix_rounds: z.number(),
  total_codex_sec: z.number(),
});
export interface TaskCard extends z.infer<typeof cardSchema> {}

/** 单轮快照和最近一次实时更新共用字段，避免递归包含其他运行 */
const liveRun = z.object({
  ...runFields,
  control_available: z.boolean().optional(),
  thread_id: z.string().nullish(),
  turn_id: z.string().nullish(),
  round_num: count.optional(),
  workspace_key: z.string().optional(),
  task_id: z.string().optional(),
  updated_at: z.string().optional(),
  running: z.boolean().optional(),
  pid: z.number().nullish(),
  phase: phase.optional(),
  active_actor: actor.optional(),
  started_epoch: z.number().optional(),
  elapsed_sec: z.number().optional(),
  last_action: optionalText,
  stale_process_exited: z.boolean().optional(),
});
/** 旧版只有最近一次更新，尚无实时文件时 live 可以为空对象 */
const liveSchema = liveRun.extend({
  active_runs: z.array(liveRun).optional(),
});
export type LiveRun = z.infer<typeof liveRun>;
export interface LiveStatus extends z.infer<typeof liveSchema> {}

/** 工作区选择器显示全部项目，即使历史已按项目筛选 */
const workspaceSchema = z.object({
  workspace_key: z.string(),
  name: z.string(),
  cwd: z.string(),
  updated_at: z.string(),
  task_count: z.number(),
  running: z.boolean(),
});
export interface Workspace extends z.infer<typeof workspaceSchema> {}

/** open_codex_pair、轮询与重置工具共享同一看板快照 */
export const dashboardSchema = z.object({
  server_time: z.string(),
  data_root: z.string(),
  active_workspace_key: z.string().nullable(),
  playbook_summary: playbookSummarySchema.optional(),
  workspaces: z.array(workspaceSchema),
  live: liveSchema,
  live_log_tail: z.string(),
  live_log_file: optionalText,
  live_log_truncated: z.boolean().optional().default(false),
  live_prompt_preview: z.string(),
  active_task: taskSchema.nullable(),
  history: z.array(cardSchema),
  stats: z.object({
    ...totals,
    total_tasks: z.number(),
    done_tasks: z.number(),
    first_pass_count: z.number(),
    total_runs: z.number(),
    total_fix_rounds: z.number(),
    avg_codex_sec: z.number(),
  }),
});
export interface DashboardState extends z.infer<typeof dashboardSchema> {}

/** 归档读取有长度上限，超长时仅返回末尾 */
export const artifactSchema = z.object({ path: z.string(), content: z.string(), truncated: z.boolean() });
export interface Artifact extends z.infer<typeof artifactSchema> {}

/** 一级导航只在当前面板内保存 */
export type View = "live" | "history" | "playbook";
