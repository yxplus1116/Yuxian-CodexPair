# Codex Pair 2.1 Task Brief Templates

Use the [dispatch setup](../SKILL.md#4-prepare-and-dispatch) to write a brief in `~/.cache/antigravity-codex-bridge/tmp/` and send it through the [bridge](../scripts/codex_bridge.py). Replace placeholders with repository facts and exact checks. Keep only the relevant sections.

Start a fresh `run --schema run` for a new request or post-merge iteration. For continuations, pass `--session "$session"` with the coding session ID. Use `--last` only if that session is still the latest. Include `--schema run` on every coding resume.

Keep the model and effort defaults in `~/.codex/config.toml` for `run`, `resume`, `fork`, `consult` and `review`. Pass `--model` or `--effort` (`-e`) only for explicit user overrides.
Antigravity announces the depth and records it via `open_codex_pair` field `collab_depth` or `--collab-depth` (`fast`, `pair`, `deep`, `critical`). Omit depth on resume to preserve it. Every Track B plan still needs approval.
For isolated continuations, retain the parent `--cwd`, `--task-id`, `--isolated-worker "$worker"` and pinned `--base-ref` on every coding or fix resume. Use the child's session UUID.
Isolated `resume` inherits the saved label automatically. Pass `--worker-label "<职责或方案简称>"` only to set or replace it.

## Active Handoff Guardrail

Append this block to Templates 1–5, 9 and 10. The [run schema](schemas/run-output.schema.json) requires every field. Use empty arrays for inapplicable entries.

```text
Stay within the approved scope. Never guess or silently change the contract.
Stop before any disputed change. Return JSON with the appropriate status.
- completed — use only after completing the requested work and reporting verification.
- request_review — only if planned, pause once at the skeleton checkpoint before bulk edits.
  In summary, identify the interface, changed paths, checks, open risks and what remains.
- need_clarification — put ambiguous requirements or boundary conflicts in questions
  with id, topic, question, options and recommended.
- proposal_deviation — challenge a flawed spec or disputed finding before acting on it.
  Each deviations item needs planned, proposed_or_actual, reason, evidence (an array
  of concrete file:line references or repro commands with observed results) and
  requires_user_decision (true for scope, contract or business choices, false for
  in-scope technical adjustments). Wait for adjudication before applying an alternative.
- need_external_help — in capability_requests give type (web_search, browser_verify or
  design_decision), query and context for missing live docs, browser evidence or a decision.
- blocked — explain any other hard blocker and the prerequisite for proceeding.
Group related requests. Preserve verified fixes and disclose partial edits.
Include summary, residual_risks and verification entries
with command, result (pass, fail or not_run) and detail.
```

Antigravity must read the full `result_file` before adjudicating, including every `deviations[].evidence` and `deviations[].requires_user_decision`. Previews may omit items. Escalate scope or contract changes even if misflagged. In a race, inspect each lane's own report before acceptance.

While Codex works, Antigravity may trace callers, prepare private boundary cases outside the repository, list browser checks or capture a stable pre-change baseline. Keep preparation read-only. Avoid polling, concurrent code edits and mid-run dashboard updates.

For routine UI work also append this guardrail. Antigravity handles live visual verification.

> Run targeted typecheck, build, unit tests and static checks. Do not write or compile ad-hoc `swiftc`, WKWebView or headless browser screenshot harnesses or run screenshot loops.

---

## Template 1 — Small Bug Fix (`run --schema run`)

```markdown
# Task: Fix <concise bug title>

## Objective
Fix <exact faulty behavior> so that <exact expected behavior>.

## Context Pointers
- Read first: `<file1>`, `<file2>`, `<relevant_test_file>`
- Observed reproduction / error:
  <exact error message, failing input, or stack trace>
- Suspected root cause (verify before editing): <brief technical analysis>

## Hard Guardrails
- Allowed scope: `<dir_or_files>` and related tests only.
- Do NOT modify: <unrelated modules, public API signatures, lockfiles, pre-existing dirty files>.
- Do NOT add new third-party dependencies.
- Do NOT weaken or delete existing tests.

## Technical Requirements
- Match existing project conventions (typing, error classes, logging, formatting).
- Add a focused regression test that fails before the fix and passes after.
- Handle edge cases: <list 2-3 specific boundary conditions>.

## Definition of Done
Run and verify all of the following pass with 0 failures:
1. `<targeted test command>`
2. `<full or module test / lint / typecheck command>`

Apply the Active Handoff Guardrail. Summarize the confirmed cause and changed files in the JSON result.
```

---

## Template 2 — Small / Medium Feature (`run --schema run`)

```markdown
# Task: Implement <feature name>

## Objective
Add <clear user/system capability> to `<module/service>`.

## Context Pointers
- Architecture / reference pattern to follow: `<similar_existing_feature_file>`
- Files to inspect before editing: `<file1>`, `<file2>`, `<config_or_types_file>`
- Existing tests to mirror style from: `<test_file>`

## Hard Guardrails
- Allowed scope: `<target_paths>` and tests under `<test_paths>`.
- Do NOT modify: `<protected_files_or_contracts>`.
- Dependencies: <"Use existing project dependencies only" OR "Approved packages: ...">.

## Technical Contract
- Public API / CLI / UI / Schema:
  <exact signatures, request/response fields, exit codes, error cases>
- Edge cases & invariants:
  - <case 1>
  - <case 2>
  - <case 3>

## Definition of Done
1. Add comprehensive unit/integration tests covering happy path + error & boundary cases.
2. Run and pass:
   - `<test command>`
   - `<lint / typecheck / build command>`
3. Leave no temporary files or debug logs behind.

Apply the Active Handoff Guardrail. Include changed files and verification evidence in the JSON result.
```

---

## Template 3 — Large Refactoring Milestone

Use `run --schema run` for the first approved slice and `resume --phase codex_coding --schema run` for later slices.
Keep the optional checkpoint only if review of one interface can prevent widespread rework. Continue after review with Template 9 via `resume --phase codex_coding --schema run`.

```markdown
# Milestone <N>/<Total>: <slice title>

## Context & Overall Goal
We are executing an approved multi-step refactoring of `<subsystem>`:
<2-3 sentences on overall target architecture>.
This slice ONLY covers Milestone <N>: <exact incremental deliverable>.

## Context Pointers
- Design reference: `<plan_doc_or_summary>`
- Primary files in this slice: `<file1>`, `<file2>`
- Call sites to update (or preserve compatibility for): `<callsite_paths>`

## Hard Guardrails
- Strictly limit edits to Milestone <N> scope. Do NOT prematurely refactor Milestone <N+1> items.
- Behavior preservation: <all existing external contracts and tests MUST remain green>.
- Forbidden modifications: `<protected_paths>`.
- Keep changes clean, small, and reviewable.

## Technical Contract for This Slice
- New abstraction / interface / structure: <exact shape>
- Compatibility / migration bridge (if strangler pattern): <adapter/re-export details>
- Error handling & concurrency/performance invariants: <explicit constraints>

## Optional skeleton checkpoint (once this milestone)
Implement and check <interface and one representative caller>. Return request_review
before migrating the remaining callers. Identify compatibility risks and wait for review.

## Definition of Done
1. Update/add tests verifying both preserved legacy behavior and new structure.
2. Run and pass:
   - `<build / typecheck command>`
   - `<test command>`
   - `<lint command>`
3. Apply the Active Handoff Guardrail. Include changed files, verification and risks for later milestones in the JSON result.
```

---

## Template 4 — Dependency / Framework Upgrade

Use `run --schema run` for the first approved slice and `resume --phase codex_coding --schema run` for later slices.
Keep the optional checkpoint only for a risky migration boundary. After review, use Template 9 with `resume --phase codex_coding --schema run`.

```markdown
# Upgrade Slice <N>/<Total>: <package/framework> <old_ver> -> <new_ver>

## Objective
Upgrade `<target>` and migrate affected code/config cleanly while keeping the project buildable and all tests passing.

## Context Pointers
- Manifest / build files: `<package.json / pyproject.toml / pom.xml / go.mod ...>`
- Known breaking changes affecting this repo:
  - <breaking change 1 + affected paths>
  - <breaking change 2 + affected paths>

## Hard Guardrails
- Do NOT upgrade unrelated dependencies beyond what is required for compatibility.
- Do NOT disable compiler warnings, strict type checks, or failing tests to force green builds.
- Preserve existing runtime/API behavior unless explicitly listed below.

## Technical Requirements
- Migrate deprecated APIs in `<paths>` to the new idioms.
- Check config/CI/test runner compatibility (`<config_files>`).
- Note any unavoidable deprecations or follow-up items in the final report.

## Optional skeleton checkpoint (once this milestone)
Verify <compatibility adapter> against <one representative call site> and return
request_review with the result and rollback implications before migrating the rest.

## Definition of Done
1. `<install / lockfile update command if permitted, or state if offline/pre-installed>`
2. `<build + typecheck command>`
3. `<full test suite + smoke check command>`

Apply the Active Handoff Guardrail. Request web_search if version-specific docs are missing.
Include upgraded versions, migrated call sites and verification in the JSON result.
```

---

## Template 5 — Independent Review Fix (`resume --phase codex_fixing --schema run`)

This dispatch counts as a fix round even if Codex disputes a finding. Antigravity verifies the evidence independently, resolves technical issues within scope and waits for user approval of any scope or contract change.

```markdown
# Review findings for <milestone>

Independent review of the previous changes found the following issue(s):

## Issue 1: <concise title>
- **Location**: `<path/to/file>:<line>` (`<symbol_name>`)
- **Minimal Repro / Evidence**:
  <exact input, failing test, or diff observation>
- **Expected Behavior and Suspected Cause**:
  <agreed requirement and the host's explanation to test>
- **Required Regression Test**:
  For a confirmed fix, add a test in `<test_file>` covering this exact scenario.

(Repeat for other confirmed findings as needed.)

## Layer 3 Reverse QA
Reproduce each finding before editing. Trace the caller and compare observed behavior
with the approved contract. Report the outcome for each finding by ID.

- Confirmed and safe to fix — make the scoped fix and show the failing and passing checks.
- Confirmed with side effects — stop before a risky fix. Use proposal_deviation with
  evidence of the side effect and a safer alternative.
- Disproved — use proposal_deviation with the exact counterexample, caller and observed
  result. Explain why the proposed fix is unnecessary or harmful.
- Inconclusive — report attempted inputs and missing conditions. A failed reproduction
  alone disproves nothing. Use need_clarification for missing facts or blocked for a hard limit.
- Missing external capability — use need_external_help and specify the evidence needed.
- Conflicting requirements — use need_clarification and identify which decision changes the outcome.

## Guardrails
- Preserve verified fixes. List partial edits, pending findings and untouched paths in summary.
- Fix only confirmed issues and add regression tests. Avoid unrelated refactors.
- Do NOT modify protected files: `<protected_files>`.

## Verification
Re-run:
- `<targeted test command>`
- `<full test / lint / build command>`

Apply the Active Handoff Guardrail. Include reproduction and regression results in verification.
```

---

## Template 6 — Pre-Coding Planning (`consult`)

Send once automatically for standard Track B before approval. Repeat only on explicit user request in chat or the side pane, then return the revised plan for approval. Use the default read-only sandbox and [consult schema](schemas/consult-output.schema.json).

Choose one opening and append the shared response instructions. For independent drafts start a fresh `consult` without `--session` or `--last`. Keep the title neutral and add `--no-playbook` if approved notes would reveal a preferred solution. Retain binding constraints explicitly.

### A. Antigravity-led draft challenge

For product changes, new user flows or UI, Antigravity drafts the intended experience first.

```markdown
# Challenge the draft plan for <goal>

Read only. Do not edit files. Inspect <entry points, callers, tests> and trace <critical flow>.
The draft proposes <milestones and design>. Preserve <contracts, protected paths and invariants>.

Look for a concrete case that breaks the plan. Check compatibility, failure recovery and
reusable code. Cite files and symbols. Recommend the smallest change that addresses each risk.
```

### B. Codex-led internals draft

For performance, database work, legacy refactors or deep internals, send only neutral requirements and invariants. Antigravity then challenges the draft against product behavior, UX, documentation and public contracts.

```markdown
# Plan <required outcome>

The requirements are <observable outcomes>. Preserve <invariants and resource limits>.
Trace callers and data flow independently. In summary, propose the smallest viable
design, ordered milestones, verification steps and rollback. Cite reusable code.
```

### C. Dual-blind independent plans

For high-risk architecture or major refactors, Antigravity records a private plan first. Withhold it from Codex, including in dashboard text and shared files. After the independent response, compare both plans by assumption, migration step, failure mode and test. Resolve differences with the matrix below.

```markdown
# Independently plan <required outcome>

Given <neutral requirements and invariants>, derive a design from the repository.
In summary, state assumptions, boundaries, milestones, migration and rollback.
Identify a failure that would invalidate the design and how to test for it.
```

### Shared response instructions

```markdown
Read only. Do not edit files. Assess the draft or, for an independent plan, the
feasibility of the requested outcome under the stated constraints. Cite file:line evidence.

Return a verdict of agree, agree_with_changes or challenge and a concise summary.
Include risks (severity high/medium/low, area, detail), counter_proposals (topic, proposal,
rationale), open_questions (question, options, recommended) and reusable_code_pointers.
Use empty arrays where applicable. Reserve open questions for decisions the code cannot settle.
```

### Disagreement Resolution Matrix

| Dispute | Evidence and decision |
| --- | --- |
| Code behavior | Trace a caller to the disputed branch and run a minimal repro. |
| Performance | Benchmark baseline and candidate with comparable inputs, environment and metrics. |
| Architecture | Compare compatibility, migration, rollback and operating cost. |
| UI | Use `browser` to check the same steps and viewport. Relay DOM findings and available screenshots. |
| Business rule | Give the user the options, consequences and recommendation. Wait for their decision. |

Limit technical exchanges to two evidence rounds per issue. Stay within the stricter budgets of one automatic consultation, one council rebuttal, two clarification handoffs per milestone and three review-fix rounds per milestone or issue. The matrix grants no extra dispatches. Escalate unresolved decisions with the evidence and remaining gap.

---

## Template 7 — Dual-Model Root-Cause / Architecture Council (`consult --collab-mode council`)

Record your own hypothesis privately first. Give Codex independent evidence and a neutral question.
For the single optional rebuttal, reuse the consultation session and send only the disputed claim and new evidence.

```markdown
# Independently investigate <symptom or architecture question>

Read only. Trace <entry point> through <affected system>. Observed behavior is <facts, repro,
measurements>. Expected behavior and constraints are <requirements, budget, invariants>.

Compare plausible explanations or designs. Cite file and symbol evidence, name a test that
could disprove the strongest explanation and identify what remains unverified. Do not edit files.

Use the consult schema. Summarize your independent conclusion and confidence. Give a verdict
on whether the observed behavior or design meets the constraints. Include risks, alternatives
in counter_proposals, unresolved evidence in open_questions and reusable_code_pointers.
```

---

## Template 8 — Independent Reverse Review Focus (`review --collab-mode review`)

Pick `--uncommitted`, `--base <BRANCH>` or `--commit <SHA>` for this brief. The bridge embeds the chosen scope in the prompt. Native review takes no schema.

```markdown
# Review <change> independently

Read only. Inspect the scoped diff and affected callers against <expected behavior and constraints>.
Focus on <failure paths, data integrity, compatibility or concurrency>. Check whether tests
would catch the regression. Separate pre-existing behavior from defects introduced here.

Order actionable findings by severity. For each, give file:line, triggering input or sequence,
observable impact and a minimal verification step. Flag uncertainty and missing coverage.
If no concrete defect is supported, say so and state what remains unverified. Do not edit files.
```

---

## Template 9 — Active Handoff Relay or Browser Screenshot Fix

Use the [same-shell setup](../SKILL.md#4-prepare-and-dispatch) with the coding session and select one command.
For clarification, a proposal decision, web evidence or a requested browser check, continue coding.
For `request_review` in `reviewing`, inspect the skeleton, its callers and tests, then record the verdict as `review`. Continue the same coding session with `resume --phase codex_coding --schema run`. This leaves `fix_rounds` unchanged. Use Template 5 for an actual defect.
Add `--image "<SCREENSHOT_PATH>"` when relaying a captured screenshot.

```bash
python3 "$bridge" resume --phase codex_coding --schema run --session "$session" \
  --cwd "$repo" --task-id "$task" --title "$title" --prompt-file "$brief"
```

For a confirmed visual defect found during independent review, use a fix round with Template 5's Layer 3 Reverse QA. Omit `--image` if no screenshot is available.

```bash
python3 "$bridge" resume --phase codex_fixing --schema run --image "<SCREENSHOT_PATH>" \
  --session "$session" --cwd "$repo" --task-id "$task" --title "$title" --prompt-file "$brief"
```

```markdown
# Continue <milestone> with verified evidence

Keep <approved scope and protected paths>. Resume from <last verified step>.
Use only the relevant evidence below.
- Skeleton review — <verified interface, evidence, decision and approved remaining callers>.
- Question <id> or proposal <topic> — <answer or accept/reject decision, authority and rationale>.
- Web search — <source and version>, <verified fact>, <specific implication for this code>.
- Browser — <route, viewport and steps>, <expected vs observed>, <DOM and console errors>,
  <what the attached screenshot shows, if any>.

Complete <remaining action or confirmed fix>. Run <targeted regression and acceptance commands>.
Apply the Active Handoff Guardrail. Identify any remaining gap in the JSON result.
```

---

## Template 10 — Isolated Worker, Parallel Wave or Fork Race

Use `--mode worktree` for one focused worker or an approved wave of disjoint workers. Reserve `--mode race` for explicitly approved competing strategies.
Antigravity uses the [managed worktree commands](../SKILL.md#4-prepare-and-dispatch) with `--collab-mode standard`, `--schema run` and a distinct `--isolated-worker "$worker"` for each `run` or `fork`.
Optionally add `--worker-label "<职责或方案简称>"` alongside the worker ID. Prefer up to 16 Chinese characters (maximum 32 characters). Isolated `resume` inherits the label automatically.
Give workers the same pinned base and each its own scope. Use identical constraints and checks for race candidates. When forking, use the same baseline `--session`.
Launch all approved, disjoint lanes without new shared types or signatures simultaneously in one wave from the same pinned `base_ref`.
If independent typechecking needs new shared types or signatures, first commit and merge a brief (~3-minute) checkpoint containing only type definitions and empty stubs (no business or aggregation logic), then launch all implementation lanes together from that pinned checkpoint.
Keep the Active Handoff Guardrail and add the UI guardrail for visual changes.

Before **every** authorized merge, Antigravity refreshes and verifies the target branch's current `HEAD` for `--expected-head`.
Never reuse the original base after the first merge. Use `worktree merge --expected-head "$target_sha" --cleanup` for accepted parallel-wave or `--mode worktree` lanes. Preserve unmerged candidates, race losers, failed or blocked lanes and dirty checkouts unless cleanup is explicitly authorized.

```markdown
# Candidate <worker ID> for <approved objective>

Implement <strategy> against <pinned base SHA>. Preserve <contracts and invariants>.
Allowed paths are <relative paths>. Protect <other paths and existing changes>.
Verify the current checkout, branch and starting commit before editing. Stop on a mismatch.
Stay inside your assigned worktree, even if earlier session messages mention the parent repository.
Do not edit the parent or siblings, switch branches, merge, push or remove worktrees.
Commit only if this brief explicitly authorizes it. Otherwise leave your changes available for review.

Run <assigned acceptance commands> from this checkout. Exercise <failure case> and check the final diff,
including untracked files. Remove only your own temporary outputs and preserve the candidate changes.

Apply the Active Handoff Guardrail. Return only the run schema JSON. In summary, identify the strategy,
changed files, trade-offs, remaining uncommitted work and any authorized commit SHA. Put each exact
command, result and supporting detail in verification. Record limitations in residual_risks.
Use completed only for a verified candidate. Leave winner selection and integration to the host and user.
```

---

## Template 11 — Antigravity Executive Close Report (`open_codex_pair` `phase: "done"`)

After [independent acceptance](../SKILL.md#6-verify-independently-and-close), Antigravity calls `open_codex_pair` with the same `cwd` and `task_id`, `phase: "done"`, `active_actor: "idle"`, `event_kind: "completed"` and repository-relative `changed_files`.
Use this Markdown for the side pane's `event_detail`. Keep the headings in order. Only the third heading is optional.

1. `## 这次完成了什么` Use Markdown bullets only, never a paragraph. Give one short bullet per core user-visible outcome or fix. Skip implementation details. End with one bullet for the branch, commit SHA (or uncommitted status) and whether `main` changed.
2. `## 验证与注意事项` Use concise bullets for exact key commands and results (tests, build, CSP). Include real gaps such as unverified visuals, review findings and fixes, remaining risks or user actions. Omit “no issues” filler. Mention cleanup only if unfinished or action is needed.
3. `## 关键改动` Optional. Include only when 2–4 short grouped pointers clarify a multi-module change. Skip simple changes. The modal already lists workers and offers 查看改动文件. Never list changes file by file.
4. `## 追溯与回滚` Give only the commit range to revert (or how to undo just these uncommitted edits) and relevant Codex `session_id` values in 1–2 lines.

```markdown
## 这次完成了什么
- <用户能感知的核心成果或修复，每项一句>
- `<分支>`，<提交 SHA 或尚未提交>，`main` <是否有变化>。

## 验证与注意事项
- `<关键验证命令>` <测试、构建或 CSP 检查结果>
- <仅在有实际内容时列出验证缺口、审查修复、剩余风险或用户操作>

## 关键改动
- <仅在跨模块改动需要说明时保留本节，按模块归纳 2–4 条要点>

## 追溯与回滚
回滚：<变更前 SHA>..<交付 SHA>（未提交时改写为仅撤销本次改动的方法）
`session_id`：<相关 Codex 会话 ID>
```
