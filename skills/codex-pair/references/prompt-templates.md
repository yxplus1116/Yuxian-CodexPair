# Codex Pair Task Brief Templates

Use the [dispatch setup](../SKILL.md#4-prepare-and-dispatch) to write a brief in `~/.cache/antigravity-codex-bridge/tmp/` and send it through the [bridge](../scripts/codex_bridge.py). Replace placeholders with repository facts and exact checks. Keep only the relevant sections.

Start a fresh `run --schema run` for a new request or post-merge iteration. For continuations, pass `--session "$session"` with the coding session ID. Use `--last` only if that session is still the latest. Include `--schema run` on every coding resume.

Keep the model and effort defaults in `~/.codex/config.toml` for `run`, `resume`, `fork`, `consult` and `review`. Pass `--model` or `--effort` (`-e`) only for explicit user overrides.
For isolated continuations, retain the parent `--cwd`, `--task-id`, `--isolated-worker` and pinned `--base-ref` on every coding or fix resume. Use the child's session UUID.

## Active Handoff Guardrail

Append this block to Templates 1–5, 9 and 10. The [run schema](schemas/run-output.schema.json) requires every field. Use empty arrays for inapplicable entries.

```text
Stay within the approved scope. Never guess or silently change the contract.
If you hit a blocker, stop before the disputed change. Return JSON with the appropriate status.
- need_clarification — put ambiguous requirements or boundary conflicts in questions
  with id, topic, question, options and recommended.
- proposal_deviation — for a flawed or infeasible spec, give planned, proposed_or_actual
  and reason in deviations. Wait for a decision before applying the alternative.
- need_external_help — in capability_requests give type (web_search, browser_verify or
  design_decision), query and context for missing live docs, browser evidence or a decision.
- blocked — explain any other hard blocker and the prerequisite for proceeding.
Group related requests. Use completed only when the work is complete. Include a summary,
residual_risks and verification entries with command, result (pass, fail or not_run) and detail.
```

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

## Definition of Done
1. `<install / lockfile update command if permitted, or state if offline/pre-installed>`
2. `<build + typecheck command>`
3. `<full test suite + smoke check command>`

Apply the Active Handoff Guardrail. Request web_search if version-specific docs are missing.
Include upgraded versions, migrated call sites and verification in the JSON result.
```

---

## Template 5 — Independent Review Fix (`resume --phase codex_fixing --schema run`)

```markdown
# Code Review Findings — Fix Required

Independent review of the previous changes found the following issue(s):

## Issue 1: <concise title>
- **Location**: `<path/to/file>:<line>` (`<symbol_name>`)
- **Minimal Repro / Evidence**:
  <exact input, failing test, or diff observation>
- **Root Cause & Expected Behavior**:
  <why current code fails and exact behavior required>
- **Required Regression Test**:
  Add a test in `<test_file>` covering this exact scenario.

(Repeat for other confirmed findings as needed.)

## Guardrails
- Fix only the listed issues and add regression tests. Avoid unrelated refactors.
- Do NOT modify protected files: `<protected_files>`.

## Verification
Re-run:
- `<targeted test command>`
- `<full test / lint / build command>`

Apply the Active Handoff Guardrail. Report the exact fix and regression results in JSON.
```

---

## Template 6 — Pre-Coding Plan Challenge (`consult`)

Send once automatically for standard Track B before approval. Repeat only on explicit user request in chat or the side pane, then return the revised plan for approval. Use the default read-only sandbox and [consult schema](schemas/consult-output.schema.json).

```markdown
# Challenge the draft plan for <goal>

Read only. Do not edit files. Inspect <entry points, callers, tests> and trace <critical flow>.
The draft proposes <milestones and design>. Preserve <contracts, protected paths and invariants>.

Look for a concrete case that breaks the plan. Check compatibility, failure recovery and
reusable code. Cite files and symbols. Recommend the smallest change that addresses each risk.

Return a verdict of agree, agree_with_changes or challenge and a concise summary.
Include risks (severity high/medium/low, area, detail), counter_proposals (topic, proposal,
rationale), open_questions (question, options, recommended) and reusable_code_pointers.
Use empty arrays where applicable. Reserve open questions for decisions the code cannot settle.
```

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
Add `--image "<SCREENSHOT_PATH>"` when relaying a captured screenshot.

```bash
python3 "$bridge" resume --phase codex_coding --schema run --session "$session" \
  --cwd "$repo" --task-id "$task" --title "$title" --prompt-file "$brief"
```

For a confirmed visual defect found during independent review, use a fix round. Omit `--image` if no screenshot is available.

```bash
python3 "$bridge" resume --phase codex_fixing --schema run --image "<SCREENSHOT_PATH>" \
  --session "$session" --cwd "$repo" --task-id "$task" --title "$title" --prompt-file "$brief"
```

```markdown
# Continue <milestone> with verified evidence

Keep <approved scope and protected paths>. Resume from <last verified step>.
Use only the relevant evidence below.
- Question <id> or proposal <topic> — <answer or accept/reject decision, authority and rationale>.
- Web search — <source and version>, <verified fact>, <specific implication for this code>.
- Browser — <route, viewport and steps>, <expected vs observed>, <DOM and console errors>,
  <what the attached screenshot shows, if any>.

Complete <remaining action or confirmed fix>. Run <targeted regression and acceptance commands>.
Apply the Active Handoff Guardrail. Identify any remaining gap in the JSON result.
```

---

## Template 10 — Isolated Candidate / Fork Race (`run --isolated-worker` / `fork --isolated-worker`)

After explicit approval, use the [managed worktree commands](../SKILL.md#4-prepare-and-dispatch) with `--schema run`.
Give every candidate the same pinned base, constraints and checks. When forking, use the same baseline `--session`.
Keep the Active Handoff Guardrail and add the UI guardrail for visual changes.

```markdown
# Candidate <worker ID> for <approved objective>

Implement <strategy> against <pinned base SHA>. Preserve <contracts and invariants>.
Allowed paths are <relative paths>. Protect <other paths and existing changes>.
Verify the current checkout, branch and starting commit before editing. Stop on a mismatch.
Stay inside your assigned worktree, even if earlier session messages mention the parent repository.
Do not edit the parent or siblings, switch branches, merge, push or remove worktrees.
Commit only if this brief explicitly authorizes it. Otherwise leave your changes available for review.

Run <identical acceptance commands> from this checkout. Exercise <failure case> and check the final diff,
including untracked files. Remove only your own temporary outputs and preserve the candidate changes.

Apply the Active Handoff Guardrail. Return only the run schema JSON. In summary, identify the strategy,
changed files, trade-offs, remaining uncommitted work and any authorized commit SHA. Put each exact
command, result and supporting detail in verification. Record limitations in residual_risks.
Use completed only for a verified candidate. Leave winner selection and integration to the host and user.
```
