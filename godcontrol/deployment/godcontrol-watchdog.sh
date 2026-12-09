#!/usr/bin/env bash
# GodControl health watchdog. Installed as /usr/local/sbin/godcontrol-watchdog,
# run every 5 minutes by godcontrol-watchdog.timer.
#
# For each service: probe the public URL. If it fails, probe the local port to
# tell an app failure from an nginx/edge failure. On an app failure, restart the
# unit ONCE (reset-failed first, because the start limit may have tripped) and
# do not restart it again until it has been healthy in between, so a broken
# deploy or a missing directory fails loudly instead of being restarted forever.
# Everything is logged to the journal (SyslogIdentifier=godcontrol-watchdog) and
# problems/recoveries are appended to /var/log/godcontrol-watchdog.log.
set -uo pipefail

LOG_FILE="${GODCONTROL_WATCHDOG_LOG:-/var/log/godcontrol-watchdog.log}"
STATE_DIR="${GODCONTROL_WATCHDOG_STATE:-/var/lib/godcontrol-watchdog}"
SRC_DIR="${GODCONTROL_SRC_DIR:-/opt/godcontrol-public/source/godcontrol}"
CURL_TIMEOUT="${GODCONTROL_WATCHDOG_TIMEOUT:-10}"
mkdir -p "$STATE_DIR"

# name|unit|public url|local url
CHECKS=(
  "hub|godcontrol-public.service|https://mcp.redcoweb.ir/health|http://127.0.0.1:19091/health"
  "auth|godcontrol-auth.service|https://auth.redcoweb.ir/.well-known/openid-configuration|http://127.0.0.1:19092/.well-known/openid-configuration"
)

ts() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { # level msg  -> journal (stdout) always, file for non-INFO
  local level="$1"; shift
  echo "<$( [ "$level" = CRIT ] && echo 2 || { [ "$level" = WARN ] && echo 4 || echo 6; } )>$level $*"
  if [ "$level" != INFO ]; then echo "$(ts) $level $*" >> "$LOG_FILE" 2>/dev/null || true; fi
}
http_code() { local c; c=$(curl -s -o /dev/null -m "$CURL_TIMEOUT" -w '%{http_code}' "$1" 2>/dev/null) || true; echo "${c:-000}"; }

notify() { # best effort; no mailer is configured on this host today
  if command -v mail >/dev/null 2>&1 && [ -n "${GODCONTROL_ALERT_EMAIL:-}" ]; then
    echo "$*" | mail -s "godcontrol-watchdog: $1" "$GODCONTROL_ALERT_EMAIL" || true
  fi
}

for entry in "${CHECKS[@]}"; do
  IFS='|' read -r name unit pub loc <<<"$entry"
  marker="$STATE_DIR/$name.restarted"
  pcode=$(http_code "$pub")
  if [ "$pcode" = 200 ]; then
    if [ -e "$marker" ]; then log INFO "$name recovered: $pub -> 200"; echo "$(ts) OK $name recovered ($pub 200)" >> "$LOG_FILE"; rm -f "$marker"; fi
    log INFO "$name ok ($pub 200)"
    continue
  fi
  lcode=$(http_code "$loc")
  state=$(systemctl is-active "$unit" 2>/dev/null || true)
  if [ "$lcode" = 200 ]; then
    log WARN "$name public check failed ($pub -> $pcode) but local is healthy ($loc 200, $unit $state): nginx/DNS/TLS problem, not restarting"
    continue
  fi
  if [ ! -d "$SRC_DIR" ]; then
    log CRIT "$name DOWN and $SRC_DIR is missing; restart cannot help. Restore the checkout (see deployment/README-ops.md). Not restarting."
    notify "$name down: source dir missing" "$SRC_DIR missing"; continue
  fi
  if [ -e "$marker" ]; then
    log CRIT "$name still DOWN ($pub -> $pcode, $loc -> $lcode, $unit $state) after watchdog restart at $(cat "$marker"); not restarting again. Investigate: journalctl -u $unit"
    notify "$name still down" "$unit $state"; continue
  fi
  log WARN "$name DOWN ($pub -> $pcode, $loc -> $lcode, $unit $state); restarting $unit once"
  ts > "$marker"
  systemctl reset-failed "$unit" 2>/dev/null || true
  if systemctl restart "$unit"; then
    sleep 5
    after=$(http_code "$loc")
    log WARN "$name restart issued; local check now $after ($(systemctl is-active "$unit" 2>/dev/null))"
  else
    log CRIT "$name: systemctl restart $unit failed"
  fi
  notify "$name restarted" "$unit restarted by watchdog"
done
exit 0  # never let the oneshot itself go failed-looping; status is in the log
