import { AntigravityLogo, CodexLogo } from "./BrandLogos";
import type { ModelUsage } from "../types";
import { exactTokens, fmtDuration, fmtTokens, usageTitle } from "../utils/format";

/** 实时卡片显示轻量行内参数，历史详情保留独立标志与强度标签 */
interface CodexSpecsProps {
  rows: ModelUsage[];
  model?: string | null;
  effort?: string | null;
  withLogo?: boolean;
}

/** 只合计本任务实测的 Codex 行，避免混入宿主用量或把缺测显示为零 */
export function CodexSpecs({ rows, model, effort, withLogo }: CodexSpecsProps): JSX.Element | null {
  const codex = rows.filter(row => row.actor === "codex");
  const measured = codex.filter(row => row.tokens_available && row.billable_tokens != null);
  const name = model?.trim() || (codex.length === 1 ? codex[0].model : undefined);
  const level = effort?.trim() || codex.find(row => row.model === name)?.effort;
  if (!name && !level && !measured.length) return null;
  const billable = measured.reduce((total, row) => total + (row.billable_tokens ?? 0), 0);
  const breakdown = measured.map(row => row.model + "\n" + usageTitle(row));
  const title = ["Codex 计费合计 " + exactTokens(billable), ...breakdown].join("\n\n");
  return <div className="codex-specs">
    {withLogo && <CodexLogo />}
    {name && <span className="spec-model" title={name}>{name}</span>}
    {level && <span className={withLogo ? "chip" : "spec-effort"} title={level}>{level}</span>}
    {measured.length > 0 && <span className="spec-tokens" title={title}>Token <strong>{fmtTokens(billable)}</strong></span>}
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
