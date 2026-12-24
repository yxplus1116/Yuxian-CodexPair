import { useId, useState } from "react";
import { Info } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn, focusRing } from "@/lib/utils";
import { AntigravityLogo, CodexLogo } from "@/components/shell/BrandLogos";
import type { ModelUsage } from "@/schemas/dashboard";
import { consumedTokens, exactTokens, fmtDuration, fmtTokens, sumConsumedTokens, usageTitle } from "@/lib/format";

/** 实时卡片显示轻量行内参数，历史详情保留独立标志与强度标签 */
interface CodexSpecsProps {
  rows: ModelUsage[];
  model?: string | null;
  effort?: string | null;
  override?: boolean;
  withLogo?: boolean;
}

/** 仅终端计费的旧轮次由服务端补零，不将其误报为完整的输入输出明细 */
function TokenBreakdown({ rows }: { rows: ModelUsage[] }): JSX.Element | null {
  const detailed = rows.filter(row => (row.input_tokens ?? 0) > 0);
  if (!detailed.length) return null;
  const input = detailed.reduce((sum, row) => sum + (row.input_tokens ?? 0), 0);
  const cached = detailed.reduce((sum, row) =>
    sum + (row.cached_input_tokens ?? (row.cache_hit_rate ?? 0) * (row.input_tokens ?? 0)), 0);
  const output = detailed.reduce((sum, row) => sum + (row.output_tokens ?? 0), 0);
  const reasoning = detailed.reduce((sum, row) => sum + (row.reasoning_output_tokens ?? 0), 0);
  const billable = rows.reduce((sum, row) => sum + (row.billable_tokens ?? 0), 0);
  const consumed = sumConsumedTokens(rows);
  const showBillable = rows.every(row => row.billable_tokens != null) && billable !== consumed;
  return <>
    <Separator className="my-2" />
    <dl className="m-0 gap-y-1">
      <dt>总输入</dt><dd>{exactTokens(input)}</dd>
      {detailed.every(row => row.cached_input_tokens != null || row.cache_hit_rate != null) &&
        <><dt>缓存命中</dt><dd>{(cached / input * 100).toFixed(1)}%</dd></>}
      {detailed.every(row => row.output_tokens != null) && <><dt>输出</dt><dd>{exactTokens(output)}</dd></>}
      {detailed.every(row => row.reasoning_output_tokens != null) && <><dt>推理</dt><dd>{exactTokens(reasoning)}</dd></>}
      {showBillable && <><dt>计费</dt><dd>{exactTokens(billable)}</dd></>}
    </dl>
  </>;
}

/** 实时标题只保留入口，浮层展示当前配置及任务内所有 Codex 模型的实测用量 */
function CodexModelInfo({ rows, model, effort, override, consumed }: Omit<CodexSpecsProps, "withLogo"> & {
  consumed: number;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger openOnHover delay={150} closeDelay={150} aria-label="模型与 Token 详情"
      aria-describedby={open ? id : undefined}
      onFocus={event => { if (event.currentTarget.matches(":focus-visible")) setOpen(true); }}
      render={<Button variant="ghost" size="icon-sm" className="size-6 text-muted-foreground" />}>
      <Info className="size-3.5" aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent initialFocus={false} aria-label="模型与 Token 详情" className="w-72 text-xs">
      <div id={id} className={cn(
        "[&_dl]:grid [&_dl]:grid-cols-[auto_minmax(0,1fr)] [&_dl]:gap-x-3 [&_dt]:text-muted-foreground",
        "[&_dd]:m-0 [&_dd]:text-right [&_dd]:font-medium [&_dd]:tabular-nums [&_dd_span]:text-muted-foreground",
      )}>
        <dl className="m-0 gap-y-1.5">
          {model && <><dt>模型</dt><dd>{model}</dd></>}
          {effort && <><dt>推理强度</dt><dd>{effort} <span>{override ? "本次指定" : "本机默认"}</span></dd></>}
          {rows.length > 0 && <><dt>总消耗 Token</dt>
            <dd><strong className="text-sm">{fmtTokens(consumed)}</strong> <span>{exactTokens(consumed)}</span></dd></>}
        </dl>
        <TokenBreakdown rows={rows} />
      </div>
    </PopoverContent>
  </Popover>;
}

/** 只合计本任务实测的 Codex 行，避免混入宿主用量或把缺测显示为零 */
export function CodexSpecs({ rows, model, effort, override, withLogo }: CodexSpecsProps): JSX.Element | null {
  const codex = rows.filter(row => row.actor === "codex");
  const measured = codex.filter(row => row.tokens_available && consumedTokens(row) != null);
  const name = model?.trim() || (codex.length === 1 ? codex[0].model : undefined);
  const level = effort?.trim() || codex.find(row => row.model === name)?.effort;
  if (!name && !level && !measured.length) return null;
  const consumed = sumConsumedTokens(measured);
  const title = withLogo && measured.length
    ? ["Codex 总消耗合计 " + exactTokens(consumed), ...measured.map(row => row.model + "\n" + usageTitle(row))].join("\n\n")
    : undefined;
  return <div className="codex-specs">
    {withLogo && <CodexLogo />}
    {name && <span className="spec-model" title={name}>{name}</span>}
    {withLogo ? <>
      {level && <Badge variant="secondary" shape="chip" className="max-w-[30%] shrink-0 px-1.5 py-0" title={level}>
        <span className="truncate">{level}</span>
      </Badge>}
      {title && (
        <Tooltip>
          <TooltipTrigger render={
            <span tabIndex={0} className={cn("spec-tokens cursor-help rounded-sm", focusRing)} />
          }>
            总消耗 Token <strong>{fmtTokens(consumed)}</strong>
          </TooltipTrigger>
          <TooltipContent className="whitespace-pre-line tabular-nums">{title}</TooltipContent>
        </Tooltip>
      )}
    </> : (level || measured.length > 0) &&
      <CodexModelInfo rows={measured} model={name} effort={level} override={override} consumed={consumed} />}
  </div>;
}

/** 模型明细只展示实测的计数，输入量为零时不显示缓存命中率 */
function UsageRow({ row }: { row: ModelUsage }): JSX.Element {
  const host = row.actor === "antigravity";
  const Logo = host ? AntigravityLogo : CodexLogo;
  const modelLabel = [row.model, row.effort].filter(Boolean).join(" · ");
  const total = row.tokens_available ? consumedTokens(row) : undefined;
  const measured = total != null;
  const showBillable = row.billable_tokens != null && row.billable_tokens !== total;
  return <div className="usage-row" data-tone={host ? "blue" : "green"}>
    <span className="usage-model max-w-full">
      <Logo />
      <strong className="truncate" title={row.model}>{row.model}</strong>
      {row.effort && <Badge variant="secondary" shape="chip" className="max-w-[40%] shrink-0 px-1.5 py-0" title={row.effort}>
        <span className="truncate">{row.effort}</span>
      </Badge>}
    </span>
    <span className="usage-runs">
      {host && "协作 "}{row.runs} 轮{row.duration_sec != null && ` · ${fmtDuration(row.duration_sec)}`}
    </span>
    {measured ? (
      <Tooltip>
        <TooltipTrigger render={
          <span tabIndex={0} className={cn("billed cursor-help rounded-sm", focusRing)} />
        }>
          总消耗 Token <strong>{fmtTokens(total)}</strong>
        </TooltipTrigger>
        <TooltipContent className="whitespace-pre-line tabular-nums">
          {row.input_tokens ? usageTitle(row, modelLabel)
            : row.model.trim() ? `模型 ${modelLabel.trim()}\n${exactTokens(total)}` : exactTokens(total)}
        </TooltipContent>
      </Tooltip>
    ) : <span className="unmetered" title={row.note}>{host ? "宿主未开放 Token 计量" : "暂无 Token 计量"}</span>}
    {row.tokens_available && !!row.input_tokens && <span className="usage-breakdown">
      <span title={exactTokens(row.input_tokens)}>总输入 <b>{fmtTokens(row.input_tokens)}</b></span>
      {row.cache_hit_rate != null && <span title={exactTokens(row.cached_input_tokens)}>
        缓存命中 <b>{(row.cache_hit_rate * 100).toFixed(1)}%</b>
      </span>}
      {row.output_tokens != null && <span title={exactTokens(row.output_tokens)}>输出 <b>{fmtTokens(row.output_tokens)}</b></span>}
      {row.reasoning_output_tokens != null && <span title={exactTokens(row.reasoning_output_tokens)}>
        推理 <b>{fmtTokens(row.reasoning_output_tokens)}</b>
      </span>}
      {showBillable && <span title={exactTokens(row.billable_tokens)}>
        计费 <b>{fmtTokens(row.billable_tokens)}</b>
      </span>}
    </span>}
  </div>;
}

/** 工作区总览保留后端完整的分模型用量 */
export function ModelUsagePanel({ rows }: { rows: ModelUsage[] }): JSX.Element | null {
  if (!rows.length) return null;
  const codex = rows.filter(row => row.actor === "codex");
  const hosts = rows.filter(row => row.actor === "antigravity");
  const pair = codex.length === 1 && hosts.length === 1 && !hosts[0].tokens_available;
  return <section className="usage-panel" aria-label="分模型 Token 用量">
    <div className="usage-grid" data-pair={pair}>
      {[...codex, ...hosts].map(row => <UsageRow key={row.actor + "/" + row.model} row={row} />)}
    </div>
  </section>;
}
