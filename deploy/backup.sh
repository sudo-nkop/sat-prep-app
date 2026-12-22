#!/usr/bin/env bash
# Copy a consistent snapshot of the Daybreak database from the Mac to this machine.
#
#   deploy/backup.sh <ssh-host> [local-dir] [--dir ~/daybreak]
#
# Uses SQLite's online backup API on the Mac (safe while the server is running),
# keeps the snapshot in ~/Library/Application Support/Daybreak/backups/ there, and
# copies it to local-dir (default ./backups).
set -euo pipefail

HOST="${1:-}"; [ -n "$HOST" ] || { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
shift
LOCAL_DIR="./backups"
REL_DIR="daybreak"
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) REL_DIR="${2#\~/}"; shift 2 ;;
    *) LOCAL_DIR="$1"; shift ;;
  esac
done

STAMP="$(date +%Y%m%d-%H%M%S)"
REMOTE_FILE="Library/Application Support/Daybreak/backups/daybreak-$STAMP.sqlite3"
ssh "$HOST" "/usr/bin/python3 \"\$HOME/$REL_DIR/server/app.py\" --env-file \"\$HOME/.config/daybreak/env\" backup \"\$HOME/$REMOTE_FILE\""
mkdir -p "$LOCAL_DIR"
ssh "$HOST" "cat \"\$HOME/$REMOTE_FILE\"" > "$LOCAL_DIR/daybreak-$STAMP.sqlite3"
# keep the 14 newest snapshots on the Mac
ssh "$HOST" "cd \"\$HOME/Library/Application Support/Daybreak/backups\" && ls -1t daybreak-*.sqlite3 | tail -n +15 | xargs -I{} rm -f {}"
echo "Saved $LOCAL_DIR/daybreak-$STAMP.sqlite3"
