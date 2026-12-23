#!/bin/bash
# Runs ON THE MAC, as root, from the root-owned clone in /usr/local/daybreak. Bash 3.2 compatible.
#
#   bash deploy/mac-install.sh server
#   bash deploy/mac-install.sh tunnel
#
# Installs system LaunchDaemons that run as the _daybreak role account. Safe to re-run:
# it keeps the database, env file and tunnel token. See deploy/README.md.
set -euo pipefail

APP_DIR="/usr/local/daybreak"
SVC="_daybreak"
DATA_DIR="/Library/Application Support/Daybreak"
LOG_DIR="/Library/Logs/Daybreak"
DAEMONS="/Library/LaunchDaemons"
ENV_FILE="$DATA_DIR/env"
TOKEN_FILE="$DATA_DIR/tunnel-token"
PORT=8765   # the dashboard tunnel sends /api/ to this port
ORIGIN="https://sat.constantinodev.com"
LOGIN_BACKUPS_NOTE="# Back up the database after every login and logout. 0 turns it off."
CLOUDFLARED=""
MODE="${1:-}"
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
export PATH="$PATH:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"

die() { echo "$*" >&2; exit 1; }
# Root never writes inside the service account's directories: it does that as the account.
as_svc() { sudo -u "$SVC" -H "$@"; }

# The code must be root's, and not writable by anyone else.
check_code() {
  [ "$SRC_DIR" = "$APP_DIR" ] \
    || die "Run this from the clone in $APP_DIR (see deploy/README.md)."
  [ -z "$(find "$APP_DIR" ! -type l \( ! -user root -o -perm -020 -o -perm -002 \) | sed -n 1p)" ] \
    || die "$APP_DIR must be owned by root and writable only by root. Clone it again as root with 'umask 022'."
}

# Stop rather than follow or overwrite something that isn't ours.
check_dir() {
  [ ! -L "$1" ] || die "$1 is a symlink, not Daybreak's directory. Nothing changed."
  # shellcheck disable=SC2012
  [ ! -e "$1" ] || { [ -d "$1" ] && [ "$(ls -ld "$1" | awk '{print $3}')" = "$SVC" ]; } \
    || die "$1 already exists and isn't owned by $SVC. Nothing changed."
}
check_plist() {
  [ ! -L "$1" ] || die "$1 is a symlink, not Daybreak's file. Nothing changed."
  [ ! -e "$1" ] || grep -q 'Installed by deploy/mac-install.sh' "$1" \
    || die "$1 already exists and wasn't installed by this script. Nothing changed."
}

preflight() {
  [ "$(id -u)" = 0 ] || die "Run this as root."
  check_code
  check_dir "$DATA_DIR"
  check_dir "$LOG_DIR"
  check_plist "$DAEMONS/$1.plist"
}

ensure_account() {
  local uid used
  if ! uid="$(id -u "$SVC" 2>/dev/null)"; then
    used="$(dscl . -list /Users UniqueID | awk '{print $2}')"
    uid=450
    while grep -qx "$uid" <<<"$used"; do uid=$((uid + 1)); done
    # Role accounts need a name starting with _ and, on current macOS, a UID in 450-499.
    [ "$uid" -le 499 ] || die "No free UID between 450 and 499 for $SVC. Nothing installed."
    sysadminctl -addUser "$SVC" -fullName "Daybreak" -UID "$uid" \
      -shell /usr/bin/false -home /var/empty -roleAccount || true
    uid="$(id -u "$SVC" 2>/dev/null)" || die "Couldn't create the $SVC account. Nothing installed."
  fi
  # An existing account may also come from an older macOS, where the role range was 200-400.
  { [ "$uid" -ge 450 ] && [ "$uid" -le 499 ]; } || { [ "$uid" -ge 200 ] && [ "$uid" -le 400 ]; } \
    || die "$SVC exists with UID $uid, which isn't a role account (450-499, or 200-400 on older macOS). Nothing installed."
}

make_dirs() {
  local dir
  for dir in "$DATA_DIR" "$LOG_DIR"; do
    [ -d "$dir" ] || { mkdir "$dir"; chown "$SVC" "$dir"; }
    chmod 700 "$dir"
  done
}

# install_daemon <label> <template>
install_daemon() {
  local label="$1" plist="$DAEMONS/$1.plist" tmp waited=0
  tmp="$(mktemp)"
  sed -e "s|__CLOUDFLARED__|$CLOUDFLARED|g" "$2" > "$tmp"
  plutil -lint "$tmp" >/dev/null
  install -o root -g wheel -m 644 "$tmp" "$plist"
  rm -f "$tmp"
  launchctl bootout "system/$label" >/dev/null 2>&1 || true
  # bootout can return while the job is still draining (cloudflared: up to 30s), and bootstrap fails until it's gone.
  while launchctl print "system/$label" >/dev/null 2>&1; do
    [ "$waited" -lt 45 ] || die "$label is still stopping after 45s. Wait a moment, then run again: bash deploy/mac-install.sh $MODE"
    sleep 1
    waited=$((waited + 1))
  done
  launchctl enable "system/$label"
  launchctl bootstrap system "$plist"
  launchctl kickstart -k "system/$label" >/dev/null 2>&1 || true
}

# The port must be free, or held by our own daemon.
check_port() {
  local holders ours pid
  command -v lsof >/dev/null || die "lsof not found; can't check port $PORT."
  holders="$(lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN || true)"
  ours="$(launchctl print system/com.daybreak.server 2>/dev/null | awk '$1 == "pid" {print $3}' | sed -n 1p || true)"
  for pid in $holders; do
    [ "$pid" = "$ours" ] || die "Port $PORT is in use by another program (pid $pid). Nothing changed."
  done
}

# The server's own names only: finished, checked daily backups.
daily_backups() { as_svc find "$DATA_DIR/backups" -type f -name 'daybreak-daily-*Z.sqlite3' | sort; }

# Loads the daily backup job and waits for the run install_daemon starts, so this tests the real job.
install_backup() {
  local label="com.daybreak.backup" before new="" idle=0 waited=0
  # The server is already up. Whatever stops this function, even `die`, must say what failed.
  trap 'echo "The server is up, but the daily backup FAILED: no new backup was made. Earlier backups are untouched. Log: $LOG_DIR/backup.err.log" >&2' EXIT
  before="$(daily_backups)"
  install_daemon "$label" "$APP_DIR/deploy/$label.plist"
  echo "Making a backup now..."
  while [ -z "$new" ]; do
    # Give up once the job has not been running for 5 seconds, or after 15 minutes.
    if [ "$idle" -ge 5 ] || [ "$waited" -ge 900 ]; then
      tail -n 1 "$LOG_DIR/backup.err.log" >&2 2>/dev/null || true
      exit 1
    fi
    sleep 1
    waited=$((waited + 1))
    [ -n "$(launchctl print "system/$label" 2>/dev/null | awk '$1 == "pid"')" ] && idle=0 || idle=$((idle + 1))
    new="$(comm -13 <(echo "$before") <(daily_backups) | tail -n 1)"
  done
  trap - EXIT
  echo "Backup worked: $new"
  echo "The next ones run every day at 04:20."
}

install_server() {
  preflight com.daybreak.server
  check_plist "$DAEMONS/com.daybreak.backup.plist"
  check_port
  ensure_account
  as_svc test -r "$APP_DIR/server/app.py" || die "$SVC can't read $APP_DIR/server/app.py."
  as_svc /usr/bin/python3 -c 'import sys, sqlite3; sys.exit(sys.version_info < (3, 8))' \
    || die "/usr/bin/python3 (3.8+) doesn't run as $SVC. Try: xcode-select --install"
  make_dirs
  as_svc mkdir -p -m 700 "$DATA_DIR/backups"

  if [ -f "$ENV_FILE" ]; then
    as_svc test -r "$ENV_FILE" || die "$SVC can't read $ENV_FILE."
    echo "Keeping existing $ENV_FILE."
    # The server uses the first ALLOWED_ORIGINS line, split on commas.
    as_svc sed -n 's/^[[:space:]]*ALLOWED_ORIGINS[[:space:]]*=//p' "$ENV_FILE" | sed -n 1p \
      | tr -d "\"' " | tr ',' '\n' | sed 's|/*$||' | grep -xF "$ORIGIN" >/dev/null \
      || echo "Note: ALLOWED_ORIGINS in $ENV_FILE doesn't include $ORIGIN, so the site can't call the API. Add it and re-run."
    if ! as_svc grep -q '^[[:space:]]*LOGIN_BACKUPS[[:space:]]*=' "$ENV_FILE"; then
      # Only appends, after ending a last line that has no newline.
      # shellcheck disable=SC2016
      as_svc sh -c '[ -z "$(tail -c 1 "$1")" ] || echo >> "$1"; printf "%s\n" "$2" "LOGIN_BACKUPS=1" >> "$1"' sh "$ENV_FILE" "$LOGIN_BACKUPS_NOTE" \
        || die "Couldn't add LOGIN_BACKUPS to $ENV_FILE. The server wasn't restarted."
      echo "Added LOGIN_BACKUPS=1 to $ENV_FILE."
    fi
  else
    local token
    token="$(as_svc /usr/bin/python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
    as_svc sh -c 'umask 077; cat > "$1"' sh "$ENV_FILE" <<EOT
# Daybreak server settings. After editing:
#   launchctl kickstart -k system/com.daybreak.server
# Bearer token for GET /api/admin/reports. Keep it secret.
ADMIN_TOKEN=$token
# Sites allowed to call the API from the browser (comma-separated).
ALLOWED_ORIGINS=$ORIGIN
# Same database the daemon uses, so the CLI (reports, backup...) finds it.
DB_PATH=$DATA_DIR/daybreak.sqlite3
$LOGIN_BACKUPS_NOTE
LOGIN_BACKUPS=1
EOT
    echo "Created $ENV_FILE with a new ADMIN_TOKEN."
  fi

  install_daemon com.daybreak.server "$APP_DIR/deploy/com.daybreak.server.plist"

  local _
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
      echo "Server is up: $(curl -fsS "http://127.0.0.1:$PORT/api/health")"
      install_backup
      return 0
    fi
    sleep 1
  done
  echo "The server didn't answer on port $PORT. Last log lines:" >&2
  tail -n 30 "$LOG_DIR/server.err.log" >&2 || true
  exit 1
}

# --token-file needs cloudflared 2025.4.0+. Never upgrade: other tunnels use the same binary.
check_cloudflared_version() {
  local line year month
  line="$("$CLOUDFLARED" --version 2>/dev/null | sed -n 1p)"
  read -r year month <<<"$(sed -n 's/^cloudflared version \([0-9]*\)\.\([0-9]*\)\..*/\1 \2/p' <<<"$line")" || true
  # shellcheck disable=SC2015
  [ -n "$year" ] && { [ "$year" -gt 2025 ] || { [ "$year" -eq 2025 ] && [ "$month" -ge 4 ]; }; } \
    || die "$CLOUDFLARED is too old or unreadable ('$line'): 2025.4.0 or later is needed. Not upgrading it, because other tunnels may use it. Nothing changed."
}

download_cloudflared() {
  local dest="/usr/local/bin/cloudflared" arch tmp
  [ ! -e "$dest" ] && [ ! -L "$dest" ] || die "$dest exists but can't be run. Nothing changed."
  case "$(uname -m)" in arm64) arch=arm64 ;; *) arch=amd64 ;; esac
  echo "Downloading the official cloudflared binary (darwin-$arch) to $dest..."
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/cf.tgz" "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-$arch.tgz"
  tar -xzf "$tmp/cf.tgz" -C "$tmp"
  mkdir -p /usr/local/bin
  install -o root -g wheel -m 755 "$tmp/cloudflared" "$dest"
  rm -rf "$tmp"
  CLOUDFLARED="$dest"
}

install_tunnel() {
  preflight com.daybreak.cloudflared
  CLOUDFLARED="$(command -v cloudflared || true)"
  [ -z "$CLOUDFLARED" ] || check_cloudflared_version
  ensure_account
  [ -n "$CLOUDFLARED" ] || download_cloudflared
  as_svc "$CLOUDFLARED" --version >/dev/null || die "$SVC can't run $CLOUDFLARED."
  as_svc test -r "$APP_DIR/deploy/cloudflared/empty-config.yml" || die "$SVC can't read $APP_DIR."
  make_dirs

  if [ ! -s "$TOKEN_FILE" ]; then
    local token=""
    printf 'Paste the tunnel token (input is hidden): '
    read -rs token || true
    echo
    case "$token" in ''|*[[:space:]]*) die "Paste only the token itself (one word). Nothing loaded." ;; esac
    # printf is a shell builtin and the token goes through a pipe, so it never shows in `ps`.
    printf '%s\n' "$token" | as_svc sh -c 'umask 077; cat > "$1"' sh "$TOKEN_FILE"
  fi
  as_svc test -r "$TOKEN_FILE" || die "$SVC can't read $TOKEN_FILE. Delete it and re-run."
  as_svc chmod 600 "$TOKEN_FILE"

  install_daemon com.daybreak.cloudflared "$APP_DIR/deploy/cloudflared/com.daybreak.cloudflared.plist"
  echo "Tunnel daemon loaded ($CLOUDFLARED). Check within a minute:"
  echo "  curl https://sat-api.constantinodev.com/api/health"
}

cd /
case "$MODE" in
  server) install_server ;;
  tunnel) install_tunnel ;;
  *) die "usage: mac-install.sh server|tunnel" ;;
esac
