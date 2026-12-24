import { Fragment, memo, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { CopyButton } from "./Feedback";

/** 只把行内代码和粗体转换为节点，原始标签与链接均保留为文本 */
export function inline(text: string): ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, index) => {
    if (index % 2 === 0) return part;
    return part.startsWith("`")
      ? <code key={index}>{part.slice(1, -1)}</code>
      : <strong key={index}>{part.slice(2, -2)}</strong>;
  });
}

/** 将连续文本合成段落，保留派工单内的换行 */
function linesOfText(lines: string[]): ReactNode {
  return lines.map((line, index) => (
    <Fragment key={index}>{index > 0 && <br />}{inline(line)}</Fragment>
  ));
}

/** 仅识别明确的 Markdown 块标记，预览末尾未闭合的代码围栏仍作为代码 */
const heading = /^(#{1,3})\s+(.+)/;
const listItem = /^\s*(?:[-*+]|\d+[.)])\s+(.+)/;
const rule = /^(?:-{3,}|\*{3,}|_{3,})\s*$/;
const fence = /^\s*```(.*)$/;
const quote = /^>\s?/;
const blockMarkers = [heading, fence, rule, listItem, quote];

/** 按未转义的竖线拆分单元格，保留行内代码中的竖线和显式空单元格 */
function cells(line: string): string[] {
  const row = line.trim();
  const values: string[] = [];
  let value = "";
  for (const token of row.match(/\\.|`[^`]*`|[^\\|`]+|./g) ?? []) {
    if (token === "|") {
      values.push(value.trim());
      value = "";
    } else {
      value += token.replace(/\\\|/g, "|");
    }
  }
  if (row.startsWith("|")) values.shift();
  if (value) values.push(value.trim());
  return values;
}

/** 表头和分隔行必须等宽，普通含竖线的段落不会被识别为表格 */
function tableHeader(lines: string[], index: number): string[] | undefined {
  const divider = lines[index + 1];
  if (!lines[index].includes("|") || !divider?.includes("|") || !/^[\s|:-]+$/.test(divider)) return;
  const columns = cells(divider);
  if (!columns.length || !columns.every(column => /^:?-+:?$/.test(column))) return;
  return cells(lines[index]).length === columns.length ? columns : undefined;
}

/** 每列按分隔行的冒号对齐，短行的空白用一个单元格覆盖 */
function Table({ rows, columns }: { rows: string[][]; columns: string[] }): JSX.Element {
  const alignments = columns.map(column => {
    if (!column.endsWith(":")) return "left";
    return column.startsWith(":") ? "center" : "right";
  });
  const [headers, ...body] = rows;
  return (
    <div className="md-table-wrap" tabIndex={0} role="region" aria-label="表格">
      <table>
        <thead><tr>{headers.map((value, i) => (
          <th key={i} scope="col" data-align={alignments[i]}>{inline(value)}</th>
        ))}</tr></thead>
        <tbody>{body.map((row, index) => (
          <tr key={index}>
            {row.slice(0, headers.length).map((value, i) => (
              <td key={i} data-align={alignments[i]}>{inline(value)}</td>
            ))}
            {row.length < headers.length && <td colSpan={headers.length - row.length} />}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** 从上往下解析块，代码围栏内的内容不再交给其他格式处理 */
function blocks(text: string): ReactNode[] {
  const lines = text.split(/\r?\n/);
  const result: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const key = i;
    const line = lines[i++];
    if (!line.trim()) continue;
    const title = heading.exec(line);
    const code = fence.exec(line);
    const columns = tableHeader(lines, key);
    if (code) {
      const start = i;
      while (i < lines.length && !fence.test(lines[i])) i++;
      const source = lines.slice(start, i++).join("\n");
      result.push(<div key={key} className="snippet">
        <div className="group"><span>{code[1].trim() || "代码"}</span><CopyButton label="代码" text={source} /></div>
        <pre><code>{source}</code></pre>
      </div>);
    } else if (title) {
      const Tag = title[1].length === 1 ? "h1" : title[1].length === 2 ? "h2" : "h3";
      result.push(<Tag key={key}>{inline(title[2])}</Tag>);
    } else if (rule.test(line)) {
      result.push(<hr key={key} />);
    } else if (listItem.test(line)) {
      const numbered = /^\s*\d/.test(line);
      const Tag = numbered ? "ol" : "ul";
      const items = [line];
      while (i < lines.length && listItem.test(lines[i]) && /^\s*\d/.test(lines[i]) === numbered) items.push(lines[i++]);
      result.push(<Tag key={key} start={numbered ? parseInt(line, 10) : undefined}>
        {items.map((item, index) => <li key={index}>{inline(item.replace(listItem, "$1"))}</li>)}
      </Tag>);
    } else if (quote.test(line)) {
      const group = [line.replace(quote, "")];
      while (i < lines.length && quote.test(lines[i])) group.push(lines[i++].replace(quote, ""));
      result.push(<blockquote key={key}>{linesOfText(group)}</blockquote>);
    } else if (columns) {
      const rows = [cells(line)];
      i++;
      while (i < lines.length && lines[i].includes("|") && !blockMarkers.some(re => re.test(lines[i]))) {
        rows.push(cells(lines[i++]));
      }
      result.push(<Table key={key} rows={rows} columns={columns} />);
    } else {
      const group = [line];
      while (i < lines.length && lines[i].trim() && !blockMarkers.some(re => re.test(lines[i])) && !tableHeader(lines, i)) {
        group.push(lines[i++]);
      }
      result.push(<p key={key}>{linesOfText(group)}</p>);
    }
  }
  return result;
}

/** 时间轴摘要使用紧凑排版，派工单和汇报保留原始阅读间距 */
interface MarkdownProps {
  text: string;
  compact?: boolean;
}

/** 派工单和汇报共用同一只读渲染器，不执行归档中的 HTML */
export const MarkdownView = memo(function MarkdownView({ text, compact = false }: MarkdownProps): JSX.Element {
  if (!text.trim()) return <div className="empty"><FileText strokeWidth={1.75} />暂无文档内容</div>;
  return <article className={compact ? "markdown compact" : "markdown"}>{blocks(text)}</article>;
});
