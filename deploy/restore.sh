#!/usr/bin/env bash
# Restore a backup made by backup.sh into the running compose database. DESTROYS the current data.
#   ./deploy/restore.sh backups/community_hub-2026-11-02-0215.sql.gz
# Keep the SAME MASTER_KEY as when the backup was taken, or saved secrets and linked numbers cannot be decrypted.
# For an encrypted file (.age) decrypt it first: age -d -i key.txt file.sql.gz.age > file.sql.gz
set -euo pipefail
cd "$(dirname "$0")/.."
FILE="${1:?usage: restore.sh <backup.sql.gz>}"
[ -f "$FILE" ] || { echo "no such file: $FILE" >&2; exit 1; }
gzip -t "$FILE"
read -r -p "This replaces ALL data in the community_hub database. Type RESTORE to continue: " ok
[ "$ok" = "RESTORE" ] || { echo "cancelled"; exit 1; }
docker compose stop worker api
docker compose exec -T db psql -U hub -d postgres -c "drop database if exists community_hub with (force)"
docker compose exec -T db psql -U hub -d postgres -c "create database community_hub owner hub"
gunzip -c "$FILE" | docker compose exec -T db psql -U hub -d community_hub -v ON_ERROR_STOP=1 -q
docker compose up -d api
echo "waiting for the API..."; for i in $(seq 1 30); do docker compose exec -T api node -e "fetch('http://127.0.0.1:3100/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" && break; sleep 2; done
docker compose up -d worker
echo "restore finished. Check the System page."
