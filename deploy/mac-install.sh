#!/bin/bash
# Runs ON THE MAC, as root, from the root-owned clone in /usr/local/daybreak. Bash 3.2 compatible.
#
#   bash deploy/mac-install.sh server
#   bash deploy/mac-install.sh tunnel
#   bash deploy/mac-install.sh offsite
#
# Installs system LaunchDaemons that run as the _daybreak role account. Safe to re-run:
# it keeps the database, env file, tunnel token and recovery key. See deploy/README.md.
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
RUN_GID=""      # set only if macOS won't take the account out of its groups (see run_without_groups)
GROUP_KEYS=""   # the launchd keys that go with it
MODE="${1:-}"
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
export PATH="$PATH:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"

die() { echo "$*" >&2; exit 1; }
# Root never writes inside the service account's directories: it does that as the account.
as_svc() {
  if [ -z "$RUN_GID" ]; then sudo -u "$SVC" -H "$@"; return; fi
  # sudo would give the process every group of the account, so set the one group by hand.
  /usr/bin/python3 -I -c 'import os, sys
uid, gid = int(sys.argv[1]), int(sys.argv[2])
env = {"HOME": "/var/empty", "USER": sys.argv[3], "PATH": os.environ["PATH"]}
os.setgroups([gid])
os.setgid(gid)
os.setuid(uid)
os.execvpe(sys.argv[4], sys.argv[4:], env)' "$(id -u "$SVC")" "$RUN_GID" "$SVC" "$@"
}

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

# Ends a command that sits waiting for input: macOS has no `timeout`.
limit() { /usr/bin/perl -e 'alarm 30; exec @ARGV or die' "$@" </dev/null; }

# One value of a local record, empty if missing. dscl wraps some values onto the next line.
ds_value() {
  local v
  v="$(dscl . -read "$1" "$2" 2>/dev/null | tr '\n' ' ' | sed -e "s/^.*$2://" -e 's/^ *//' -e 's/ *$//')" || v=""
  case "$v" in "No such key"*) v="" ;; esac
  printf '%s' "$v"
}
has_group() { case " $(id -G "$SVC") " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
account_fail() { die "Stopped: $*. The $SVC account exists; nothing was installed or updated."; }

ensure_account() {
  local uid used out create_error=""
  if ! uid="$(id -u "$SVC" 2>/dev/null)"; then
    used="$(dscl . -list /Users UniqueID | awk '{print $2}')"
    uid=450
    while grep -qx "$uid" <<<"$used"; do uid=$((uid + 1)); done
    # Role accounts need a name starting with _ and, on current macOS, a UID in 450-499.
    [ "$uid" -le 499 ] || die "No free UID between 450 and 499 for $SVC. Nothing installed."
    out="$(sysadminctl -addUser "$SVC" -fullName "Daybreak" -UID "$uid" \
      -shell /usr/bin/false -home /var/empty -roleAccount 2>&1)" || create_error=1
    echo "$out"
    case "$out" in *"### Error"*) create_error=1 ;; esac
    # Without Full Disk Access (SSH) macOS can report an error and still create the account, with another UID.
    if ! uid="$(id -u "$SVC" 2>/dev/null)"; then
      [ -z "$(ds_value "/Users/$SVC" RecordName)" ] \
        || die "Stopped: a half-made $SVC account record exists, with no usable UID. Nothing was installed or updated."
      die "Couldn't create the $SVC account. Nothing installed."
    fi
  fi

  [ "$uid" != 0 ] || account_fail "its UID is 0"
  [ -z "$(dscl . -list /Users UniqueID | awk -v u="$uid" -v s="$SVC" '$2 == u && $1 != s')" ] \
    || account_fail "its UID $uid is also used by another account"
  [ "$(ds_value "/Users/$SVC" UserShell)" = /usr/bin/false ] || account_fail "its shell isn't /usr/bin/false"
  [ "$(ds_value "/Users/$SVC" NFSHomeDirectory)" = /var/empty ] || account_fail "its home isn't /var/empty"
  ! has_group 80 || account_fail "it is in the admin group"
  [ -z "$create_error" ] || echo "sysadminctl reported an error, but the account passes the checks, so carrying on."

  ensure_group
  # The account was created without a password, which may mean a blank one. Nobody keeps this one.
  local password
  password="$(openssl rand -base64 32)"
  limit dscl . -passwd "/Users/$SVC" "$password" || check_no_blank_password
}

# The password couldn't be set. Carry on only if macOS itself refuses a blank one.
check_no_blank_password() {
  local reply
  if reply="$(limit dscl . -authonly "$SVC" "" 2>&1)"; then reply="accepted"; fi
  case "$reply" in
    *eDSAuthFailed* | *eDSAuthAccountDisabled*) echo "Couldn't change the password of $SVC, but a blank one is refused, so carrying on." ;;
    *) account_fail "couldn't set a password, and a blank one isn't shown to be refused. Run 'passwd $SVC', type a long random password twice, then run this again" ;;
  esac
}

# Fallback that leaves the account as it is: start everything with one group and without initgroups.
run_without_groups() {
  local group="$1" gid="$2"
  RUN_GID=$((gid & 0xffffffff))
  GROUP_KEYS="<key>GroupName</key><string>$group</string><key>InitGroups</key><false/>"
  echo "macOS didn't let this take $SVC out of the staff group. Its processes will run with only the group '$group' instead."
  check_no_access
}

# launchd's documentation doesn't promise that this removes the other groups, so try it on this Mac:
# neither a command nor a launchd job may read files that only wheel, staff or admin can read.
check_no_access() {
  local dir g script want got="" waited=0 label="com.daybreak.probe"
  dir="$(mktemp -d /tmp/daybreak-probe.XXXXXX)"
  chmod 755 "$dir"
  for g in 0 20 80; do
    mkdir "$dir/g$g"
    echo "readable-by-group-$g" > "$dir/g$g/file"
    chown -R "0:$g" "$dir/g$g"
    chmod 750 "$dir/g$g"
    chmod 640 "$dir/g$g/file"
  done
  # shellcheck disable=SC2016
  script='id -u; cat "$0"/g*/file 2>/dev/null; echo done'
  want="$(id -u "$SVC")"$'\n'"done"
  got="$(as_svc /bin/sh -c "$script" "$dir")" || true
  if [ "$got" = "$want" ]; then
    : > "$dir/out"
    chown "$SVC" "$dir/out"
    cat > "$dir/probe.plist" <<EOT
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>UserName</key><string>$SVC</string>
  $GROUP_KEYS
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>-c</string><string>$script</string><string>$dir</string></array>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$dir/out</string>
</dict>
</plist>
EOT
    unload "$label"
    launchctl bootstrap system "$dir/probe.plist" || true
    while ! grep -qx 'done' "$dir/out" && [ "$waited" -lt 30 ]; do
      sleep 1
      waited=$((waited + 1))
    done
    got="$(cat "$dir/out")"
    launchctl bootout "system/$label" >/dev/null 2>&1 || true
  fi
  rm -rf "$dir"
  [ "$got" = "$want" ] \
    || account_fail "started that way, it still reads files of the wheel, staff or admin group, or the test didn't run"
}

# Its own group instead of `staff`, which can read other people's home folders.
ensure_group() {
  local gid members member
  gid="$(ds_value "/Groups/$SVC" PrimaryGroupID)"
  if [ -z "$gid" ]; then
    limit dseditgroup -q -o create -n . "$SVC" || true
    gid="$(ds_value "/Groups/$SVC" PrimaryGroupID)"
  fi
  if [ -z "$gid" ]; then
    # macOS's own group for processes that should own nothing.
    gid="$(ds_value /Groups/nobody PrimaryGroupID)"
    [ -n "$gid" ] || account_fail "couldn't create the $SVC group, and there is no 'nobody' group to use instead"
    run_without_groups nobody "$gid"
    return
  fi
  members="$(ds_value "/Groups/$SVC" GroupMembership) $(ds_value "/Groups/$SVC" NestedGroups)
    $(dscl . -list /Users PrimaryGroupID | awk -v g="$gid" '$2 == g {print $1}')"
  for member in $members; do
    [ "$member" = "$SVC" ] || account_fail "the $SVC group has another member ($member)"
  done
  if [ "$(id -g "$SVC")" != "$gid" ]; then
    limit dscl . -create "/Users/$SVC" PrimaryGroupID "$gid" || true
    dsmemberutil flushcache || true
  fi
  { [ "$(id -g "$SVC")" = "$gid" ] && ! has_group 20; } || run_without_groups "$SVC" "$gid"
}

make_dirs() {
  local dir
  for dir in "$DATA_DIR" "$LOG_DIR"; do
    [ -d "$dir" ] || { mkdir "$dir"; chown "$SVC" "$dir"; }
    chmod 700 "$dir"
  done
}

# bootout can return while the job is still draining (cloudflared: up to 30s), and bootstrap fails until it's gone.
unload() {
  local label="$1" waited=0
  launchctl bootout "system/$label" >/dev/null 2>&1 || true
  while launchctl print "system/$label" >/dev/null 2>&1; do
    [ "$waited" -lt 45 ] || die "$label is still stopping after 45s. Wait a moment, then run again: bash deploy/mac-install.sh $MODE"
    sleep 1
    waited=$((waited + 1))
  done
}

# install_daemon <label> <template>
install_daemon() {
  local label="$1" plist="$DAEMONS/$1.plist" tmp
  tmp="$(mktemp)"
  sed -e "s|__CLOUDFLARED__|$CLOUDFLARED|g" -e "s|<string>$SVC</string>|&$GROUP_KEYS|" "$2" > "$tmp"
  plutil -lint "$tmp" >/dev/null
  install -o root -g wheel -m 644 "$tmp" "$plist"
  rm -f "$tmp"
  unload "$label"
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

# Logs are in a folder the account controls, so read them as the account, never as root.
log_tail() { as_svc /bin/sh -c '[ -f "$1" ] && [ ! -L "$1" ] && tail -n "$2" "$1"' sh "$1" "$2" >&2 || true; }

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
      log_tail "$LOG_DIR/backup.err.log" 1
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
# Password-reset emails go out through Resend. They are off until RESEND_API_KEY has a value.
RESEND_API_KEY=
MAIL_FROM=Conti's Review <no-reply@mail.constantinodev.com>
APP_URL=$ORIGIN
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
  log_tail "$LOG_DIR/server.err.log" 30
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
  [ ! -e "$dest" ] && [ ! -L "$dest" ] || die "Stopped: $dest exists but can't be run. Nothing was downloaded or loaded."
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
  echo "Tunnel daemon loaded ($CLOUDFLARED). Within a minute it should log 'Registered tunnel connection':"
  echo "  grep 'Registered tunnel connection' $LOG_DIR/cloudflared.log | tail -n 1"
  echo "Then try the public address:"
  echo "  curl https://sat-api.constantinodev.com/api/health"
  echo "If the answer has \"backend\": \"workers\", it came from Cloudflare, not this Mac (deploy/README.md)."
}

# Encrypted copies of the backups in Cloudflare R2. offsite.py asks for the settings itself, as the service
# account, so no secret passes through this script or any command's arguments.
install_offsite() {
  preflight com.daybreak.server
  [ -d "$DATA_DIR/backups" ] || die "Install the server first: bash deploy/mac-install.sh server"
  [ -x /usr/bin/openssl ] || die "/usr/bin/openssl not found. Nothing changed."
  ensure_account   # as in the other modes: as_svc needs to know if macOS left the account in staff
  as_svc /usr/bin/python3 "$APP_DIR/server/offsite.py" --data "$DATA_DIR" setup \
    || die "Off-Mac copies were NOT set up or changed. The server and its local backups are unaffected. To try again: bash deploy/mac-install.sh offsite"
}

cd /
case "$MODE" in
  server) install_server ;;
  tunnel) install_tunnel ;;
  offsite) install_offsite ;;
  *) die "usage: mac-install.sh server|tunnel|offsite" ;;
esac
