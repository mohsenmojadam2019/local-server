#!/usr/bin/env bash
# GodControl deploy with health check and automatic rollback.
# Installed as /opt/godcontrol-public/deploy.sh (root:root 0750). Run as root:
#   sudo /opt/godcontrol-public/deploy.sh [REF] [--test] [--restart-auth] [--dry-run]
# REF: a branch on origin, a tag or a commit sha. Default: the branch currently checked out.
#   --test          also run `npm test` (npm run check always runs)
#   --restart-auth  restart godcontrol-auth even if auth code/deps did not change
#   --dry-run       fetch and show what would change, then exit
# On any failure after checkout (npm ci, check, tests, restart, health) it checks
# the previous commit back out, reinstalls its deps, restarts and re-verifies.
set -Eeuo pipefail

SRC=${GODCONTROL_SRC:-/opt/godcontrol-public/source}
APP="$SRC/godcontrol"
HUB_UNIT=godcontrol-public.service
AUTH_UNIT=godcontrol-auth.service
HUB_LOCAL=http://127.0.0.1:19091/health
AUTH_LOCAL=http://127.0.0.1:19092/.well-known/openid-configuration
HUB_PUBLIC=https://mcp.redcoweb.ir/health
AUTH_PUBLIC=https://auth.redcoweb.ir/.well-known/openid-configuration
LOCK=/run/godcontrol-deploy.lock

REF=""; RUN_TESTS=0; FORCE_AUTH=0; DRY=0
for a in "$@"; do
  case "$a" in
    --test) RUN_TESTS=1 ;;
    --restart-auth) FORCE_AUTH=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    -*) echo "unknown option $a" >&2; exit 64 ;;
    *) REF="$a" ;;
  esac
done

log() { echo "[deploy $(date -u +%H:%M:%SZ)] $*"; logger -t godcontrol-deploy -- "$*" 2>/dev/null || true; }
die() { log "ERROR: $*"; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root (sudo)"
exec 9>"$LOCK"; flock -n 9 || die "another deploy is running"

g() { git -c safe.directory="$SRC" -C "$SRC" "$@"; }
[ -d "$APP" ] || die "$APP missing (see deployment/README-ops.md to restore the checkout)"
[ -z "$(g status --porcelain --untracked-files=no)" ] || die "working tree has local changes; refusing to deploy"

PREV_SHA=$(g rev-parse HEAD)
PREV_BRANCH=$(g symbolic-ref -q --short HEAD || true)
[ -n "$REF" ] || REF=${PREV_BRANCH:-$PREV_SHA}

log "fetching origin (current: ${PREV_BRANCH:-detached} @ ${PREV_SHA:0:7}, target: $REF)"
g fetch --prune --tags origin
if g show-ref --verify --quiet "refs/remotes/origin/$REF"; then
  TARGET_SHA=$(g rev-parse "origin/$REF"); MODE=branch
else
  TARGET_SHA=$(g rev-parse --verify "$REF^{commit}") || die "unknown ref $REF"; MODE=detached
fi
CHANGED=$(g diff --name-only "$PREV_SHA" "$TARGET_SHA" -- godcontrol || true)
log "target ${TARGET_SHA:0:7}; $(printf '%s\n' "$CHANGED" | grep -c . || true) changed files under godcontrol/"
AUTH_CHANGED=0
if [ "$FORCE_AUTH" = 1 ] || printf '%s\n' "$CHANGED" | grep -qE '^godcontrol/(auth/|package(-lock)?\.json$|shared/)'; then AUTH_CHANGED=1; fi
if [ "$DRY" = 1 ]; then printf '%s\n' "$CHANGED"; log "dry run: auth restart needed=$AUTH_CHANGED"; exit 0; fi

checkout() { # sha branch-or-empty
  if [ -n "$2" ]; then g checkout -q -B "$2" "$1"; else g checkout -q --detach "$1"; fi
}
install_and_check() {
  ( cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error && npm run -s check ) || return 1
  if [ "$RUN_TESTS" = 1 ]; then ( cd "$APP" && npm test --silent ) || return 1; fi
  chgrp -R godcontrol "$SRC" && chmod -R o-rwx "$SRC"
}
wait_ok() { # url [seconds]
  local i; for i in $(seq 1 "${2:-30}"); do
    [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$1" || true)" = 200 ] && return 0; sleep 1
  done; return 1
}
restart_and_verify() { # restart_auth(0/1)
  systemctl reset-failed "$HUB_UNIT" "$AUTH_UNIT" 2>/dev/null || true
  systemctl restart "$HUB_UNIT" || return 1
  [ "$1" = 1 ] && { systemctl restart "$AUTH_UNIT" || return 1; }
  wait_ok "$HUB_LOCAL" 30 || { log "hub local health failed"; return 1; }
  wait_ok "$AUTH_LOCAL" 30 || { log "auth local OIDC discovery failed"; return 1; }
  wait_ok "$HUB_PUBLIC" 15 || { log "hub public health failed"; return 1; }
  wait_ok "$AUTH_PUBLIC" 15 || { log "auth public OIDC discovery failed"; return 1; }
  systemctl is-active --quiet "$HUB_UNIT" && systemctl is-active --quiet "$AUTH_UNIT"
}
rollback() {
  trap - ERR
  log "ROLLBACK to ${PREV_BRANCH:-detached} @ ${PREV_SHA:0:7}"
  checkout "$PREV_SHA" "$PREV_BRANCH" || die "rollback checkout failed - manual action needed"
  RUN_TESTS=0 install_and_check || log "rollback npm ci/check failed"
  if restart_and_verify "$AUTH_CHANGED"; then log "rollback OK, services healthy on ${PREV_SHA:0:7}"; else log "ROLLBACK UNHEALTHY - manual action needed"; fi
  exit 1
}

if [ "$MODE" = branch ]; then checkout "$TARGET_SHA" "$REF"; else checkout "$TARGET_SHA" ""; fi
trap rollback ERR
install_and_check || { log "npm ci / check / tests failed"; rollback; }
restart_and_verify "$AUTH_CHANGED" || { log "post-restart verification failed"; rollback; }
trap - ERR
VER=$(curl -s -m 5 "$HUB_LOCAL" || true)
log "deployed ${TARGET_SHA:0:7} ($REF); auth restarted=$AUTH_CHANGED; hub: $VER"
