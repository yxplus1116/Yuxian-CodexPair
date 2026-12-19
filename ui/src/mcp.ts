import { App, applyDocumentTheme, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { z } from "zod";
import {
  artifactSchema, dashboardSchema, diffRequest, diffSchema, taskSchema,
  type Artifact, type DashboardState, type DiffRequest, type FileDiff, type TaskKey, type TaskRecord,
} from "./types";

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
export const host = new App({ name: "Codex Pair", version: "4.0.0" }, {}, { webMcpBridge: false });

/** 宿主只发送变化的字段，缺省时保留既有主题 */
export function applyTheme(context?: McpUiHostContext): void {
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
}

/** 统一校验主动拉取与宿主推送的结构化结果 */
export function readResult<T>(result: unknown, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T {
  const envelope = z.object({ isError: z.boolean().optional(), structuredContent: z.unknown() }).parse(result);
  if (envelope.isError) {
    const failure = z.object({ error: z.string() }).safeParse(envelope.structuredContent);
    throw new Error(failure.success ? failure.data.error : "工具调用失败");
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
