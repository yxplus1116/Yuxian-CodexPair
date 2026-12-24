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

/** 归并筛选类型，重命名和冲突仍保留原始 Git 短状态 */
export function fileKind(status: string): "added" | "deleted" | "modified" {
  if (status.includes("D")) return "deleted";
  if (status === "??" || status.startsWith("A")) return "added";
  return "modified";
}
