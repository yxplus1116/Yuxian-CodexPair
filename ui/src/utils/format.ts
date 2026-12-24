import type { CollabDepth, CollabMode, Phase, TaskRecord, TokenUsage } from "@/schemas/dashboard";

/** 对话操作同时携带可读项目名、唯一任务键和对应事件，避免同名任务混淆 */
export function taskReference(task: TaskRecord, eventId?: string): string {
  const identity = `workspace_name=${task.workspace_name} · workspace_key=${task.workspace_key} · task_id=${task.task_id}`;
  return eventId ? `${identity} · event_id=${eventId}` : identity;
}

/** 同一语义色用于徽标、节点及时间轴 */
export type Tone = "blue" | "green" | "amber" | "red" | "neutral";

/** 阶段和结构化结果共用的文字与语义色 */
interface StatusMeta {
  label: string;
  tone: Tone;
}

/** 阶段方向表示协作交接 */
interface PhaseMeta extends StatusMeta {
  direction: "forward" | "reverse" | "still";
}

export const phases: Record<Phase, PhaseMeta> = {
  planning: { label: "需求分析中", tone: "blue", direction: "forward" },
  consulting: { label: "方案共议中", tone: "green", direction: "forward" },
  awaiting_approval: { label: "待确认方案", tone: "amber", direction: "still" },
  codex_coding: { label: "Codex 编码中", tone: "green", direction: "forward" },
  clarifying: { label: "主动协商中", tone: "amber", direction: "reverse" },
  reviewing: { label: "独立审查中", tone: "blue", direction: "reverse" },
  cross_reviewing: { label: "反向审查中", tone: "green", direction: "forward" },
  codex_fixing: { label: "Codex 修复中", tone: "green", direction: "forward" },
  done: { label: "已验收交付", tone: "green", direction: "still" },
  blocked: { label: "已阻塞", tone: "red", direction: "still" },
  idle: { label: "就绪", tone: "neutral", direction: "still" },
};

/** 协作模式与任务规模分别展示 */
export const collabModes: Record<CollabMode, string> = {
  standard: "标准协作", council: "双模型会诊", review: "反向审查",
};

/** 任务标题和历史卡片共用协作深度文案与语义色 */
export const collabDepthsMeta: Record<CollabDepth, StatusMeta> = {
  fast: { label: "极速", tone: "neutral" },
  pair: { label: "结对", tone: "blue" },
  deep: { label: "深度", tone: "amber" },
  critical: { label: "关键", tone: "red" },
};

const structuredStatuses = new Map<string, StatusMeta>([
  ["agree", { label: "同意方案", tone: "green" }],
  ["agree_with_changes", { label: "建议调整", tone: "amber" }],
  ["challenge", { label: "提出异议", tone: "red" }],
  ["completed", { label: "已完成", tone: "green" }],
  ["request_review", { label: "骨架审查", tone: "blue" }],
  ["need_clarification", { label: "待澄清", tone: "amber" }],
  ["proposal_deviation", { label: "方案偏差", tone: "amber" }],
  ["need_external_help", { label: "请求协助", tone: "blue" }],
  ["blocked", { label: "受阻", tone: "red" }],
]);

/** 未知的自定义契约状态保留原文，避免误报成功或失败 */
export function structuredStatusMeta(status: string): StatusMeta {
  return structuredStatuses.get(status) ?? { label: status, tone: "neutral" };
}

/** 时间分量至少两位 */
const pad = (value: number): string => String(value).padStart(2, "0");

/** 短轮次保留十分之一秒，长轮次与服务端一样按原始秒数取整，恰好半秒时取偶数 */
export function fmtDuration(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "暂无";
  if (seconds < 60) {
    const rounded = Math.max(0, Math.round(seconds * 10) / 10);
    if (rounded < 60) return `${rounded}s`;
  }
  const total = seconds % 2 === 0.5 ? Math.floor(seconds) : Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const rest = total % 60;
  return hours ? `${hours}h ${pad(minutes)}m ${pad(rest)}s` : `${minutes}m ${rest}s`;
}

/** 仅处理旧标题中的独立耗时，跳过模型名和原始日志 */
export function formatDurationInText(text: string): string {
  return text.replace(/(^|[^\w.])(\d+(?:\.\d+)?)s\b/g,
    (match: string, prefix: string, seconds: string): string =>
      Number(seconds) < 60 && !seconds.includes(".") ? match : prefix + fmtDuration(Number(seconds)));
}

/** 卡片只摘取前四行可读正文，跳过表格和代码块。完整 Markdown 留在时间轴 */
export function readableSummary(raw?: string | null): string {
  if (!raw) return "";
  const lines: string[] = [];
  let fence = "";
  for (const source of raw.split(/\r?\n/)) {
    const line = source.trim();
    if (fence) {
      if (line.startsWith(fence)) fence = "";
      continue;
    }
    if (line.startsWith("```") || line.startsWith("~~~")) {
      fence = line.slice(0, 3);
      continue;
    }
    if (!line || line.startsWith("|") || /^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) continue;
    const text = line
      .replace(/^(?:#{1,6}|[-*+>]|\d+[.)])\s+/, "")
      .replace(/\*\*|__|`/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim();
    if (text) lines.push(text);
    if (lines.length === 4) break;
  }
  return lines.join("\n");
}

/** Token 摘要沿用十进制单位，缺测不显示为零 */
export function fmtTokens(n?: number | null): string {
  if (n == null || !Number.isFinite(n)) return "暂无";
  if (n < 1000) return String(Math.round(n));
  return n < 1000000 ? `${Number((n / 1000).toFixed(1))}K` : `${Number((n / 1000000).toFixed(2))}M`;
}

/** 优先使用总消耗（含缓存输入），缺失时退回输入加输出或旧版计费量 */
export function consumedTokens(usage?: TokenUsage | null): number | undefined {
  if (!usage) return undefined;
  if (usage.total_tokens != null && usage.total_tokens > 0) return usage.total_tokens;
  if (usage.input_tokens != null && usage.input_tokens > 0) return usage.input_tokens + (usage.output_tokens ?? 0);
  return usage.billable_tokens;
}

/** 汇总多条模型或轮次记录的总消耗 Token */
export function sumConsumedTokens(rows: readonly TokenUsage[]): number {
  return rows.reduce((total, row) => total + (consumedTokens(row) ?? 0), 0);
}

/** 短数字始终提供可核对的精确值 */
export function exactTokens(n?: number | null): string {
  return n == null ? "暂无计量" : `${n.toLocaleString("en-US")} tok`;
}

/** 终端只报告计费量时，不推测缓存和推理明细 */
export function usageTitle(usage: TokenUsage): string {
  const consumed = consumedTokens(usage);
  const fields = [
    ["总消耗", consumed],
    ["输入", usage.input_tokens],
    ["缓存命中", usage.cached_input_tokens],
    ["未缓存", usage.uncached_input_tokens],
    ["输出", usage.output_tokens],
    ["推理", usage.reasoning_output_tokens],
    ["计费", usage.billable_tokens != null && usage.billable_tokens !== consumed ? usage.billable_tokens : undefined],
  ] as const;
  return fields.flatMap(([label, value]) => value == null ? [] : [label + " " + exactTokens(value)]).join("\n");
}

/** 桥接器的 UTC 时间按查看者本地时区展示 */
export function fmtShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 最近一天使用相对时间，较早的记录保留月日 */
export function fmtRelativeTime(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
  return fmtShortTime(iso).slice(0, 11);
}

/** 缺少 Git 快照的普通路径不推断修改类型 */
export interface FileChange {
  status: string;
  path: string;
  directory: string;
  basename: string;
}

/** 还原 git status 默认的引号、转义和 UTF-8 八进制文件名 */
function unquote(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const escapes: Record<string, string> = { t: "\t", n: "\n", r: "\r", b: "\b", f: "\f", v: "\v", a: "\x07" };
  return path.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\./g, (match: string): string => {
    if (match.length === 2) return escapes[match[1]] ?? match[1];
    const bytes = match.split("\\").slice(1).map((octal: string): number => parseInt(octal, 8));
    return new TextDecoder().decode(new Uint8Array(bytes));
  });
}

/** 解析短状态的两列及重命名目标，普通 changed_files 路径单独处理 */
export function parseGitLine(line: string, porcelain = true): FileChange {
  const match = porcelain && /^(?:([ MADRCUT?!]{2})|([MADRCUT])) (.+)$/.exec(line);
  let status = "";
  let raw = line;
  if (match) {
    status = (match[1] || match[2]).trim();
    raw = match[3];
    if (/^[RC]/.test(status)) raw = raw.replace(/^(?:"(?:\\.|[^"\\])*"|.*?) -> /, "");
  }
  const path = unquote(raw);
  const name = path.replace(/\/$/, "");
  const split = name.lastIndexOf("/") + 1;
  return { status, path, directory: path.slice(0, split), basename: path.slice(split) };
}
