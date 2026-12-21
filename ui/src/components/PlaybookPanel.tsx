import { useContext, useEffect, useRef, useState } from "react";
import { BookMarked, Check, ChevronsUpDown, CircleCheck, Clock3, Pause, Pencil, Plus, Trash2 } from "lucide-react";
import { deletePlaybookItem, getPlaybook, savePlaybookItem } from "../mcp";
import {
  playbookCategory, type PlaybookItem, type PlaybookResponse, type PlaybookSummary, type Workspace,
} from "../types";
import { useListbox } from "../useListbox";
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
  const picker = useListbox(playbookCategory.options, category, setCategory);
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
    <div className="group">
      <h3>{item ? "编辑约定" : "新增项目约定"}</h3>
      <div className="rule-category">
        <button {...picker.button} className="action" disabled={busy} aria-label={`约定类别，${categories[category]}`}>
          {categories[category]}<ChevronsUpDown />
        </button>
        {picker.mounted && <ul {...picker.list} className="select-menu floating-menu" aria-label="约定类别">
          {playbookCategory.options.map((key, index) => <li key={key} {...picker.option(key, index)}>
            {categories[key]}<Check />
          </li>)}
        </ul>}
      </div>
    </div>
    <textarea rows={item ? 3 : 4} className="note-input" aria-label={item ? "编辑约定内容" : "新增约定内容"}
      aria-invalid={length > ruleLimit} autoFocus={!!item} disabled={busy} value={rule}
      placeholder="例如，提交前运行项目的类型检查和单元测试" onChange={event => setRule(event.target.value)} />
    <div className="wrap">
      <span className={length > ruleLimit ? "inline-error" : "muted"}>{length}/{ruleLimit}</span>
      {close && <button className="link" disabled={busy} onClick={close}>取消</button>}
      <button className="action primary" disabled={busy || invalid} onClick={() => void submit()}>
        {item ? <Check /> : <Plus />}{item ? "保存修改" : "保存并启用"}
      </button>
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
      <span className="chip">{categories[item.category]}</span>
      <span>{item.provenance === "model" ? "模型建议" : "用户约定"}</span>
      {item.source_task_id && <span>来源任务 <code>{item.source_task_id}</code></span>}
    </div>
    {mode === "edit" ? <RuleEditor item={item} save={save} busy={busy} close={() => setMode("view")} /> : <>
      <p>{item.rule}</p>
      {mode === "delete" ? <div className="wrap rule-actions">
        <span>删除后无法恢复</span>
        <button className="action" disabled={busy} onClick={() => setMode("view")}>取消</button>
        <button className="action danger" disabled={busy} onClick={() => remove(item.id)}>确认删除</button>
      </div> : <div className="wrap rule-actions">
        <button className={pending ? "action approve-rule" : "action"} disabled={busy}
          onClick={() => void save(item.category, item.rule, item, pending ? "enabled" : "pending")}>
          {pending ? <Check /> : <Pause />}{pending ? "批准启用" : "停用"}
        </button>
        <button className="action" disabled={busy} onClick={() => setMode("edit")}><Pencil />编辑</button>
        <button className="action danger" disabled={busy} onClick={() => setMode("delete")}><Trash2 />删除</button>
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

  if (!workspace || !key) return <section className="card empty"><BookMarked />
    尚未选择工作区，请在项目中发起协作或从顶部选择已登记的工作区。
  </section>;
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
    <div className="card playbook-compose">
      <div className="row"><BookMarked /><h2 title={workspace.cwd}>{workspace.name}</h2>
        {data && <span className="count">{data.summary.total_count}/{itemLimit}</span>}
      </div>
      <p className="muted">已启用的约定会作为参考附加到这个工作区的 Codex 派工单。任务明确要求和仓库事实优先。</p>
      {data && <RuleEditor save={save} busy={busy} />}
    </div>
    <div className="playbook-lists">
      {error && <Notice error={error} retry={() => setRetry(value => value + 1)} />}
      {!data && !error && <Notice loading="正在读取项目记忆" />}
      {data && <>
        <section className="card rule-section" data-tone="amber">
          <h3 className="row"><Clock3 />待审核建议<span className="count">{pending.length}</span></h3>
          {pending.length ? <ul>{pending.map(renderRule)}</ul> : <p className="muted">暂无待审核建议</p>}
        </section>
        <section className="card rule-section" data-tone="green">
          <h3 className="row"><CircleCheck />已启用约定<span className="count">{data.summary.enabled_count}</span></h3>
          {!!data.summary.enabled_count && <div className="status-filters" role="group" aria-label="按类别筛选已启用约定">
            <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>全部</button>
            {playbookCategory.options.map(value => <button key={value} aria-pressed={filter === value}
              onClick={() => setFilter(value)}>{categories[value]}</button>)}
          </div>}
          {visible.length ? <ul>{visible.map(renderRule)}</ul>
            : <p className="muted">{enabled.length ? "此类别暂无已启用约定" : "暂无已启用约定"}</p>}
        </section>
      </>}
    </div>
  </section>;
}
