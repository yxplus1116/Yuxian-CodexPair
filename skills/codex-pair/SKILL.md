---
name: codex-pair
description: >-
  Use for /codex-pair or requests to pair Antigravity with local Codex CLI on
  fixes, features, refactoring, upgrades, root-cause investigation or independent
  review. Plan and verify in Antigravity, delegate implementation to Codex,
  coordinate isolated worktrees and approved races, and keep the side pane in sync.
---

# Codex Pair 2.1 orchestration

## 1. Ownership and preflight

Antigravity owns discovery, planning, in-scope decisions, independent verification and the final report.
Delegate **all production edits, refactoring, fixes and test authoring** to local Codex via the [bridge](scripts/codex_bridge.py).
Edit directly only at the user's explicit request or with their approval for a manual fallback after a failed bridge check.

You may inspect Git and code, manage authorized branches and commits, write temporary briefs or requested design docs,
use host tools and run independent checks, tests, builds and linters. Run the health check once per conversation.

```bash
bridge="$HOME/.gemini/config/plugins/codex-pair/skills/codex-pair/scripts/codex_bridge.py"
python3 "$bridge" check
```

- Inspect `git status --short`, the branch and relevant diffs before dispatch. Preserve user edits and list pre-existing
  dirty paths under **Do Not Touch**. A read-only review can inspect these paths.
- For Track B implementation on a clean `main` or `master`, create a scoped branch or confirm the user's branch preference.
- **Local defaults apply to `run`, `resume`, `fork`, `consult` and `review`.** Inherit model and reasoning effort from
  `~/.codex/config.toml`. Never edit it or hardcode a lower effort for consultation or review.
- Only pass `--model <model>` or `--effort <level>` (`-e`) on explicit user request. Honor task-specific slash-command
  or natural-language overrides. Let the installed CLI validate the level. `none` is a literal level.
- Reflect explicit effort in `open_codex_pair` as `effort_override`. Forward requested overrides on new dispatches.
  `resume` inherits the task's effort override. Use `--effort default` to clear it and restore local defaults.
  Repeat an explicit model override on each applicable call. A new task starts with local defaults.
  The bridge resets sticky session effort from the local config when available and disables a configured
  `mcp_servers.node_repl` only in the headless CLI child.

## 2. Choose the route

Inspect the relevant code, tests and acceptance criteria. Interpret `/codex-pair --mode` in Antigravity.
Only `standard` (default), `council` and `review` are valid for bridge `--collab-mode` and MCP `collab_mode`.
Antigravity maps both host-only modes below to `--collab-mode standard` and `collab_mode: "standard"`.
Every implementation and fix in either mode **must** use `--isolated-worker` (Section 4). Track governs scope and approval.

- `/codex-pair --mode worktree` keeps the main working tree untouched during implementation. Use one isolated
  worker for focused edits or a parallel wave for approved, disjoint scopes.
- `/codex-pair --mode race` compares explicitly approved competing implementations in separate worktrees.

Open the task in the dashboard (Section 3) before the first dispatch.

### Adaptive collaboration depth

Antigravity selects depth from risk and uncertainty. Announce the choice and reason in one sentence.
- `fast` for narrow, low-risk edits with an obvious check. Verify the diff and run that check.
- `pair` for routine work. Trace affected callers and verify the main flow and a boundary case.
- `deep` for cross-module changes. Check integration points, failure paths and compatibility.
- `critical` for high-impact changes. Challenge assumptions and verify recovery and rollback.

Depth is independent of mode, effort and track. Even `fast` never bypasses Track B approval.
Persist optional `collab_depth` via `open_codex_pair` or `--collab-depth` on any dispatch. Omit on resume to preserve it.

Use the [Disagreement Resolution Matrix](references/prompt-templates.md#disagreement-resolution-matrix) across tracks.
Trace callers and reproduce code issues. Compare baseline and candidate benchmarks under the same conditions.
Weigh compatibility, migration, rollback and cost for architecture. Use `browser` for UI. Users decide business rules.
Limit each technical issue to **2 evidence rounds** within existing budgets of 1 automatic consult,
1 council rebuttal, 2 clarification handoffs and 3 fix rounds. Stop when the first applicable limit is reached.

### Standard · Track A — small and clear

For a clear, local, nonbreaking fix, test or enhancement, record `track_a`. Skip consultation and use
`run --schema run` with Templates 1–2. Require active handoff on blockers. Independently verify before closing.

### Standard · Track B — automatic co-design

Use `track_b` for large features, refactoring, upgrades, migrations, high-risk changes or ambiguous requirements.

1. **Deep discovery.** Trace entry points, callers, dependencies, tests and build commands.
   Identify invariants, reusable code, compatibility obligations and unknowns before choosing a lead.
2. **One automatic consultation.** Use `consult` with its default `read-only` sandbox and
   [consult schema](references/schemas/consult-output.schema.json). Choose one Template 6 variant to avoid anchoring.
   - Product, new flows or UI → Antigravity drafts and Codex challenges the proposed design.
   - Internals, performance, databases or legacy refactors → Codex drafts from neutral requirements and
     invariants only. Antigravity challenges product, UX, documentation and contract risks.
   - High-risk architecture or major refactors → use dual-blind plans. Record a private plan first,
     send only neutral requirements and invariants, then compare both plans before synthesis.
   - Start either independent draft with a fresh `consult`. Add `--no-playbook` if notes reveal preset solutions.
3. **Consensus Plan.** Antigravity verifies the verdict, risks, alternatives, reuse pointers and open questions
   against the repository. Present unresolved architectural choices, options and a recommendation to the user.
   Cover goals and exclusions, design, compatibility and rollback, ordered testable milestones, allowed and
   protected paths, exact verification commands and risks.
4. Call `open_codex_pair` with `phase: "awaiting_approval"`, `active_actor: "user"` and `event_kind: "plan"`.
   Present the plan and **STOP for user approval**. A favorable Codex verdict grants no permission to edit.
5. Only an explicit user request in chat or the side pane authorizes an extra read-only `consult` round.
   Update the plan and wait for approval again. Neither a revision request nor re-consultation implies approval.
6. After approval, record it once. Start standard implementation with `run --schema run` on the same task.
   Execute one approved milestone at a time using Templates 3–4. Verify, resolve findings and checkpoint
   before resuming the next slice. Outside an approved race, parallelize only explicitly approved disjoint
   work in isolated worktrees. Native `run --schema run --worktree` is separate from managed candidates.

### `/codex-pair --mode council` — root cause or architecture

For a difficult bug, performance bottleneck or major design decision, first record your own independent
hypothesis, predictions and disconfirming evidence. Withhold it from the initial Codex brief to avoid anchoring.
Send only observations, constraints and the question via `consult --collab-mode council` (Template 7).

Save the consultation's `session_id` as `consult_session`. Compare both accounts against traces, reproductions,
measurements and code. Allow **at most 1 rebuttal** on a specific disputed claim via
`consult --session "$consult_session" --collab-mode council`.
If evidence remains inconclusive, report the gap and stop. Delegate edits only after verifying the root cause
or design constraints and obtaining any required approval. For Track B use this investigation as the plan input
and follow the approval gate without another standard consultation.

### `/codex-pair --mode review` — independent reverse review

Use `review --collab-mode review` for existing changes, including Antigravity-authored work (Template 8).
Choose one scope, `--uncommitted` (staged, unstaged and untracked), `--base <BRANCH>` or `--commit <SHA>`.
With neither scope nor prompt the bridge defaults to `--uncommitted`. A prompt alone defines its own scope.
With both, the bridge puts the scope in the stdin prompt to respect native `codex exec review` argument rules.

Verify each finding independently against the diff, callers and a repro where feasible. Report supported findings
with severity, location and impact. A review-only request ends with the report. Delegate authorized fixes through
the appropriate implementation track, using a verified coding session or a fresh `run --schema run`.

## 3. Keep the live dashboard in sync

When available, use `open_codex_pair` at host transitions. Start once with `start_new_task: true`, absolute `cwd`,
`title`, `track` (`track_a` or `track_b`), `collab_mode` (`standard`, `council` or `review`) and the planning row below.
Reuse the confirmed `task_id` and `cwd`. Include `milestone` when applicable, `summary`, `event_title` and readable
`event_detail` with decisions or evidence. Supply `antigravity_model` only if known.

| Host transition | `phase` | `active_actor` | `event_kind` |
| --- | --- | --- | --- |
| Discovery or synthesized plan | `planning` | `antigravity` | `plan` |
| Present plan and wait | `awaiting_approval` | `user` | `plan` |
| User approved, prepare dispatch | `planning` | `antigravity` | `approval` |
| Answer or relay a request | `clarifying` | `antigravity` | `clarify` |
| Verify work or record findings | `reviewing` | `antigravity` | `review` |
| Accept and report | `done` | `idle` | `completed` |
| Escalate a blocker | `blocked` | `user` | `blocked` |

The bridge records `consulting` / `consult`, `codex_coding` / `dispatch`, `cross_reviewing` / `cross_review`
and `codex_fixing` / `review_fix`, then the internal `codex_done` event and next phase. Never submit that event via MCP.
Avoid duplicate events and mid-run updates. The bridge streams readable logs and live hints and aggregates per-turn token
breakdowns when available. Structured answers are archived as `<run_id>.result.json` for the side-pane viewer.

### Interactive side-pane controls

Write `event_detail` for both `plan` and `completed` as you would explain the work to a teammate. Say what's
changing and why, what you've already checked and what still needs the user's confirmation. Use everyday
language and concrete examples. Skip jargon and formal sign-off phrases.

- **Plan Approval Modal** (`awaiting_approval`). Send the full Markdown plan in the `plan` event's `event_detail`.
  Users can include optional notes or answers with **Approve** or **Re-consult**. Read them before proceeding.
  **Revise** sends feedback without starting work. Only approval authorizes implementation.
- **Completion Celebration Report Modal** (`done`). On a live transition to `done`, the side pane automatically
  opens the final report (Section 6) with a celebration visual. Users can reopen it manually in **Live** and **History**.

Users can answer clarifications and attach or send inline Diff comments where supported. Match the workspace, task and
event before acting. Recheck commented lines against the indicated run. A draft alone grants no permission.
Users also curate Playbook rules and steer or stop controllable runs. The app-only tools
`codex_pair_steer_run` and `codex_pair_stop_run` work in both the side pane and global view.

### Workspace Playbook

Use `codex_pair_playbook` with absolute `cwd` and `action: "list"` for enabled rules and the pending count.
The bridge appends approved notes as advisory context on prompt-based dispatches. Verified project facts and
explicit constraints take precedence. Use `--no-playbook` to opt out. Native scope-only `review` is untouched.
At close, propose at most one or two reusable, verified lessons when warranted. Send each with `cwd`,
`action: "propose"`, `rule`, `category` (`convention`, `command`, `pitfall` or `boundary`) and optional `source_task_id`.
New model proposals remain `pending` until the user approves them in the side pane. Never self-approve or store secrets.

## 4. Prepare and dispatch

Select a [Task Brief template](references/prompt-templates.md). Include objective, exact files and symbols,
allowed and protected paths, dependencies, technical contract and concrete acceptance commands.
Include the Active Handoff Guardrail in **every** implementation or fix brief. For routine UI work also include this rule.

> Run the targeted typecheck, build, unit tests and static checks available in this project. Do not write or compile
> ad-hoc `swiftc`, WKWebView or headless browser screenshot harnesses or run screenshot loops.

Use shell redirection under `~/.cache/antigravity-codex-bridge/tmp/`. Never use `write_file` for `/tmp/*.md`.
Run the setup and **one** selected dispatch in the same shell so the exit trap removes the brief.
Set `bridge` as above, `repo` to the absolute workspace, `task` to the recorded task ID, `title` to the stable title
and `mode` to the mapped bridge mode. Set `depth` to the announced tier for the initial dispatch.
Without MCP, reuse a unique `--task-id` per request to avoid attaching work to an unrelated recent task.

```bash
brief_dir="$HOME/.cache/antigravity-codex-bridge/tmp"
mkdir -p "$brief_dir" || exit 1
brief="$(mktemp "$brief_dir/brief.XXXXXXXX")" || exit 1
trap 'rm -f "$brief"' EXIT
cat > "$brief" <<'BRIEF'
<ADAPTED TASK BRIEF>
BRIEF
```

**Planning or council.** Use `standard` for Track B or `council` for independent investigation.
```bash
python3 "$bridge" consult --cwd "$repo" --task-id "$task" --title "$title" \
  --collab-mode "$mode" --collab-depth "$depth" --prompt-file "$brief"
```

**Implementation.** Start a fresh coding session for a new request, post-merge iteration or explicit reset.
Carry only relevant decisions and pointers. Aim for 20K–40K tokens of context across related turns.
```bash
python3 "$bridge" run --schema run --cwd "$repo" --task-id "$task" --title "$title" \
  --collab-mode "$mode" --collab-depth "$depth" --prompt-file "$brief"
```

**Continuation.** Save the coding `session_id` as `session` separately from consultation and review IDs.
Use `--last` only after verifying that the latest session belongs to the intended task and role.
Always specify the phase. Use `codex_coding` for a resolution or next milestone, `codex_fixing` for a verified fix.
```bash
python3 "$bridge" resume --phase codex_coding --schema run --session "$session" \
  --cwd "$repo" --task-id "$task" --title "$title" --prompt-file "$brief"
```

**Reverse review.** Replace the scope as needed. For a scope-only review omit the brief setup and `--prompt-file`.
```bash
python3 "$bridge" review --collab-mode review --uncommitted --cwd "$repo" \
  --task-id "$task" --title "$title" --prompt-file "$brief"
```

- `run`, `consult`, `fork` (with a prompt) and `resume` (with a resolved session UUID) enable live control by default via an on-demand `codex app-server` and per-run Unix socket, falling back to `codex exec --json` (JSONL) only before dispatch or when `--no-live-control`, `--no-json`, `--worktree` or an unresolved `resume` session is used. Native `review` uses `codex exec review --json`. Bridge `--no-json` requests plain text from exec and leaves schemas intact.
- `run`, `resume` and `fork` have no schema by default. Pass `--schema run` every time for the
  [run contract](references/schemas/run-output.schema.json). These commands and `consult` accept `--image`.
  Schema options are mutually exclusive. `--output-schema <PATH>` selects a custom contract and `--no-schema`
  disables the default contract. `review` accepts neither a schema nor `--image`.
- Use `run_command` with `WaitMsBeforeAsync: 10000` and `NotificationTimeoutSeconds: 300`.
  When backgrounded, notify the user in one sentence. Do bounded read-only prep, then yield for automatic wakeup.
  Trace callers and impact, prepare a browser checklist or measure a stable, isolated pre-change performance baseline.
  For Track B or core logic, prepare 1–3 private blind tests outside the repo. Run them immediately after handoff.
  No host code writes, polling or dashboard updates mid-run. Check `manage_task{status}` once per 300s notification.

### Live control

Live control is enabled by default on `run`, `consult`, `fork` (with a prompt) and `resume` (whenever a concrete session UUID
is passed via `--session "$session"` or recorded for the workspace; explicit `--live-control` still requires a resolved UUID,
while `--no-live-control` opts out directly to `codex exec`). A per-run `codex app-server` and short Unix socket exist only
during the turn, with zero idle overhead.
Fallback to exec is allowed only before dispatch. Never replay a possibly dispatched prompt after a transport failure.
In another shell choose only the requested action. Use the parent workspace and verify the active `run_id` before sending.
- `python3 "$bridge" steer --cwd "$repo" --run-id "$run_id" --message "Keep the existing API" --json`
- `python3 "$bridge" stop --cwd "$repo" --run-id "$run_id" --json`

Use `--run-id` for concurrent controllable runs. Send 1–4000 nonblank characters via `--message` or `--message-file <PATH>`.
Require both `ok` and `accepted`. On uncertainty, check `detail` and live state before retrying. A stop requests graceful
interruption. Wait for the actual result, inspect partial edits and respect the blocked handoff. Never signal a PID.

### `/codex-pair --mode worktree` and `/codex-pair --mode race`

Keep one parent `cwd` and task with `collab_mode: "standard"`. Pin `base_ref` to a shared commit SHA and record the
baseline brief and any consultation session UUID. Uncommitted parent edits do not travel with the base.
Use `--isolated-worker` for every coding turn. Workers edit and test only in their own checkouts.

- For `--mode worktree`, dispatch one isolated worker for focused edits. Split separable work into disjoint lanes.
- For `--mode race`, obtain **explicit user approval** for the overlapping strategies, scope and comparison criteria.
- For approved lanes with disjoint file scopes and no new shared types or function signatures, launch **all isolated worktrees simultaneously in a single wave** from the same pinned `base_ref`.
- If lanes need new shared types or function signatures to typecheck independently, first run a **types-and-stubs-only contract round** (about 3 minutes). Include only type definitions and empty stubs, with no business or aggregation logic. Commit and merge that checkpoint, pin `base_ref` to the resulting SHA, then launch **all implementation worktrees simultaneously in a single wave**.

Use Template 10 with a distinct brief and fresh worker ID per candidate. Choose one command per lane.
Optionally add `--worker-label "$worker_label"` for the primary worker label in parallel batch nodes.
Use a concise Chinese role or candidate title, preferably up to 16 Chinese characters (maximum 32 characters).
Omit the flag on isolated `resume` to inherit the saved label, or pass a new label to replace it.

```bash
python3 "$bridge" run --cwd "$repo" --task-id "$task" --collab-mode standard \
  --isolated-worker "$worker" --worker-label "$worker_label" --base-ref "$base_ref" --schema run --prompt-file "$brief"
```
Alternatively, fork each strategy from the same verified baseline session.
```bash
python3 "$bridge" fork --session "$consult_session" --cwd "$repo" --task-id "$task" --collab-mode standard \
  --isolated-worker "$worker" --worker-label "$worker_label" --base-ref "$base_ref" --schema run --prompt-file "$brief"
```

Never combine `--isolated-worker` with `--worktree`. Save each child `session_id`, `worker_id`, `run_id` and `worktree_path`.
For fixes and handoffs, use the continuation command with the child UUID, same parent task and explicit phase.
Retain `--isolated-worker "$worker" --base-ref "$base_ref"`. Never resume the source or a sibling.
Inspect each lane from the parent, including uncommitted and untracked changes.

```bash
python3 "$bridge" worktree list --cwd "$repo" --task-id "$task" --json
python3 "$bridge" worktree diff --cwd "$repo" --task-id "$task" --worker "$worker" --json
```

Inspect each actual patch in the viewer or checkout. The CLI diff reports statistics. Independently run each
lane's acceptance checks. Where ignore rules cover only directories, copy dependencies as real directories
instead of symlinks that would dirty the checkout. For a race, compare all candidates under identical checks
and require user approval of the winning commit and merge. Obtain explicit permission before committing pending edits.

Before **each** authorized merge, Antigravity must verify the accepted tip, an idle worker and two clean checkouts.
Check the target branch and refresh `target_sha` with `git -C "$repo" rev-parse --verify HEAD`. For the first merge,
match it to the reviewed target SHA. For each later merge, match it to the previous merge's verified result.
Use `worktree merge --expected-head <current_target_sha>`. **Never reuse the original pinned base after the first
merge.** Stop on drift or conflict and revalidate after every merge.

For each accepted parallel-wave or `--mode worktree` worker, merge with automatic cleanup.

```bash
python3 "$bridge" worktree merge --cwd "$repo" --task-id "$task" --worker "$worker" --expected-head "$target_sha" --cleanup
```

After a clean merge, `--cleanup` removes the idle checkout and safely deletes the merged branch with `git branch -d`.
Never use `--force`. In-place store maintenance preserves `status: "merged"` and sets `worktree_removed: true`
without making a historical task active. Verify the merge and cleanup results before proceeding.

For an approved race winner, use
`python3 "$bridge" worktree merge --cwd "$repo" --task-id "$task" --worker "$winner" --expected-head "$target_sha"`.
Preserve unmerged candidates, race losers, failed or blocked lanes and dirty checkouts unless the user explicitly
authorizes cleanup. For an idle, reviewed, clean loser use
`python3 "$bridge" worktree cleanup --cwd "$repo" --task-id "$task" --worker "$loser"`.
Keep its branch by default. Never use `--force` to discard unreviewed dirty work.

## 5. Act on the handoff

Read `next_phase`, `structured_status` and `session_id`. **Always read the full `result_file` before adjudicating**
structured output. Previews can omit decisions. Inspect every pending race lane's report before accepting a winner,
even when the last worker completed normally. Resolve requests with the correct child.
Exit 0 alone proves only process success. Check the working tree for partial edits before continuing.

- Nonzero exit or `next_phase: blocked` (including `status: blocked`) takes precedence. Stop automatic dispatch,
  diagnose from logs and the report, record the blocker and escalate with the missing decision or prerequisite.
- Successful `consult` returns to `planning`. Successful `review` returns to `reviewing`.
  For `run`, `resume` and `fork`, independently review `completed` in `reviewing`. Investigate missing or invalid
  expected output before accepting any result.
- **Early skeleton review.** Plan at most **1** checkpoint per justified milestone when a wrong interface would
  cause widespread rework (Templates 3–4). `request_review` hands control to Antigravity in `reviewing`.
  Check the skeleton, callers and focused tests before bulk edits. Record `review` and continue via Template 9
  with `resume --phase codex_coding --schema run` on the same session. This leaves `fix_rounds` unchanged.
  Use a fix round for an actual defect. A paused turn cannot be steered.
- For `next_phase: clarifying`, group related questions into one reply. Cap clarification handoffs at
  **2 per milestone** across all three statuses. On a further request, stop and escalate as `blocked`.

| `structured_status` | Antigravity action |
| --- | --- |
| `need_clarification` | Resolve `questions` by ID from requirements or code. Ask the user and wait if a decision remains. |
| `proposal_deviation` | Check each `planned`, `proposed_or_actual` and `reason` against the contract. Require concrete `file:line` or repro strings in `deviations[].evidence` and an accurate boolean `deviations[].requires_user_decision`. Resolve in-scope technical adjustments only. Wait for the user on true or any scope, business or contract change, even if misflagged. |
| `need_external_help` | Read each `capability_requests` entry and relay verified evidence using the routes below. |

- `web_search` → use `search_web` for live docs, release notes or issues. Verify source and version, then return the relevant fact and citation.
- `browser_verify` → delegate the live page to the `browser` subagent. Return steps, DOM observations and console errors.
  Attach any captured screenshot with `--image "<SCREENSHOT_PATH>"` on the coding resume.
- `design_decision` → decide within the approved design or ask the user and wait.

Record the resolution via `open_codex_pair` with `phase: "clarifying"`, `event_kind: "clarify"` and
`active_actor: "antigravity"`. Send Template 9 via `resume --phase codex_coding --schema run` to the same
coding session. If essential evidence is unavailable, explain the gap and escalate.

## 6. Verify independently and close

- **Audit every implementation and fix.** Inspect `git status`, staged and unstaged diffs and new files.
  Check protected paths, deletions, weakened tests, swallowed errors, security, compatibility and temporary files.
  Independently rerun relevant tests, typecheck, lint and build. Exercise 1–3 adversarial cases.
- **Visual verification.** For user-visible web changes with a live page, use the `browser` subagent to verify
  the interaction, layout and console. Send confirmed defects, DOM evidence and any screenshot via Template 9
  with `resume --phase codex_fixing --schema run --image "<SCREENSHOT_PATH>"`. Recheck after the fix.
- **Review loop.** Log verified findings as `reviewing` / `review`. Use Template 5 with `resume --phase codex_fixing --schema run`.
  Include `file:line`, a minimal reproduction, expected behavior and regression check. Repeat independent verification.
- **Layer 3 Reverse QA.** Codex reproduces first, fixes confirmed defects and preserves verified partial work.
  Use `proposal_deviation` for a disproved finding or a safer alternative with side-effect evidence.
  An inconclusive repro needs more evidence. Use `need_external_help` for missing capabilities or
  `need_clarification` for conflicts. Antigravity verifies the evidence and escalates scope or contract changes.
- **Circuit breaker.** At most **3 review-fix rounds per milestone or issue**. Count fixes separately from
  consultations, clarifications and milestone dispatches. Stop earlier after two consecutive non-converging fixes,
  an unapproved contract or architecture change, or an external blocker. Record `blocked` and escalate with evidence.
- **Close.** On verified acceptance, Antigravity must call `open_codex_pair` for the same `cwd` and `task_id` with
  `phase: "done"`, `active_actor: "idle"`, `event_kind: "completed"` and repository-relative `changed_files` for
  actual edits. Omitting `event_kind` makes `mcp_server.py` default the report to `"plan"`. Keep clickable
  `file://` links in the user reply. The side pane's **Completion Celebration Report Modal** shows your Markdown
  `event_detail`. Follow [Template 11](references/prompt-templates.md#template-11--antigravity-executive-close-report-open_codex_pair-phase-done)
  in order. Only the third heading is optional.

  1. `## 这次完成了什么` Use Markdown bullets only, never a paragraph. Give one short bullet per core user-visible outcome or fix. Skip implementation details. End with one bullet for the branch, commit SHA (or uncommitted status) and whether `main` changed.
  2. `## 验证与注意事项` Use concise bullets for exact key commands and results (tests, build, CSP). Include real gaps such as unverified visuals, review findings and fixes, remaining risks or user actions. Omit “no issues” filler. Mention cleanup only if unfinished or action is needed.
  3. `## 关键改动` Optional. Include only when 2–4 short grouped pointers clarify a multi-module change. Skip simple changes. The modal already lists workers and offers 查看改动文件. Never list changes file by file.
  4. `## 追溯与回滚` Give only the commit range to revert (or how to undo just these uncommitted edits) and relevant Codex `session_id` values in 1–2 lines.
