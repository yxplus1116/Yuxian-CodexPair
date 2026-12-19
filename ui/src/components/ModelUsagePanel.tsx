import { AntigravityLogo, CodexLogo } from "./BrandLogos";
import type { ModelUsage } from "../types";
import { exactTokens, fmtDuration, fmtTokens, usageTitle } from "../utils/format";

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

/** 任务与工作区共用模型计量行，使用后端完整聚合结果 */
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
