#!/bin/sh

set -eu

compose_dir="${NAVOSS_COMPOSE_DIR:-/home/navoss/NavOSS/infra/compose}"
backup_dir="${NAVOSS_BACKUP_DIR:-/srv/navoss/state/backups/postgres}"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
temporary_file="$backup_dir/.navoss-$timestamp.sql.gz.tmp"
final_file="$backup_dir/navoss-$timestamp.sql.gz"

install -d -m 0750 "$backup_dir"
cd "$compose_dir"

trap 'rm -f "$temporary_file"' EXIT
trap 'exit 1' HUP INT TERM

# Before the dump, so a run whose dump fails still keeps no backup past the age docs/privacy.md
# states. The second name is a partial dump that a killed run left behind.
find "$backup_dir" -type f \( -name 'navoss-*.sql.gz' -o -name '.navoss-*.sql.gz.tmp' \) \
  -mmin +17280 -delete

# pg_dump compresses its own output: piped into gzip, a failed dump would exit 0 here and an empty
# or cut-off file would be kept as a good backup.
docker compose exec -T reports-db pg_dump \
  --clean \
  --compress=9 \
  --exclude-table='calgary_search_*' \
  --exclude-table-data='community_*' \
  --exclude-table-data='traffic_*' \
  --if-exists \
  --no-owner \
  --username navoss \
  --dbname navoss >"$temporary_file"

chmod 0640 "$temporary_file"
mv "$temporary_file" "$final_file"

printf 'Created %s\n' "$final_file"
