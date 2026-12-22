import { useContext, useEffect, useRef, useState } from "react";
import { BookMarked, Check, CircleCheck, Clock3, Pause, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { deletePlaybookItem, getPlaybook, savePlaybookItem } from "../mcp";
import {
  playbookCategory, type PlaybookItem, type PlaybookResponse, type PlaybookSummary, type Workspace,
} from "../types";
import { Feedback, Notice } from "./Feedback";

/** 类别取自服务端枚举，新建和筛选共用同一套文案 */
type Category = PlaybookItem["category"];
const categories: Record<Category, string> = {
  convention: "工程规范", command: "常用命令", pitfall: "避坑记录", boundary: "保护边界",
};
const ruleLimit = 500;
const itemLimit = 30;

/** 同一工作区内的写操作串行执行，失败时由表单保留输入 */
interface EditorProps {
  busy: boolean;
  save: (category: Category, rule: string, item?: PlaybookItem, status?: PlaybookItem["status"]) => Promise<boolean>;
}

/** 新建直接启用，编辑保留原审批状态，待审核建议需单独批准 */
function RuleEditor({ item, busy, save, close }: EditorProps & {
  item?: PlaybookItem; close?: () => void;
}): JSX.Element {
  const [category, setCategory] = useState<Category>(item?.category ?? "convention");
  const [rule, setRule] = useState(item?.rule ?? "");
  // 与 Python 的字符计数一致，补充平面字符只占一个位置
  const length = Array.from(rule).length;
  const invalid = !rule.trim() || length > ruleLimit;
  /** 仅在宿主返回有效列表后清空表单 */
  async function submit(): Promise<void> {
    if (busy || invalid) return;
    if (!await save(category, rule.trim(), item)) return;
    setRule("");
    close?.();
  }

  return <div className="rule-editor">
    <div className="group flex-wrap">
      <h3>{item ? "编辑约定" : "新增项目约定"}</h3>
      <Select<Category> value={category} disabled={busy} onValueChange={next => {
        if (next && next !== category) setCategory(next);
      }}>
        <SelectTrigger size="sm" aria-label={`约定类别，${categories[category]}`}>
          <SelectValue>{categories[category]}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end" className="min-w-32" aria-label="约定类别">
          {playbookCategory.options.map(key => (
            <SelectItem key={key} value={key}>{categories[key]}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
    <Textarea rows={item ? 3 : 4} className="resize-y" aria-label={item ? "编辑约定内容" : "新增约定内容"}
      aria-invalid={length > ruleLimit} autoFocus={!!item} disabled={busy} value={rule}
      placeholder="例如，提交前运行项目的类型检查和单元测试" onChange={event => setRule(event.target.value)} />
    <div className="wrap">
      <span className={length > ruleLimit ? "inline-error" : "muted"}>{length}/{ruleLimit}</span>
      {close && <Button variant="ghost" size="sm" disabled={busy} onClick={close}>取消</Button>}
      <Button variant="default" size="sm" disabled={busy || invalid} onClick={() => void submit()}>
        {item ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}{item ? "保存修改" : "保存并启用"}
      </Button>
    </div>
  </div>;
}

/** 每条记录都能回溯来源；删除前就地确认，避免误删已启用规则 */
function RuleRow({ item, busy, save, remove }: EditorProps & {
  item: PlaybookItem; remove: (id: string) => void;
}): JSX.Element {
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const pending = item.status === "pending";
  return <li className="rule-row">
    <div className="wrap rule-meta">
      <Badge variant="secondary" shape="chip">{categories[item.category]}</Badge>
      <span>{item.provenance === "model" ? "模型建议" : "用户约定"}</span>
      {item.source_task_id && <span>来源任务 <code>{item.source_task_id}</code></span>}
    </div>
    {mode === "edit" ? <RuleEditor item={item} save={save} busy={busy} close={() => setMode("view")} /> : <>
      <p>{item.rule}</p>
      {mode === "delete" ? <div className="wrap rule-actions">
        <span>删除后无法恢复</span>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setMode("view")}>取消</Button>
        <Button variant="destructive" size="sm" disabled={busy} onClick={() => remove(item.id)}>确认删除</Button>
      </div> : <div className="wrap rule-actions">
        <Button variant={pending ? "default" : "outline"} size="sm" disabled={busy}
          onClick={() => void save(item.category, item.rule, item, pending ? "enabled" : "pending")}>
          {pending ? <Check aria-hidden="true" /> : <Pause aria-hidden="true" />}{pending ? "批准启用" : "停用"}
        </Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setMode("edit")}>
          <Pencil aria-hidden="true" />编辑
        </Button>
        <Button variant="outline" size="sm" className="text-destructive hover:text-destructive"
          disabled={busy} onClick={() => setMode("delete")}>
          <Trash2 aria-hidden="true" />删除
        </Button>
      </div>}
    </>}
  </li>;
}

/** 工作区切换由上层按键隔离，手动刷新只更新列表，不重置编辑内容 */
interface PlaybookProps {
  workspace?: Workspace;
  revision: number;
  onSummary: (workspace: string, summary: PlaybookSummary) => void;
}

/** 规则正文仅保留在管理页，读写完成后直接使用服务端同一份快照 */
export function PlaybookPanel({ workspace, revision, onSummary }: PlaybookProps): JSX.Element {
  const key = workspace?.workspace_key;
  const notify = useContext(Feedback);
  const [data, setData] = useState<PlaybookResponse>();
  const [filter, setFilter] = useState<Category | "all">("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const writing = useRef(false);
  const sequence = useRef(0);

  useEffect(() => () => { ++sequence.current; }, []);
  useEffect(() => {
    if (!key || writing.current) return;
    const id = ++sequence.current;
    setBusy(true);
    setError("");
    void getPlaybook(key).then(result => {
      if (id !== sequence.current) return;
      setData(result);
      onSummary(key, result.summary);
    }).catch((cause: unknown) => {
      if (id === sequence.current) setError(cause instanceof Error ? cause.message : "无法读取项目记忆，请重试");
    }).finally(() => {
      if (id === sequence.current) setBusy(false);
    });
  }, [key, revision, retry, onSummary]);

  /** 保存与删除互斥，延迟响应不得更新新项目的角标和表单 */
  async function mutate(call: () => Promise<PlaybookResponse>, success: string): Promise<boolean> {
    if (busy || writing.current || !key) return false;
    const id = ++sequence.current;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await call();
      if (id !== sequence.current) return false;
      setData(result);
      onSummary(key, result.summary);
      notify(result.deleted === false ? "该约定已不存在，列表已同步" : success);
      return true;
    } catch (cause) {
      if (id === sequence.current) {
        const message = cause instanceof Error ? cause.message : "未能确认保存结果，请刷新核对";
        setError(message);
        notify(message, true);
      }
      return false;
    } finally {
      writing.current = false;
      if (id === sequence.current) setBusy(false);
    }
  }

  if (!workspace || !key) return <Card className="empty"><BookMarked />
    尚未选择工作区，请在项目中发起协作或从顶部选择已登记的工作区。
  </Card>;
  const save: EditorProps["save"] = async (category, rule, item, status = item?.status ?? "enabled") => {
    const ok = await mutate(() => savePlaybookItem({
      workspace_key: key, category, rule, status, ...(item ? { item_id: item.id } : {}),
    }), status === "enabled" ? "约定已保存并启用" : "已移至待审核，暂不用于派工");
    if (ok && status === "enabled" && filter !== category) setFilter("all");
    return ok;
  };
  const pending = data?.items.filter(item => item.status === "pending") ?? [];
  const enabled = data?.items.filter(item => item.status === "enabled") ?? [];
  const visible = enabled.filter(item => filter === "all" || item.category === filter);
  /** 两组共用相同的改写和删除逻辑，不传来源与时间戳给保存工具 */
  const renderRule = (item: PlaybookItem): JSX.Element => (
    <RuleRow key={item.id} item={item} save={save} busy={busy}
      remove={id => void mutate(() => deletePlaybookItem(key, id), "约定已删除")} />
  );
  return <section className="playbook" aria-label="项目记忆" aria-busy={busy}>
    <Card className="playbook-compose">
      <div className="row"><BookMarked /><h2 title={workspace.cwd}>{workspace.name}</h2>
        {data && <Badge variant="secondary" className="ml-auto shrink-0">{data.summary.total_count}/{itemLimit}</Badge>}
      </div>
      <p className="muted">已启用的约定会作为参考附加到这个工作区的 Codex 派工单。任务明确要求和仓库事实优先。</p>
      {data && <RuleEditor save={save} busy={busy} />}
    </Card>
    <div className="playbook-lists">
      {error && <Notice error={error} retry={() => setRetry(value => value + 1)} />}
      {!data && !error && <Notice loading="正在读取项目记忆" />}
      {data && <>
        <Card className="rule-section" data-tone="amber">
          <h3 className="row"><Clock3 />待审核建议<Badge tone="amber">{pending.length}</Badge></h3>
          {pending.length ? <ul>{pending.map(renderRule)}</ul> : <p className="muted">暂无待审核建议</p>}
        </Card>
        <Card className="rule-section" data-tone="green">
          <h3 className="row"><CircleCheck />已启用约定<Badge tone="green">{data.summary.enabled_count}</Badge></h3>
          {!!data.summary.enabled_count && <div className="flex flex-wrap gap-1 px-[var(--pad)] pb-3" role="group" aria-label="按类别筛选已启用约定">
            <Button size="sm" variant={filter === "all" ? "default" : "outline"}
              aria-pressed={filter === "all"} onClick={() => setFilter("all")}>全部</Button>
            {playbookCategory.options.map(value => (
              <Button key={value} size="sm" variant={filter === value ? "default" : "outline"}
                aria-pressed={filter === value} onClick={() => setFilter(value)}>{categories[value]}</Button>
            ))}
          </div>}
          {visible.length ? <ul>{visible.map(renderRule)}</ul>
            : <p className="muted">{enabled.length ? "此类别暂无已启用约定" : "暂无已启用约定"}</p>}
        </Card>
      </>}
    </div>
  </section>;
}
