import { z } from "zod";

/** 服务端可记录的流程阶段和参与者，空闲状态也用于实时重置 */
const phase = z.enum(["planning", "awaiting_approval", "codex_coding", "reviewing", "codex_fixing", "done", "blocked", "idle"]).catch("idle");
const actor = z.enum(["antigravity", "codex", "user", "idle", "system"]).catch("system");
export type Phase = z.infer<typeof phase>;

/** 旧归档缺省或置空的展示文本不影响其余记录的解析 */
const optionalText = z.string().nullish().transform(value => value ?? "");

/** 派发与交差事件共用的归档路径和运行参数 */
const runFields = {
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

/** 仅详情接口补充 Markdown 预览，日志始终按需读取 */
const eventSchema = z.object({
  ...runFields,
  event_id: z.string(),
  timestamp: z.string(),
  actor,
  kind: z.string(),
  title: z.string(),
  detail: optionalText,
  duration_sec: z.number().optional(),
  exit_code: z.number().nullable().optional(),
  git_status: z.array(z.string()).nullish(),
  diff_stat: optionalText,
  prompt_preview: z.string().nullish(),
  prompt_truncated: z.boolean().optional(),
  last_message_preview: z.string().nullish(),
  last_message_truncated: z.boolean().optional(),
});
export interface TimelineEvent extends z.infer<typeof eventSchema> {}

/** 工作区内唯一的任务引用 */
export interface TaskKey {
  workspace_key: string;
  task_id: string;
}

/** 列表和详情共有的任务属性，历史摘要最多含 25 个文件 */
const taskBase = z.object({
  task_id: z.string(),
  workspace_key: z.string(),
  workspace_name: z.string(),
  cwd: z.string(),
  title: z.string(),
  track: z.enum(["track_a", "track_b"]),
  phase,
  active_actor: actor,
  milestone: optionalText,
  round_num: z.number(),
  max_rounds: z.number(),
  started_at: z.string(),
  updated_at: z.string(),
  finished_at: z.string().nullable(),
  codex_session_id: z.string().nullish(),
  codex_model: z.string().nullish(),
  codex_effort: z.string().nullish(),
  git_branch: z.string().nullish(),
  changed_files: z.array(z.string()).nullable().default([]).transform(files => files ?? []),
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

/** 尚无实时文件时 live 为一个空对象 */
const liveSchema = z.object({
  ...runFields,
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
  workspaces: z.array(workspaceSchema),
  live: liveSchema,
  live_log_tail: z.string(),
  live_prompt_preview: z.string(),
  active_task: taskSchema.nullable(),
  history: z.array(cardSchema),
  stats: z.object({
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
export type View = "live" | "history";
