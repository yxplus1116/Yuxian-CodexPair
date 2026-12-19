import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";

interface WorkspaceSummary {
  workspace_key: string;
  name: string;
  cwd: string;
  updated_at: string;
  task_count: number;
  running: boolean;
}

interface TimelineEvent {
  event_id: string;
  timestamp: string;
  actor: "antigravity" | "codex" | "user" | "system";
  kind: string;
  title: string;
  detail?: string;
  run_id?: string;
  mode?: string;
  session_id?: string;
  duration_sec?: number;
  exit_code?: number;
  sandbox?: string;
  model?: string;
  effort?: string;
  git_status?: string[];
  diff_stat?: string;
  prompt_file?: string;
  last_message_file?: string;
  log_file?: string;
  prompt_preview?: string;
  last_message_preview?: string;
}

interface TaskRecord {
  task_id: string;
  workspace_key: string;
  workspace_name: string;
  cwd: string;
  title: string;
  track: string;
  phase: string;
  active_actor: string;
  milestone?: string;
  round_num: number;
  max_rounds: number;
  started_at: string;
  updated_at: string;
  finished_at?: string | null;
  codex_session_id?: string | null;
  codex_model?: string | null;
  codex_effort?: string | null;
  git_branch?: string | null;
  changed_files?: string[];
  summary?: string;
  events?: TimelineEvent[];
  event_count?: number;
  codex_run_count?: number;
  fix_rounds?: number;
  total_codex_sec?: number;
}

interface LiveStatus {
  running?: boolean;
  pid?: number;
  task_id?: string;
  run_id?: string;
  mode?: string;
  phase?: string;
  active_actor?: string;
  started_epoch?: number;
  elapsed_sec?: number;
  session_id?: string;
  model?: string;
  effort?: string;
  sandbox?: string;
  last_action?: string;
  log_file?: string;
  prompt_file?: string;
  last_message_file?: string;
  stale_process_exited?: boolean;
}

interface DashboardState {
  server_time?: string;
  data_root?: string;
  active_workspace_key?: string | null;
  workspaces: WorkspaceSummary[];
  live: LiveStatus;
  live_log_tail?: string;
  live_prompt_preview?: string;
  active_task?: TaskRecord | null;
  history: TaskRecord[];
  stats: {
    total_tasks: number;
    done_tasks: number;
    first_pass_count: number;
    total_runs: number;
    total_fix_rounds: number;
    avg_codex_sec: number;
  };
}

const app = new App({ name: "Codex Pair", version: "1.0.0" }, {});

let state: DashboardState | null = null;
let mainTab: "live" | "history" = "live";
let liveInspectorTab: "log" | "prompt" | "files" | "timeline" = "log";
let filterWorkspaceKey = "";
let searchQuery = "";
let selectedTaskKey: { workspace_key: string; task_id: string } | null = null;
let selectedTaskDetail: TaskRecord | null = null;
let detailLoading = false;
let mobileShowingDetail = false;
let expandedArtifacts: Record<string, { label: string; content: string; loading?: boolean; truncated?: boolean }> = {};
let toastTimer: number | null = null;
let toastText = "";
let pollHandle: number | null = null;
let clockHandle: number | null = null;
let connected = false;

function esc(str: unknown): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function fmtShortTime(iso?: string | null): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return iso;
  }
}

function phaseMeta(phase?: string): { label: string; pillClass: string; stepIndex: number } {
  switch (phase) {
    case "planning":
      return { label: "方案评估中", pillClass: "ag", stepIndex: 0 };
    case "awaiting_approval":
      return { label: "待你确认方案", pillClass: "warn", stepIndex: 1 };
    case "codex_coding":
      return { label: "Codex 编码中", pillClass: "cx", stepIndex: 2 };
    case "reviewing":
      return { label: "独立审查中", pillClass: "ag", stepIndex: 3 };
    case "codex_fixing":
      return { label: "Codex 返工修复", pillClass: "cx", stepIndex: 2 };
    case "done":
      return { label: "已验收交付", pillClass: "cx", stepIndex: 4 };
    case "blocked":
      return { label: "已暂停 / 需介入", pillClass: "err", stepIndex: 3 };
    default:
      return { label: "待命", pillClass: "", stepIndex: -1 };
  }
}

function showToast(msg: string): void {
  toastText = msg;
  render();
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastText = "";
    render();
  }, 2200);
}

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`已复制 ${label}`);
  } catch {
    showToast(`${label}: ${text.slice(0, 24)}`);
  }
}

async function openFileInAntigravity(cwd: string, relPath: string): Promise<void> {
  const cleanRel = relPath.replace(/^\/+/, "");
  const fullPath = relPath.startsWith("/") ? relPath : `${cwd.replace(/\/+$/, "")}/${cleanRel}`;
  const uri = `file://${encodeURI(fullPath)}`;
  try {
    const res = await app.request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri },
      },
      z.object({ isError: z.boolean().optional() }).passthrough(),
    );
    if ((res as { isError?: boolean })?.isError) {
      await copyText(fullPath, "文件路径");
    }
  } catch {
    await copyText(fullPath, "文件路径");
  }
}

async function fetchState(): Promise<void> {
  if (!connected) return;
  try {
    const res = await app.callServerTool({
      name: "codex_pair_get_state",
      arguments: filterWorkspaceKey ? { workspace_key: filterWorkspaceKey } : {},
    });
    if (res?.structuredContent) {
      state = res.structuredContent as unknown as DashboardState;
      render();
      schedulePolling();
    }
  } catch (err) {
    console.error("codex_pair_get_state failed:", err);
  }
}

async function loadTaskDetail(workspace_key: string, task_id: string, openMobile = true): Promise<void> {
  selectedTaskKey = { workspace_key, task_id };
  if (openMobile) mobileShowingDetail = true;
  detailLoading = true;
  expandedArtifacts = {};
  render();
  try {
    const res = await app.callServerTool({
      name: "codex_pair_get_task_detail",
      arguments: { workspace_key, task_id },
    });
    const sc = res?.structuredContent as { task?: TaskRecord } | undefined;
    selectedTaskDetail = sc?.task ?? null;
  } catch (err) {
    console.error("codex_pair_get_task_detail failed:", err);
    selectedTaskDetail = null;
  } finally {
    detailLoading = false;
    render();
  }
}

async function toggleArtifact(key: string, label: string, path: string, inlineContent?: string): Promise<void> {
  if (expandedArtifacts[key]) {
    delete expandedArtifacts[key];
    render();
    return;
  }
  if (inlineContent) {
    expandedArtifacts[key] = { label, content: inlineContent };
    render();
    return;
  }
  expandedArtifacts[key] = { label, content: "正在加载完整留档文件...", loading: true };
  render();
  try {
    const res = await app.callServerTool({
      name: "codex_pair_get_artifact",
      arguments: { path, max_chars: 140000 },
    });
    const sc = res?.structuredContent as { content?: string; truncated?: boolean; error?: string } | undefined;
    expandedArtifacts[key] = {
      label,
      content: sc?.content ?? sc?.error ?? "(空文件)",
      truncated: sc?.truncated,
    };
  } catch (err) {
    expandedArtifacts[key] = { label, content: `读取失败: ${String(err)}` };
  }
  render();
}

async function resetStaleLive(): Promise<void> {
  const wkey = state?.active_workspace_key;
  if (!wkey) return;
  try {
    const res = await app.callServerTool({
      name: "codex_pair_reset_live",
      arguments: { workspace_key: wkey },
    });
    if (res?.structuredContent) {
      state = res.structuredContent as unknown as DashboardState;
      showToast("已重置实时状态");
      render();
    }
  } catch {
    showToast("重置失败");
  }
}

function schedulePolling(): void {
  if (pollHandle !== null) window.clearTimeout(pollHandle);
  const isRunning = Boolean(state?.live?.running);
  const interval = isRunning ? 1500 : 5000;
  pollHandle = window.setTimeout(() => {
    void fetchState();
  }, interval);
}

function ensureClock(): void {
  if (clockHandle !== null) return;
  clockHandle = window.setInterval(() => {
    if (state?.live?.running && state.live.started_epoch) {
      const el = document.getElementById("live-elapsed-clock");
      if (el) {
        const sec = Math.max(0, Date.now() / 1000 - state.live.started_epoch);
        el.textContent = fmtClock(sec);
      }
    }
  }, 1000);
}

function renderTimelineEvents(events: TimelineEvent[], cwd: string, prefix: string): string {
  if (!events.length) {
    return `<div class="empty-state">暂无事件记录</div>`;
  }
  return `
    <div class="timeline">
      ${events
        .map((ev, idx) => {
          const evKey = `${prefix}-${ev.event_id || idx}`;
          const actorLabel =
            ev.actor === "antigravity"
              ? "Antigravity"
              : ev.actor === "codex"
                ? "Codex CLI"
                : ev.actor === "user"
                  ? "你"
                  : "系统";
          const actorPill =
            ev.actor === "antigravity" ? "ag" : ev.actor === "codex" ? "cx" : ev.actor === "user" ? "warn" : "";
          const promptKey = `${evKey}-prompt`;
          const msgKey = `${evKey}-msg`;
          const logKey = `${evKey}-log`;

          const buttons: string[] = [];
          if (ev.prompt_file || ev.prompt_preview) {
            buttons.push(
              `<button class="icon-btn" data-artifact-key="${esc(promptKey)}" data-artifact-label="派工单原文 (prompt.md)" data-artifact-path="${esc(ev.prompt_file || "")}">${expandedArtifacts[promptKey] ? "收起派工单" : "📄 查看派工单"}</button>`,
            );
          }
          if (ev.last_message_file || ev.last_message_preview) {
            buttons.push(
              `<button class="icon-btn" data-artifact-key="${esc(msgKey)}" data-artifact-label="Codex 交差汇报 (last.md)" data-artifact-path="${esc(ev.last_message_file || "")}">${expandedArtifacts[msgKey] ? "收起汇报" : "💬 查看 Codex 汇报"}</button>`,
            );
          }
          if (ev.log_file) {
            buttons.push(
              `<button class="icon-btn" data-artifact-key="${esc(logKey)}" data-artifact-label="完整终端日志 (run.log)" data-artifact-path="${esc(ev.log_file)}">${expandedArtifacts[logKey] ? "收起日志" : "🖥 查看完整日志"}</button>`,
            );
          }

          const drawers = [promptKey, msgKey, logKey]
            .filter((k) => Boolean(expandedArtifacts[k]))
            .map((k) => {
              const d = expandedArtifacts[k];
              return `
                <div class="drawer-box">
                  <div class="meta-row" style="margin-bottom:4px">
                    <span class="pill">${esc(d.label)}</span>
                    ${d.truncated ? `<span class="pill warn">已截取末尾内容</span>` : ""}
                  </div>
                  <pre class="code-block">${esc(d.content)}</pre>
                </div>`;
            })
            .join("");

          const metaBadges: string[] = [];
          if (ev.mode) metaBadges.push(`<span class="pill mono">${esc(ev.mode)}</span>`);
          if (typeof ev.duration_sec === "number") metaBadges.push(`<span class="pill mono">${ev.duration_sec}s</span>`);
          if (typeof ev.exit_code === "number") {
            metaBadges.push(
              `<span class="pill ${ev.exit_code === 0 ? "cx" : "err"}">exit ${ev.exit_code}</span>`,
            );
          }
          if (ev.model) metaBadges.push(`<span class="pill mono">${esc(ev.model)}</span>`);
          if (ev.effort) metaBadges.push(`<span class="pill mono">${esc(ev.effort)}</span>`);
          if (ev.session_id) {
            metaBadges.push(
              `<button class="pill mono" style="cursor:pointer" data-copy="${esc(ev.session_id)}" data-copy-label="session_id">sid:${esc(ev.session_id.slice(0, 8))}…</button>`,
            );
          }

          const gitBlock =
            ev.git_status && ev.git_status.length
              ? `<div style="margin-top:8px">
                   <div class="file-chips">
                     ${ev.git_status
                       .slice(0, 12)
                       .map((line) => {
                         const rel = line.length > 3 ? line.slice(3).trim() : line.trim();
                         return `<button class="file-chip" data-open-cwd="${esc(cwd)}" data-open-file="${esc(rel)}">${esc(line)}</button>`;
                       })
                       .join("")}
                   </div>
                 </div>`
              : "";

          return `
            <div class="tl-item">
              <span class="tl-dot ${esc(ev.actor)}"></span>
              <div class="tl-head">
                <div class="meta-row">
                  <span class="pill ${actorPill}">${actorLabel}</span>
                  <span class="tl-title">${esc(ev.title)}</span>
                </div>
                <span class="tl-time">${esc(fmtShortTime(ev.timestamp))}</span>
              </div>
              ${metaBadges.length ? `<div class="meta-row">${metaBadges.join("")}</div>` : ""}
              ${ev.detail ? `<div class="tl-detail">${esc(ev.detail)}</div>` : ""}
              ${gitBlock}
              ${buttons.length ? `<div class="tl-actions">${buttons.join("")}</div>` : ""}
              ${drawers}
            </div>`;
        })
        .join("")}
    </div>`;
}

function renderLiveView(): string {
  const task = state?.active_task;
  const live = state?.live || {};
  const isCodexRunning = Boolean(live.running);
  const phase = isCodexRunning ? live.phase || "codex_coding" : task?.phase || "idle";
  const actor = isCodexRunning ? "codex" : task?.active_actor || "idle";
  const pm = phaseMeta(phase);

  if (!task && !isCodexRunning) {
    return `
      <div class="card stage-card">
        <div class="empty-state">
          <h3>Codex Pair 协作舞台已就绪</h3>
          <p>在任意项目对话中输入 <code>/codex-pair 你的需求</code>，这里就会实时展示 Antigravity ⇄ Codex 的动态协作流程、派工单、终端输出与独立审查进度。</p>
        </div>
      </div>`;
  }

  let beamClass = "";
  let conduitLabel = "协作就绪";
  if (phase === "codex_coding") {
    beamClass = "dir-right";
    conduitLabel = "派发施工单 →";
  } else if (phase === "codex_fixing") {
    beamClass = "dir-right";
    conduitLabel = "打回返工 · 原会话 →";
  } else if (phase === "reviewing") {
    beamClass = "dir-left";
    conduitLabel = "← 回传代码待审查";
  } else if (phase === "awaiting_approval") {
    beamClass = "warn-beam";
    conduitLabel = "等待你的方案确认";
  } else if (phase === "planning") {
    beamClass = "dir-right";
    conduitLabel = "分析代码库与方案";
  } else if (phase === "done") {
    beamClass = "done-beam";
    conduitLabel = "验收通过 · 已闭环";
  } else if (phase === "blocked") {
    beamClass = "warn-beam";
    conduitLabel = "需人工介入";
  }

  const agStatus =
    actor === "antigravity"
      ? phase === "reviewing"
        ? "正在独立审阅 git diff 与执行边界对抗测试..."
        : "正在摸底代码库、评估需求并编制施工单..."
      : phase === "awaiting_approval"
        ? "落地方案已输出，等待你的确认指令"
        : phase === "done"
          ? "独立复验全部通过，已交付成果"
          : "监听本机 Codex 执行结果，准备介入 Code Review";

  const cxStatus =
    isCodexRunning
      ? live.last_action || "正在本机沙箱内实施编码与自测..."
      : task?.codex_session_id
        ? `最近会话已持久化，可随时 resume 接力`
        : "等待 Antigravity 下发结构化施工单";

  const elapsed =
    isCodexRunning && live.started_epoch
      ? fmtClock(Math.max(0, Date.now() / 1000 - live.started_epoch))
      : "";

  const steps = [
    { idx: 0, name: "需求摸底" },
    { idx: 1, name: "方案确认" },
    { idx: 2, name: "Codex 编码" },
    { idx: 3, name: "独立审查" },
    { idx: 4, name: "验收交付" },
  ];

  const changedFiles = task?.changed_files || [];
  const cwd = task?.cwd || "";

  let inspectorContent = "";
  if (liveInspectorTab === "log") {
    inspectorContent = state?.live_log_tail
      ? `<pre class="code-block" id="live-log-pre">${esc(state.live_log_tail)}</pre>`
      : `<div class="empty-state">本轮尚未产生 Codex 终端执行日志</div>`;
  } else if (liveInspectorTab === "prompt") {
    inspectorContent = state?.live_prompt_preview
      ? `<pre class="code-block">${esc(state.live_prompt_preview)}</pre>`
      : `<div class="empty-state">尚未下发施工单</div>`;
  } else if (liveInspectorTab === "files") {
    inspectorContent = changedFiles.length
      ? `<div class="file-chips">
           ${changedFiles
             .map(
               (f) =>
                 `<button class="file-chip" data-open-cwd="${esc(cwd)}" data-open-file="${esc(f)}">📝 ${esc(f)}</button>`,
             )
             .join("")}
         </div>`
      : `<div class="empty-state">当前任务暂无记录的变更文件</div>`;
  } else {
    inspectorContent = renderTimelineEvents(task?.events || [], cwd, "live");
  }

  return `
    <div class="card stage-card">
      <div class="stage-header">
        <div>
          <h2 class="task-title-main">${esc(task?.title || "Codex Pair 实时协作")}</h2>
          <div class="meta-row">
            <span class="pill ${pm.pillClass}">
              <span class="live-dot ${isCodexRunning ? "running" : actor === "antigravity" ? "ag" : phase === "awaiting_approval" ? "warn" : ""}"></span>
              ${esc(pm.label)}
            </span>
            <span class="pill">${task?.track === "track_b" ? "大需求 / 重构 · 方案确认流" : "小改动 · 快速直跑流"}</span>
            ${task?.workspace_name ? `<span class="pill">📁 ${esc(task.workspace_name)}</span>` : ""}
            ${task?.git_branch ? `<span class="pill mono">⎇ ${esc(task.git_branch)}</span>` : ""}
            ${task?.milestone ? `<span class="pill">${esc(task.milestone)}</span>` : ""}
            <span class="pill mono">轮次 ${task?.round_num ?? 0}/${task?.max_rounds ?? 3}</span>
          </div>
        </div>
        <div class="meta-row">
          ${
            task?.codex_session_id
              ? `<button class="icon-btn" data-copy="${esc(task.codex_session_id)}" data-copy-label="session_id">复制 sid</button>`
              : ""
          }
          ${
            isCodexRunning
              ? `<button class="icon-btn" data-reset-live="1" title="如果外部强杀了进程可手动重置">重置状态</button>`
              : ""
          }
        </div>
      </div>

      <div class="stage-arena">
        <div class="agent-node ${actor === "antigravity" ? "active-ag" : ""}">
          <div class="agent-top">
            <div class="agent-id">
              <div class="avatar ag">AG</div>
              <div>
                <div class="agent-name">Antigravity</div>
                <div class="agent-role">架构规划 · 独立审查</div>
              </div>
            </div>
            ${actor === "antigravity" ? `<span class="pill ag">工作中</span>` : `<span class="pill">待命</span>`}
          </div>
          <div class="agent-status-text">${esc(agStatus)}</div>
        </div>

        <div class="conduit">
          <div class="conduit-label">${esc(conduitLabel)}</div>
          <div class="beam-track ${beamClass}"></div>
          ${
            isCodexRunning
              ? `<div class="conduit-timer" id="live-elapsed-clock">${esc(elapsed || "00:00")}</div>`
              : `<div style="font-size:10.5px;color:var(--tx-3)">${esc(fmtShortTime(task?.updated_at))}</div>`
          }
        </div>

        <div class="agent-node ${actor === "codex" || isCodexRunning ? "active-cx" : ""}">
          <div class="agent-top">
            <div class="agent-id">
              <div class="avatar cx">CX</div>
              <div>
                <div class="agent-name">Codex CLI</div>
                <div class="agent-role">编码实施 · 自测落盘</div>
              </div>
            </div>
            ${isCodexRunning ? `<span class="pill cx">编码中</span>` : `<span class="pill">待命</span>`}
          </div>
          <div class="agent-status-text">${esc(cxStatus)}</div>
          <div class="agent-badges">
            ${live.model || task?.codex_model ? `<span class="pill mono">${esc(live.model || task?.codex_model)}</span>` : ""}
            ${live.effort || task?.codex_effort ? `<span class="pill mono">effort: ${esc(live.effort || task?.codex_effort)}</span>` : ""}
            ${live.sandbox ? `<span class="pill mono">${esc(live.sandbox)}</span>` : ""}
          </div>
        </div>
      </div>

      <div class="stepper">
        ${steps
          .map((st) => {
            let cls = "";
            if (phase === "done") {
              cls = "done";
            } else if (st.idx < pm.stepIndex) {
              cls = "done";
            } else if (st.idx === pm.stepIndex) {
              cls =
                "current" +
                (st.idx === 2 ? " cx-step" : st.idx === 1 ? " warn-step" : "");
            }
            return `
              <div class="step-item ${cls}">
                <span class="step-num">${cls === "done" ? "✓" : st.idx + 1}</span>
                <span class="step-name">${st.name}</span>
              </div>`;
          })
          .join("")}
      </div>

      <div class="action-strip">
        <div class="action-strip-text">
          <span class="live-dot ${isCodexRunning ? "running" : actor === "antigravity" ? "ag" : ""}"></span>
          <span>${esc(isCodexRunning ? live.last_action || "Codex 正在执行..." : task?.summary || "等待下一步指令")}</span>
        </div>
        ${
          task
            ? `<button class="icon-btn" data-jump-history="${esc(task.workspace_key)}::${esc(task.task_id)}">全流程回放 →</button>`
            : ""
        }
      </div>
    </div>

    <div class="card">
      <div class="subtabs">
        <button class="subtab-btn ${liveInspectorTab === "log" ? "active" : ""}" data-live-tab="log">🖥 实时日志流</button>
        <button class="subtab-btn ${liveInspectorTab === "prompt" ? "active" : ""}" data-live-tab="prompt">📄 本轮派工单</button>
        <button class="subtab-btn ${liveInspectorTab === "files" ? "active" : ""}" data-live-tab="files">📝 改动文件 (${changedFiles.length})</button>
        <button class="subtab-btn ${liveInspectorTab === "timeline" ? "active" : ""}" data-live-tab="timeline">⏱ 本任务时间轴 (${(task?.events || []).length})</button>
      </div>
      <div class="inspector-body">${inspectorContent}</div>
    </div>`;
}

function renderHistoryView(): string {
  const stats = state?.stats || {
    total_tasks: 0,
    done_tasks: 0,
    first_pass_count: 0,
    total_runs: 0,
    total_fix_rounds: 0,
    avg_codex_sec: 0,
  };
  const firstPassRate =
    stats.done_tasks > 0 ? `${Math.round((stats.first_pass_count / stats.done_tasks) * 100)}%` : "—";

  const q = searchQuery.trim().toLowerCase();
  const filtered = (state?.history || []).filter((item) => {
    if (!q) return true;
    const hay = `${item.title || ""} ${item.workspace_name || ""} ${item.git_branch || ""} ${item.codex_session_id || ""} ${item.summary || ""}`.toLowerCase();
    return hay.includes(q);
  });

  // Auto-select first task on desktop if none selected
  if (!selectedTaskKey && filtered.length > 0 && !detailLoading) {
    const first = filtered[0];
    void loadTaskDetail(first.workspace_key, first.task_id, false);
  }

  let detailHtml = "";
  if (detailLoading) {
    detailHtml = `<div class="card"><div class="empty-state">正在加载任务全流程时间轴...</div></div>`;
  } else if (!selectedTaskDetail) {
    detailHtml = `<div class="card"><div class="empty-state"><h3>选择一条历史任务</h3><p>点击左侧任务卡片，查看完整的方案、派工单、Codex 日志、独立审查和返工时间轴。</p></div></div>`;
  } else {
    const d = selectedTaskDetail;
    const pm = phaseMeta(d.phase);
    const files = d.changed_files || [];
    detailHtml = `
      <div class="card" style="padding:14px">
        <div class="back-bar">
          <button class="icon-btn" data-mobile-back="1">← 返回任务列表</button>
        </div>
        <div class="stage-header" style="margin-bottom:10px">
          <div>
            <h2 class="task-title-main">${esc(d.title)}</h2>
            <div class="meta-row">
              <span class="pill ${pm.pillClass}">${esc(pm.label)}</span>
              <span class="pill">📁 ${esc(d.workspace_name)}</span>
              ${d.git_branch ? `<span class="pill mono">⎇ ${esc(d.git_branch)}</span>` : ""}
              ${d.codex_model ? `<span class="pill mono">${esc(d.codex_model)}</span>` : ""}
              ${d.codex_effort ? `<span class="pill mono">${esc(d.codex_effort)}</span>` : ""}
              <span class="pill mono">轮次 ${d.round_num}/${d.max_rounds}</span>
            </div>
          </div>
          ${
            d.codex_session_id
              ? `<button class="icon-btn" data-copy="${esc(d.codex_session_id)}" data-copy-label="session_id">复制 session_id</button>`
              : ""
          }
        </div>
        ${d.cwd ? `<div style="font-size:11px;color:var(--tx-3);font-family:var(--mono);margin-bottom:10px">${esc(d.cwd)}</div>` : ""}
        ${
          files.length
            ? `<div style="margin-bottom:14px">
                 <div style="font-size:11.5px;font-weight:700;margin-bottom:6px;color:var(--tx-2)">涉及变更文件（点击可在反重力中打开）</div>
                 <div class="file-chips">
                   ${files
                     .map(
                       (f) =>
                         `<button class="file-chip" data-open-cwd="${esc(d.cwd)}" data-open-file="${esc(f)}">📝 ${esc(f)}</button>`,
                     )
                     .join("")}
                 </div>
               </div>`
            : ""
        }
        <div style="font-size:12px;font-weight:700;margin-bottom:10px;color:var(--tx-2)">实施全流程时间轴（${(d.events || []).length} 条记录）</div>
        ${renderTimelineEvents(d.events || [], d.cwd, "hist")}
      </div>`;
  }

  return `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">累计协作任务</div>
        <div class="kpi-val">${stats.total_tasks}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Codex 派单轮次</div>
        <div class="kpi-val">${stats.total_runs}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">一次验收通过率</div>
        <div class="kpi-val">${firstPassRate}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">平均编码耗时</div>
        <div class="kpi-val">${stats.avg_codex_sec > 0 ? `${stats.avg_codex_sec}s` : "—"}</div>
      </div>
    </div>

    <div class="history-toolbar">
      <input
        class="search-input"
        id="history-search"
        type="text"
        placeholder="搜索任务标题、项目、分支或 session_id..."
        value="${esc(searchQuery)}"
      />
    </div>

    <div class="history-layout ${mobileShowingDetail ? "mobile-detail" : ""}">
      <div class="task-list-col">
        <div class="task-list">
          ${
            filtered.length
              ? filtered
                  .map((item) => {
                    const pm = phaseMeta(item.phase);
                    const isSel =
                      selectedTaskKey?.workspace_key === item.workspace_key &&
                      selectedTaskKey?.task_id === item.task_id;
                    return `
                      <div class="task-card ${isSel ? "selected" : ""}" data-select-task="${esc(item.workspace_key)}::${esc(item.task_id)}">
                        <div class="meta-row" style="justify-content:space-between;margin-bottom:5px">
                          <span class="pill ${pm.pillClass}">${esc(pm.label)}</span>
                          <span class="tl-time">${esc(fmtShortTime(item.updated_at))}</span>
                        </div>
                        <div class="task-card-title">${esc(item.title)}</div>
                        <div class="task-card-meta">
                          <span>📁 ${esc(item.workspace_name)}</span>
                          ${item.git_branch ? `<span>⎇ ${esc(item.git_branch)}</span>` : ""}
                          <span>轮次 ${item.round_num}</span>
                          ${item.fix_rounds ? `<span>返工 ${item.fix_rounds} 次</span>` : ""}
                          ${item.total_codex_sec ? `<span>⏱ ${item.total_codex_sec}s</span>` : ""}
                        </div>
                      </div>`;
                  })
                  .join("")
              : `<div class="card"><div class="empty-state"><h3>暂无匹配的历史任务</h3><p>使用 <code>/codex-pair</code> 执行任意协作任务后，全流程记录都会自动留档在这里。</p></div></div>`
          }
        </div>
      </div>
      <div class="task-detail-col">${detailHtml}</div>
    </div>`;
}

function render(): void {
  const root = document.getElementById("root");
  if (!root) return;

  const isRunning = Boolean(state?.live?.running);
  const workspaces = state?.workspaces || [];

  root.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <div class="brand-icon">⇄</div>
        <div>
          <div class="brand-title">Codex Pair</div>
          <div class="brand-sub">Antigravity 规划审查 ⇄ 本机 Codex 实施</div>
        </div>
      </div>

      <div class="topbar-controls">
        <select class="select-input" id="workspace-filter" title="按项目筛选">
          <option value="">全部项目 (${workspaces.length})</option>
          ${workspaces
            .map(
              (w) =>
                `<option value="${esc(w.workspace_key)}" ${filterWorkspaceKey === w.workspace_key ? "selected" : ""}>${w.running ? "● " : ""}${esc(w.name)} (${w.task_count})</option>`,
            )
            .join("")}
        </select>

        <div class="segmented">
          <button class="seg-btn ${mainTab === "live" ? "active" : ""}" data-main-tab="live">
            <span class="live-dot ${isRunning ? "running" : ""}"></span>
            实时协作
          </button>
          <button class="seg-btn ${mainTab === "history" ? "active" : ""}" data-main-tab="history">
            历史回放 (${state?.stats?.total_tasks ?? 0})
          </button>
        </div>

        <button class="icon-btn" id="btn-refresh" title="立即刷新">↻ 刷新</button>
      </div>
    </header>

    <main class="main">
      ${mainTab === "live" ? renderLiveView() : renderHistoryView()}
    </main>

    ${toastText ? `<div class="toast">${esc(toastText)}</div>` : ""}
  `;

  bindEvents();

  // Auto-scroll live terminal log to bottom while running
  if (mainTab === "live" && liveInspectorTab === "log" && isRunning) {
    const pre = document.getElementById("live-log-pre");
    if (pre) pre.scrollTop = pre.scrollHeight;
  }
}

function bindEvents(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-main-tab]").forEach((btn) => {
    btn.onclick = () => {
      mainTab = (btn.dataset.mainTab as "live" | "history") || "live";
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-live-tab]").forEach((btn) => {
    btn.onclick = () => {
      liveInspectorTab = (btn.dataset.liveTab as typeof liveInspectorTab) || "log";
      render();
    };
  });

  const wsSel = document.getElementById("workspace-filter") as HTMLSelectElement | null;
  if (wsSel) {
    wsSel.onchange = () => {
      filterWorkspaceKey = wsSel.value;
      selectedTaskKey = null;
      selectedTaskDetail = null;
      mobileShowingDetail = false;
      void fetchState();
    };
  }

  const refreshBtn = document.getElementById("btn-refresh");
  if (refreshBtn) {
    refreshBtn.onclick = () => {
      void fetchState();
      if (selectedTaskKey) {
        void loadTaskDetail(selectedTaskKey.workspace_key, selectedTaskKey.task_id, false);
      }
      showToast("已刷新");
    };
  }

  const searchEl = document.getElementById("history-search") as HTMLInputElement | null;
  if (searchEl) {
    searchEl.oninput = () => {
      searchQuery = searchEl.value;
      render();
      const refocus = document.getElementById("history-search") as HTMLInputElement | null;
      if (refocus) {
        refocus.focus();
        refocus.setSelectionRange(searchQuery.length, searchQuery.length);
      }
    };
  }

  document.querySelectorAll<HTMLElement>("[data-select-task]").forEach((card) => {
    card.onclick = () => {
      const [wkey, tid] = (card.dataset.selectTask || "").split("::");
      if (wkey && tid) void loadTaskDetail(wkey, tid, true);
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-jump-history]").forEach((btn) => {
    btn.onclick = () => {
      const [wkey, tid] = (btn.dataset.jumpHistory || "").split("::");
      mainTab = "history";
      if (wkey && tid) {
        void loadTaskDetail(wkey, tid, true);
      } else {
        render();
      }
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-mobile-back]").forEach((btn) => {
    btn.onclick = () => {
      mobileShowingDetail = false;
      render();
    };
  });

  document.querySelectorAll<HTMLElement>("[data-copy]").forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      const val = el.dataset.copy || "";
      const label = el.dataset.copyLabel || "内容";
      if (val) void copyText(val, label);
    };
  });

  document.querySelectorAll<HTMLElement>("[data-open-file]").forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      const cwd = el.dataset.openCwd || "";
      const file = el.dataset.openFile || "";
      if (file) void openFileInAntigravity(cwd, file);
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-artifact-key]").forEach((btn) => {
    btn.onclick = () => {
      const key = btn.dataset.artifactKey || "";
      const label = btn.dataset.artifactLabel || "详情";
      const path = btn.dataset.artifactPath || "";
      if (key && path) void toggleArtifact(key, label, path);
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-reset-live]").forEach((btn) => {
    btn.onclick = () => {
      void resetStaleLive();
    };
  });
}

// Register MCP App lifecycle handlers BEFORE connect() so no message is missed.
app.ontoolinput = () => {
  render();
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    state = result.structuredContent as unknown as DashboardState;
    render();
    schedulePolling();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot(): Promise<void> {
  render();
  try {
    await app.connect();
    connected = true;
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    ensureClock();
    if (!state) {
      await fetchState();
    } else {
      schedulePolling();
    }
  } catch (err) {
    console.error("Codex Pair app connect failed:", err);
  }
}

void boot();
