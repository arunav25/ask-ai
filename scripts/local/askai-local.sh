#!/usr/bin/env bash
# Ask AI host-side local runtime: persistent master app, PR previews and a deploy watcher.
# Independent of SuperPlane runners. See docs/LOCAL_SETUP.md and docs/DEPLOYMENT.md.
#
# Layout (ASK_AI_LOCAL_HOME, default ~/.ask-ai-local):
#   bin/askai-local.sh        stable copy of this script (used by launchd)
#   config.env                tool settings (ports, repo, node, watcher)
#   app.env                   extra app env for master/preview (optional; e.g. a real LLM provider)
#   repo.git                  bare mirror of the GitHub repository (never your working copy)
#   releases/<sha>/           built master releases (git worktrees)
#   current -> releases/<sha> release served on MASTER_PORT
#   previews/pr-<n>-<sha>/    built PR previews
#   data/master               persistent data of the master app (never reset by this tool)
#   data/preview/pr-<n>       PR preview data
#   data/candidate            scratch copy used to test a release against master data
#   backups/<ts>-<sha>/       master data backups taken before each switch
#   state/                    deployed.json, preview.json, watcher state, lock
#   logs/                     master.log, preview.log, deploy.log, watcher.log
#   launchd/                  generated LaunchAgent plists
set -uo pipefail

HOME_DIR="${ASK_AI_LOCAL_HOME:-$HOME/.ask-ai-local}"
LABEL_PREFIX="dev.askai.local"
UID_N="$(id -u)"
SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"

# ---------- defaults (overridable in config.env) ----------
REPO_SLUG="arunav25/ask-ai"
BRANCH="master"
HOST="127.0.0.1"
MASTER_PORT=3000
PREVIEW_PORT=3100
CANDIDATE_PORT=3090
WATCH_INTERVAL=90          # seconds between watcher ticks
WATCH_PREVIEWS=1           # 1 = watcher also previews the newest trusted open PR
MAX_ATTEMPTS_PER_SHA=3     # bounded retries per commit before the watcher gives up on it
NODE_BIN="$(command -v node || true)"
NPM_BIN="$(command -v npm || true)"
GH_BIN="$(command -v gh || true)"
GIT_BIN="$(command -v git || true)"
RUN_TESTS=1                # run typecheck/lint/test before deploying (keep on)
KEEP_RELEASES=5
[ -f "$HOME_DIR/config.env" ] && . "$HOME_DIR/config.env"

STATE="$HOME_DIR/state"; LOGS="$HOME_DIR/logs"; DATA="$HOME_DIR/data"
export PATH="$(dirname "${NODE_BIN:-/usr/bin/node}"):$(dirname "${GH_BIN:-/usr/bin/gh}"):/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

log()  { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*"; }
die()  { log "ERROR: $*" >&2; exit 1; }
need_setup() { [ -d "$HOME_DIR/repo.git" ] || die "Run setup first: npm run local:setup"; }

git_r() { "$GIT_BIN" --git-dir="$HOME_DIR/repo.git" -c credential.helper= -c "credential.helper=!$GH_BIN auth git-credential" "$@"; }

json_get() { # file key
  [ -f "$1" ] && "$NODE_BIN" -e 'try{const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=j[process.argv[2]];process.stdout.write(v==null?"":String(v))}catch{}' "$1" "$2"
}
json_write() { # file k=v ...
  local f="$1"; shift
  "$NODE_BIN" -e 'const o={};for(const a of process.argv.slice(2)){const i=a.indexOf("=");o[a.slice(0,i)]=a.slice(i+1)}require("fs").writeFileSync(process.argv[1]+".tmp",JSON.stringify(o,null,2)+"\n");require("fs").renameSync(process.argv[1]+".tmp",process.argv[1])' "$f" "$@"
}

# Who listens on a port (pid), empty if free.
port_pid() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | head -1; }

lock() {   # mkdir lock with stale detection; one deploy/preview at a time
  local l="$STATE/lock" i=0
  while ! mkdir "$l" 2>/dev/null; do
    local holder; holder="$(cat "$l/pid" 2>/dev/null || true)"
    if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then log "Removing stale lock from pid $holder"; rm -rf "$l"; continue; fi
    i=$((i+1)); [ "$i" -ge "${1:-0}" ] && return 1; sleep 5
  done
  echo $$ > "$l/pid"; trap 'rm -rf "$STATE/lock"' EXIT
}

check_node() {
  local want have dir="$1"
  [ -f "$dir/.nvmrc" ] || return 0
  want="$(tr -d 'v \n' < "$dir/.nvmrc" | cut -d. -f1)"; have="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
  [ "$want" = "$have" ] || log "WARNING: .nvmrc wants Node $want, running Node $have ($NODE_BIN). Set NODE_BIN in $HOME_DIR/config.env to match."
}

has_script() { "$NODE_BIN" -e "process.exit(require('$1/package.json').scripts?.['$2'] ? 0 : 1)" 2>/dev/null; }

health_ok() { # port -> 0 when /health returns {"status":"ok"} and / serves HTML
  local port="$1" body
  body="$(curl -fsS --max-time 5 "http://$HOST:$port/health" 2>/dev/null)" || return 1
  printf '%s' "$body" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.exit(JSON.parse(s).status==="ok"?0:1)}catch{process.exit(1)}})' || return 1
  curl -fsS --max-time 5 "http://$HOST:$port/" 2>/dev/null | grep -qi '<html\|<div id="app"' || return 1
}
wait_healthy() { # port [seconds] [pid]: stops early when the given server pid dies
  local i; for i in $(seq 1 "${2:-60}"); do
    health_ok "$1" && return 0
    [ -n "${3:-}" ] && ! kill -0 "$3" 2>/dev/null && return 1
    sleep 1
  done; return 1
}

# ---------- launchd ----------
plist_path() { echo "$HOME_DIR/launchd/$LABEL_PREFIX.$1.plist"; }
write_plist() { # name keepalive(true|false) interval(or empty) args...
  local name="$1" keep="$2" interval="$3"; shift 3
  local p; p="$(plist_path "$name")"; mkdir -p "$HOME_DIR/launchd"
  {
    echo '<?xml version="1.0" encoding="UTF-8"?>'
    echo '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
    echo '<plist version="1.0"><dict>'
    echo "<key>Label</key><string>$LABEL_PREFIX.$name</string>"
    echo '<key>ProgramArguments</key><array>'
    local a; for a in "$@"; do printf '<string>%s</string>\n' "$a"; done
    echo '</array>'
    echo "<key>EnvironmentVariables</key><dict><key>ASK_AI_LOCAL_HOME</key><string>$HOME_DIR</string><key>PATH</key><string>$PATH</string></dict>"
    echo "<key>StandardOutPath</key><string>$LOGS/$name.log</string><key>StandardErrorPath</key><string>$LOGS/$name.log</string>"
    echo '<key>RunAtLoad</key><true/>'
    [ "$keep" = true ] && echo '<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ThrottleInterval</key><integer>10</integer>'
    [ -n "$interval" ] && echo "<key>StartInterval</key><integer>$interval</integer>"
    echo '</dict></plist>'
  } > "$p"
}
svc_loaded() { launchctl print "gui/$UID_N/$LABEL_PREFIX.$1" >/dev/null 2>&1; }
svc_stop() { # bootout is asynchronous: wait until the job is gone
  local i
  svc_loaded "$1" || return 0
  launchctl bootout "gui/$UID_N/$LABEL_PREFIX.$1" 2>/dev/null
  for i in $(seq 1 30); do svc_loaded "$1" || return 0; sleep 1; done
  log "WARNING: $LABEL_PREFIX.$1 still loaded after 30s"
}
svc_start() { # name [port]: restart a job, waiting for its port to be released first
  local i
  svc_stop "$1"
  if [ -n "${2:-}" ]; then for i in $(seq 1 30); do [ -z "$(port_pid "$2")" ] && break; sleep 1; done; fi
  for i in 1 2 3 4 5; do launchctl bootstrap "gui/$UID_N" "$(plist_path "$1")" 2>/dev/null && return 0; sleep 2; done
  log "ERROR: launchctl bootstrap failed for $LABEL_PREFIX.$1"; return 1
}

# serve <name> <dir> <port> <datadir>: foreground server used by the LaunchAgents
cmd_serve() {
  local name="$1" dir="$2" port="$3" data="$4"
  cd "$dir" || exit 1
  mkdir -p "$data"
  set -a; [ -f "$HOME_DIR/app.env" ] && . "$HOME_DIR/app.env"; set +a
  export NODE_ENV=production HOST="$HOST" PORT="$port" ASK_AI_DATA_DIR="$data"
  export ASK_AI_LLM_PROVIDER="${ASK_AI_LLM_PROVIDER:-mock}"
  log "serve $name: $(git rev-parse --short HEAD 2>/dev/null) on http://$HOST:$port provider=$ASK_AI_LLM_PROVIDER data=$data"
  exec "$NPM_BIN" start
}

start_master_svc() {
  local p; p="$(port_pid "$MASTER_PORT")"
  if [ -n "$p" ] && ! svc_loaded master; then die "Port $MASTER_PORT is used by pid $p (not ours). Free it or set MASTER_PORT in $HOME_DIR/config.env."; fi
  write_plist master true "" /bin/bash "$HOME_DIR/bin/askai-local.sh" serve master "$HOME_DIR/current" "$MASTER_PORT" "$DATA/master"
  svc_start master "$MASTER_PORT"
}

# ---------- commands ----------
cmd_setup() {
  mkdir -p "$HOME_DIR"/{bin,releases,previews,backups,launchd} "$STATE" "$LOGS" "$DATA"/{master,preview,candidate,eval}
  [ -x "$NODE_BIN" ] && [ -x "$NPM_BIN" ] && [ -x "$GH_BIN" ] && [ -x "$GIT_BIN" ] || die "node, npm, gh and git are required."
  if [ ! -f "$HOME_DIR/config.env" ]; then
    cat > "$HOME_DIR/config.env" <<EOF
# Ask AI local runtime settings. Edit, then: npm run local:restart
REPO_SLUG="$REPO_SLUG"
BRANCH="$BRANCH"
HOST="127.0.0.1"          # loopback only; do not expose publicly
MASTER_PORT=$MASTER_PORT
PREVIEW_PORT=$PREVIEW_PORT
CANDIDATE_PORT=$CANDIDATE_PORT
WATCH_INTERVAL=$WATCH_INTERVAL
WATCH_PREVIEWS=$WATCH_PREVIEWS
MAX_ATTEMPTS_PER_SHA=$MAX_ATTEMPTS_PER_SHA
NODE_BIN="$NODE_BIN"
NPM_BIN="$NPM_BIN"
GH_BIN="$GH_BIN"
GIT_BIN="$GIT_BIN"
EOF
  fi
  [ -f "$HOME_DIR/app.env" ] || printf '%s\n' '# Extra env for the local master and preview apps. Defaults to the offline mock provider.' \
    '# Real provider keys go here only (never in the repo). Live model calls cost money.' 'ASK_AI_LLM_PROVIDER=mock' > "$HOME_DIR/app.env"
  chmod 600 "$HOME_DIR/app.env"
  cp "$SELF" "$HOME_DIR/bin/askai-local.sh"; chmod +x "$HOME_DIR/bin/askai-local.sh"
  if [ ! -d "$HOME_DIR/repo.git" ]; then
    "$GIT_BIN" clone -q --bare "https://github.com/$REPO_SLUG.git" "$HOME_DIR/repo.git" \
      -c credential.helper= -c "credential.helper=!$GH_BIN auth git-credential" || die "Could not clone $REPO_SLUG"
  fi
  git_r config remote.origin.fetch "+refs/heads/*:refs/remotes/origin/*"
  git_r fetch -q --prune origin || die "fetch failed"
  log "Setup done in $HOME_DIR. Next: npm run local:deploy (builds and serves $BRANCH on http://$HOST:$MASTER_PORT)."
}

# deploy [sha]: build, test and switch the master app to origin/BRANCH (or sha), with rollback.
cmd_deploy() {
  need_setup; mkdir -p "$STATE" "$LOGS"
  lock 60 || die "Another deploy or preview is running."
  git_r fetch -q --prune origin || die "fetch failed (offline or GitHub unavailable); current release keeps running"
  local sha="${1:-$(git_r rev-parse "origin/$BRANCH")}"
  sha="$(git_r rev-parse "$sha^{commit}")" || die "Unknown commit $1"
  git_r merge-base --is-ancestor "$sha" "origin/$BRANCH" || die "$sha is not on $BRANCH; only $BRANCH commits are deployed to :$MASTER_PORT"
  local prev; prev="$(json_get "$STATE/deployed.json" sha)"
  if [ "$sha" = "$prev" ] && [ "${FORCE:-0}" != 1 ] && svc_loaded master && health_ok "$MASTER_PORT"; then log "Already serving ${sha:0:7}"; return 0; fi
  local rel="$HOME_DIR/releases/$sha" ok=1 why=""
  log "Deploying ${sha:0:7} (previous: ${prev:0:7})"
  if [ ! -f "$rel/.askai-built" ]; then
    rm -rf "$rel"; git_r worktree prune
    git_r worktree add -q --detach "$rel" "$sha" || die "worktree failed"
    check_node "$rel"
    build_and_test "$rel" "$DATA/candidate-test" "$LOGS/deploy-${sha:0:7}.log" || { ok=0; why="build or tests failed (see $LOGS/deploy-${sha:0:7}.log)"; }
    [ "$ok" = 1 ] && touch "$rel/.askai-built"
  fi
  # Candidate run against a COPY of master data: proves migrations and boot work before switching.
  if [ "$ok" = 1 ]; then
    rm -rf "$DATA/candidate"; cp -Rp "$DATA/master" "$DATA/candidate"
    [ -n "$(port_pid "$CANDIDATE_PORT")" ] && { ok=0; why="candidate port $CANDIDATE_PORT is busy"; }
  fi
  if [ "$ok" = 1 ]; then
    ( cmd_serve candidate "$rel" "$CANDIDATE_PORT" "$DATA/candidate" ) > "$LOGS/candidate.log" 2>&1 &
    local cpid=$!
    wait_healthy "$CANDIDATE_PORT" 90 "$cpid" || { ok=0; why="candidate did not become healthy (see $LOGS/candidate.log)"; }
    kill "$cpid" 2>/dev/null; wait "$cpid" 2>/dev/null
    local lp; lp="$(port_pid "$CANDIDATE_PORT")"; [ -n "$lp" ] && kill "$lp" 2>/dev/null  # npm child of our candidate only
  fi
  if [ "$ok" != 1 ]; then
    record_attempt "$sha" "failed" "$why"
    die "Deploy of ${sha:0:7} failed: $why. Still serving ${prev:0:7}."
  fi
  # Switch: back up data, repoint current, restart, verify; roll back on failure.
  local ts; ts="$(date +%Y%m%d-%H%M%S)"; local bak="$HOME_DIR/backups/$ts-${sha:0:7}"
  cp -Rp "$DATA/master" "$bak"
  local before; before="$(find "$DATA/master" -type f | wc -l | tr -d ' ')"
  local oldcur; oldcur="$(readlink "$HOME_DIR/current" 2>/dev/null || true)"
  ln -sfn "$rel" "$HOME_DIR/current"
  start_master_svc
  if wait_healthy "$MASTER_PORT" 90 && [ "$(find "$DATA/master" -type f | wc -l | tr -d ' ')" -ge "$before" ]; then
    json_write "$STATE/deployed.json" sha="$sha" deployed_at="$(date -u +%FT%TZ)" previous="$prev" backup="$bak" url="http://$HOST:$MASTER_PORT"
    record_attempt "$sha" "deployed" ""
    prune_releases
    log "Deployed ${sha:0:7} on http://$HOST:$MASTER_PORT (data backup: $bak)"
  else
    log "New release failed after switch; rolling back"
    svc_stop master
    rm -rf "$DATA/master"; cp -Rp "$bak" "$DATA/master"
    if [ -n "$oldcur" ]; then ln -sfn "$oldcur" "$HOME_DIR/current"; start_master_svc; wait_healthy "$MASTER_PORT" 90 && log "Rolled back to ${prev:0:7}"; else rm -f "$HOME_DIR/current"; fi
    record_attempt "$sha" "failed" "unhealthy after switch (see $LOGS/master.log)"
    die "Deploy of ${sha:0:7} failed after switch; restored previous release and data."
  fi
}

build_and_test() { # dir testdata logfile
  local dir="$1" tdata="$2" lf="$3"
  ( set -e; cd "$dir"
    export ASK_AI_LLM_PROVIDER=mock
    for s in typecheck build test; do has_script "$dir" "$s" || { echo "missing npm script: $s"; exit 1; }; done
    "$NPM_BIN" ci
    "$NPM_BIN" run typecheck
    has_script "$dir" lint && "$NPM_BIN" run lint
    "$NPM_BIN" run build
    if [ "$RUN_TESTS" = 1 ]; then rm -rf "$tdata"; mkdir -p "$tdata"; ASK_AI_DATA_DIR="$tdata" "$NPM_BIN" test; fi
  ) > "$lf" 2>&1
}

record_attempt() { # sha result reason
  local f="$STATE/attempts-$1"; local n; n="$(cat "$f" 2>/dev/null | head -1 || echo 0)"; n="${n:-0}"
  if [ "$2" = deployed ]; then rm -f "$f"; else echo $((n+1)) > "$f"; echo "$3" >> "$f"; fi
  json_write "$STATE/last-attempt.json" sha="$1" result="$2" reason="$3" at="$(date -u +%FT%TZ)"
}

prune_releases() {
  local cur; cur="$(basename "$(readlink "$HOME_DIR/current")")"
  ls -1t "$HOME_DIR/releases" 2>/dev/null | grep -v "^$cur$" | tail -n +"$KEEP_RELEASES" | while read -r d; do
    git_r worktree remove --force "$HOME_DIR/releases/$d" 2>/dev/null || rm -rf "$HOME_DIR/releases/$d"
  done
  git_r worktree prune
  ls -1t "$HOME_DIR/backups" 2>/dev/null | tail -n +11 | while read -r d; do rm -rf "$HOME_DIR/backups/$d"; done
}

# preview <pr-number>: build and serve a TRUSTED PR head on PREVIEW_PORT.
cmd_preview() {
  need_setup
  local pr="${1:-}"; [ -n "$pr" ] || die "usage: preview <pr-number>"
  local info; info="$("$GH_BIN" pr view "$pr" -R "$REPO_SLUG" --json headRefOid,headRepositoryOwner,headRepository,isCrossRepository,author,state,url 2>/dev/null)" || die "Cannot read PR #$pr"
  local sha cross owner state url
  sha="$(printf '%s' "$info" | jq -r .headRefOid)"; cross="$(printf '%s' "$info" | jq -r .isCrossRepository)"
  owner="$(printf '%s' "$info" | jq -r .headRepositoryOwner.login)"; state="$(printf '%s' "$info" | jq -r .state)"; url="$(printf '%s' "$info" | jq -r .url)"
  # Only same-repository PRs owned by the repository owner run locally (no fork code on this Mac).
  [ "$cross" = false ] && [ "$owner" = "${REPO_SLUG%%/*}" ] || die "PR #$pr is not a trusted same-repository PR; refusing to run it locally."
  local cur; cur="$(json_get "$STATE/preview.json" sha)"
  if [ "$cur" = "$sha" ] && [ "${FORCE:-0}" != 1 ] && svc_loaded preview && health_ok "$PREVIEW_PORT"; then log "Preview of #$pr already at ${sha:0:7}"; return 0; fi
  lock 60 || die "Another deploy or preview is running."
  git_r fetch -q origin "pull/$pr/head:refs/pull/$pr" || git_r fetch -q origin "$sha" || die "fetch failed"
  local dir="$HOME_DIR/previews/pr-$pr-$sha" lf="$LOGS/preview-$pr-${sha:0:7}.log"
  if [ ! -f "$dir/.askai-built" ]; then
    rm -rf "$dir"; git_r worktree prune; git_r worktree add -q --detach "$dir" "$sha" || die "worktree failed"
    check_node "$dir"
    build_and_test "$dir" "$DATA/preview-test" "$lf" || { record_attempt "$sha" failed "preview build/tests failed"; json_write "$STATE/preview.json" pr="$pr" sha="$sha" status="failed" log="$lf" url="$url"; die "Preview build or tests failed for #$pr at ${sha:0:7}: $lf"; }
    touch "$dir/.askai-built"
  fi
  local p; p="$(port_pid "$PREVIEW_PORT")"
  if [ -n "$p" ] && ! svc_loaded preview; then die "Port $PREVIEW_PORT is used by pid $p (not ours)."; fi
  local pdata="$DATA/preview/pr-$pr"; mkdir -p "$pdata"
  if [ -z "$(ls -A "$pdata" 2>/dev/null)" ] && has_script "$dir" seed; then ( cd "$dir" && ASK_AI_DATA_DIR="$pdata" ASK_AI_LLM_PROVIDER=mock "$NPM_BIN" run seed ) >> "$lf" 2>&1; fi
  write_plist preview true "" /bin/bash "$HOME_DIR/bin/askai-local.sh" serve preview "$dir" "$PREVIEW_PORT" "$pdata"
  svc_start preview "$PREVIEW_PORT"
  if ! wait_healthy "$PREVIEW_PORT" 90; then
    json_write "$STATE/preview.json" pr="$pr" sha="$sha" status="unhealthy" log="$LOGS/preview.log" url="$url"
    record_attempt "$sha" failed "preview unhealthy"
    die "Preview #$pr ${sha:0:7} is not healthy; see $LOGS/preview.log"
  fi
  local e2e="skipped (no test:e2e script)"
  if has_script "$dir" test:e2e; then
    if ( cd "$dir" && BASE_URL="http://$HOST:$PREVIEW_PORT" "$NPM_BIN" run test:e2e ) >> "$lf" 2>&1; then e2e="passed"; else e2e="FAILED (see $lf)"; fi
  fi
  json_write "$STATE/preview.json" pr="$pr" sha="$sha" status="running" e2e="$e2e" log="$lf" url="$url" preview="http://$HOST:$PREVIEW_PORT" at="$(date -u +%FT%TZ)"
  record_attempt "$sha" deployed ""
  log "Preview of PR #$pr (${sha:0:7}) on http://$HOST:$PREVIEW_PORT — browser e2e: $e2e"
}

# reconcile: one watcher tick. Deploys new master commits and previews the newest trusted PR.
cmd_reconcile() {
  [ -f "$HOME_DIR/WATCH_DISABLED" ] && { log "watcher disabled"; return 0; }
  need_setup
  [ -d "$STATE/lock" ] && kill -0 "$(cat "$STATE/lock/pid" 2>/dev/null)" 2>/dev/null && { log "busy"; return 0; }
  local remote; remote="$(git_r ls-remote origin "refs/heads/$BRANCH" 2>/dev/null | cut -f1)"
  [ -n "$remote" ] || { log "GitHub unreachable; will retry next tick"; return 0; }
  local cur; cur="$(json_get "$STATE/deployed.json" sha)"
  if [ "$remote" != "$cur" ]; then
    local n; n="$(head -1 "$STATE/attempts-$remote" 2>/dev/null || echo 0)"
    if [ "${n:-0}" -ge "$MAX_ATTEMPTS_PER_SHA" ]; then log "master ${remote:0:7} failed $n times; skipping until a manual: npm run local:deploy"
    else ( cmd_deploy "$remote" ) || log "deploy attempt failed"; fi
  fi
  if [ "$WATCH_PREVIEWS" = 1 ]; then
    local pr; pr="$("$GH_BIN" pr list -R "$REPO_SLUG" --state open --base "$BRANCH" --json number,isCrossRepository,headRepositoryOwner,updatedAt \
      --jq "[.[] | select(.isCrossRepository==false and .headRepositoryOwner.login==\"${REPO_SLUG%%/*}\")] | sort_by(.updatedAt) | last | .number // empty" 2>/dev/null)"
    if [ -n "$pr" ]; then
      local head; head="$("$GH_BIN" pr view "$pr" -R "$REPO_SLUG" --json headRefOid --jq .headRefOid 2>/dev/null)"
      local n; n="$(head -1 "$STATE/attempts-$head" 2>/dev/null || echo 0)"
      if [ -n "$head" ] && [ "$head" != "$(json_get "$STATE/preview.json" sha)" ] && [ "${n:-0}" -lt "$MAX_ATTEMPTS_PER_SHA" ]; then ( cmd_preview "$pr" ) || log "preview attempt failed"; fi
    fi
  fi
}

cmd_start() {
  need_setup
  if [ -L "$HOME_DIR/current" ]; then start_master_svc; wait_healthy "$MASTER_PORT" 60 && log "Master on http://$HOST:$MASTER_PORT" || log "Master started but not healthy yet; see npm run local:logs"
  else log "Nothing deployed yet; running a deploy"; cmd_deploy || return 1; fi
  [ -f "$(plist_path preview)" ] && svc_start preview
  cmd_watch on
}
cmd_stop() { svc_stop watcher; svc_stop preview; svc_stop master; log "Stopped master, preview and watcher (data kept)."; }
cmd_restart() { cmd_stop; cp "$SELF" "$HOME_DIR/bin/askai-local.sh" 2>/dev/null; cmd_start; }

cmd_watch() {
  case "${1:-on}" in
    on)  rm -f "$HOME_DIR/WATCH_DISABLED"
         write_plist watcher false "$WATCH_INTERVAL" /bin/bash "$HOME_DIR/bin/askai-local.sh" reconcile
         svc_start watcher; log "Watcher on (every ${WATCH_INTERVAL}s)";;
    off) touch "$HOME_DIR/WATCH_DISABLED"; svc_stop watcher; log "Watcher off";;
    *) die "usage: watch on|off";;
  esac
}

# autostart on|off: opt-in start at login by linking the plists into ~/Library/LaunchAgents.
cmd_autostart() {
  local n
  for n in master preview watcher; do
    local src; src="$(plist_path "$n")"; local dst="$HOME/Library/LaunchAgents/$LABEL_PREFIX.$n.plist"
    case "${1:-}" in
      on)  [ -f "$src" ] && cp "$src" "$dst";;
      off) rm -f "$dst";;
      *) die "usage: autostart on|off";;
    esac
  done
  log "Autostart at login: ${1}"
}

cmd_status() {
  local d; d="$STATE/deployed.json"
  echo "Ask AI local runtime ($HOME_DIR)"
  printf '  master   http://%s:%s  %s  sha=%s deployed=%s\n' "$HOST" "$MASTER_PORT" "$(health_ok "$MASTER_PORT" && echo healthy || echo DOWN)" "$(json_get "$d" sha | cut -c1-7)" "$(json_get "$d" deployed_at)"
  printf '  preview  http://%s:%s  %s  pr=#%s sha=%s e2e=%s\n' "$HOST" "$PREVIEW_PORT" "$(health_ok "$PREVIEW_PORT" && echo healthy || echo down)" "$(json_get "$STATE/preview.json" pr)" "$(json_get "$STATE/preview.json" sha | cut -c1-7)" "$(json_get "$STATE/preview.json" e2e)"
  printf '  watcher  %s%s\n' "$(svc_loaded watcher && echo loaded || echo off)" "$([ -f "$HOME_DIR/WATCH_DISABLED" ] && echo ' (disabled)')"
  printf '  last attempt: %s %s %s\n' "$(json_get "$STATE/last-attempt.json" sha | cut -c1-7)" "$(json_get "$STATE/last-attempt.json" result)" "$(json_get "$STATE/last-attempt.json" reason)"
  printf '  autostart: %s\n' "$([ -f "$HOME/Library/LaunchAgents/$LABEL_PREFIX.master.plist" ] && echo on || echo off)"
}

cmd_logs() { local n="${1:-master}"; tail -n "${LINES:-100}" -f "$LOGS/$n.log"; }

cmd_verify() {
  local port="${1:-$MASTER_PORT}" rc=0
  health_ok "$port" && log "OK  http://$HOST:$port/health and / (chat page)" || { log "FAIL http://$HOST:$port"; rc=1; }
  curl -fsS "http://$HOST:$port/health" 2>/dev/null; echo
  local sha; sha="$(json_get "$STATE/deployed.json" sha)"; [ "$port" = "$MASTER_PORT" ] && [ -n "$sha" ] && log "deployed commit ${sha:0:7}"
  return $rc
}

case "${1:-}" in
  setup) cmd_setup;;
  start) cmd_start;;
  stop) cmd_stop;;
  restart) cmd_restart;;
  status) cmd_status;;
  logs) shift; cmd_logs "$@";;
  deploy) shift; cmd_deploy "$@";;
  preview) shift; cmd_preview "$@";;
  verify) shift; cmd_verify "$@";;
  reconcile) cmd_reconcile >> "$LOGS/watcher.log" 2>&1;;
  watch) shift; cmd_watch "$@";;
  autostart) shift; cmd_autostart "$@";;
  serve) shift; cmd_serve "$@";;
  *) echo "usage: $0 setup|start|stop|restart|status|logs [master|preview|watcher|deploy]|deploy [sha]|preview <pr>|verify [port]|watch on|off|autostart on|off"; exit 2;;
esac
