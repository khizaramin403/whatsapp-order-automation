#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-$REPO_ROOT/backups}"
BACKUP_FILE="${1:-}"
CONTAINER_NAME="${POSTGRES_CONTAINER:-whatsapp_postgres}"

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

if [ -z "$BACKUP_FILE" ]; then
  if [ ! -d "$BACKUP_DIR" ]; then
    echo "Error: Backups directory not found: $BACKUP_DIR" >&2
    exit 1
  fi
  BACKUP_FILE="$(ls -1t "$BACKUP_DIR"/*.dump.gz "$BACKUP_DIR"/*.dump 2>/dev/null | head -n 1 || true)"
fi

if [ -z "$BACKUP_FILE" ] || [ ! -f "$BACKUP_FILE" ]; then
  echo "Error: No backup file (*.dump.gz or *.dump) found in $BACKUP_DIR" >&2
  exit 1
fi

RAW_URL="$(resolve_database_url)"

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

USE_CONTAINER=0
if [ "$DB_HOST" = "localhost" ] || [ "$DB_HOST" = "127.0.0.1" ]; then
  if command -v docker >/dev/null 2>&1; then
    if [ "$(docker ps --filter "name=^/${CONTAINER_NAME}$" --filter "status=running" --format '{{.Names}}' 2>/dev/null || true)" = "$CONTAINER_NAME" ]; then
      USE_CONTAINER=1
    fi
  fi
fi

TARGET_HOST="$DB_HOST"
TARGET_PORT="$DB_PORT"
if [ "$USE_CONTAINER" -eq 1 ]; then
  TARGET_HOST="localhost"
  TARGET_PORT="5432"
  MODE="docker:$CONTAINER_NAME"
else
  MODE="direct"
fi

TEMP_DB="restore_test_$(date +"%Y%m%d_%H%M%S")_$$"
if [ "$TEMP_DB" = "$DB_NAME" ]; then
  echo "Safety abort: temporary database name matches target database" >&2
  exit 1
fi

export PGPASSWORD="$DB_PASS"
TEMP_DB_CREATED=0

run_psql() {
  local db="$1"
  local sql="$2"
  if [ "$USE_CONTAINER" -eq 1 ]; then
    docker exec -i -e PGPASSWORD "$CONTAINER_NAME" \
      psql -h "$TARGET_HOST" -p "$TARGET_PORT" -U "$DB_USER" -d "$db" -v ON_ERROR_STOP=1 -c "$sql"
  else
    psql -h "$TARGET_HOST" -p "$TARGET_PORT" -U "$DB_USER" -d "$db" -v ON_ERROR_STOP=1 -c "$sql"
  fi
}

cleanup_temp_db() {
  if [ "$TEMP_DB_CREATED" -eq 1 ]; then
    run_psql "postgres" "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$TEMP_DB' AND pid <> pg_backend_pid();" >/dev/null 2>&1 || true
    run_psql "postgres" "DROP DATABASE IF EXISTS \"$TEMP_DB\";" >/dev/null
    echo ""
    echo "Dropped temporary database: $TEMP_DB"
  fi
}
trap cleanup_temp_db EXIT

echo "Starting restore test..."
echo "  Mode: $MODE ($DB_HOST:$DB_PORT)"
echo "  Backup: $(basename "$BACKUP_FILE")"
echo "  Temporary DB: $TEMP_DB (real DB '$DB_NAME' will NOT be touched)"

run_psql "postgres" "CREATE DATABASE \"$TEMP_DB\";" >/dev/null
TEMP_DB_CREATED=1

RESTORE_ARGS=(-h "$TARGET_HOST" -p "$TARGET_PORT" -U "$DB_USER" -d "$TEMP_DB" --no-owner --no-acl --exit-on-error)

if [[ "$BACKUP_FILE" == *.gz ]]; then
  if [ "$USE_CONTAINER" -eq 1 ]; then
    gzip -dc "$BACKUP_FILE" | docker exec -i -e PGPASSWORD "$CONTAINER_NAME" pg_restore "${RESTORE_ARGS[@]}"
  else
    gzip -dc "$BACKUP_FILE" | pg_restore "${RESTORE_ARGS[@]}"
  fi
else
  if [ "$USE_CONTAINER" -eq 1 ]; then
    docker exec -i -e PGPASSWORD "$CONTAINER_NAME" pg_restore "${RESTORE_ARGS[@]}" < "$BACKUP_FILE"
  else
    pg_restore "${RESTORE_ARGS[@]}" < "$BACKUP_FILE"
  fi
fi

SANITY_SQL="SELECT 'restaurants' AS table_name, COUNT(*) AS row_count FROM restaurants UNION ALL SELECT 'users', COUNT(*) FROM users UNION ALL SELECT 'customers', COUNT(*) FROM customers UNION ALL SELECT 'menu_items', COUNT(*) FROM menu_items UNION ALL SELECT 'orders', COUNT(*) FROM orders UNION ALL SELECT 'order_items', COUNT(*) FROM order_items UNION ALL SELECT 'order_events', COUNT(*) FROM order_events UNION ALL SELECT 'payment_proofs', COUNT(*) FROM payment_proofs UNION ALL SELECT 'messages', COUNT(*) FROM messages ORDER BY table_name; SELECT MAX(created_at) AS latest_order_at, COUNT(*) AS total_orders FROM orders;"

echo ""
echo "Sanity check results on $TEMP_DB:"
run_psql "$TEMP_DB" "$SANITY_SQL"

echo "Restore test PASSED cleanly."
