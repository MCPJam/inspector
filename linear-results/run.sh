#!/usr/bin/env bash
# Audit runner: logs each command verbatim, its exit code, and full output.
CLI_DIR="/Users/prathmesh/inspector/cli"
OUT="/Users/prathmesh/inspector/linear-results"
LOG="$OUT/commands.log"

run() {
  local name="$1"; shift
  echo "" | tee -a "$LOG"
  echo "=== [$name] ===" | tee -a "$LOG"
  echo "\$ $*" | tee -a "$LOG"
  ( cd "$CLI_DIR" && "$@" ) > "$OUT/raw/$name.json" 2> "$OUT/logs/$name.err"
  local rc=$?
  echo "exit_code=$rc" | tee -a "$LOG"
  echo "stdout_bytes=$(wc -c < "$OUT/raw/$name.json" | tr -d ' ')  stderr_bytes=$(wc -c < "$OUT/logs/$name.err" | tr -d ' ')" | tee -a "$LOG"
  return 0
}
