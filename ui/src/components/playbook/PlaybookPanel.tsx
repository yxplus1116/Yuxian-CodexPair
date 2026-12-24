import { useContext, useEffect, useId, useRef, useState } from "react";
import {
  AlertCircle, BookMarked, Check, CircleCheck, Clock3, Pause, Pencil, Plus, Search, Sparkles, Trash2, X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress, ProgressIndicator, ProgressLabel, ProgressTrack } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Feedback } from "@/contexts/FeedbackContext";
import { deletePlaybookItem, getPlaybook, savePlaybookItem } from "@/services/mcp";
import {
  playbookCategory, type PlaybookItem, type PlaybookResponse, type PlaybookSummary, type Workspace,
} from "@/schemas/dashboard";
import { fmtRelativeTime, fmtShortTime, type Tone } from "@/lib/format";
import { CopyButton, Notice } from "@/components/shared/Feedback";

/** 类别取自服务端枚举，新建和筛选共用同一套文案与语义色 */
type Category = PlaybookItem["category"];
type PlaybookTab = "enabled" | "pending";

const categoryMeta: Record<Category, { label: string; tone: Tone }> = {
  convention: { label: "工程规范", tone: "blue" },
  command: { label: "常用命令", tone: "green" },
  pitfall: { label: "避坑记录", tone: "amber" },
  boundary: { label: "保护边界", tone: "red" },
};
const ruleLimit = 500;
const itemLimit = 30;

/** 同一工作区内的写操作串行执行，失败时由抽屉表单保留输入 */
interface EditorProps {
  busy: boolean;
  save: (category: Category, rule: string, item?: PlaybookItem, status?: PlaybookItem["status"]) => Promise<boolean>;
}

/** 抽屉表单：新建直接启用，编辑保留原审批状态，失败时保留草稿并提示 */
function RuleSheetForm({ item, busy, atLimit, error, save, onClose }: EditorProps & {
  item?: PlaybookItem;
  atLimit: boolean;
  error: string;
  onClose: () => void;
}): JSX.Element {
  const [category, setCategory] = useState<Category>(item?.category ?? "convention");
  const [rule, setRule] = useState(item?.rule ?? "");
  const categoryId = useId();
  const ruleId = useId();
  // 与 Python 的字符计数一致，补充平面字符只占一个位置
  const length = Array.from(rule).length;
  const overLimit = length > ruleLimit;
  const invalid = !rule.trim() || overLimit;
  const meta = categoryMeta[category];

  /** 仅在宿主返回有效列表后关闭抽屉并清空草稿 */
  async function submit(): Promise<void> {
    if (busy || invalid) return;
    if (!await save(category, rule.trim(), item)) return;
    setRule("");
    onClose();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>): void {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4">
        {error && (
          <div data-tone="red" role="alert"
            className="flex items-start gap-2 rounded-lg border border-[var(--line)] bg-[var(--tint)] px-3 py-2 text-xs text-[var(--accent-text)]">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {item && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--rule)] bg-[color-mix(in_srgb,var(--canvas)_60%,var(--surface))] px-3 py-2 text-xs text-muted-foreground">
            <Badge tone={item.status === "enabled" ? "green" : "amber"} shape="chip" className="px-1.5 py-0 text-[11px]">
              {item.status === "enabled" ? "已启用" : "待审核"}
            </Badge>
            <span>{item.provenance === "model" ? "模型建议" : "用户约定"}</span>
            {item.source_task_id && (
              <span className="truncate font-mono text-[11px]" title={item.source_task_id}>
                来源 {item.source_task_id}
              </span>
            )}
          </div>
        )}

        <div className="grid gap-1.5">
          <label htmlFor={categoryId} className="text-xs font-medium text-foreground">约定类别</label>
          <Select<Category> value={category} disabled={busy} onValueChange={next => {
            if (next && next !== category) setCategory(next);
          }}>
            <SelectTrigger id={categoryId} className="h-9 w-full" aria-label={`约定类别，${meta.label}`}>
              <SelectValue>
                <span className="inline-flex items-center gap-2 truncate">
                  <span data-tone={meta.tone} className="size-2 shrink-0 rounded-full bg-[var(--tone-accent)]" aria-hidden="true" />
                  <span className="truncate">{meta.label}</span>
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="start" className="min-w-[var(--anchor-width)]" aria-label="约定类别">
              {playbookCategory.options.map(key => (
                <SelectItem key={key} value={key} label={categoryMeta[key].label}>
                  <span data-tone={categoryMeta[key].tone}
                    className="size-2 shrink-0 rounded-full bg-[var(--tone-accent)]" aria-hidden="true" />
                  <span>{categoryMeta[key].label}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={ruleId} className="text-xs font-medium text-foreground">规则内容</label>
            <span className={cn("text-xs tabular-nums", overLimit ? "font-medium text-destructive" : "text-muted-foreground")}>
              {length} / {ruleLimit}
            </span>
          </div>
          <Textarea id={ruleId} rows={7} className="min-h-[168px] resize-y leading-relaxed"
            aria-label={item ? "编辑约定内容" : "新增约定内容"}
            aria-invalid={overLimit}
            autoFocus
            disabled={busy}
            value={rule}
            placeholder="例如：提交前必须运行项目的类型检查和单元测试，并在汇报中贴出结果"
            onKeyDown={handleKeyDown}
            onChange={event => setRule(event.target.value)} />
          <p className={cn("text-xs leading-relaxed", overLimit ? "text-destructive" : "text-muted-foreground")}>
            {overLimit
              ? `内容超出 ${ruleLimit} 字符上限，请精简后再保存。`
              : !item && atLimit
                ? `当前工作区已达 ${itemLimit} 条上限，建议先清理或合并旧约定。`
                : "建议写明具体命令、保护边界或团队规范，按 Cmd/Ctrl + Enter 可快速提交。"}
          </p>
        </div>
      </div>

      <Separator className="bg-[var(--rule)]" />
      <DialogFooter className="flex-none bg-[color-mix(in_srgb,var(--canvas)_50%,var(--surface))] px-5 py-3.5">
        <Button variant="outline" size="default" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="default" size="default" disabled={busy || invalid} onClick={() => void submit()}>
          {item ? <Check className="size-4" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
          {item ? "保存修改" : "保存并启用"}
        </Button>
      </DialogFooter>
    </>
  );
}

/** 每条记录都能回溯来源；删除前就地确认，编辑打开右侧抽屉 */
function RuleRow({ item, busy, save, onEdit, remove }: EditorProps & {
  item: PlaybookItem;
  onEdit: (item: PlaybookItem) => void;
  remove: (id: string) => void;
}): JSX.Element {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const pending = item.status === "pending";
  const meta = categoryMeta[item.category];

  return (
    <li className="border-b border-[var(--rule)] px-4 py-3.5 transition-colors last:border-b-0 hover:bg-[color-mix(in_srgb,var(--canvas)_45%,var(--surface))]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge tone={meta.tone} shape="chip" className="px-2 py-0.5 text-[11.5px] font-medium">
            {meta.label}
          </Badge>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            {item.provenance === "model" && <Sparkles className="size-3 text-[var(--amber)]" aria-hidden="true" />}
            {item.provenance === "model" ? "模型建议" : "用户约定"}
          </span>
          {item.source_task_id && (
            <CopyButton variant="ghost" text={item.source_task_id} label="来源任务 ID"
              className="h-5 gap-1 rounded bg-muted px-1.5 font-mono text-[11px] font-normal text-muted-foreground hover:text-foreground">
              <span className="max-w-[132px] truncate" title={`来源任务 ${item.source_task_id}`}>
                {item.source_task_id}
              </span>
            </CopyButton>
          )}
          {item.updated_at && (
            <time dateTime={item.updated_at} title={fmtShortTime(item.updated_at)}
              className="text-[11.5px] text-muted-foreground max-sm:hidden">
              {fmtRelativeTime(item.updated_at)}
            </time>
          )}
        </div>
        {!confirmDelete && (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant={pending ? "default" : "ghost"}
              size="xs"
              className={pending ? "h-7 px-2.5" : "h-7 px-2 text-muted-foreground hover:text-foreground"}
              disabled={busy}
              onClick={() => void save(item.category, item.rule, item, pending ? "enabled" : "pending")}>
              {pending ? <Check className="size-3.5" aria-hidden="true" /> : <Pause className="size-3.5" aria-hidden="true" />}
              {pending ? "批准启用" : "停用"}
            </Button>
            <Button variant="ghost" size="xs" className="h-7 px-2 text-muted-foreground hover:text-foreground"
              disabled={busy} onClick={() => onEdit(item)}>
              <Pencil className="size-3.5" aria-hidden="true" />编辑
            </Button>
            <Button variant="ghost" size="xs"
              className="h-7 px-2 text-muted-foreground hover:bg-[color-mix(in_srgb,var(--red)_10%,transparent)] hover:text-destructive"
              disabled={busy} onClick={() => setConfirmDelete(true)}>
              <Trash2 className="size-3.5" aria-hidden="true" />删除
            </Button>
          </div>
        )}
      </div>

      <p className="mt-2 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-foreground">
        {item.rule}
      </p>

      {confirmDelete && (
        <div data-tone="red" role="alert"
          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--tint)] px-3 py-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent-text)]">
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
            确认删除这条约定？删除后无法恢复。
          </span>
          <div className="flex items-center gap-1.5">
            <Button variant="outline" size="xs" className="h-7 px-2.5" disabled={busy}
              onClick={() => setConfirmDelete(false)}>
              取消
            </Button>
            <Button variant="destructive" size="xs" className="h-7 px-2.5" disabled={busy}
              onClick={() => remove(item.id)}>
              确认删除
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** 工作区切换由上层按键隔离，手动刷新只更新列表，不重置抽屉内容 */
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
  const [tab, setTab] = useState<PlaybookTab>("enabled");
  const [filter, setFilter] = useState<Category | "all">("all");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<PlaybookItem>();
  const [sheetSession, setSheetSession] = useState(0);
  const writing = useRef(false);
  const sequence = useRef(0);
  const userPickedTab = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);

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
      if (!userPickedTab.current) {
        const hasPending = result.summary.pending_count > 0;
        const hasEnabled = result.summary.enabled_count > 0;
        setTab(hasPending && !hasEnabled ? "pending" : "enabled");
      }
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

  if (!workspace || !key) {
    return (
      <Card className="empty">
        <BookMarked />
        尚未选择工作区，请在项目中发起协作或从顶部选择已登记的工作区。
      </Card>
    );
  }

  const save: EditorProps["save"] = async (category, rule, item, status = item?.status ?? "enabled") => {
    const ok = await mutate(() => savePlaybookItem({
      workspace_key: key, category, rule, status, ...(item ? { item_id: item.id } : {}),
    }), status === "enabled" ? "约定已保存并启用" : "已移至待审核，暂不用于派工");
    if (ok && status === "enabled") {
      if (!item) {
        userPickedTab.current = true;
        setTab("enabled");
        setQuery("");
      }
      if (filter !== "all" && filter !== category) setFilter("all");
    }
    return ok;
  };

  const enabled = data?.items.filter(item => item.status === "enabled") ?? [];
  const pending = data?.items.filter(item => item.status === "pending") ?? [];
  const search = query.trim().toLowerCase();
  const filterItems = (items: PlaybookItem[]): PlaybookItem[] => items.filter(item => {
    if (filter !== "all" && item.category !== filter) return false;
    if (!search) return true;
    return [item.rule, categoryMeta[item.category].label, item.source_task_id]
      .some(value => value?.toLowerCase().includes(search));
  });

  const totalCount = data?.summary.total_count ?? 0;
  const quotaBarColor = totalCount >= itemLimit
    ? "bg-destructive"
    : totalCount >= itemLimit - 5
      ? "bg-[var(--amber)]"
      : "bg-primary";

  function switchTab(next: PlaybookTab): void {
    userPickedTab.current = true;
    setTab(next);
    const nextItems = next === "enabled" ? enabled : pending;
    if (filter !== "all" && !nextItems.some(item => item.category === filter)) {
      setFilter("all");
    }
  }

  function openCreateSheet(): void {
    setError("");
    setEditingItem(undefined);
    setSheetSession(value => value + 1);
    setSheetOpen(true);
  }

  function openEditSheet(item: PlaybookItem): void {
    setError("");
    setEditingItem(item);
    setSheetSession(value => value + 1);
    setSheetOpen(true);
  }

  const renderRule = (item: PlaybookItem): JSX.Element => (
    <RuleRow key={item.id} item={item} save={save} busy={busy} onEdit={openEditSheet}
      remove={id => void mutate(() => deletePlaybookItem(key, id), "约定已删除")} />
  );

  return (
    <section
      className="playbook flex min-h-0 flex-1 flex-col gap-3 overflow-hidden"
      aria-label="项目记忆"
      aria-busy={busy}>
      {/* 顶部工作区摘要栏与主操作入口 */}
      <Card className="flex flex-none flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-4 py-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span data-tone="blue"
            className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg border border-[var(--line)] bg-[var(--tint)] text-[var(--accent-text)]">
            <BookMarked className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <h2 className="min-w-0 truncate text-[15px] font-semibold leading-6 tracking-tight text-foreground"
                title={workspace.name}>
                {workspace.name}
              </h2>
              <Tooltip>
                <TooltipTrigger delay={250} render={
                  <span tabIndex={0}
                    className="min-w-0 max-w-full cursor-default truncate rounded-sm font-mono text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                }>
                  {workspace.cwd}
                </TooltipTrigger>
                <TooltipContent side="bottom" align="start" className="max-w-md break-all font-mono">
                  {workspace.cwd}
                </TooltipContent>
              </Tooltip>
            </div>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
              已启用约定会作为参考附加到派工单，任务明确要求与仓库事实优先
            </p>
          </div>
        </div>
        <Separator className="sm:hidden" />
        <div className="flex shrink-0 items-center gap-3 max-sm:w-full max-sm:justify-between">
          {data && (
            <Progress value={totalCount} max={itemLimit} className="flex w-auto items-center gap-2.5">
              <div className="flex items-center gap-1.5 text-xs">
                <ProgressLabel className="text-muted-foreground">已用</ProgressLabel>
                <span className={cn(
                  "font-semibold tabular-nums",
                  totalCount >= itemLimit ? "text-destructive" : "text-foreground",
                )}>
                  {totalCount} / {itemLimit}
                </span>
              </div>
              <ProgressTrack className="w-20">
                <ProgressIndicator className={quotaBarColor} />
              </ProgressTrack>
            </Progress>
          )}
          <Button variant="default" size="default" disabled={busy || !data} onClick={openCreateSheet}>
            <Plus className="size-4" aria-hidden="true" />新增约定
          </Button>
        </div>
      </Card>

      {/* 全宽单栏规则管理工作台 */}
      <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {error && data && !sheetOpen && (
          <div data-tone="red" role="alert"
            className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--tint)] px-4 py-2 text-xs text-[var(--accent-text)]">
            <span className="inline-flex items-center gap-1.5">
              <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
              {error}
            </span>
            <Button variant="outline" size="xs" onClick={() => setRetry(value => value + 1)}>重试</Button>
          </div>
        )}

        {!data && error ? (
          <Notice error={error} retry={() => setRetry(value => value + 1)} />
        ) : !data ? (
          <Notice loading="正在读取项目记忆" />
        ) : (
          <Tabs value={tab} onValueChange={next => {
            if (next === "enabled" || next === "pending") switchTab(next);
          }} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex-none border-b border-border px-4">
              <TabsList variant="underline" aria-label="约定审批状态" className="w-full justify-start gap-2 border-b-0">
                <TabsTrigger value="enabled">
                  <CircleCheck className="size-4" aria-hidden="true" />
                  <span>已启用约定</span>
                  <Badge variant="secondary" className="px-1.5 py-0 text-[11px] tabular-nums">
                    {enabled.length}
                  </Badge>
                </TabsTrigger>
                <TabsTrigger value="pending">
                  <Clock3 className="size-4" aria-hidden="true" />
                  <span>待审核建议</span>
                  <Badge
                    tone={pending.length > 0 ? "amber" : undefined}
                    variant={pending.length > 0 ? "tone" : "secondary"}
                    className="px-1.5 py-0 text-[11px] tabular-nums">
                    {pending.length}
                  </Badge>
                </TabsTrigger>
              </TabsList>
            </div>

            {(["enabled", "pending"] as const).map(tabKey => {
              const tabItems = tabKey === "enabled" ? enabled : pending;
              const tabVisible = filterItems(tabItems);
              return (
                <TabsContent key={tabKey} value={tabKey}
                  className="flex min-h-0 flex-1 flex-col overflow-hidden focus-visible:ring-inset">
                  {tabItems.length > 0 && (
                    <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-[var(--rule)] bg-[color-mix(in_srgb,var(--canvas)_55%,var(--surface))] px-4 py-2.5">
                      <ToggleGroup<Category | "all">
                        value={[filter]}
                        onValueChange={next => setFilter(next[0] ?? "all")}
                        aria-label={tabKey === "enabled" ? "按类别筛选已启用约定" : "按类别筛选待审核建议"}>
                        {(["all", ...playbookCategory.options] as const).map(value => {
                          const count = value === "all"
                            ? tabItems.length
                            : tabItems.filter(item => item.category === value).length;
                          const label = value === "all" ? "全部" : categoryMeta[value].label;
                          return (
                            <ToggleGroupItem key={value} value={value} variant="outline" size="sm" className="gap-1.5">
                              <span>{label}</span>
                              <span className="text-[11px] tabular-nums opacity-80">{count}</span>
                            </ToggleGroupItem>
                          );
                        })}
                      </ToggleGroup>
                      <div className="relative flex w-56 min-w-0 items-center max-sm:w-full">
                        <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
                        <Input ref={searchRef} type="search" value={query}
                          placeholder="筛选规则或任务 ID"
                          aria-label="筛选约定内容"
                          className="h-7 pl-8 pr-7 text-xs [&::-webkit-search-cancel-button]:appearance-none"
                          onChange={event => setQuery(event.target.value)} />
                        {query && (
                          <Button variant="ghost" size="icon-sm" className="absolute right-0.5 size-6"
                            aria-label="清除筛选" title="清除筛选"
                            onClick={() => {
                              setQuery("");
                              searchRef.current?.focus();
                            }}>
                            <X className="size-3.5" aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                    {tabVisible.length > 0 ? (
                      <ul className="m-0 list-none p-0">
                        {tabVisible.map(renderRule)}
                      </ul>
                    ) : tabItems.length > 0 ? (
                      <div className="empty py-12">
                        <Search className="size-6 text-muted-foreground" aria-hidden="true" />
                        <p className="text-sm font-medium text-foreground">没有匹配的约定</p>
                        <p className="text-xs text-muted-foreground">可尝试切换类别或清除关键词筛选</p>
                        <Button variant="link" size="sm" onClick={() => { setFilter("all"); setQuery(""); }}>
                          重置筛选
                        </Button>
                      </div>
                    ) : tabKey === "pending" ? (
                      <div className="empty py-12">
                        <Clock3 className="size-6 text-muted-foreground" aria-hidden="true" />
                        <p className="text-sm font-medium text-foreground">暂无待审核建议</p>
                        <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                          协作过程中由模型总结的新建议会先汇总在此处，经你批准后才会正式生效。
                        </p>
                      </div>
                    ) : (
                      <div className="empty py-12">
                        <BookMarked className="size-6 text-muted-foreground" aria-hidden="true" />
                        <p className="text-sm font-medium text-foreground">暂无已启用约定</p>
                        <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                          {pending.length > 0
                            ? `当前有 ${pending.length} 条待审核建议，可切换到「待审核建议」批准启用，或点击右上角新增约定。`
                            : "点击新增项目规范、常用命令或保护边界，保存后会自动附加到本工作区派工单。"}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                          <Button variant="default" size="sm" onClick={openCreateSheet}>
                            <Plus className="size-3.5" aria-hidden="true" />新增约定
                          </Button>
                          {pending.length > 0 && (
                            <Button variant="outline" size="sm" onClick={() => switchTab("pending")}>
                              查看 {pending.length} 条待审核建议
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </TabsContent>
              );
            })}
          </Tabs>
        )}
      </Card>

      {/* 按需滑出的右侧新增/编辑抽屉 */}
      <Dialog open={sheetOpen} onOpenChange={open => { if (!open && !busy) setSheetOpen(false); }}>
        <DialogContent variant="sheet" showCloseButton={!busy}>
          <DialogHeader className="flex-none px-5 py-4 pr-11">
            <DialogTitle className="flex items-center gap-2 text-[15px] text-foreground">
              {editingItem
                ? <Pencil className="size-4 text-primary" aria-hidden="true" />
                : <Plus className="size-4 text-primary" aria-hidden="true" />}
              {editingItem ? "编辑项目约定" : "新增项目约定"}
            </DialogTitle>
            <DialogDescription className="text-xs leading-5">
              {editingItem
                ? "修改约定类别或规则内容，保存后保留当前审批状态。"
                : "新建约定保存后立即启用，并作为参考附加到后续派工单。"}
            </DialogDescription>
          </DialogHeader>
          <Separator className="bg-[var(--rule)]" />
          <RuleSheetForm
            key={sheetSession}
            item={editingItem}
            busy={busy}
            atLimit={totalCount >= itemLimit}
            error={error}
            save={save}
            onClose={() => setSheetOpen(false)}
          />
        </DialogContent>
      </Dialog>
    </section>
  );
}


