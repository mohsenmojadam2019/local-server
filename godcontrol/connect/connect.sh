#!/usr/bin/env bash
# GodControl — connect this Linux or macOS machine as a device, in one command:
#
#   curl -fsSL https://mcp.redcoweb.ir/connect.sh | bash -s -- --device-id my-laptop
#
# Options:
#   --device-id ID     unique name on your account (letters, digits, . _ -). Default: hostname
#   --name NAME        display name. Default: hostname
#   --root DIR         writable root (repeatable). Default: $HOME
#   --read-root DIR    extra read-only root (repeatable)
#   --allow-shell      enable shell_execute / interactive processes (--no-shell turns it off)
#   --no-browser       never try to open a browser (headless; just print the code + URL)
#   --reenroll         sign in again even if this machine is already enrolled
#   --branch REF       git branch to install (default: main)
#   --dir DIR          install location (default: ~/.godcontrol/local-server)
#   --uninstall        stop autostart and disable the device
# The script contains no secrets. You sign in on auth.redcoweb.ir with your
# username and password (a code is printed so headless servers work too).
set -euo pipefail

main() {
  local REPO="${GODCONTROL_REPO:-https://github.com/mohsenmojadam2019/local-server.git}"
  local BRANCH="${GODCONTROL_BRANCH:-main}"
  local DIR="${GODCONTROL_HOME:-$HOME/.godcontrol}/local-server"
  local DEVICE_ID="${GODCONTROL_DEVICE_ID:-}" NAME="" REENROLL=0 UNINSTALL=0
  local -a SETUP_ARGS=() ENROLL_ARGS=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --device-id) DEVICE_ID="${2:?--device-id needs a value}"; shift 2 ;;
      --name) NAME="${2:?--name needs a value}"; shift 2 ;;
      --root) SETUP_ARGS+=(--root "${2:?--root needs a value}"); shift 2 ;;
      --read-root) SETUP_ARGS+=(--read-root "${2:?--read-root needs a value}"); shift 2 ;;
      --program) SETUP_ARGS+=(--program "${2:?--program needs a value}"); shift 2 ;;
      --allow-shell) SETUP_ARGS+=(--allow-shell); shift ;;
      --no-shell) SETUP_ARGS+=(--no-shell); shift ;;
      --force) SETUP_ARGS+=(--force); shift ;;
      --no-browser) ENROLL_ARGS+=(--no-browser); shift ;;
      --reenroll) REENROLL=1; shift ;;
      --branch) BRANCH="${2:?--branch needs a value}"; shift 2 ;;
      --dir) DIR="${2:?--dir needs a value}"; shift 2 ;;
      --uninstall) UNINSTALL=1; shift ;;
      -h|--help) sed -n '2,20p' "$0" 2>/dev/null || true; return 0 ;;
      *) echo "Unknown option: $1" >&2; return 64 ;;
    esac
  done

  say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
  die() { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

  local OS; OS="$(uname -s)"
  case "$OS" in Linux|Darwin) ;; *) die "Unsupported OS $OS. On Windows use: irm https://mcp.redcoweb.ir/connect.ps1 | iex" ;; esac
  [ "$(id -u)" = 0 ] && say "Warning: running as root. The agent will run as root with roots under $HOME; prefer a normal user."

  if [ "$UNINSTALL" = 1 ]; then
    [ -f "$DIR/godcontrol/autoconnect/setup.js" ] || die "GodControl is not installed in $DIR"
    node "$DIR/godcontrol/autoconnect/setup.js" --disable </dev/null
    say "Device disabled. To remove all files: rm -rf \"$DIR\" ~/.config/godcontrol"
    return 0
  fi

  # --- prerequisites ---
  local hint
  if [ "$OS" = Darwin ]; then hint="brew install node@22 git   (or https://nodejs.org)"
  elif command -v apt-get >/dev/null 2>&1; then hint="curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs git"
  elif command -v dnf >/dev/null 2>&1; then hint="sudo dnf install -y nodejs22 git   (or https://nodejs.org)"
  else hint="install Node.js 22+ (https://nodejs.org) and git"; fi
  command -v git >/dev/null 2>&1 || die "git is required. Install it: $hint"
  command -v node >/dev/null 2>&1 || die "Node.js 22+ is required. Install it: $hint"
  command -v npm >/dev/null 2>&1 || die "npm is required. Install it: $hint"
  local NODE_MAJOR; NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$NODE_MAJOR" -ge 22 ] || die "Node.js $(node -v) found; 22+ required. Upgrade: $hint"

  # --- code ---
  mkdir -p "$(dirname "$DIR")"
  if [ -d "$DIR/.git" ]; then
    say "Updating $DIR ($BRANCH)"
    if [ -n "$(git -C "$DIR" status --porcelain --untracked-files=no)" ]; then
      say "Local changes in $DIR; keeping the current checkout."
    else
      git -C "$DIR" fetch --quiet --depth 1 origin "$BRANCH" </dev/null
      git -C "$DIR" checkout --quiet -B "$BRANCH" FETCH_HEAD </dev/null
    fi
  else
    say "Downloading GodControl ($BRANCH) to $DIR"
    git clone --quiet --depth 1 --branch "$BRANCH" "$REPO" "$DIR" </dev/null
  fi
  cd "$DIR/godcontrol"
  say "Installing dependencies"
  npm ci --omit=dev --no-audit --no-fund --loglevel=error </dev/null >/dev/null

  # --- device id ---
  local CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/godcontrol"
  if [ -z "$DEVICE_ID" ] && [ -f "$CONFIG/agent-settings.json" ]; then
    DEVICE_ID="$(node -p 'require(process.argv[1]).deviceId' "$CONFIG/agent-settings.json" 2>/dev/null || true)"
  fi
  if [ -z "$DEVICE_ID" ]; then
    DEVICE_ID="$(hostname | cut -d. -f1 | tr 'A-Z' 'a-z' | tr -c 'a-z0-9._-\n' '-' | sed 's/^-*//;s/-*$//')"
  fi
  [[ "$DEVICE_ID" =~ ^[A-Za-z0-9._-]{1,128}$ ]] || die "Invalid device id '$DEVICE_ID' (letters, digits, . _ -)"
  say "Device id: $DEVICE_ID"

  # --- sign in (OAuth device authorization; username/password on auth.redcoweb.ir) ---
  if [ "$REENROLL" = 1 ]; then ENROLL_ARGS+=(--force); fi
  if [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && [ "$OS" = Linux ] && [[ " ${ENROLL_ARGS[*]-} " != *" --no-browser "* ]]; then ENROLL_ARGS+=(--no-browser); fi
  say "Signing in to GodControl"
  node agent/enroll.js ${ENROLL_ARGS[@]+"${ENROLL_ARGS[@]}"} </dev/null || die "Sign-in failed. Re-run with --reenroll to sign in again."

  local INSTALL_ID=""
  [ -f "$CONFIG/agent-settings.json" ] && INSTALL_ID="$(node -p 'require(process.argv[1]).installId||""' "$CONFIG/agent-settings.json" 2>/dev/null || true)"
  node agent/device-status.js --device-id "$DEVICE_ID" ${INSTALL_ID:+--install-id "$INSTALL_ID"} --check-available </dev/null \
    || die "Pick another --device-id (it must be unique on your account)."

  # --- settings, local token, autostart ---
  say "Configuring device and autostart"
  node autoconnect/setup.js --device-id "$DEVICE_ID" ${NAME:+--name "$NAME"} ${SETUP_ARGS[@]+"${SETUP_ARGS[@]}"} </dev/null
  INSTALL_ID="$(node -p 'require(process.argv[1]).installId' "$CONFIG/agent-settings.json")"

  say "Waiting for the device to come online"
  if node agent/device-status.js --device-id "$DEVICE_ID" --install-id "$INSTALL_ID" --wait 90 </dev/null; then
    say "Done. In ChatGPT ask GodControl to run devices_list — \"$DEVICE_ID\" is listed online."
  else
    die "The agent did not come online. Linux: journalctl --user -u godcontrol-autoconnect -n 50 | macOS: ~/Library/Logs/GodControl/agent.log"
  fi
}

main "$@"
