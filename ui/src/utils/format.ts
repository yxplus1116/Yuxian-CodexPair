import type { Phase } from "../types";

/** 同一语义色用于徽标、节点及时间轴 */
export type Tone = "blue" | "green" | "amber" | "red" | "neutral";

/** 以零为起点的步骤索引，方向只表示实际交接 */
interface PhaseMeta {
  label: string;
  tone: Tone;
  step: number;
  direction: "forward" | "reverse" | "still";
}

export const phases: Record<Phase, PhaseMeta> = {
  planning: { label: "需求分析中", tone: "blue", step: 0, direction: "still" },
  awaiting_approval: { label: "待确认方案", tone: "amber", step: 1, direction: "still" },
  codex_coding: { label: "Codex 编码中", tone: "green", step: 2, direction: "forward" },
  reviewing: { label: "独立审查中", tone: "blue", step: 3, direction: "reverse" },
  codex_fixing: { label: "Codex 修复中", tone: "green", step: 2, direction: "forward" },
  done: { label: "已验收交付", tone: "green", step: 4, direction: "still" },
  blocked: { label: "已阻塞", tone: "red", step: 3, direction: "still" },
  idle: { label: "待命", tone: "neutral", step: -1, direction: "still" },
};

/** 时间分量至少两位 */
const pad = (value: number): string => String(value).padStart(2, "0");

/** 运行时长按秒显示，超过一小时增加小时位 */
export function fmtClock(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = s >= 3600 ? pad(Math.floor(s / 3600)) + ":" : "";
  return hours + pad(Math.floor(s / 60) % 60) + ":" + pad(s % 60);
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
