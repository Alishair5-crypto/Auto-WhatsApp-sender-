#!/usr/bin/env bash
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
LOG_DIR="${VERIFY_LOG_DIR:-${TMPDIR:-/tmp}/auto-whatsapp-verify-$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$LOG_DIR"

PASS_COUNT=0
FAIL_COUNT=0
declare -a RESULTS=()

run_step() {
  local name="$1"
  local log_file="$LOG_DIR/$(printf '%s' "$name" | tr ' /' '__').log"
  shift
  echo
  echo "=== VERIFY STEP: $name ==="
  if "$@" >"$log_file" 2>&1; then
    cat "$log_file"
    echo "[PASS] $name"
    PASS_COUNT=$((PASS_COUNT + 1))
    RESULTS+=("PASS | $name")
  else
    local status=$?
    cat "$log_file"
    echo "[FAIL] $name (exit $status)"
    FAIL_COUNT=$((FAIL_COUNT + 1))
    RESULTS+=("FAIL | $name | exit $status | $log_file")
  fi
}

npm_ci_step() {
  cd "$BACKEND_DIR"
  if [[ ! -f package-lock.json ]]; then
    echo "[INFO] No package-lock.json exists; generating one before npm ci."
    npm install --package-lock-only --ignore-scripts --no-audit --no-fund || return $?
    echo "[INFO] Generated backend/package-lock.json; preserve and commit it after dependency review."
  fi
  npm ci
}

build_step() { cd "$BACKEND_DIR" && npm run build; }
node_tests_step() { cd "$BACKEND_DIR" && npm test; }
playwright_step() {
  cd "$BACKEND_DIR" &&
    npx playwright install --with-deps chromium &&
    npm run test:e2e
}
audit_step() { cd "$BACKEND_DIR" && npm audit --audit-level=high; }

echo "Auto WhatsApp Sender — Oracle VM verification"
echo "Repository: $ROOT_DIR"
echo "Logs: $LOG_DIR"

run_step "npm ci" npm_ci_step
run_step "build" build_step
run_step "Node tests" node_tests_step
run_step "Playwright e2e" playwright_step
run_step "npm audit" audit_step

echo
echo "=== VERIFY SUMMARY ==="
printf '%s\n' "${RESULTS[@]}"
echo "PASS: $PASS_COUNT"
echo "FAIL: $FAIL_COUNT"
echo "TOTAL: $((PASS_COUNT + FAIL_COUNT))"
echo "LOG_DIR: $LOG_DIR"

if (( FAIL_COUNT > 0 )); then
  echo "[VERIFY FAILED]"
  exit 1
fi

echo "[VERIFY PASSED]"
