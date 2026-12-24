import { App, applyDocumentTheme, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { z } from "zod";
import {
  artifactSchema, dashboardSchema, diffRequest, diffSchema, liveControlResultSchema, playbookResponseSchema, taskSchema,
  type HostCapabilities, type LiveControlResult, type PlaybookResponse, type SavePlaybookParams,
  type Artifact, type DashboardState, type DiffRequest, type FileDiff, type TaskKey, type TaskRecord,
} from "@/schemas/dashboard";

/** 打包入口已包含 Protocol 运行时，独立发行的声明缺少其继承的宿主请求签名 */
const paneResult = z.object({ isError: z.boolean().optional() });
declare module "@modelcontextprotocol/ext-apps/app-with-deps" {
  interface App {
    request(
      request: { method: "com.google.antigravity/toggle-aux-pane"; params: { tabType: "fileView"; uri: string } },
      schema: z.ZodType<z.infer<typeof paneResult>>,
      options?: { timeout: number },
    ): Promise<z.infer<typeof paneResult>>;
    close(): Promise<void>;
  }
}

/** 面板复用同一 MCP 连接，禁用未使用的 WebMCP 工具发现 */
export const host = new App({ name: "YuXian & Codex", version: "4.0.0" }, {}, { webMcpBridge: false });

/** 只有声明支持文本块的通道才可用，单独授权上下文时不显示发送按钮 */
export function textCapabilities(caps?: ReturnType<typeof host.getHostCapabilities>): HostCapabilities {
  return { canSendMessage: Boolean(caps?.message?.text), canUpdateContext: Boolean(caps?.updateModelContext?.text) };
}

/** 发送被拒或通信中断都不能视为成功，由调用方保留草稿并提示核对 */
async function confirmDelivery(request: () => Promise<unknown>, operation: string): Promise<void> {
  let result: unknown;
  try {
    result = await request();
  } catch {
    throw new Error(`未能确认${operation}，请先核对对话再重试`);
  }
  const ack = paneResult.safeParse(result);
  if (!ack.success || ack.data.isError) throw new Error(`宿主未确认${operation}，请核对后重试`);
}

/** 仅由用户主动触发，将文本送入当前对话 */
export function sendChatMessage(text: string): Promise<void> {
  return confirmDelivery(() => host.sendMessage({ role: "user", content: [{ type: "text", text }] }), "发送消息");
}

/** 上下文更新会整体替换上次内容，传入任务的完整批注 */
export function attachModelContext(label: string, text: string): Promise<void> {
  return confirmDelivery(() => host.updateModelContext({
    content: [{ type: "text", text, _meta: { "com.google.antigravity/ui": { label } } }],
  }), "附加批注");
}

/** 显式撤回附加内容，不删除面板中的批注 */
export function clearModelContext(): Promise<void> {
  return confirmDelivery(() => host.updateModelContext({ content: [] }), "撤回批注");
}

/** 宿主只发送变化的字段，缺省时保留既有主题 */
export function applyTheme(context?: McpUiHostContext): void {
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
}

/** 统一校验主动拉取与宿主推送的结构化结果 */
export function readResult<T>(result: unknown, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T {
  const envelope = z.object({ isError: z.boolean().optional(), structuredContent: z.unknown() }).parse(result);
  if (envelope.isError) {
    const failure = z.object({ error: z.string().optional(), detail: z.string().optional() }).safeParse(envelope.structuredContent);
    throw new Error(failure.data?.error || failure.data?.detail || "工具调用失败");
  }
  const data = schema.safeParse(envelope.structuredContent);
  if (!data.success) throw new Error("返回的数据格式异常，请刷新重试");
  return data.data;
}

/** 空筛选交由服务端选择正在执行的工作区 */
export async function getState(workspace: string): Promise<DashboardState> {
  const result: unknown = await host.callServerTool({
    name: "codex_pair_get_state",
    arguments: workspace ? { workspace_key: workspace } : {},
  }, { timeout: 12000 });
  return readResult(result, dashboardSchema);
}

/** 两种视图均通过应用工具直达当前轮次，只有匹配的受理回执才能清空草稿 */
async function controlRun(
  name: "codex_pair_stop_run" | "codex_pair_steer_run",
  args: { workspace_key: string; message?: string }, run_id?: string,
): Promise<LiveControlResult> {
  const result = await host.callServerTool({
    name, arguments: run_id === undefined ? { ...args } : { ...args, run_id },
  }).catch(() => { throw new Error("未收到操作回执，请先核对运行状态再重试"); });
  const reply = readResult(result, liveControlResultSchema);
  if (!reply.ok || !reply.accepted) throw new Error(reply.detail || "本轮未接受请求，请核对运行状态");
  if (!reply.run_id || (run_id !== undefined && reply.run_id !== run_id)) throw new Error("回执与所选运行不一致，请刷新核对");
  return reply;
}

/** 向选中的运行补充指引，不经过宿主对话 */
export function steerRun(workspace_key: string, message: string, run_id?: string): Promise<LiveControlResult> {
  return controlRun("codex_pair_steer_run", { workspace_key, message }, run_id);
}

/** 仅请求优雅中止，实际结束以服务端快照为准 */
export function stopRun(workspace_key: string, run_id?: string): Promise<LiveControlResult> {
  return controlRun("codex_pair_stop_run", { workspace_key }, run_id);
}

/** 校验读写返回的工作区身份，拒绝把其他项目的约定显示在当前列表 */
async function playbookRequest(name: string, args: { workspace_key: string; item_id?: string }): Promise<PlaybookResponse> {
  const result = await host.callServerTool({ name, arguments: { ...args } });
  const response = readResult(result, playbookResponseSchema);
  if (response.workspace_key !== args.workspace_key) throw new Error("项目记忆与所选工作区不一致，请刷新");
  return response;
}

/** 读取选中项目的建议和已启用约定 */
export function getPlaybook(workspace_key: string): Promise<PlaybookResponse> {
  return playbookRequest("codex_pair_get_playbook", { workspace_key });
}

/** 通过应用专用工具保存用户创建、修订或审核的约定 */
export async function savePlaybookItem(params: SavePlaybookParams): Promise<PlaybookResponse> {
  const result = await playbookRequest("codex_pair_save_playbook_item", params);
  if (!result.item || (params.item_id && params.item_id !== result.item.id)) throw new Error("未能确认保存的约定，请刷新核对");
  return result;
}

/** 删除操作以返回的完整快照为准，可识别已被其他面板删除的记录 */
export async function deletePlaybookItem(workspace_key: string, item_id: string): Promise<PlaybookResponse> {
  const result = await playbookRequest("codex_pair_delete_playbook_item", { workspace_key, item_id });
  if (result.deleted === undefined) throw new Error("未能确认删除结果，请刷新核对");
  return result;
}

/** 仅清除指定项目的运行标志，不中断 CLI 进程 */
export async function resetLive(workspace: string): Promise<DashboardState> {
  const result: unknown = await host.callServerTool({
    name: "codex_pair_reset_live", arguments: { workspace_key: workspace },
  });
  return readResult(result, dashboardSchema);
}

/** 只发送任务复合键，不传入整张任务卡片 */
export async function getTask({ workspace_key, task_id }: TaskKey): Promise<TaskRecord> {
  const result: unknown = await host.callServerTool({
    name: "codex_pair_get_task_detail", arguments: { workspace_key, task_id },
  });
  return readResult(result, z.object({ task: taskSchema })).task;
}

/** 只读取指定任务或轮次的单个文件，防止路径错配后展示其他文件 */
export async function getFileDiff(request: DiffRequest): Promise<FileDiff> {
  const args = diffRequest.parse(request);
  const result: unknown = await host.callServerTool({
    name: "codex_pair_get_file_diff", arguments: args,
  }, { timeout: 15000 });
  const diff = readResult(result, diffSchema);
  if (diff.file_path !== args.file_path) throw new Error("文件路径与请求不一致");
  return diff;
}

/** 读取存档时采用服务端允许的最大长度，并保留截断标志 */
export async function getArtifact(path: string): Promise<Artifact> {
  const result: unknown = await host.callServerTool({
    name: "codex_pair_get_artifact", arguments: { path, max_chars: 300000 },
  });
  return readResult(result, artifactSchema);
}

/** URI 按路径段编码，文件名中的问号和井号必须作为字面量传给编辑器 */
export async function openFile(path: string): Promise<void> {
  const uri = "file://" + path.split("/").map(encodeURIComponent).join("/");
  const result = await host.request({
    method: "com.google.antigravity/toggle-aux-pane", params: { tabType: "fileView", uri },
  }, paneResult, { timeout: 4000 });
  if (result.isError) throw new Error("宿主未能打开文件");
}
