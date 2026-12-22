#!/usr/bin/env bash
# Deploy the Daybreak API server to a Mac over SSH (through Tailscale).
#
#   deploy/deploy-mac.sh <ssh-host> [--dir ~/daybreak] [--port 8765] [--tunnel api.example.com] [--funnel]
#
#   <ssh-host>   anything ssh accepts; normally the Mac's Tailscale name or 100.x address:
#                my-mac, me@my-mac.tail1234.ts.net, me@100.101.102.103
#   --dir        install directory on the Mac (default ~/daybreak)
#   --port       local port the server listens on (default 8765)
#   --tunnel H   set up / refresh the Cloudflare Tunnel that publishes the API at https://H
#                (first time: prints a Cloudflare login link to open in your browser)
#   --funnel     no-domain fallback: publish with `tailscale funnel` instead of Cloudflare
#
# Safe to re-run: it syncs the code, keeps the database and env file, and reloads the
# LaunchAgents. See deploy/README.md for the full checklist and costs.
set -euo pipefail

usage() { sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

HOST=""
REMOTE_DIR="~/daybreak"
PORT=8765
TUNNEL_HOST=""
DO_FUNNEL=0
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage 0 ;;
    --dir) REMOTE_DIR="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --tunnel) TUNNEL_HOST="$2"; shift 2 ;;
    --funnel) DO_FUNNEL=1; shift ;;
    -*) echo "Unknown option: $1" >&2; usage 1 ;;
    *) if [ -z "$HOST" ]; then HOST="$1"; shift; else echo "Unexpected argument: $1" >&2; usage 1; fi ;;
  esac
done
[ -n "$HOST" ] || usage 1
case "$PORT" in ''|*[!0-9]*) echo "--port must be a number" >&2; exit 1 ;; esac
case "$TUNNEL_HOST" in *[!a-zA-Z0-9.-]*) echo "--tunnel takes a hostname like api.example.com" >&2; exit 1 ;; esac

# rsync and the remote shell both understand a path relative to $HOME.
REL_DIR="${REMOTE_DIR#\~/}"
REL_DIR="${REL_DIR#\$HOME/}"

REPO="$(cd "$(dirname "$0")/.." && pwd)"
for tool in ssh rsync; do
  command -v "$tool" >/dev/null || { echo "Missing '$tool' on this machine." >&2; exit 1; }
done

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

say "Checking $HOST"
ssh -o ConnectTimeout=10 "$HOST" true || {
  echo "Can't SSH to $HOST. Check that both machines are on your tailnet (tailscale status)" >&2
  echo "and that Remote Login is on (System Settings > General > Sharing > Remote Login)." >&2
  exit 1
}
OS="$(ssh "$HOST" uname -s)"
[ "$OS" = "Darwin" ] || { echo "$HOST is running $OS, not macOS. This script installs launchd agents." >&2; exit 1; }

# /usr/bin/python3 is a stub until the Xcode command-line tools are installed;
# running it without them pops up an install dialog, so check xcode-select first.
if ! ssh "$HOST" 'xcode-select -p >/dev/null 2>&1 && /usr/bin/python3 -c "import sys, sqlite3; sys.exit(0 if sys.version_info >= (3, 8) else 1)"'; then
  echo "/usr/bin/python3 (3.8+) isn't available on $HOST." >&2
  echo "On the Mac, run:  xcode-select --install   (click Install in the dialog), then re-run this script." >&2
  exit 1
fi
echo "python: $(ssh "$HOST" /usr/bin/python3 --version 2>&1)"

say "Syncing $REPO -> $HOST:~/$REL_DIR"
ssh "$HOST" "mkdir -p \"\$HOME/$REL_DIR\""
rsync -az --delete \
  --exclude '.git/' --exclude '.claude/' --exclude '.cap-project/' --exclude 'node_modules/' \
  --exclude 'android/' --exclude '*.apk' --exclude '__pycache__/' --exclude '.DS_Store' \
  --exclude 'server/data/' --exclude '.taste-skill/' --exclude 'backups/' \
  "$REPO/" "$HOST:$REL_DIR/"

say "Installing the server LaunchAgent"
ssh "$HOST" "REL_DIR='$REL_DIR' PORT='$PORT' /bin/bash '$REL_DIR/deploy/mac-install.sh' server"

if [ -n "$TUNNEL_HOST" ]; then
  say "Setting up the Cloudflare Tunnel for https://$TUNNEL_HOST"
  # -t: `cloudflared tunnel login` prints a link and waits for you to approve it.
  ssh -t "$HOST" "REL_DIR='$REL_DIR' PORT='$PORT' /bin/bash '$REL_DIR/deploy/mac-install.sh' tunnel '$TUNNEL_HOST'"
else
  # Re-deploys refresh the tunnel agent if one was set up before.
  ssh "$HOST" "REL_DIR='$REL_DIR' PORT='$PORT' /bin/bash '$REL_DIR/deploy/mac-install.sh' tunnel-reload"
fi

TS='$(PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"; command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)'
if [ "$DO_FUNNEL" = 1 ]; then
  say "Publishing with tailscale funnel (no-domain fallback)"
  ssh "$HOST" "$TS funnel --bg $PORT"
  TS_NAME="$(ssh "$HOST" "$TS status --json 2>/dev/null | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin)[\"Self\"][\"DNSName\"].rstrip(\".\"))'" || true)"
  echo "Public URL: https://${TS_NAME:-<mac-name>.<tailnet>.ts.net}"
fi

API_URL="https://${TUNNEL_HOST:-api.<your-domain>}"
cat <<EOF

Deployed. The server listens on the Mac at http://127.0.0.1:$PORT only; the public
address comes from the Cloudflare Tunnel (or Tailscale Funnel).

Next steps
  1. Check the API from anywhere:   curl $API_URL/api/health
  2. Point the front end at it: in www/config.js set  apiBase: '$API_URL'
     and merge to main (GitHub Pages redeploys).
  3. Allow the site to call the API: on the Mac, edit ~/.config/daybreak/env
       ALLOWED_ORIGINS=https://<your-domain>,https://www.<your-domain>
     then re-run this script (it reloads the server).
  4. Admin token for the reports API:
       ssh $HOST 'grep ADMIN_TOKEN ~/.config/daybreak/env'
     List reports on the Mac:
       ssh $HOST '/usr/bin/python3 ~/$REL_DIR/server/app.py --env-file ~/.config/daybreak/env reports'
  5. Back up the database:  deploy/backup.sh $HOST
  Logs: ~/Library/Logs/daybreak/ on the Mac.
EOF
