# Codex Pair (Antigravity Plugin)

**Codex Pair** pairs Antigravity (Architect, Planner & Independent Reviewer) with your local **Codex CLI** (Implementation Engineer), complete with a live right side-pane collaboration stage and a full historical task replay dashboard.

## Features
- **`/codex-pair` Slash Command**:
  - **Track A (Small / Clear Changes)**: Inspects code, dispatches a structured Task Brief to local Codex, runs independent Code Review & edge-case tests, and auto-resumes Codex for fixes if needed.
  - **Track B (Large Features, Refactoring & Upgrades)**: Deeply analyzes the codebase, presents a milestone plan for your approval first, then executes milestone by milestone.
  - **Honors Local Codex Config**: Always uses your `~/.codex/config.toml` default model and reasoning effort unless explicitly overridden.
- **Live Side-Pane Dashboard (`Codex Pair`)**:
  - Auto-opens in the right side pane during `/codex-pair` tasks (also openable anytime from the side pane **"+"** menu or the left sidebar).
  - Visualizes which agent holds the baton, animated dispatch/feedback flow, 5-stage progress bar, live elapsed clock, real-time Codex terminal log stream, and clickable modified files.
- **Full Historical Task Replay**:
  - Archives every round's Task Brief (`prompt.md`), Codex full terminal log (`run.log`), Codex final report (`last.md`), review verdicts, and `session_id` under `~/.cache/antigravity-codex-bridge/` (never polluting your Git repository).
