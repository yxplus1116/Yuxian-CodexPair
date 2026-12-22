# Codex Pair 2.1 for Antigravity

Start with `/codex-pair` in a project chat. Antigravity investigates, plans and independently verifies the work. Your local Codex CLI challenges plans, implements approved changes and reviews diffs. Open **Codex Pair** from the side-pane **+** menu or left sidebar to follow the task.

## What's new in 2.1

- **Adaptive depth.** Antigravity announces `fast` (极速), `pair` (结对), `deep` (深度) or `critical` (关键) based on risk. History shows the selected depth. Track B always requires your approval.
- **Independent planning.** Antigravity leads product and UI drafts. Codex leads deep technical work from neutral requirements. For high-risk designs, both plan independently before comparing trade-offs.
- **Parallel verification prep.** While Codex codes, Antigravity traces callers and prepares private boundary checks against a stable baseline. It runs them after handoff.
- **Early skeleton review.** Before a wide migration, Codex can pause once at a planned interface checkpoint. Look for **骨架审查** (`request_review`) in the timeline or candidate lane. Continuing after review leaves the fix count unchanged.
- **Layer 3 Reverse QA.** Codex reproduces findings before fixing them and can challenge a mistaken or risky fix with evidence. Antigravity checks the full report and asks you before changing scope or contracts.

## Choose a workflow

| Ask Antigravity | What happens |
| --- | --- |
| `/codex-pair Fix the empty-state label and add a regression test` | **Track A** sends a small, clear task straight to Codex, then verifies the diff and tests. |
| `/codex-pair Plan and migrate the storage layer` | **Track B** includes one automatic read-only consultation. Approve the joint plan before implementation. Each milestone is verified separately. |
| `/codex-pair --mode council Investigate the checkout slowdown` | Both models form independent hypotheses and test them against the evidence. |
| `/codex-pair --mode review Review my uncommitted changes` | Codex reviews the changes and Antigravity verifies each finding. You can also specify a base branch or commit. |
| `/codex-pair --mode race Compare two ways to speed up this parser` | After explicit approval, Codex implements competing strategies in separate Git worktrees. Compare them before choosing a winner. |

Antigravity interprets `--mode`. The bridge and MCP accept only `standard`, `council` and `review` as collaboration modes. A race uses `--collab-mode standard`, MCP `collab_mode: "standard"` and isolated worker IDs.

All five dispatch commands (`run`, `resume`, `fork`, `consult`, `review`) use your local `~/.codex/config.toml` defaults unless you request a model or effort override (`--model`, `--effort` or `-e`). A coding resume inherits task effort overrides. Collaboration depth is separate. Set it with `--collab-depth` or the `collab_depth` field of `open_codex_pair`. Omit it on resume to keep the stored value.

## Work from the dashboard

- **Plan and clarify.** In **实时协作**, approve the plan, request revisions or explicitly ask for another consultation. Answer a clarification in place. Contract changes require your approval.
- **Inspect and comment.** Open a file diff, add comments beside line numbers, then attach them to the next message or send a fix request. Messaging and attachment actions depend on host capabilities.
- **Curate project knowledge.** In **项目记忆** (Workspace Playbook), review, edit, enable or remove rules. Model proposals stay pending until you approve them. The bridge appends approved notes to prompt-based dispatches as guidance. Use `--no-playbook` to skip them. Native scope-only review stays unchanged.
- **Replay.** In **历史回放**, inspect briefs, logs, token usage when available, diffs and final reports. **结构化结果** shows archived JSON. The default archive is `~/.cache/antigravity-codex-bridge/`.

## Steer a running turn

Live control is enabled by default for `run`, `consult`, `fork` (with a prompt) and `resume` (with a resolved session UUID), starting an on-demand `codex app-server` and a short-lived Unix socket for that turn. Pass `--no-live-control` to force `codex exec --json` directly. Fallback to exec is possible only before dispatch.

In either the side pane or global view, select the running worker when prompted. Enter up to 4000 characters in **中途纠偏** and choose **发送纠偏**. Failed requests retain the draft. To interrupt, choose **优雅中止**, then **确认中止**. Wait for the final state and inspect any partial edits. Direct exec runs (such as native `review` or `--no-live-control`) show a hint only.

## Compare isolated candidates

The host pins a shared base and starts a fresh `run` or a `fork` of the same baseline session per candidate. In **候选工作区**, compare branch, status, commits and file totals. **查看改动** opens that run's diff. The editor opens the candidate checkout while it exists. Archived patches remain available after cleanup.

Antigravity independently checks every candidate. Approve the winning commit and merge only after comparing the results. Both checkouts must be clean. The host verifies the winner and pins the target branch's reviewed HEAD with `worktree merge --expected-head`. Other candidates are preserved unless you authorize cleanup.

## When Codex needs help

Implementation briefs use `--schema run`. Codex can pause for clarification, a proposed deviation or external evidence. Antigravity checks the project, uses `search_web` for current sources or delegates live verification to `browser`, then relays findings and available screenshots with `--image`.

See the [orchestration guide](skills/codex-pair/SKILL.md) for exact bridge commands and the [ten brief templates](skills/codex-pair/references/prompt-templates.md) for dispatch examples.
