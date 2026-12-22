#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

QUICK=0
RUN_BUILD=0
SKIP_BRIDGE=0
TEST_FILTER=""

usage() {
  cat <<'EOF'
Usage: ./scripts/verify.sh [options]

Options:
  --quick            Fast inner-loop check (skip 137 backend tests)
  --build            Also run UI production build (regenerates assets/dashboard.html)
  --filter <pattern> Run targeted backend unittest (e.g. WorktreeTests or test_concurrent_workers)
  --skip-bridge      Skip local Codex CLI bridge health check
  -h, --help         Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --quick) QUICK=1; shift ;;
    --build) RUN_BUILD=1; shift ;;
    --skip-bridge) SKIP_BRIDGE=1; shift ;;
    --filter)
      [[ $# -ge 2 ]] || { echo "Error: --filter requires an argument" >&2; exit 2; }
      TEST_FILTER="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 2 ;;
  esac
done

START_TS="$(date +%s)"
step() { echo ""; echo "==> $1"; }

step "[1/5] Python syntax & JSON schema/config validation"
python3 - <<'PY'
import ast, glob, json, pathlib, sys

py_files = sorted(glob.glob("server/*.py") + glob.glob("skills/codex-pair/scripts/*.py"))
if not py_files:
    sys.exit("No Python files found")
for p in py_files:
    ast.parse(pathlib.Path(p).read_text(encoding="utf-8"), filename=p)

json_files = sorted(
    ["plugin.json", "mcp_config.json", "ui/package.json", "ui/tsconfig.json"]
    + glob.glob("skills/codex-pair/references/schemas/*.json")
)
for p in json_files:
    json.loads(pathlib.Path(p).read_text(encoding="utf-8"))

print(f"OK: {len(py_files)} Python files parsed, {len(json_files)} JSON files validated.")
PY

step "[2/5] UI TypeScript typecheck"
(cd "$ROOT/ui" && npm run --silent typecheck)
echo "OK: tsc --noEmit passed."

step "[3/5] UI bundle & CSP guardrail check"
if [[ "$RUN_BUILD" -eq 1 ]]; then
  (cd "$ROOT/ui" && npm run --silent build)
else
  python3 - <<'PY'
import pathlib, re, sys

p = pathlib.Path("assets/dashboard.html")
if not p.is_file():
    sys.exit("Missing assets/dashboard.html (run with --build)")
html = p.read_text(encoding="utf-8")
if re.search(r"dangerouslySetInnerHTML|localStorage|indexedDB|<script\b[^>]*\bsrc=|<link\b|https?://", html, re.I):
    sys.exit("FAIL: assets/dashboard.html contains forbidden API or external resource")
if "Content-Security-Policy" not in html:
    sys.exit("FAIL: assets/dashboard.html missing Content-Security-Policy header")
print(f"OK: assets/dashboard.html CSP check passed ({p.stat().st_size / 1024:.1f} KiB). Use --build if ui/ changed.")
PY
fi

step "[4/5] Backend automated tests"
if [[ "$QUICK" -eq 1 ]]; then
  echo "SKIP: --quick mode enabled (run without --quick before final handoff)."
elif [[ -n "$TEST_FILTER" ]]; then
  python3 -m unittest -k "$TEST_FILTER" server/test_backend.py
else
  python3 -m unittest discover -s server -p 'test_*.py'
fi

step "[5/5] Local Codex CLI bridge health check"
if [[ "$SKIP_BRIDGE" -eq 1 ]]; then
  echo "SKIP: --skip-bridge enabled."
else
  python3 "$ROOT/skills/codex-pair/scripts/codex_bridge.py" check
fi

ELAPSED="$(( $(date +%s) - START_TS ))"
echo ""
echo "=========================================="
echo "ALL VERIFICATION CHECKS PASSED (${ELAPSED}s)"
echo "=========================================="
