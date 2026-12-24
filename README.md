# YuXian & Codex · Pair (Codex Pair 2.1 for Antigravity)

**[简体中文](#简体中文) · [English](#english)**

---

## 简体中文

**YuXian & Codex · Pair** 是一款专为 **Antigravity** 打造的**自研跨模型多智能体工程协作插件**，将 **Antigravity（Gemini / Claude 顶级模型）** 与本机 **Codex CLI（OpenAI 顶级模型）** 两大异构模型体系编排为「**总控 Tech Lead + 多名隔离编码工人**」的研发协作团队，并在 Antigravity 侧边栏原生集成实时看板。

**为什么不是单模型“多此一举”？** 单一模型既写方案又写代码、再自己验收，容易陷入同源思维盲区；让 **Gemini / Claude** 与 **OpenAI** 两大顶级模型**跨家族互相挑刺、分工编码、独立验收**，才能同时获得**异构交叉把关的质量**与**多路 Worktree 并发的速度**。你只需在项目对话中输入 `/codex-pair` 把需求交给 **Antigravity**——由 **Antigravity 担任总控与唯一总汇报人**，全程替你管理、分派并验收本机 **Codex 工人**，所有改动全部验收合并后再统一向你汇报交付：

> **你提需求** → **Antigravity（Gemini / Claude）调研规划** ⇄ **Codex CLI（OpenAI）架构挑刺** → **Antigravity 冻结契约并分派多名 Codex 工人（隔离 Worktree 并行施工）** → **工人回传 Diff 与报告** → **Antigravity 独立验收、打回返工与合并** → **Antigravity 统一向你汇报交付**

- **Antigravity（总控 Tech Lead · 总汇报人）**：全面对接你的需求，发挥长上下文调研、顶层架构规划与严谨审查优势，负责代码调研、方案规划与共享契约冻结，统一拆活并管理/分派多名本机 Codex 工人；工人回传后逐路独立审查 Diff 与测试门禁、调度返工并安全合并分支，全部通过后单独向你汇总最终结果与验收证据。
- **本机 Codex CLI（架构挑刺 + 多路隔离编码工人）**：受 Antigravity 统一派单调度，发挥底层推演与硬核编码优势——规划阶段独立做只读架构挑刺与风险评审，实施阶段在各自隔离的 Git Worktree 房间内并行编码、自测与反向代码审查，完工后回传交差。
- **YuXian & Codex 实时看板（原生侧边面板）**：点击 Antigravity 右侧栏 **+** 菜单或左侧导航栏即可展开，全流程透明可视——无需手动切多个终端，即可随时查看工人组进度、审查跨源 Diff、发送中途纠偏与回放历史记录。

![Antigravity 左侧工作台与右侧 YuXian & Codex 侧边面板实时联动](assets/screenshots/00-antigravity-sidepane-showcase.png)

*左侧在 Antigravity 中一键发起 `/codex-pair` 多路 Worktree 并行开发，右侧以原生侧边插件面板打开 **YuXian & Codex** 实时追踪 4 名 Codex 工人的独立工作区进度、耗时与前序时间轴。*

### Git Worktree 隔离开发与并行协作

> Git Worktree 让每位 Codex 工人拥有独立的工作目录和 `cp/<tag>/<worker>` 分支，共享同一份 Git 历史。工人在各自目录中编码和测试，实施期间不改动你的主工作树。

- **隔离开发**（`--mode worktree`）适合需要保留主工作树现状的任务。单项改动由一名工人完成，能按文件范围拆分的任务经批准后可并行开发。
- **拆活并行（Multi-Worker Parallel Wave）** 也可通过普通 `/codex-pair` 指令发起。例如，让四名工人分别负责调度器、记忆引擎、沙箱和测试，确保文件范围互不重叠。若各路依赖新的共享类型或接口签名，Antigravity 会先冻结共享契约并合入基线，再从同一提交并行派出全部工人，逐路独立验收并合入目标分支。
- **方案竞速**（`--mode race`）适用于改动范围重叠的技术选型。经你明确批准后，工人在不同工作树中并行实现竞争方案，由 Antigravity 按同一套验收标准实测对比后再择优合入。

![实时协作中的 4 名 Codex 工人组、中途纠偏栏与完整任务时间轴](assets/screenshots/01-live-multi-worker-stage.png)

*Antigravity 与 4 名 Codex 工人并行协作（2 名运行中、2 名已合并），可按职责选择纠偏对象；下方时间轴完整串联当前并行批次与前序调研、共议、审批及第 1 轮契约冻结记录。*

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
| `/codex-pair 拆成 4 个 worktree 并行开发调度器、记忆引擎、沙箱与追踪` | **多路 Worktree 拆活并行**：先冻结共享契约（如需），再从同一基线派生多个隔离目录与分支并发施工，逐路验收合入目标分支。 |
| `/codex-pair --mode worktree 修复搜索框并补充回归测试` | **隔离开发**要求单项改动也使用独立工作树，文件范围互不重叠的任务可分配给多名工人并行完成。 |
| `/codex-pair --mode council 排查结账流程变慢的根因` | **双模会诊**：两个模型各自独立提出假设，并结合代码与运行证据交叉验证。 |
| `/codex-pair --mode review 审查我当前未提交的改动` | **反向审查**：由 Codex 审查改动、Antigravity 逐条核实发现的问题；支持指定基准分支或 Commit。 |
| `/codex-pair --mode race 对比两种解析器提速方案` | **多路竞速**：经你明确批准后，Codex 在各自独立的 Git Worktree 中并行实现竞争方案，对比验收后再择优合入。 |

Antigravity 解析 `--mode`。桥接脚本与 MCP 仅接收 `standard`、`council` 和 `review`。宿主将 `worktree` 和 `race` 都映射为桥接参数 `--collab-mode standard` 和 MCP 字段 `collab_mode: "standard"`，每位工人都必须通过 `--isolated-worker` 隔离执行。

五个派发子命令（`run`、`resume`、`fork`、`consult`、`review`）默认读取本机 `~/.codex/config.toml` 配置，除非显式请求覆盖模型或推理强度（`--model`、`--effort` 或 `-e`）。编码续跑（`resume`）会自动继承当前任务的推理强度覆盖值；协作深度则通过 `--collab-depth` 或 `open_codex_pair` 的 `collab_depth` 字段独立记录，续跑时省略即可保留原值。

### 使用看板面板协作

#### 确认方案与跟进进度

Track B 进入 **待确认方案**（`awaiting_approval`）后，你可以在 **方案审批弹窗** 中阅读完整的 Markdown 方案。选择 **批准并开始实施** 或 **让 Codex 再挑刺一轮** 时，可以附上备注或回答方案里的问题。**带意见修改** 只发送反馈，不会开始实施。澄清问题可就地回复，契约变更须由你确认。

实时任务转为 `done` 时，**交付庆祝报告弹窗** 自动打开，显示庆祝效果和 Antigravity 的六段式交付报告。关闭后，你可以在 **实时协作** 或 **历史回放** 中手动重新打开报告。

![Track B 方案审批按钮、完整方案正文与前序 4 路并行批次](assets/screenshots/04-plan-approval-and-overview.png)

*进入 **待确认方案** 后可直接审批、要求再挑刺或带意见修改；悬停左侧 **流程总览** 按钮可快速跳转步骤，每批并行开发只占一步。*

多名工人并行执行时，顶部右侧卡片切换为 **Codex 工人组**。点击带蜜蜂头像的工人行或 **查看全部**，即可跳到同一任务时间轴上的 **多路协同开发 · N 名 Codex 工人** 批次。展开工人行，点击 **查看变更** 即可就地检视该工人的 Diff。

#### 按来源审查文件

**改动文件** 实时汇总 **主工作区** 和所有隔离工人的改动，合入前即可查看。同一路径只列一次。用 **来源筛选** 选择 **全部来源**、**主工作区** 或某位工人，选定工人后点开文件即可直达对应的 Diff。

![改动文件中的来源筛选、完整文件名与行级批注](assets/screenshots/02-files-multisource-diff.png)

*在行号旁添加批注，可随下一条消息发送或直接请求修复，具体取决于宿主的消息与附件能力。*

#### 沉淀项目记忆

在 **项目记忆**（Workspace Playbook）中审核、编辑、启用或删除项目规则。模型提议的新规则默认待审核，启用后会自动附加到后续提示词中。传入 `--no-playbook` 可单次跳过，原生无提示词 `review` 不受影响。

### 全流程历史回放

在 **历史回放** 中从侧栏选择任务，先看顶部五项指标，再展开并行批次中的工人行。**第 2–3 轮 · 返工 1 次** 标明轮次和返工次数。逐轮对照蓝色的 **Antigravity · 派工单** 与绿色的 **Codex · 汇报**，可追溯受阻原因和修复过程。

![历史回放中的任务指标、已交付标记、工人返工记录与完整前序时间轴](assets/screenshots/03-history-rework-and-roles.png)

*从第 2 轮首次开发受阻、第 3 轮返工修复到最终 **已交付**，可逐轮核对 Token 用量、终端日志、Diff 补丁、骨架审查与架构共议记录。*

打开 **「Codex 汇报」** 标签页就能查看本轮输出。结构化 JSON 默认按缩进展示，有原文时可用 **「格式化 / 原文」** 切换对照。纯 Markdown 汇报直接显示正文。默认归档目录为 `~/.cache/antigravity-codex-bridge/`。

### 运行中途纠偏与优雅中止

`run`、`consult`、`fork`（带指令时）和 `resume`（工作区已记录或显式传入会话 UUID 时）**默认开启实时控制**，会在单轮执行期间按需启动 `codex app-server` 与短生命周期本地 Unix Socket，空闲时零后台开销。如需强制直连 `codex exec --json`，可传入 `--no-live-control`（仅在指令派发前允许回退至 `exec`）。

在侧边栏或全局视图中，若有多个可控实例正在运行，先在 **中途纠偏** 中选择工人。选择器优先显示中文职责名（`worker_label`），未设置时显示 `worker_id`。在输入框中填写补充指令（最多 4000 字）并点击 **发送纠偏**（发送失败会保留草稿以便重试）；如需停止，点击 **优雅中止** 后再点 **确认中止**，等待本轮安全收尾后检查已产生的部分改动。原生 `review` 或 `--no-live-control` 等直连模式仅展示提示信息。

### 并行开发与方案竞速

文件范围互不重叠且无需新增共享接口时，Antigravity 从同一固定提交一次性并行启动所有隔离 Git Worktree。若各路需要新的共享类型或函数签名才能独立通过类型检查，先用约 3 分钟冻结契约，只写类型定义和空桩，不写业务或聚合逻辑。提交并合入后，以新提交为共同基准，一次性并行派发全部实现任务。

使用 `--mode worktree` 时，即使只有一名工人也会隔离执行。每位工人可启动新的 `run`，或从同一基线会话 `fork`。派发时可用 `--worker-label "<职责名>"` 指定简短中文职责名，时间轴会同时显示职责名和 `cp/<tag>/<worker>` 分支。隔离任务 `resume` 时省略该参数即可沿用原名。

竞速（`--mode race`）须先由你明确批准范围和比较标准。Antigravity 用相同的检查独立验收各方案，待你批准胜出提交及合入操作后再合并。

**每次合并前**，Antigravity 确认工人已空闲、双方工作树干净，重新读取并核对目标分支的当前 `HEAD`，传给 `worktree merge --expected-head <current_target_sha>`。从第二次合并起，必须核对上一次合并后的提交，不能沿用最初的基线 SHA。

已验收的并行开发和 `--mode worktree` 分支使用 `--cleanup`。合并成功后移除空闲工作树，用 `git branch -d` 安全删除已合并分支，保留已合并状态和归档补丁。未合并的候选、竞速落选方案、失败或受阻的任务及有未提交改动的工作树默认保留，只有你明确授权后才清理。

在本仓库的隔离工作树中验证 UI 时，若缺少依赖，可从工作树根目录运行 `cp -Rc "$repo/ui/node_modules" ui/node_modules`（`$repo` 指向已安装依赖的原仓库）。使用实体目录，避免符号链接被 Git 识别为未跟踪文件。

### 当 Codex 需要外部协助时

编码派工单统一使用 `--schema run` 输出契约。当 Codex 暂停请求澄清、提议方案偏差或需要外部证据时，Antigravity 会核查项目代码、调用 `search_web` 检索最新资料，或委派 `browser` 子智能体验证真实页面，并通过 `--image` 将核实结论与截图一并回传给同一编码会话。

详细桥接命令可参阅 [编排协议指南](skills/codex-pair/SKILL.md)，派工和交付示例见 [任务与交付报告模板](skills/codex-pair/references/prompt-templates.md)。

---

## English

**YuXian & Codex · Pair** is an **independently developed cross-model multi-agent engineering plugin built specifically for Antigravity**. It pairs two distinct frontier model families—**Antigravity (Gemini / Claude frontier models)** and your local **Codex CLI (OpenAI frontier coding models)**—into a **Tech Lead + Parallel Worker Pool** team with a native real-time dashboard inside Antigravity's side pane.

**Why two model families instead of one self-checking agent?** When a single model plans, codes and reviews its own work, it easily misses its own blind spots. Pairing **Gemini / Claude** with **OpenAI** brings genuine cross-family architectural critique and independent verification together with parallel worktree throughput. Simply send `/codex-pair` with your goal to **Antigravity**—**Antigravity acts as your single Tech Lead and point of contact**, managing, dispatching and independently verifying your local **Codex workers** end to end, then reporting back to you once everything is verified and merged:

> **Your Request** → **Antigravity (Gemini / Claude) Research & Planning** ⇄ **Codex CLI (OpenAI) Critique** → **Antigravity Freezes Contracts & Dispatches Codex Workers (Isolated Worktrees)** → **Workers Hand Back Diffs & Reports** → **Antigravity Independently Verifies, Directs Rework & Merges** → **Antigravity Reports Final Delivery to You**

- **Antigravity (Tech Lead & Single Reporter):** Owns your request end to end—leverages long-context investigation, architectural planning and rigorous review to map callers, freeze shared contracts and dispatch local Codex workers; independently verifies every returned diff and test gate, orchestrates rework and merges branches before giving you one clean final delivery report.
- **Local Codex CLI (Architecture Critic & Parallel Coding Workers):** Managed and dispatched by Antigravity—leverages deep technical reasoning and high-velocity coding to challenge designs in read-only consultation, implement approved scopes concurrently in isolated Git worktrees, run self-checks and reverse code reviews, then hand back structured results to Antigravity.
- **YuXian & Codex Dashboard (Native Side Pane):** Open from Antigravity's right **+** menu or left sidebar for full transparency—watch every worker's live status, review multi-source diffs, steer active turns and replay complete task histories alongside your chat.

![Antigravity chat workbench paired with the YuXian & Codex side-pane plugin](assets/screenshots/00-antigravity-sidepane-showcase.png)

*Left: Antigravity orchestrates a 4-worktree parallel wave from `/codex-pair`. Right: the native **YuXian & Codex** side-pane tracks all four isolated Codex workers, live elapsed timers and prior timeline rounds in real time.*

### Isolated development and parallel Git worktrees

Git worktrees give each Codex worker a separate directory and a dedicated `cp/<tag>/<worker>` branch with shared Git history. Workers edit and test in their own checkouts, leaving your main working tree untouched during implementation.

- **Isolated development (`--mode worktree`).** Use one worker for a focused edit or approve a parallel wave for tasks with disjoint file scopes.
- **Multi-worker parallel wave.** You can also ask `/codex-pair` to split a feature across worktrees for the scheduler, memory engine, sandbox and tests. Antigravity freezes shared types and stubs first if needed, dispatches all workers from one pinned commit, then independently verifies and merges each branch into the target branch.
- **Competing solutions (`--mode race`).** For overlapping designs, explicitly approve a race to let Codex implement each design in a separate worktree, compare results under the same checks and merge only the winner.

| Live multi-worker stage | Track B plan approval |
| --- | --- |
| ![Four-worker group, steering bar and full timeline](assets/screenshots/01-live-multi-worker-stage.png) | ![Plan approval actions, converged plan and prior parallel wave](assets/screenshots/04-plan-approval-and-overview.png) |
| Collaborate with 4 Codex workers while reviewing earlier consult, approval and contract-freeze turns. | Approve, challenge or revise the converged plan above the prior 4-worker parallel wave. |
| **Changed Files & Inline Review** | **Full History Replay** |
| ![Multi-source file list, inline diff and line-level review note](assets/screenshots/02-files-multisource-diff.png) | ![Task metrics, complete rework rounds and full timeline history](assets/screenshots/03-history-rework-and-roles.png) |
| Aggregate diffs across 4 workers and attach line-level review annotations inline. | Trace blocked turns, rework passes, skeleton reviews and delivery with expandable structured reports. |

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
| `/codex-pair Split into 4 parallel worktrees for scheduler, memory, sandbox and telemetry` | **Parallel Worktrees** freezes shared contracts if needed, launches isolated worker directories from one pinned commit, then verifies and merges each branch cleanly. |
| `/codex-pair --mode worktree Fix the search box and add a regression test` | **Isolated development** requires a separate worktree even for one worker. Disjoint tasks can run in parallel. |
| `/codex-pair --mode council Investigate the checkout slowdown` | Both models form independent hypotheses and test them against the evidence. |
| `/codex-pair --mode review Review my uncommitted changes` | Codex reviews the changes and Antigravity verifies each finding. You can also specify a base branch or commit. |
| `/codex-pair --mode race Compare two ways to speed up this parser` | After explicit approval, Codex implements competing strategies in separate Git worktrees. Compare them before choosing a winner. |

Antigravity interprets `--mode`. The bridge and MCP accept only `standard`, `council` and `review`. Antigravity maps both `worktree` and `race` to bridge `--collab-mode standard` and MCP `collab_mode: "standard"` and requires `--isolated-worker` for every worker.

All five dispatch commands (`run`, `resume`, `fork`, `consult`, `review`) use your local `~/.codex/config.toml` defaults unless you request a model or effort override (`--model`, `--effort` or `-e`). A coding resume inherits task effort overrides. Collaboration depth is separate. Set it with `--collab-depth` or the `collab_depth` field of `open_codex_pair`. Omit it on resume to keep the stored value.

### Work from the dashboard

- **Plan Approval Modal.** When Track B reaches `awaiting_approval`, read the full Markdown plan. You can include notes or answers with **Approve** (批准并开始实施) or **Re-consult** (让 Codex 再挑刺一轮). **Revise** (带意见修改) sends feedback without starting implementation. You can answer clarifications in place. Contract changes require your approval.
- **Completion Celebration Report Modal.** A live transition to `done` automatically opens Antigravity's six-section delivery report with a celebration visual. Reopen it manually in **Live** (实时协作) or **History** (历史回放).
- **Follow parallel work.** The top-right card switches to **Codex 工人组**. Click a row with a bee avatar or **查看全部** to jump to **多路协同开发 · N 名 Codex 工人** on the task timeline. Each batch counts as one step in **流程总览**. Expand a worker and select **查看变更** to inspect its diff inline.
- **Review Changed Files (改动文件).** The list updates in real time across the main workspace and all isolated workers, even before merge. Each path appears once. Use **来源筛选** to see all sources (**全部来源**), the main workspace (**主工作区**) or one worker. Select a worker and open a file to see that worker’s diff.
- **Comment on a diff.** Add comments beside line numbers, then attach them to the next message or send a fix request. Messaging and attachment actions depend on host capabilities.
- **Curate project knowledge.** In **项目记忆** (Workspace Playbook), review, edit, enable or remove rules. Model proposals stay pending until you approve them. The bridge appends approved notes to prompt-based dispatches as guidance. Use `--no-playbook` to skip them. Native scope-only review stays unchanged.

### Replay task history

Select a task in **历史回放** to see five key metrics. Expand a worker in a parallel batch to trace the rounds and retries. **第 2–3 轮 · 返工 1 次** means rounds 2–3 included one rework pass. Compare the blue **Antigravity · 派工单** brief with the green **Codex · 汇报** report for each turn. **已交付** marks delivery.

Inspect logs, token usage when available, diffs and final reports. The unified **Codex 汇报** tab opens structured JSON in the formatted view. Use **格式化 / 原文** to switch between formatted JSON and the original output when both are available. Plain Markdown reports open directly. The default archive is `~/.cache/antigravity-codex-bridge/`.

### Steer a running turn

Live control is enabled by default for `run`, `consult`, `fork` (with a prompt) and `resume` (with a resolved session UUID), starting an on-demand `codex app-server` and a short-lived Unix socket for that turn. Pass `--no-live-control` to force `codex exec --json` directly. Fallback to exec is possible only before dispatch.

In either the side pane or global view, select a running worker when prompted. The picker shows the Chinese role (`worker_label`) or falls back to `worker_id`. Enter up to 4000 characters in **中途纠偏** and choose **发送纠偏**. Failed requests retain the draft. To interrupt, choose **优雅中止**, then **确认中止**. Wait for the final state and inspect any partial edits. Direct exec runs (such as native `review` or `--no-live-control`) show a hint only.

### Parallel worktrees and competing solutions

For disjoint file scopes with no new shared interfaces, Antigravity launches all isolated Git worktrees in a single wave from the same pinned commit. If workers need new shared types or function signatures to typecheck independently, first freeze the contract in a short round (about 3 minutes). Include only types and empty stubs, with no business or aggregation logic. Commit and merge that checkpoint, then launch all implementation worktrees together from the resulting commit.

With `--mode worktree`, even a single worker runs in isolation. Each worker starts a fresh `run` or a `fork` of the same baseline session. Optionally pass `--worker-label "<职责名>"` to show a short Chinese role alongside the `cp/<tag>/<worker>` branch in the timeline. Omit it on isolated `resume` to keep the saved label.

For `--mode race`, explicitly approve the scope and comparison criteria before dispatch. Antigravity independently checks every candidate against the same criteria. Compare the results before approving the winning commit and merge.

**Before each merge**, Antigravity checks that the worker is idle and both checkouts are clean, then refreshes and verifies the target branch's current `HEAD` for `worktree merge --expected-head <current_target_sha>`. After the first merge, verify against the previous merge result. Never reuse the original base SHA.

For accepted parallel-wave and `--mode worktree` workers, `--cleanup` removes the idle checkout after a successful merge and safely deletes the merged branch with `git branch -d`. The merged status and archived patches remain available. Unmerged candidates, race losers, failed or blocked workers and dirty checkouts are preserved unless you explicitly authorize cleanup.

For UI checks in this repository, if dependencies are missing, run `cp -Rc "$repo/ui/node_modules" ui/node_modules` from the isolated worktree root with `$repo` pointing to the original repository with dependencies installed. Copy the directory because Git can treat a symlink as an untracked file.

### When Codex needs help

Implementation briefs use `--schema run`. Codex can pause for clarification, a proposed deviation or external evidence. Antigravity checks the project, uses `search_web` for current sources or delegates live verification to `browser`, then relays findings and available screenshots with `--image`.

See the [orchestration guide](skills/codex-pair/SKILL.md) for exact bridge commands and the [task brief and delivery report templates](skills/codex-pair/references/prompt-templates.md) for examples.
