---
name: codex-pair
description: >-
  Orchestrate dual-agent engineering collaboration between Antigravity (Architect,
  Tech Lead, and Independent Reviewer) and local Codex CLI (Implementation Engineer),
  driving the live Codex Pair side-pane dashboard and archiving full task timelines.
  Trigger whenever the user invokes /codex-pair or asks Antigravity and local Codex
  to collaborate on bug fixes, feature development, refactoring, or upgrades.
---

# Antigravity × Local Codex Collaboration (`/codex-pair`)

Use this runbook whenever `/codex-pair` is invoked or the user asks you to plan, delegate implementation to local Codex CLI, and independently verify the result.

## 1. Core Role Contract

- **Your role (Antigravity)**: Requirement analyst, codebase investigator, architect/planner, Task Brief author, independent code reviewer, and final verifier.
- **Local Codex role**: Dedicated implementation engineer that creates/edits code and tests inside the target workspace via `~/.gemini/config/plugins/codex-pair/skills/codex-pair/scripts/codex_bridge.py`.
- **Strict delegation rule**: Do **not** silently implement or modify production code yourself when this skill is active. Delegate all code authoring, refactoring, bug fixes, and unit test writing to local Codex.
  - **Allowed direct actions for you**: reading/searching files, inspecting `git status`/`git diff`, creating/switching git branches, calling the `open_codex_pair` MCP dashboard tool, writing temporary Task Briefs outside the repo (or user-requested design docs), running builds/tests/linters/independent verification scripts, and committing when appropriate.
  - **Only bypass Codex if**: the user explicitly asks you to edit directly, or `codex_bridge.py check` fails and the user approves a manual fallback.
- **Local defaults.** For a new task, omit `--model` and `--effort` unless the user explicitly requests an override. Inherit the corresponding defaults from `~/.codex/config.toml` and never edit that file.
- **Task-specific reasoning effort.** Accept `/codex-pair --effort <level> ...`, `/codex-pair -e <level> ...`, or an explicit natural-language request such as “Use ultra effort for this task.” Pass the requested level to the bridge for this task only. Examples include `none`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, and `persistent`. Let the installed Codex CLI validate the level. The literal `none` is an explicit level. Use `default` to clear a previous override.

---

## 2. Live Dashboard & Timeline Sync (`open_codex_pair`)

When the `open_codex_pair` MCP tool (from server `codex-pair`) is available in your toolset, call it at each phase transition so the user's **right side-pane Codex Pair dashboard** opens automatically and stays live in real time, and every phase is preserved in the full historical replay:

1. **Start of task (`planning`)**: Call `open_codex_pair` with `start_new_task: true`, `cwd`, `title`, `track`, `phase: "planning"`, `active_actor: "antigravity"`, `summary`, `event_kind: "plan"`, `event_title`, `event_detail`.
2. **Track B plan ready (`awaiting_approval`)**: Call `open_codex_pair` with `phase: "awaiting_approval"`, `active_actor: "user"`, `summary`, `event_kind: "plan"`, `event_title: "落地方案已就绪，等待确认"`, `event_detail` (concise plan summary).
3. **During Codex execution**: `codex_bridge.py run` / `resume` automatically updates live heartbeats (`codex_coding` / `codex_fixing`), streaming terminal logs, and completion records in the shared store — you do NOT need to call `open_codex_pair` mid-run!
4. **Independent Review (`reviewing`)**: After Codex finishes, inspect diff & run tests. If you find issues before calling `resume`, record the review verdict with `open_codex_pair` (`phase: "reviewing"`, `active_actor: "antigravity"`, `event_kind: "review"`, `event_title`, `event_detail` listing exact findings).
5. **Final Acceptance (`done`) or Escalation (`blocked`)**: Call `open_codex_pair` with `phase: "done"` (or `"blocked"`), `active_actor: "idle"` (or `"user"`), `summary`, `changed_files`, `event_kind: "completed"` (or `"blocked"`), `event_title`, `event_detail` (test + adversarial verification summary).

Keep every `event_detail` concise and readable (high-signal bullets, not raw multi-kilobyte dumps).

---

## 3. Task Triage & User Approval Gate

Inspect the relevant codebase first, then classify into **Track A** or **Track B**:

### Track A — Small / Clear Tasks (Execute Directly)
Localized bug fixes, small single-module enhancements, targeted test additions, or narrow cleanups (roughly 1–3 closely related files, clear acceptance criteria, no breaking public API / schema / architecture changes).

1. Read relevant code, tests, and `git status`.
2. Call `open_codex_pair` (`start_new_task: true`, `track: "track_a"`, `phase: "planning"`).
3. Craft a crisp Task Brief. Use `codex_bridge.py run` for a new request. Follow Section 4 for further rounds within this task.
4. Perform mandatory independent review and adversarial verification (Section 6).
5. If issues are found, log review findings and dispatch `codex_bridge.py resume --last --phase codex_fixing` (Section 7).
6. Once verified green, call `open_codex_pair` (`phase: "done"`) and report concisely.

### Track B — Large Features, Refactoring, Upgrades, or Ambiguous Tasks (Plan First → Wait for Approval)
Multi-module features, architectural refactoring, framework/runtime/dependency upgrades, DB/API schema migrations, high-risk concurrency/security work, or underspecified requests.

1. **Deep Discovery**: Inspect architecture, entry points, call sites, dependencies, existing tests, and build/lint commands.
2. **Present Plan & STOP**:
   - Call `open_codex_pair` (`start_new_task: true`, `track: "track_b"`, `phase: "awaiting_approval"`, `active_actor: "user"`).
   - Present a crisp, structured plan covering: Goal & Non-Goals, Design / Migration Strategy (compatibility & rollback), Ordered Milestone Slices (each compilable & testable on its own), Affected Files & Protected Boundaries, Verification Commands, and Open Risks/Decisions.
   - **Stop and wait for user approval before dispatching Codex.**
3. **Milestone Execution Loop** (after approval):
   - Execute one milestone slice at a time (unless parallel disjoint work is explicitly approved via `--worktree` or `/swarm`).
   - Log approval / milestone start via `open_codex_pair`, dispatch Codex, independently review & test, fix via `resume` if needed, and checkpoint before moving to the next milestone.

---

## 4. Multi-Round Context Policy

- **New request or post-merge iteration.** Start a fresh `run` for each new user request, next version after a merge, or explicit request for a clean session, even in the same repository. Carry over only relevant decisions and file pointers. Aim for roughly 20K–40K tokens of context and avoid accumulating 200K+ across tasks.
- **Next milestone within the same task.** Use `resume --last --phase codex_coding` for an approved continuation. Send the next objective, relevant changes since the checkpoint and acceptance checks.
- **Review fixes within the same task.** Use `resume --last --phase codex_fixing` with the specific findings and regression checks. Always specify the phase. Older callers that omit it still default to a fix.
- Check that the latest workspace session belongs to this task before using `--last`. If another task ran in between, replace `--last` with `--session <id>` for the intended conversation.

---

## 5. Pre-Flight, Prompt Crafting & Dispatch

1. **Health check (once per conversation)**:
   ```bash
   python3 ~/.gemini/config/plugins/codex-pair/skills/codex-pair/scripts/codex_bridge.py check
   ```
2. **Git hygiene**:
   - Inspect `git status --short` and branch before dispatching.
   - Never revert or overwrite uncommitted user edits; explicitly list pre-existing dirty files under "Do Not Touch" in the Task Brief.
   - For Track B work on a clean `main`/`master` branch, create a scoped branch (e.g., `feat/<topic>` or `refactor/<topic>`) or confirm branch preference.
   - Write temporary Task Briefs with shell redirection under `~/.cache/antigravity-codex-bridge/tmp/`. Never use `write_file` to write `/tmp/*.md`. This keeps the host's Files Changed panel focused on project edits. Run the following setup and the chosen dispatch command in one shell so the unique brief is removed on exit.
     ```bash
     brief_dir="$HOME/.cache/antigravity-codex-bridge/tmp"
     mkdir -p "$brief_dir"
     brief="$(mktemp "$brief_dir/brief.XXXXXXXX")" || exit 1
     trap 'rm -f "$brief"' EXIT
     cat > "$brief" <<'BRIEF'
     <TASK BRIEF>
     BRIEF
     ```
3. **Craft high-signal Task Briefs** using [prompt-templates.md](./references/prompt-templates.md):
   Every initial brief must include: (1) Objective, (2) Context Pointers (exact files/symbols), (3) Hard Guardrails (allowed vs forbidden paths/deps), (4) Technical Contract, and (5) Definition of Done (exact test/lint/build commands).
   - For routine UI changes, include this instruction in the brief. “Run the targeted typecheck, build, unit tests and static checks available in this project. Do not write or compile ad-hoc `swiftc`, WKWebView or headless browser screenshot harnesses or run screenshot loops.”
4. **Dispatch commands**:
   - Start a new request or post-merge iteration with a fresh session.
     ```bash
     python3 ~/.gemini/config/plugins/codex-pair/skills/codex-pair/scripts/codex_bridge.py run \
       --cwd "<REPO_ABS_PATH>" \
       --title "<SHORT_TASK_TITLE>" \
       --prompt-file "$brief"
     ```
   - Continue the next milestone of this same task in its existing session. Change the phase to `codex_fixing` for review fixes.
     ```bash
     python3 ~/.gemini/config/plugins/codex-pair/skills/codex-pair/scripts/codex_bridge.py resume \
       --cwd "<REPO_ABS_PATH>" \
       --last --phase codex_coding \
       --prompt-file "$brief"
     ```
   - Pass `--task-id <TASK_ID>` if explicitly attaching to a specific task created via `open_codex_pair`.
   - For an explicit effort request, set `effort_override` on `open_codex_pair` and pass `--effort <level>` to `codex_bridge.py run`. For example, `/codex-pair -e xhigh ...` adds `--effort xhigh` to the new task command. Supply `antigravity_model` only when the host reports its name.
   - On `resume`, omit `--effort` to inherit the same task's override. Pass `--effort <level>` to change it or `--effort default` to return this task and later resumes to local config. A fresh task starts with local defaults. Never write overrides to `~/.codex/config.toml`.
   - On default resumes the bridge explicitly passes the configured local effort, if available, to clear any previous session level. When `mcp_servers.node_repl` is configured, the bridge disables it only in the headless CLI child.
5. **Async execution discipline**:
   - Call `run_command` with `WaitMsBeforeAsync: 10000` and `NotificationTimeoutSeconds: 300`.
   - Never poll in a loop; inform the user in 1 concise sentence when backgrounded and end your turn to wait for automatic wakeup.
   - If a 300s notification fires, check `manage_task{status}` once; if active progress is ongoing, let it finish instead of prematurely killing it.

---

## 6. Mandatory Independent Review & Adversarial Verification

After **every** Codex run, never take Codex's self-reported pass on faith:
1. **Diff & Scope Audit**: Inspect `git status` and full `git diff` (plus newly created files). Check for out-of-scope edits, accidental deletions, leftover temp files, weakened/skipped tests, swallowed errors, or security/compatibility regressions.
2. **Independent Execution**: Re-run tests, linter, typechecker, and/or build yourself.
3. **Adversarial Edge-Case Checks**: Verify 1–3 subtle boundary or failure scenarios Codex's own tests might have missed.

---

## 7. Review Loop & Circuit Breaker

- When review uncovers real bugs or spec gaps:
  1. Log findings with `open_codex_pair` (`phase: "reviewing"`, `event_kind: "review"`).
  2. Write a razor-sharp Review Fix Brief (`file:line`, minimal repro, root cause & expected behavior, required regression test) and dispatch `codex_bridge.py resume --cwd "<REPO>" --last --phase codex_fixing --prompt-file "$brief"`.
  3. Re-run full independent verification after Codex completes.
- **Circuit Breaker**: At most **3** automated review-fix rounds per milestone/issue. Stop and escalate clearly to the user (with `open_codex_pair` `phase: "blocked"`) if two consecutive rounds fail to converge, if fixing requires an unapproved contract/architecture change, or if an external blocker occurs.

---

## 8. Final Handoff to User

- Call `open_codex_pair` (`phase: "done"`, `active_actor: "idle"`, `changed_files`, `event_kind: "completed"`).
- Give the user a crisp summary: changed files (clickable `file://` links), independent test & edge-case results, any defects caught and resolved via `resume`, and the recorded Codex `session_id`.
