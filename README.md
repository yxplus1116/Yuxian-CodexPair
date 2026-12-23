# YuXian & Codex · Pair (Codex Pair 2.1 for Antigravity)

**[简体中文](#简体中文) · [English](#english)**

---

## 简体中文

在项目对话中输入 `/codex-pair` 即可启动双智能体结对协作：由 **Antigravity** 负责代码调研、方案规划与独立验收，由本机 **Codex CLI** 负责架构挑刺、编码实现与反向代码审查。可从右侧栏 **+** 菜单或左侧导航栏打开 **YuXian & Codex** 面板实时跟进任务进展与历史回放。

![实时协作中的 Codex 工人组、中途纠偏选择器与并行批次](assets/screenshots/01-live-multi-worker-stage.png)

*Antigravity 与 5 名 Codex 工人协作，其中 2 名正在运行，可按职责选择纠偏对象。*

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

#### 确认方案与跟进进度

Track B 进入 **待确认方案** 后，在 **实时协作** 中选择 **批准并开始实施**、**让 Codex 再挑刺一轮** 或 **带意见修改**。澄清问题可就地回复，契约变更须由你确认。

![Track B 方案审批按钮与展开的流程总览](assets/screenshots/04-plan-approval-and-overview.png)

*悬停打开 **流程总览**，每批并行开发只占一步。*

多名工人并行执行时，顶部右侧卡片切换为 **Codex 工人组**。点击带蜜蜂头像的工人行或 **查看全部**，即可跳到同一任务时间轴上的 **多路协同开发 · N 名 Codex 工人** 批次。展开工人行，点击 **查看变更** 即可就地检视该工人的 Diff。

#### 按来源审查文件

**改动文件** 实时汇总 **主工作区** 和所有隔离工人的改动，合入前即可查看。同一路径只列一次。用 **来源筛选** 选择 **全部来源**、**主工作区** 或某位工人，选定工人后点开文件即可直达对应的 Diff。

![改动文件中的来源筛选、完整文件名与行级批注](assets/screenshots/02-files-multisource-diff.png)

*在行号旁添加批注，可随下一条消息发送或直接请求修复，具体取决于宿主的消息与附件能力。*

#### 沉淀项目记忆

在 **项目记忆**（Workspace Playbook）中审核、编辑、启用或删除项目规则。模型提议的新规则默认待审核，启用后会自动附加到后续提示词中。传入 `--no-playbook` 可单次跳过，原生无提示词 `review` 不受影响。

### 全流程历史回放

在 **历史回放** 中从侧栏选择任务，先看顶部五项指标，再展开并行批次中的工人行。**第 3–4 轮 · 返工 1 次** 标明轮次和返工次数。逐轮对照蓝色的 **Antigravity · 派工单** 与绿色的 **Codex · 汇报**，可追溯受阻原因和修复过程。

![历史回放中的任务指标、已交付标记与展开的工人返工记录](assets/screenshots/03-history-rework-and-roles.png)

*从第 3 轮首次开发受阻到最终 **已交付**，可逐轮核对 Token 用量、终端日志、Diff 补丁和报告。*

展开 **结构化结果** 可查看归档 JSON，默认归档目录为 `~/.cache/antigravity-codex-bridge/`。

### 运行中途纠偏与优雅中止

`run`、`consult`、`fork`（带指令时）和 `resume`（工作区已记录或显式传入会话 UUID 时）**默认开启实时控制**，会在单轮执行期间按需启动 `codex app-server` 与短生命周期本地 Unix Socket，空闲时零后台开销。如需强制直连 `codex exec --json`，可传入 `--no-live-control`（仅在指令派发前允许回退至 `exec`）。

在侧边栏或全局视图中，若有多个可控实例正在运行，先在 **中途纠偏** 中选择工人。选择器优先显示中文职责名（`worker_label`），未设置时显示 `worker_id`。在输入框中填写补充指令（最多 4000 字）并点击 **发送纠偏**（发送失败会保留草稿以便重试）；如需停止，点击 **优雅中止** 后再点 **确认中止**，等待本轮安全收尾后检查已产生的部分改动。原生 `review` 或 `--no-live-control` 等直连模式仅展示提示信息。

### 并行开发与方案竞速

文件范围互不重叠且无需新增共享接口时，Antigravity 从同一固定提交一次性并行启动所有隔离 Git Worktree。若各路需要新的共享类型或函数签名才能独立通过类型检查，先用约 3 分钟冻结契约，只写类型定义和空桩，不写业务或聚合逻辑。提交并合入后，以新提交为共同基准，一次性并行派发全部实现任务。

每位工人可启动新的 `run`，或从同一基线会话 `fork`。派发时可用 `--worker-label "<职责名>"` 指定简短中文职责名，时间轴会同时显示职责名和 `cp/<tag>/<worker>` 分支。隔离任务 `resume` 时省略该参数即可沿用原名。

竞速方案涉及重叠范围时，须先由你明确批准方案范围和比较标准。Antigravity 对各方案独立执行相同的验收检查。你批准胜出提交及合入操作后，双方工作区须保持干净，宿主用 `worktree merge --expected-head` 核对目标分支 HEAD 后合入。未经你授权，其余工作树会保留。清理后仍可查阅归档补丁。

### 当 Codex 需要外部协助时

编码派工单统一使用 `--schema run` 输出契约。当 Codex 暂停请求澄清、提议方案偏差或需要外部证据时，Antigravity 会核查项目代码、调用 `search_web` 检索最新资料，或委派 `browser` 子智能体验证真实页面，并通过 `--image` 将核实结论与截图一并回传给同一编码会话。

详细桥接命令可参阅 [编排协议指南](skills/codex-pair/SKILL.md)，具体派工示例可参阅 [十套派工单模板](skills/codex-pair/references/prompt-templates.md)。

---

## English

Start with `/codex-pair` in a project chat. **Antigravity** investigates, plans and independently verifies the work. Your local **Codex CLI** challenges plans, implements approved changes and reviews diffs. Open **YuXian & Codex** from the side-pane **+** menu or left sidebar to follow the task in real time.

| Live collaboration | Track B approval |
| --- | --- |
| ![Worker group and steering menu](assets/screenshots/01-live-multi-worker-stage.png) | ![Plan approval and workflow overview](assets/screenshots/04-plan-approval-and-overview.png) |
| Steer one of the two running workers by role. | Review the plan and see each parallel batch as one step. |
| **Changed Files** | **History** |
| ![Source filter and inline diff](assets/screenshots/02-files-multisource-diff.png) | ![Task metrics and expanded worker history](assets/screenshots/03-history-rework-and-roles.png) |
| Filter by worker and comment on individual lines. | Trace a blocked turn through rework to delivery. |

### What's new in 2.1

- **Adaptive depth.** Antigravity announces `fast` (极速), `pair` (结对), `deep` (深度) or `critical` (关键) based on risk. History shows the selected depth. Track B always requires your approval.
- **Independent planning.** Antigravity leads product and UI drafts. Codex leads deep technical work from neutral requirements. For high-risk designs, both plan independently before comparing trade-offs.
- **Parallel verification prep.** While Codex codes, Antigravity traces callers and prepares private boundary checks against a stable baseline. It runs them after handoff.
- **Early skeleton review.** Before a wide migration, Codex can pause once at a planned interface checkpoint. Look for **骨架审查** (`request_review`) in the timeline. Continuing after review leaves the fix count unchanged.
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

- **Approve a plan.** When Track B reaches **待确认方案** in **实时协作**, choose **批准并开始实施** to start, **让 Codex 再挑刺一轮** for another review or **带意见修改** to request revisions. Answer questions in place. Contract changes require your approval.
- **Follow parallel work.** The top-right card switches to **Codex 工人组**. Click a row with a bee avatar or **查看全部** to jump to **多路协同开发 · N 名 Codex 工人** on the task timeline. Each batch counts as one step in **流程总览**. Expand a worker and select **查看变更** to inspect its diff inline.
- **Review Changed Files (改动文件).** The list updates in real time across the main workspace and all isolated workers, even before merge. Each path appears once. Use **来源筛选** to see all sources (**全部来源**), the main workspace (**主工作区**) or one worker. Select a worker and open a file to see that worker’s diff.
- **Comment on a diff.** Add comments beside line numbers, then attach them to the next message or send a fix request. Messaging and attachment actions depend on host capabilities.
- **Curate project knowledge.** In **项目记忆** (Workspace Playbook), review, edit, enable or remove rules. Model proposals stay pending until you approve them. The bridge appends approved notes to prompt-based dispatches as guidance. Use `--no-playbook` to skip them. Native scope-only review stays unchanged.

### Replay task history

Select a task in **历史回放** to see five key metrics. Expand a worker in a parallel batch to trace the rounds and retries. **第 3–4 轮 · 返工 1 次** means rounds 3–4 included one rework pass. Compare the blue **Antigravity · 派工单** brief with the green **Codex · 汇报** report for each turn. **已交付** marks delivery.

Inspect logs, token usage when available, diffs and final reports. **结构化结果** shows archived JSON. The default archive is `~/.cache/antigravity-codex-bridge/`.

### Steer a running turn

Live control is enabled by default for `run`, `consult`, `fork` (with a prompt) and `resume` (with a resolved session UUID), starting an on-demand `codex app-server` and a short-lived Unix socket for that turn. Pass `--no-live-control` to force `codex exec --json` directly. Fallback to exec is possible only before dispatch.

In either the side pane or global view, select a running worker when prompted. The picker shows the Chinese role (`worker_label`) or falls back to `worker_id`. Enter up to 4000 characters in **中途纠偏** and choose **发送纠偏**. Failed requests retain the draft. To interrupt, choose **优雅中止**, then **确认中止**. Wait for the final state and inspect any partial edits. Direct exec runs (such as native `review` or `--no-live-control`) show a hint only.

### Parallel worktrees and competing solutions

For disjoint file scopes with no new shared interfaces, Antigravity launches all isolated Git worktrees in a single wave from the same pinned commit. If workers need new shared types or function signatures to typecheck independently, first freeze the contract in a short round (about 3 minutes). Include only types and empty stubs, with no business or aggregation logic. Commit and merge that checkpoint, then launch all implementation worktrees together from the resulting commit.

Each worker starts a fresh `run` or a `fork` of the same baseline session. Optionally pass `--worker-label "<职责名>"` to show a short Chinese role alongside the `cp/<tag>/<worker>` branch in the timeline. Omit it on isolated `resume` to keep the saved label. Archived patches remain available after cleanup.

For competing implementations with overlapping scopes, explicitly approve the scope and comparison criteria before dispatch.

Antigravity independently checks every candidate. Approve the winning commit and merge only after comparing the results. Both checkouts must be clean. The host verifies the winner and pins the target branch's reviewed HEAD with `worktree merge --expected-head`. Other candidates are preserved unless you authorize cleanup.

### When Codex needs help

Implementation briefs use `--schema run`. Codex can pause for clarification, a proposed deviation or external evidence. Antigravity checks the project, uses `search_web` for current sources or delegates live verification to `browser`, then relays findings and available screenshots with `--image`.

See the [orchestration guide](skills/codex-pair/SKILL.md) for exact bridge commands and the [ten brief templates](skills/codex-pair/references/prompt-templates.md) for dispatch examples.
