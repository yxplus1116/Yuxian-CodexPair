# Codex Pair Task Brief Templates

Use these templates when writing briefs via shell in `~/.cache/antigravity-codex-bridge/tmp/` for `scripts/codex_bridge.py`. Adapt sections to the repository's actual stack, conventions, and verification commands.

Start a fresh `run` for a new request or post-merge iteration, even for the same feature. Within the same task, use `resume --last --phase codex_coding` for later milestones and `resume --last --phase codex_fixing` for review fixes. Keep continuations short by sending the current scope, new evidence and checks.

For routine UI work, copy this guardrail into the selected brief and fill in the project's exact verification commands.

> Run targeted typecheck, build, unit tests and static checks. Do not write or compile ad-hoc `swiftc`, WKWebView or headless browser screenshot harnesses or run screenshot loops.

---

## Template 1: Small Bug Fix (`run`)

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

Finish with a concise summary: root cause confirmed, files changed, and exact commands + results.
```

---

## Template 2: Small / Medium Feature (`run`)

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

Return a concise summary of created/modified files and test verification output.
```

---

## Template 3: Large Refactoring Milestone Slice (first `run`, then `resume --last --phase codex_coding`)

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
3. Report: files changed, any subtle call sites or risks spotted for upcoming milestones, and verification results.
```

---

## Template 4: Dependency / Framework Upgrade Slice (first `run`, then `resume --last --phase codex_coding`)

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

Return a concise summary of upgraded versions, migrated call sites, and verification output.
```

---

## Template 5: Independent Review Fix (`resume --last --phase codex_fixing`)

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

(Repeat for Issue 2..N if applicable; keep list focused and actionable.)

## Guardrails
- Fix only the listed issue(s) and add regression tests; avoid unrelated refactors.
- Do NOT modify protected files: `<protected_files>`.

## Verification
Re-run:
- `<targeted test command>`
- `<full test / lint / build command>`

Report the exact fix applied and test results.
```
