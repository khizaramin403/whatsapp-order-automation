#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-$REPO_ROOT/backups}"
KEEP_COUNT="${1:-${BACKUP_KEEP_COUNT:-14}}"
CONTAINER_NAME="${POSTGRES_CONTAINER:-whatsapp_postgres}"

mkdir -p "$BACKUP_DIR"
LOG_FILE="$BACKUP_DIR/backup.log"

log_line() {
  local ts
  ts="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  local msg="[$ts] $1"
  echo "$msg"
  echo "$msg" >> "$LOG_FILE"
}

resolve_database_url() {
  if [ -n "${DATABASE_URL:-}" ]; then
    printf '%s' "$DATABASE_URL"
    return 0
  fi

  local env_file
  for env_file in "$REPO_ROOT/apps/api/.env" "$REPO_ROOT/.env"; do
    if [ -f "$env_file" ]; then
      local val
      val="$(grep -E '^[[:space:]]*DATABASE_URL=' "$env_file" | head -n 1 | cut -d '=' -f 2- | tr -d '\r' || true)"
      val="${val#\"}"
      val="${val%\"}"
      val="${val#\'}"
      val="${val%\'}"
      if [ -n "$val" ]; then
        printf '%s' "$val"
        return 0
      fi
    fi
  done

  echo "Error: DATABASE_URL is not set and was not found in apps/api/.env or .env" >&2
  return 1
}

RAW_URL="$(resolve_database_url)"

# Parse postgresql://user:pass@host:port/dbname?query without ever logging credentials
NO_SCHEME="${RAW_URL#postgresql://}"
NO_SCHEME="${NO_SCHEME#postgres://}"

AUTH_PART=""
HOST_DB_PART="$NO_SCHEME"
if [[ "$NO_SCHEME" == *"@"* ]]; then
  AUTH_PART="${NO_SCHEME%%@*}"
  HOST_DB_PART="${NO_SCHEME#*@}"
fi

DB_USER="postgres"
DB_PASS=""
if [ -n "$AUTH_PART" ]; then
  if [[ "$AUTH_PART" == *":"* ]]; then
    DB_USER="${AUTH_PART%%:*}"
    DB_PASS="${AUTH_PART#*:}"
  else
    DB_USER="$AUTH_PART"
  fi
fi

HOST_PORT="${HOST_DB_PART%%/*}"
DB_PATH="${HOST_DB_PART#*/}"
DB_NAME="${DB_PATH%%\?*}"

DB_HOST="$HOST_PORT"
DB_PORT="5432"
if [[ "$HOST_PORT" == *":"* ]]; then
  DB_HOST="${HOST_PORT%%:*}"
  DB_PORT="${HOST_PORT#*:}"
fi

if [ -z "$DB_NAME" ]; then
  echo "Error: Could not parse database name from DATABASE_URL" >&2
  exit 1
fi

USE_CONTAINER=0
if [ "$DB_HOST" = "localhost" ] || [ "$DB_HOST" = "127.0.0.1" ]; then
  if command -v docker >/dev/null 2>&1; then
    if [ "$(docker ps --filter "name=^/${CONTAINER_NAME}$" --filter "status=running" --format '{{.Names}}' 2>/dev/null || true)" = "$CONTAINER_NAME" ]; then
      USE_CONTAINER=1
    fi
  fi
fi

SAFE_DB_NAME="$(printf '%s' "$DB_NAME" | tr -c '[:alnum:]_-' '_')"
TIMESTAMP="$(date +"%Y%m%d_%H%M%S")"
BACKUP_FILE_NAME="${SAFE_DB_NAME}_${TIMESTAMP}.dump.gz"
BACKUP_FILE_PATH="$BACKUP_DIR/$BACKUP_FILE_NAME"
TMP_FILE_PATH="${BACKUP_FILE_PATH}.tmp"

cleanup_tmp() {
  rm -f "$TMP_FILE_PATH"
}
trap cleanup_tmp EXIT

export PGPASSWORD="$DB_PASS"

if [ "$USE_CONTAINER" -eq 1 ]; then
  MODE="docker:$CONTAINER_NAME"
  if ! docker exec -i -e PGPASSWORD "$CONTAINER_NAME" \
    pg_dump -h localhost -p 5432 -U "$DB_USER" -d "$DB_NAME" -Fc --no-owner --no-acl \
    | gzip -c > "$TMP_FILE_PATH"; then
    log_line "ERROR mode=$MODE database=$DB_NAME host=$DB_HOST:$DB_PORT message=pg_dump failed"
    exit 1
  fi
else
  MODE="direct"
  if ! pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -Fc --no-owner --no-acl \
    | gzip -c > "$TMP_FILE_PATH"; then
    log_line "ERROR mode=$MODE database=$DB_NAME host=$DB_HOST:$DB_PORT message=pg_dump failed"
    exit 1
  fi
fi

if [ ! -s "$TMP_FILE_PATH" ]; then
  log_line "ERROR mode=$MODE database=$DB_NAME host=$DB_HOST:$DB_PORT message=backup archive is empty"
  exit 1
fi

mv "$TMP_FILE_PATH" "$BACKUP_FILE_PATH"
BYTES="$(wc -c < "$BACKUP_FILE_PATH" | tr -d '[:space:]')"

# Keep only the last KEEP_COUNT backups
PRUNED=0
if [ "$KEEP_COUNT" -gt 0 ] 2>/dev/null; then
  mapfile -t OLD_FILES < <(ls -1t "$BACKUP_DIR"/"${SAFE_DB_NAME}"_*.dump.gz 2>/dev/null | tail -n +"$((KEEP_COUNT + 1))" || true)
  for f in "${OLD_FILES[@]}"; do
    [ -n "$f" ] && rm -f "$f" && PRUNED=$((PRUNED + 1))
  done
fi

RETAINED="$(ls -1 "$BACKUP_DIR"/"${SAFE_DB_NAME}"_*.dump.gz 2>/dev/null | wc -l | tr -d '[:space:]')"
log_line "SUCCESS mode=$MODE database=$DB_NAME host=$DB_HOST:$DB_PORT file=$BACKUP_FILE_NAME bytes=$BYTES retained=$RETAINED pruned=$PRUNED keep=$KEEP_COUNT"
