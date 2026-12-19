import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { useHoverPanel } from "../useOverlay";
import { AntigravityLogo, CodexLogo } from "./BrandLogos";
import type { ModelUsage } from "../types";
import { exactTokens, fmtDuration, fmtTokens, usageTitle } from "../utils/format";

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
  return <dl className="model-breakdown">
    <dt>总输入</dt><dd>{exactTokens(input)}</dd>
    {detailed.every(row => row.cached_input_tokens != null || row.cache_hit_rate != null) &&
      <><dt>缓存命中</dt><dd>{(cached / input * 100).toFixed(1)}%</dd></>}
    {detailed.every(row => row.output_tokens != null) && <><dt>输出</dt><dd>{exactTokens(output)}</dd></>}
    {detailed.every(row => row.reasoning_output_tokens != null) && <><dt>推理</dt><dd>{exactTokens(reasoning)}</dd></>}
  </dl>;
}

/** 实时标题只保留入口，浮层展示当前配置及任务内所有 Codex 模型的实测用量 */
function CodexModelInfo({ rows, model, effort, override, billable }: Omit<CodexSpecsProps, "withLogo"> & {
  billable: number;
}): JSX.Element {
  const { id, trigger, panel, open, state, reveal, leave, cancelLeave, blur, onAnimationEnd } = useHoverPanel(rows);
  return <>
    <button ref={trigger} type="button" className="model-info" aria-label="模型与 Token 详情"
      aria-expanded={open} aria-describedby={open ? id : undefined}
      onMouseEnter={reveal} onMouseLeave={leave} onFocus={reveal} onBlur={blur} onClick={reveal}>
      <Info size={14} aria-hidden="true" />
    </button>
    {state !== "closed" && createPortal(
      <section ref={panel} id={id} className="model-tooltip floating-menu" role="tooltip" data-state={state}
        onMouseEnter={cancelLeave} onMouseLeave={leave} onAnimationEnd={onAnimationEnd}>
        <dl>
          {model && <><dt>模型</dt><dd>{model}</dd></>}
          {effort && <><dt>推理强度</dt><dd>{effort} <span>{override ? "本次指定" : "本机默认"}</span></dd></>}
          {rows.length > 0 && <><dt>计费 Token</dt>
            <dd><strong>{fmtTokens(billable)}</strong> <span>{exactTokens(billable)}</span></dd></>}
        </dl>
        <TokenBreakdown rows={rows} />
      </section>, document.body)}
  </>;
}

/** 只合计本任务实测的 Codex 行，避免混入宿主用量或把缺测显示为零 */
export function CodexSpecs({ rows, model, effort, override, withLogo }: CodexSpecsProps): JSX.Element | null {
  const codex = rows.filter(row => row.actor === "codex");
  const measured = codex.filter(row => row.tokens_available && row.billable_tokens != null);
  const name = model?.trim() || (codex.length === 1 ? codex[0].model : undefined);
  const level = effort?.trim() || codex.find(row => row.model === name)?.effort;
  if (!name && !level && !measured.length) return null;
  const billable = measured.reduce((total, row) => total + (row.billable_tokens ?? 0), 0);
  const title = withLogo && measured.length
    ? ["Codex 计费合计 " + exactTokens(billable), ...measured.map(row => row.model + "\n" + usageTitle(row))].join("\n\n")
    : undefined;
  return <div className="codex-specs">
    {withLogo && <CodexLogo />}
    {name && <span className="spec-model" title={name}>{name}</span>}
    {withLogo ? <>
      {level && <span className="chip" title={level}>{level}</span>}
      {title && <span className="spec-tokens" title={title}>Token <strong>{fmtTokens(billable)}</strong></span>}
    </> : (level || measured.length > 0) &&
      <CodexModelInfo rows={measured} model={name} effort={level} override={override} billable={billable} />}
  </div>;
}

/** 模型明细只展示实测的计数，输入量为零时不显示缓存命中率 */
function UsageRow({ row }: { row: ModelUsage }): JSX.Element {
  const host = row.actor === "antigravity";
  const Logo = host ? AntigravityLogo : CodexLogo;
  const measured = row.tokens_available && row.billable_tokens != null;
  return <div className="usage-row" data-tone={host ? "blue" : "green"}>
    <span className="usage-model">
      <Logo />
      <strong title={row.model}>{row.model}</strong>
      {row.effort && <span className="chip">{row.effort}</span>}
    </span>
    <span className="usage-runs">
      {host && "协作 "}{row.runs} 轮{row.duration_sec != null && ` · ${fmtDuration(row.duration_sec)}`}
    </span>
    {measured ? <span className="billed" title={row.input_tokens ? usageTitle(row) : exactTokens(row.billable_tokens)}>
      计费 Token <strong>{fmtTokens(row.billable_tokens)}</strong>
    </span> : <span className="unmetered" title={row.note}>{host ? "宿主未开放 Token 计量" : "暂无 Token 计量"}</span>}
    {row.tokens_available && !!row.input_tokens && <span className="usage-breakdown">
      <span title={exactTokens(row.input_tokens)}>输入 <b>{fmtTokens(row.input_tokens)}</b></span>
      {row.cache_hit_rate != null && <span title={exactTokens(row.cached_input_tokens)}>
        缓存命中 <b>{(row.cache_hit_rate * 100).toFixed(1)}%</b>
      </span>}
      {row.output_tokens != null && <span title={exactTokens(row.output_tokens)}>输出 <b>{fmtTokens(row.output_tokens)}</b></span>}
      {row.reasoning_output_tokens != null && <span title={exactTokens(row.reasoning_output_tokens)}>
        推理 <b>{fmtTokens(row.reasoning_output_tokens)}</b>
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
