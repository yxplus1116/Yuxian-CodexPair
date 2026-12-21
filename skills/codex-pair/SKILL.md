---
name: codex-pair
description: >-
  Use for /codex-pair or requests to pair Antigravity with local Codex CLI on
  fixes, features, refactoring, upgrades, root-cause investigation or independent
  review. Plan and verify the work in Antigravity, delegate implementation to
  Codex and keep the side-pane dashboard in sync.
---

# Codex Pair orchestration

## 1. Ownership and preflight

Antigravity owns discovery, the plan, decisions within the approved scope, independent verification and the final report.
Delegate **all production edits, refactoring, fixes and test authoring** to local Codex via the [bridge](scripts/codex_bridge.py).
Edit directly only at the user's explicit request or with their approval for a manual fallback after a failed bridge check.

You may inspect code and Git state, manage authorized branches and commits, write temporary briefs or requested design docs,
call host tools, and run tests, builds, linters and independent verification scripts.

Run the health check once per conversation.

```bash
bridge="$HOME/.gemini/config/plugins/codex-pair/skills/codex-pair/scripts/codex_bridge.py"
python3 "$bridge" check
```

- Inspect `git status --short`, the branch and relevant diffs before dispatch. Preserve user edits and list pre-existing
  dirty paths under **Do Not Touch**. A read-only review can inspect these paths.
- For Track B implementation on a clean `main` or `master`, create a scoped branch or confirm the user's branch preference.
- **Local defaults apply to `run`, `resume`, `consult` and `review`.** Inherit model and reasoning effort from
  `~/.codex/config.toml`. Never edit it or hardcode a lower effort for consultation or review.
- Only pass `--model <model>` or `--effort <level>` (`-e`) on explicit user request. Honor task-specific slash-command
  or natural-language overrides. Let the installed CLI validate the level. `none` is a literal level.
- Reflect explicit effort in `open_codex_pair` as `effort_override`. Forward requested overrides on new dispatches.
  `resume` inherits the task's effort override. Use `--effort default` to clear it and restore local defaults.
  Repeat an explicit model override on each applicable call. A new task starts with local defaults.
  The bridge resets sticky session effort from the local config when available and disables a configured
  `mcp_servers.node_repl` only in the headless CLI child.

## 2. Choose the route

Inspect the relevant code, tests and acceptance criteria. Default to `standard`.
Interpret `--mode` on `/codex-pair` in Antigravity. Pass the selected value as `--collab-mode` to the bridge
and `collab_mode` to MCP. Track describes scope and approval requirements, independently of mode.
Open the task in the dashboard (Section 3) before the first dispatch.

### Standard · Track A — small and clear

For a localized fix, test or enhancement with clear acceptance and no breaking contract, record `track_a`.
Skip pre-consultation. Go straight to `run --schema run` with the active handoff rule from Templates 1–2.
Codex must ask on a blocker and never guess. Independently verify before closing.

### Standard · Track B — automatic co-design

Use `track_b` for large features, refactoring, upgrades, migrations, high-risk changes or ambiguous requirements.

1. **Deep discovery.** Trace entry points, callers, dependencies, tests and build commands. Draft the plan,
   identifying invariants, reusable code, compatibility obligations and unknowns.
2. **One automatic read-only consultation.** Send Template 6 via `consult` before presenting the plan.
   Its defaults are `read-only` and [consult-output.schema.json](references/schemas/consult-output.schema.json).
   Check the verdict, risks, counter-proposals, reusable code pointers and open questions against the repository.
3. **One decision authority.** Antigravity synthesizes verified findings into a Consensus Plan. Cap pre-coding
   consultation at **1 round**. Put unresolved architectural choices, options and a recommendation to the user.
   Cover goals and exclusions, design, compatibility and rollback, ordered testable milestones, allowed and
   protected paths, exact verification commands and risks.
4. Call `open_codex_pair` with `phase: "awaiting_approval"`, `active_actor: "user"` and `event_kind: "plan"`.
   Present the plan and **STOP for user approval**. A favorable Codex verdict grants no permission to edit.
5. After approval, record it once. Start implementation with `run --schema run` on the same task.
   Execute one approved milestone at a time using Templates 3–4. Verify, resolve findings and checkpoint
   before resuming the next slice. Parallelize only explicitly approved disjoint work in isolated worktrees
   (`run --schema run --worktree`).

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
Save the returned `task_id`. Send it and `cwd` on updates, plus `milestone` when applicable. Include a brief `summary`,
`event_title` and readable `event_detail` with decisions or evidence. Supply `antigravity_model` only if known.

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
and `codex_fixing` / `review_fix`, then `codex_done` and the next phase. Avoid duplicate events and mid-run updates.
It requests native `--json` JSONL by default, streams readable logs and live hints, and aggregates per-turn token
breakdowns when available. Structured answers are archived as `<run_id>.result.json` for the side-pane viewer.

## 4. Prepare and dispatch

Select a [Task Brief template](references/prompt-templates.md). Include objective, exact files and symbols,
allowed and protected paths, dependencies, technical contract and concrete acceptance commands.
Include the Active Handoff Guardrail in **every** implementation or fix brief. For routine UI work also include this rule.

> Run the targeted typecheck, build, unit tests and static checks available in this project. Do not write or compile
> ad-hoc `swiftc`, WKWebView or headless browser screenshot harnesses or run screenshot loops.

Use shell redirection under `~/.cache/antigravity-codex-bridge/tmp/`. Never use `write_file` for `/tmp/*.md`.
Run the setup and **one** selected dispatch in the same shell so the exit trap removes the brief.
Set `bridge` as above, `repo` to the absolute workspace, `task` to the recorded task ID, `title` to the stable title
and `mode` to the selected mode. Without MCP, choose a unique `--task-id` for a new request and reuse it
across dispatches. Omitting it can attach work to an unrelated recent task.

```bash
brief_dir="$HOME/.cache/antigravity-codex-bridge/tmp"
mkdir -p "$brief_dir" || exit 1
brief="$(mktemp "$brief_dir/brief.XXXXXXXX")" || exit 1
trap 'rm -f "$brief"' EXIT
cat > "$brief" <<'BRIEF'
<ADAPTED TASK BRIEF>
BRIEF
```

**Plan challenge or council.** Use `standard` for Track B or `council` for independent investigation.

```bash
python3 "$bridge" consult --cwd "$repo" --task-id "$task" --title "$title" \
  --collab-mode "$mode" --prompt-file "$brief"
```

**Implementation.** Start a fresh coding session for a new request, post-merge iteration or explicit reset.
Carry only relevant decisions and pointers. Aim for 20K–40K tokens of context across related turns.

```bash
python3 "$bridge" run --schema run --cwd "$repo" --task-id "$task" --title "$title" \
  --collab-mode "$mode" --prompt-file "$brief"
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

- `--no-json` requests the plain-text stream on all four dispatch commands. It does not disable the output schema.
- `run` and `resume` have no schema by default. Pass `--schema run` every time for the
  [run contract](references/schemas/run-output.schema.json). These commands and `consult` accept `--image`.
  Schema options are mutually exclusive. `--output-schema <PATH>` selects a custom contract and `--no-schema`
  disables the default contract. `review` accepts neither a schema nor `--image`.
- Use `run_command` with `WaitMsBeforeAsync: 10000` and `NotificationTimeoutSeconds: 300`.
  When backgrounded, notify the user in one sentence, finish any independent preparation and yield for automatic wakeup.
  Never poll in a loop. On a 300s notification check `manage_task{status}` once and allow progressing work to finish.

## 5. Act on the handoff

Read `next_phase`, `structured_status`, `session_id` and the full `result_file` when present.
Exit 0 alone proves only process success. Check the working tree for partial edits before continuing.

- Nonzero exit or `next_phase: blocked` (including `status: blocked`) takes precedence. Stop automatic dispatch,
  diagnose from logs and the report, record the blocker and escalate with the missing decision or prerequisite.
- Successful `consult` returns to `planning`. Successful `review` returns to `reviewing`.
  For `run` and `resume`, independently review `completed` in `reviewing`. Investigate missing or invalid
  expected output before accepting any result.
- For `next_phase: clarifying`, group related questions into one reply. Cap clarification handoffs at
  **2 per milestone** across all three statuses. On a further request, stop and escalate as `blocked`.

| `structured_status` | Antigravity action |
| --- | --- |
| `need_clarification` | Resolve `questions` by ID from requirements or code. Ask the user and wait if a decision remains. |
| `proposal_deviation` | Compare `deviations` with the agreed contract. Accept or reject within scope. Obtain user approval before any contract change. |
| `need_external_help` | Read each `capability_requests` entry and relay verified evidence using the routes below. |

- `web_search` → use `search_web` for live docs, release notes or issues. Verify source and version, then return the relevant fact and citation.
- `browser_verify` → delegate the live page to the `browser` subagent. Return steps, DOM observations and console errors.
  Attach any captured screenshot with `--image "<SCREENSHOT_PATH>"` on the coding resume.
- `design_decision` → decide within the approved design or ask the user and wait.

Record the resolution via `open_codex_pair` with `phase: "clarifying"`, `event_kind: "clarify"` and
`active_actor: "antigravity"`. Send Template 9 via `resume --phase codex_coding --schema run` to the same
coding session. If essential evidence is unavailable, explain the gap and escalate.

## 6. Verify independently and close

- **Blind checks.** For Track B or core logic, you may prepare 1–3 independent boundary or failure cases
  outside the working tree while Codex works. Keep them unseen until handoff and run them immediately afterward.
- **Audit every implementation and fix.** Inspect `git status`, staged and unstaged diffs and new files.
  Check protected paths, deletions, weakened tests, swallowed errors, security, compatibility and temporary files.
  Independently rerun relevant tests, typecheck, lint and build. Exercise 1–3 adversarial cases.
- **Visual verification.** For user-visible web changes with a live page, use the `browser` subagent to verify
  the interaction, layout and console. Send confirmed defects, DOM evidence and any screenshot via Template 9
  with `resume --phase codex_fixing --schema run --image "<SCREENSHOT_PATH>"`. Recheck after the fix.
- **Review loop.** Log verified findings as `reviewing` / `review`. Use Template 5 with `resume --phase codex_fixing --schema run`.
  Include `file:line`, a minimal reproduction, expected behavior and regression check. Repeat independent verification.
- **Circuit breaker.** At most **3 review-fix rounds per milestone or issue**. Count fixes separately from
  consultations, clarifications and milestone dispatches. Stop earlier after two consecutive non-converging fixes,
  an unapproved contract or architecture change, or an external blocker. Record `blocked` and escalate with evidence.
- **Close.** On verified acceptance, record `done` with relative `changed_files` for actual edits. Report clickable
  `file://` links, independent checks and results, defects resolved, remaining risks and the relevant Codex `session_id`.
