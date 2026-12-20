#!/usr/bin/env bash
# Clones the committed HEAD into a temp directory and runs the documented
# commands there with the mock provider. See docs/TESTING.md.
#   --list      print the steps and exit
#   --keep      keep the temp directory
#   --source D  copy D instead of cloning HEAD (used by tests)
#   --from ID   skip steps before ID (use with --source on a built tree)
set -euo pipefail

STEPS=(
  install typecheck lint docs-check build catalog-check
  seed start-server health chat stop-server reset reseed-hash
  eval-coverage eval bench test clean-tree
)

keep=0; list=0; source_dir=""; from=""
while [ $# -gt 0 ]; do
  case "$1" in
    --list) list=1 ;;
    --keep) keep=1 ;;
    --source) source_dir="${2:?}"; shift ;;
    --from) from="${2:?}"; shift ;;
    *) echo "usage: clean-checkout.sh [--list] [--keep] [--source dir] [--from step]" >&2; exit 2 ;;
  esac
  shift
done

if [ "$list" = 1 ]; then printf '%s\n' "${STEPS[@]}"; exit 0; fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
T="$(mktemp -d)"
server_pid=""
cleanup() {
  if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true; fi
  if [ "$keep" = 1 ]; then echo "kept $T"; else rm -rf "$T"; fi
}
trap cleanup EXIT INT TERM

if [ -n "$source_dir" ]; then
  cp -R "$source_dir" "$T/repo"
else
  if [ -n "$(git -C "$here" status --porcelain)" ]; then
    echo "warning: uncommitted changes are not part of the clone" >&2
  fi
  git clone --quiet --local --no-hardlinks "$here" "$T/repo"
fi
cd "$T/repo"
mkdir -p "$T/home" "$T/data"
port="$(node scripts/ci/clean-checkout-helper.mjs free-port)"

# Scrubbed environment: mock provider only, no inherited ASK_AI_* or ANTHROPIC_*.
scrubbed=(env -i PATH="$PATH" HOME="$T/home" ASK_AI_LLM_PROVIDER=mock ASK_AI_DATA_DIR="$T/data"
  HOST=127.0.0.1 PORT="$port" LOG_LEVEL=info NODE_ENV=test)
run() { "${scrubbed[@]}" "$@"; }

redact() { sed -e "s#$T#\$TMP#g" -e "s#$HOME#~#g" -e 's#sk-ant-[A-Za-z0-9_-]*#[redacted]#g'; }

skipping=0; [ -n "$from" ] && skipping=1
step() {
  local id="$1"; shift
  if [ "$skipping" = 1 ]; then
    if [ "$id" = "$from" ]; then skipping=0; else return 0; fi
  fi
  local start=$SECONDS log="$T/step.log"
  if "$@" >"$log" 2>&1; then
    echo "PASS $id ($((SECONDS - start))s)"
  else
    echo "FAIL $id ($((SECONDS - start))s)"
    tail -n 20 "$log" | redact
    echo "RESULT FAIL"
    exit 1
  fi
}

check_hash() { # first call records the state hash, later calls must match it
  local h; h="$(run node scripts/ci/clean-checkout-helper.mjs state-hash)"
  if [ -f "$T/hash_a" ]; then [ "$(cat "$T/hash_a")" = "$h" ]; else echo "$h" >"$T/hash_a"; fi
}
start_server() {
  # Call env directly (not through run) so $! is the node process, not a subshell.
  "${scrubbed[@]}" node server/dist/main.js >"$T/server.log" 2>&1 &
  server_pid=$!
  run node scripts/ci/clean-checkout-helper.mjs wait-health "$port"
}
stop_server() {
  kill "$server_pid"; wait "$server_pid" 2>/dev/null || true; server_pid=""
}
clean_tree() {
  [ -z "$(git status --porcelain)" ] && git diff --exit-code
}

step install        run npm ci
step typecheck      run npm run typecheck
step lint           run npm run lint
step docs-check     run npm run docs:check
step build          run npm run build
step catalog-check  run npm run catalog:check -- --strict
step seed           bash -c "$(declare -p scrubbed; declare -f run check_hash); port=$port T=$T; run npm run seed && check_hash"
step start-server   start_server
step health         run node scripts/ci/clean-checkout-helper.mjs wait-health "$port"
step chat           run node scripts/ci/clean-checkout-helper.mjs chat "$port"
step stop-server    stop_server
step reset          run npm run reset
step reseed-hash    bash -c "$(declare -p scrubbed; declare -f run check_hash); port=$port T=$T; check_hash && run npm run seed && check_hash"
step eval-coverage  run npm run eval:coverage
step eval           run npm run eval -- --provider mock --out eval-out/clean-checkout
step bench          run npm run bench -- --provider mock --out bench-out/clean-checkout
step test           run npm test
step clean-tree     clean_tree
echo "RESULT PASS"
