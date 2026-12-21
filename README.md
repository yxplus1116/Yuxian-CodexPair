# Codex Pair 2.0 for Antigravity

Phase 1 + Phase 2 bring two-way collaboration to `/codex-pair`. Antigravity investigates, plans and independently verifies the work. Your local Codex CLI can challenge a plan, implement a change or review an existing diff.

## Choose a workflow

| Ask Antigravity | What happens |
| --- | --- |
| `/codex-pair Fix the empty-state label and add a regression test` | **Track A** sends a clear, bounded task straight to Codex, then checks the diff and tests. |
| `/codex-pair Plan and migrate the storage layer` | **Track B** starts with discovery and one automatic read-only `consult`. Once you approve the joint plan, Codex implements one milestone at a time and Antigravity verifies each one. |
| `/codex-pair --mode council Investigate the latency spike after checkout` | Both models form independent hypotheses, compare evidence and verify the cause before any fix. |
| `/codex-pair --mode review Review my uncommitted changes` | Codex independently reviews the diff. Antigravity verifies findings before reporting. You can also name a base branch or commit. |

Antigravity translates `--mode` to the bridge's `--collab-mode`. All four commands (`run`, `resume`, `consult` and `review`) inherit the model and reasoning effort from `~/.codex/config.toml` unless you explicitly override them with `--model` or `--effort` (`-e`).

## When Codex needs input

Implementation and fix briefs use `--schema run`. Codex can pause to clarify a requirement, propose a deviation or request external help. Antigravity answers from the project, checks current sources with `search_web` or asks the `browser` subagent to verify a live page. It sends decisions, DOM and console evidence, and any screenshots (`--image`) back to the coding session. Changes to the agreed contract require your approval.

## Follow the work

Open **Codex Pair** from the side-pane **+** menu or the left sidebar. The dashboard also opens during collaboration. Native JSONL streaming feeds live activity, readable terminal logs and per-turn token counts. The pane shows concurrent activity, handoffs and changed files.

In task history, open a timeline event to inspect the brief, log, final report and available diffs. For structured answers, the **结构化结果** tab displays the archived `.result.json` and lets you copy the JSON. Archives default to `~/.cache/antigravity-codex-bridge/` outside the repository.

See the [orchestration guide](skills/codex-pair/SKILL.md) and [nine brief templates](skills/codex-pair/references/prompt-templates.md).
