# YuXian & Codex · Pair (Codex Pair 2.1 for Antigravity)

**[简体中文](#简体中文) · [English](#english)**

---

## 简体中文

在项目对话中输入 `/codex-pair` 即可启动双智能体结对协作：由 **Antigravity** 负责代码调研、方案规划与独立验收，由本机 **Codex CLI** 负责架构挑刺、编码实现与反向代码审查。可从右侧栏 **+** 菜单或左侧导航栏打开 **YuXian & Codex** 面板实时跟进任务进展与历史回放。

### 2.1 核心特性

- **自适应协作深度（Adaptive Depth）**：Antigravity 会根据改动风险动态声明 `fast`（极速）、`pair`（结对）、`deep`（深度）或 `critical`（关键），并在历史卡片中标记。大需求轨道（Track B）始终需经你批准方案后才会开始实施。
- **去锚定独立规划（Independent Planning）**：产品体验与 UI 草案由 Antigravity 主导；深度技术与底层方案由 Codex 基于中立需求独立起草；高风险架构则由双方先各自独立设计，再交叉对比权衡。
- **并行验收准备（Parallel Verification Prep）**：在 Codex 编码的同时，Antigravity 并行追踪调用链并基于稳定基线准备私有边界测试，待交接后立即执行核验。
- **早期骨架审查（Early Skeleton Review）**：在大范围迁移落盘前，Codex 可在预定接口检查点暂停一次并发起 **骨架审查**（`request_review`）。审查确认后继续编码，不计入返工修复轮次。
- **第三层反向质检（Layer 3 Reverse QA）**：Codex 修复缺陷前会先验证复现；若发现审查结论有误或存在副作用风险，可附带具体证据提出异议。涉及需求范围或接口契约变更时，Antigravity 核实后会先征求你的决定。

### 选择协作工作流

| 向 Antigravity 发送指令 | 执行流程 |
| --- | --- |
| `/codex-pair 修复空状态文案并补充回归测试` | **Track A（小改动直跑）**：将明确的小任务直接派发给 Codex 实施，完成后独立核验 Diff 与测试。 |
| `/codex-pair 规划并迁移本地存储层` | **Track B（大需求里程碑）**：自动包含一轮只读架构咨询；联合方案经你批准后按里程碑推进并逐轮验收。 |
| `/codex-pair --mode council 排查结账流程变慢的根因` | **双模会诊**：两个模型各自独立提出假设，并结合代码与运行证据交叉验证。 |
| `/codex-pair --mode review 审查我当前未提交的改动` | **反向审查**：由 Codex 审查改动、Antigravity 逐条核实发现的问题；支持指定基准分支或 Commit。 |
| `/codex-pair --mode race 对比两种解析器提速方案` | **多路竞速**：经你明确批准后，Codex 在各自独立的 Git Worktree 中并行实现竞争方案，对比验收后再择优合入。 |

`--mode` 由 Antigravity 解析编排；桥接脚本与 MCP 仅接收 `standard`、`council` 和 `review` 三种基础协作模式（竞速模式使用 `--collab-mode standard`、MCP `collab_mode: "standard"` 配合隔离的 Worker ID）。

五个派发子命令（`run`、`resume`、`fork`、`consult`、`review`）默认读取本机 `~/.codex/config.toml` 配置，除非显式请求覆盖模型或推理强度（`--model`、`--effort` 或 `-e`）。编码续跑（`resume`）会自动继承当前任务的推理强度覆盖值；协作深度则通过 `--collab-depth` 或 `open_codex_pair` 的 `collab_depth` 字段独立记录，续跑时省略即可保留原值。

### 使用看板面板协作

- **方案审批与澄清**：在 **实时协作** 视图中一键批准方案、带修改意见打回，或要求让 Codex 再挑刺一轮；遇到澄清问题可就地回复，契约变更必须由你确认。
- **Diff 检视与行级批注**：点开任意变更文件的 Diff，可在行号旁添加多处行级评论，随后附加到下一条对话消息或直接发送修复请求（消息与附件能力取决于宿主环境支持）。
- **沉淀项目记忆**：在 **项目记忆**（Workspace Playbook）中审核、编辑、启用或删除项目规则。模型提议的新规则默认处于待审核状态，经你启用后会自动附加到后续提示词派发中；传入 `--no-playbook` 可单次跳过，原生无提示词 `review` 不受影响。
- **全流程历史回放**：在 **历史回放** 中查阅历次派工单、终端日志、Token 用量明细、Diff 补丁与最终报告，展开 **结构化结果** 可查看归档 JSON（默认归档路径为 `~/.cache/antigravity-codex-bridge/`）。

### 运行中途纠偏与优雅中止

`run`、`consult`、`fork`（带指令时）和 `resume`（工作区已记录或显式传入会话 UUID 时）**默认开启实时控制**，会在单轮执行期间按需启动 `codex app-server` 与短生命周期本地 Unix Socket，空闲时零后台开销。如需强制直连 `codex exec --json`，可传入 `--no-live-control`（仅在指令派发前允许回退至 `exec`）。

在侧边栏或全局视图中，若有多个并发运行实例，可先选择目标 Worker：在 **中途纠偏** 输入框填写补充指令（最多 4000 字）并点击 **发送纠偏**（发送失败会保留草稿以便重试）；如需停止，点击 **优雅中止** 后再点 **确认中止**，等待本轮安全收尾后检查已产生的部分改动。原生 `review` 或 `--no-live-control` 等直连模式仅展示提示信息。

### 对比隔离候选工作区

宿主会先锁定共同基准提交，再为每个候选方案在独立 Git Worktree 中启动全新 `run` 或从同一基线会话 `fork`。在 **候选工作区** 栏可直观对比分支、状态、领先提交数与变更文件统计；点击 **查看改动** 打开对应方案的 Diff，工作区存在期间也可直接在编辑器中打开该目录，清理后仍可查阅归档补丁。

Antigravity 会对每个候选方案独立运行验收检查。对比结果并由你批准胜出提交后，在双方工作区均干净的前提下，通过 `worktree merge --expected-head` 校验目标分支 HEAD 并完成合入；其余候选工作区未经你明确授权不会自动删除。

### 当 Codex 需要外部协助时

编码派工单统一使用 `--schema run` 输出契约。当 Codex 暂停请求澄清、提议方案偏差或需要外部证据时，Antigravity 会核查项目代码、调用 `search_web` 检索最新资料，或委派 `browser` 子智能体验证真实页面，并通过 `--image` 将核实结论与截图一并回传给同一编码会话。

详细桥接命令可参阅 [编排协议指南](skills/codex-pair/SKILL.md)，具体派工示例可参阅 [十套派工单模板](skills/codex-pair/references/prompt-templates.md)。

---

## English

Start with `/codex-pair` in a project chat. **Antigravity** investigates, plans and independently verifies the work. Your local **Codex CLI** challenges plans, implements approved changes and reviews diffs. Open **YuXian & Codex** from the side-pane **+** menu or left sidebar to follow the task in real time.

### What's new in 2.1

- **Adaptive depth.** Antigravity announces `fast` (极速), `pair` (结对), `deep` (深度) or `critical` (关键) based on risk. History shows the selected depth. Track B always requires your approval.
- **Independent planning.** Antigravity leads product and UI drafts. Codex leads deep technical work from neutral requirements. For high-risk designs, both plan independently before comparing trade-offs.
- **Parallel verification prep.** While Codex codes, Antigravity traces callers and prepares private boundary checks against a stable baseline. It runs them after handoff.
- **Early skeleton review.** Before a wide migration, Codex can pause once at a planned interface checkpoint. Look for **骨架审查** (`request_review`) in the timeline or candidate lane. Continuing after review leaves the fix count unchanged.
- **Layer 3 Reverse QA.** Codex reproduces findings before fixing them and can challenge a mistaken or risky fix with evidence. Antigravity checks the full report and asks you before changing scope or contracts.

### Choose a workflow

| Ask Antigravity | What happens |
| --- | --- |
| `/codex-pair Fix the empty-state label and add a regression test` | **Track A** sends a small, clear task straight to Codex, then verifies the diff and tests. |
| `/codex-pair Plan and migrate the storage layer` | **Track B** includes one automatic read-only consultation. Approve the joint plan before implementation. Each milestone is verified separately. |
| `/codex-pair --mode council Investigate the checkout slowdown` | Both models form independent hypotheses and test them against the evidence. |
| `/codex-pair --mode review Review my uncommitted changes` | Codex reviews the changes and Antigravity verifies each finding. You can also specify a base branch or commit. |
| `/codex-pair --mode race Compare two ways to speed up this parser` | After explicit approval, Codex implements competing strategies in separate Git worktrees. Compare them before choosing a winner. |

Antigravity interprets `--mode`. The bridge and MCP accept only `standard`, `council` and `review` as collaboration modes. A race uses `--collab-mode standard`, MCP `collab_mode: "standard"` and isolated worker IDs.

All five dispatch commands (`run`, `resume`, `fork`, `consult`, `review`) use your local `~/.codex/config.toml` defaults unless you request a model or effort override (`--model`, `--effort` or `-e`). A coding resume inherits task effort overrides. Collaboration depth is separate. Set it with `--collab-depth` or the `collab_depth` field of `open_codex_pair`. Omit it on resume to keep the stored value.

### Work from the dashboard

- **Plan and clarify.** In **实时协作**, approve the plan, request revisions or explicitly ask for another consultation. Answer a clarification in place. Contract changes require your approval.
- **Inspect and comment.** Open a file diff, add comments beside line numbers, then attach them to the next message or send a fix request. Messaging and attachment actions depend on host capabilities.
- **Curate project knowledge.** In **项目记忆** (Workspace Playbook), review, edit, enable or remove rules. Model proposals stay pending until you approve them. The bridge appends approved notes to prompt-based dispatches as guidance. Use `--no-playbook` to skip them. Native scope-only review stays unchanged.
- **Replay.** In **历史回放**, inspect briefs, logs, token usage when available, diffs and final reports. **结构化结果** shows archived JSON. The default archive is `~/.cache/antigravity-codex-bridge/`.

### Steer a running turn

Live control is enabled by default for `run`, `consult`, `fork` (with a prompt) and `resume` (with a resolved session UUID), starting an on-demand `codex app-server` and a short-lived Unix socket for that turn. Pass `--no-live-control` to force `codex exec --json` directly. Fallback to exec is possible only before dispatch.

In either the side pane or global view, select the running worker when prompted. Enter up to 4000 characters in **中途纠偏** and choose **发送纠偏**. Failed requests retain the draft. To interrupt, choose **优雅中止**, then **确认中止**. Wait for the final state and inspect any partial edits. Direct exec runs (such as native `review` or `--no-live-control`) show a hint only.

### Compare isolated candidates

The host pins a shared base and starts a fresh `run` or a `fork` of the same baseline session per candidate. In **候选工作区**, compare branch, status, commits and file totals. **查看改动** opens that run's diff. The editor opens the candidate checkout while it exists. Archived patches remain available after cleanup.

Antigravity independently checks every candidate. Approve the winning commit and merge only after comparing the results. Both checkouts must be clean. The host verifies the winner and pins the target branch's reviewed HEAD with `worktree merge --expected-head`. Other candidates are preserved unless you authorize cleanup.

### When Codex needs help

Implementation briefs use `--schema run`. Codex can pause for clarification, a proposed deviation or external evidence. Antigravity checks the project, uses `search_web` for current sources or delegates live verification to `browser`, then relays findings and available screenshots with `--image`.

See the [orchestration guide](skills/codex-pair/SKILL.md) for exact bridge commands and the [ten brief templates](skills/codex-pair/references/prompt-templates.md) for dispatch examples.
