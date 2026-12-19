import { Fragment, memo, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { CopyButton } from "./Feedback";

/** 只把行内代码和粗体转换为节点，原始标签与链接均保留为文本 */
function inline(text: string): ReactNode[] {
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
    } else {
      const group = [line];
      while (i < lines.length && lines[i].trim() && ![heading, fence, rule, listItem, quote].some(re => re.test(lines[i]))) {
        group.push(lines[i++]);
      }
      result.push(<p key={key}>{linesOfText(group)}</p>);
    }
  }
  return result;
}

/** 派工单和汇报共用同一只读渲染器，不执行归档中的 HTML */
export const MarkdownView = memo(function MarkdownView({ text }: { text: string }): JSX.Element {
  if (!text.trim()) return <div className="empty"><FileText strokeWidth={1.75} />暂无文档内容</div>;
  return <article className="markdown">{blocks(text)}</article>;
});
