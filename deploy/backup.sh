#!/usr/bin/env bash
# Daily database backup for a docker compose install. Run from the project folder (where docker-compose.yml is), for example from cron:
#   15 2 * * *  cd /opt/community-hub && ./deploy/backup.sh >> /var/log/community-hub-backup.log 2>&1
# Writes backups/community_hub-YYYY-MM-DD-HHMM.sql.gz, keeps the newest KEEP_DAYS days (default 14), and checks the file is a valid gzip.
# Optional: BACKUP_ENCRYPT_RECIPIENT=<age public key> encrypts with `age` (recommended when copies leave the server).
# COPY THE FILES OFF THE SERVER (another machine or object storage). A backup on the same disk is not a backup.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="${BACKUP_DIR:-backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
mkdir -p "$DIR"
STAMP="$(date +%Y-%m-%d-%H%M)"
OUT="$DIR/community_hub-$STAMP.sql.gz"
docker compose exec -T db pg_dump -U hub --no-owner community_hub | gzip -9 > "$OUT"
gzip -t "$OUT"
[ "$(stat -c %s "$OUT" 2>/dev/null || stat -f %z "$OUT")" -gt 2000 ] || { echo "backup looks too small: $OUT" >&2; rm -f "$OUT"; exit 1; }
if [ -n "${BACKUP_ENCRYPT_RECIPIENT:-}" ]; then
  age -r "$BACKUP_ENCRYPT_RECIPIENT" -o "$OUT.age" "$OUT" && rm -f "$OUT" && OUT="$OUT.age"
fi
find "$DIR" -name 'community_hub-*' -mtime +"$KEEP_DAYS" -delete
echo "backup ok: $OUT ($(du -h "$OUT" | cut -f1))"
