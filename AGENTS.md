# codex-pair Project Rules (Deterministic & Lean)

## Mandatory Verification Gate
- **During iteration**: `./scripts/verify.sh --quick` (or `--filter <TestName>` for targeted backend tests).
- **Before handoff**: `./scripts/verify.sh` must exit `0`.
- **If any file under `ui/` changed**: `./scripts/verify.sh --build` must exit `0` so `assets/dashboard.html` is rebuilt and passes CSP checks.
- **Proof required**: Never claim a task is fixed/completed without pasting the actual `verify.sh` summary output (and key test/diff evidence).

## Hard Boundaries
- Preserve uncommitted user edits; never revert or discard unrelated changes.
- `assets/dashboard.html` is built by `ui/build.mjs` and must remain offline/CSP-clean (no external URLs, `localStorage`, `indexedDB`, or `dangerouslySetInnerHTML`).
- Keep `skills/codex-pair/SKILL.md` protocol rules consistent with `server/` and `skills/codex-pair/scripts/codex_bridge.py`.

## Autonomy
- Resolve non-business implementation details by following existing conventions in `server/` and `ui/src/`.
- Only stop to ask the user for business/UX scope decisions, contract/schema breaking changes, or destructive git/workspace actions.
