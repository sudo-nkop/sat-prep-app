#!/bin/bash
# Runs ON THE MAC (deploy-mac.sh calls it over SSH). Bash 3.2 compatible.
#
#   REL_DIR=daybreak PORT=8765 bash deploy/mac-install.sh server
#   REL_DIR=daybreak PORT=8765 bash deploy/mac-install.sh tunnel sat-api.constantinodev.com
#   REL_DIR=daybreak PORT=8765 bash deploy/mac-install.sh tunnel-reload
set -euo pipefail

REL_DIR="${REL_DIR:-daybreak}"
PORT="${PORT:-8765}"
APP_DIR="$HOME/$REL_DIR"
DATA_DIR="$HOME/Library/Application Support/Daybreak"
LOG_DIR="$HOME/Library/Logs/daybreak"
ENV_DIR="$HOME/.config/daybreak"
ENV_FILE="$ENV_DIR/env"
AGENTS="$HOME/Library/LaunchAgents"
CF_DIR="$HOME/.cloudflared"
CF_CONFIG="$CF_DIR/daybreak.yml"
TUNNEL_NAME="daybreak"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/bin"

mkdir -p "$DATA_DIR/backups" "$LOG_DIR" "$ENV_DIR" "$AGENTS"
chmod 700 "$DATA_DIR" "$ENV_DIR"

# Load a LaunchAgent into the GUI session, or the background user domain when
# nobody is logged in at the screen (then it won't come back after a reboot
# until someone logs in: turn on automatic login for a headless Mac).
load_agent() {
  local label="$1" plist="$2" domain="gui/$(id -u)"
  if ! launchctl print "$domain" >/dev/null 2>&1; then
    domain="user/$(id -u)"
    echo "No GUI login session; loading $label into $domain."
  fi
  launchctl bootout "$domain/$label" >/dev/null 2>&1 || true
  sleep 1
  launchctl bootstrap "$domain" "$plist"
  launchctl enable "$domain/$label" >/dev/null 2>&1 || true
  launchctl kickstart -k "$domain/$label" >/dev/null 2>&1 || true
}

# Fill __PLACEHOLDERS__ in a template. '|' is the sed delimiter, so paths with spaces are fine.
render() {
  sed -e "s|__PYTHON__|/usr/bin/python3|g" \
      -e "s|__APP_DIR__|$APP_DIR|g" \
      -e "s|__DATA_DIR__|$DATA_DIR|g" \
      -e "s|__ENV_FILE__|$ENV_FILE|g" \
      -e "s|__HOME__|$HOME|g" \
      -e "s|__PORT__|$PORT|g" \
      -e "s|__CLOUDFLARED__|${CLOUDFLARED:-cloudflared}|g" \
      -e "s|__TUNNEL_ID__|${TUNNEL_ID:-}|g" \
      -e "s|__API_HOST__|${API_HOST:-}|g" \
      "$1"
}

install_server() {
  if [ ! -f "$ENV_FILE" ]; then
    local token
    token="$(/usr/bin/python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
    ( umask 077; cat > "$ENV_FILE" <<EOF
# Daybreak server settings. After editing, re-run deploy-mac.sh (or
#   launchctl kickstart -k gui/\$(id -u)/com.daybreak.server ).
# Bearer token for GET /api/admin/reports. Keep it secret.
ADMIN_TOKEN=$token
# Sites allowed to call the API from the browser:
#   ALLOWED_ORIGINS=https://sat.constantinodev.com
ALLOWED_ORIGINS=
# Same database the LaunchAgent uses, so the CLI (reports, backup...) finds it.
DB_PATH=$DATA_DIR/daybreak.sqlite3
EOF
    )
    echo "Created $ENV_FILE with a new ADMIN_TOKEN."
  else
    echo "Keeping existing $ENV_FILE."
  fi
  if ! grep -q '^ALLOWED_ORIGINS=..*' "$ENV_FILE"; then
    echo "Note: ALLOWED_ORIGINS is empty in $ENV_FILE, so only pages served by this Mac can use the API."
  fi

  local plist="$AGENTS/com.daybreak.server.plist"
  render "$APP_DIR/deploy/com.daybreak.server.plist" > "$plist.tmp"
  plutil -lint "$plist.tmp" >/dev/null
  mv "$plist.tmp" "$plist"
  load_agent com.daybreak.server "$plist"

  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
      echo "Server is up: $(curl -fsS "http://127.0.0.1:$PORT/api/health")"
      return 0
    fi
    sleep 1
  done
  echo "The server didn't answer on port $PORT. Last log lines:" >&2
  tail -n 30 "$LOG_DIR/server.err.log" >&2 || true
  exit 1
}

find_cloudflared() {
  CLOUDFLARED="$(command -v cloudflared || true)"
  if [ -z "$CLOUDFLARED" ]; then
    if command -v brew >/dev/null; then
      echo "Installing cloudflared with Homebrew..."
      brew install cloudflared
    else
      # Official release binary from Cloudflare's GitHub releases.
      local arch tmp
      case "$(uname -m)" in arm64) arch=arm64 ;; *) arch=amd64 ;; esac
      echo "Downloading the official cloudflared binary (darwin-$arch) to ~/bin..."
      tmp="$(mktemp -d)"
      curl -fsSL -o "$tmp/cf.tgz" "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-$arch.tgz"
      tar -xzf "$tmp/cf.tgz" -C "$tmp"
      mkdir -p "$HOME/bin"
      mv "$tmp/cloudflared" "$HOME/bin/cloudflared"
      chmod +x "$HOME/bin/cloudflared"
      rm -rf "$tmp"
    fi
    CLOUDFLARED="$(command -v cloudflared)"
  fi
  echo "cloudflared: $CLOUDFLARED ($("$CLOUDFLARED" --version 2>&1 | head -n1))"
}

tunnel_id() {
  "$CLOUDFLARED" tunnel list --name "$TUNNEL_NAME" --output json 2>/dev/null \
    | /usr/bin/python3 -c 'import json,sys; t=json.load(sys.stdin) or []; print(t[0]["id"] if t else "")'
}

write_tunnel_agent() {
  mkdir -p "$CF_DIR"
  render "$APP_DIR/deploy/cloudflared/config.yml" > "$CF_CONFIG"
  local plist="$AGENTS/com.daybreak.cloudflared.plist"
  render "$APP_DIR/deploy/cloudflared/com.daybreak.cloudflared.plist" > "$plist.tmp"
  plutil -lint "$plist.tmp" >/dev/null
  mv "$plist.tmp" "$plist"
  load_agent com.daybreak.cloudflared "$plist"
}

install_tunnel() {
  API_HOST="$1"
  find_cloudflared
  if [ ! -f "$CF_DIR/cert.pem" ]; then
    echo
    echo "Log in to Cloudflare: open the link below in any browser and pick the domain"
    echo "whose subdomain $API_HOST should point here."
    "$CLOUDFLARED" tunnel login
  fi
  TUNNEL_ID="$(tunnel_id)"
  if [ -z "$TUNNEL_ID" ]; then
    "$CLOUDFLARED" tunnel create "$TUNNEL_NAME"
    TUNNEL_ID="$(tunnel_id)"
  fi
  [ -n "$TUNNEL_ID" ] || { echo "Couldn't find or create the '$TUNNEL_NAME' tunnel." >&2; exit 1; }
  echo "Tunnel $TUNNEL_NAME: $TUNNEL_ID"
  # Creates the proxied CNAME  <API_HOST> -> <id>.cfargotunnel.com. No --overwrite-dns: a record that
  # already points elsewhere (perhaps another tunnel) is left alone and the script stops here.
  "$CLOUDFLARED" tunnel route dns "$TUNNEL_NAME" "$API_HOST"
  printf 'API_HOST=%s\nTUNNEL_ID=%s\nCLOUDFLARED=%s\n' "$API_HOST" "$TUNNEL_ID" "$CLOUDFLARED" > "$ENV_DIR/tunnel"
  write_tunnel_agent
  echo "Tunnel agent loaded. https://$API_HOST should answer within a minute:"
  echo "  curl https://$API_HOST/api/health"
}

reload_tunnel() {
  [ -f "$ENV_DIR/tunnel" ] || return 0
  # shellcheck disable=SC1090
  . "$ENV_DIR/tunnel"
  export API_HOST TUNNEL_ID CLOUDFLARED
  write_tunnel_agent
  echo "Reloaded the Cloudflare Tunnel agent for https://$API_HOST."
}

case "${1:-}" in
  server) install_server ;;
  tunnel) [ -n "${2:-}" ] || { echo "usage: mac-install.sh tunnel api.example.com" >&2; exit 1; }; install_tunnel "$2" ;;
  tunnel-reload) reload_tunnel ;;
  *) echo "usage: mac-install.sh server|tunnel <host>|tunnel-reload" >&2; exit 1 ;;
esac
