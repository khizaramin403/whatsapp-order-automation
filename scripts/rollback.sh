#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
ENV_FILE="${1:-${ENV_FILE:-.env.production}}"
SERVICES=(api worker web)

if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: Environment file '$ENV_FILE' not found." >&2
  exit 1
fi

compose() {
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

read_env_value() {
  local key="$1"
  local val
  val="$(grep -E "^[[:space:]]*${key}=" "$ENV_FILE" | head -n 1 | cut -d '=' -f 2- | tr -d '\r' || true)"
  val="${val#\"}"
  val="${val%\"}"
  val="${val#\'}"
  val="${val%\'}"
  printf '%s' "$val"
}

DOMAIN="$(read_env_value DOMAIN)"
PROJECT_NAME="$(compose config --format json 2>/dev/null | node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync(0,'utf8'));console.log(d.name||'');" 2>/dev/null || true)"
if [ -z "$PROJECT_NAME" ]; then
  PROJECT_NAME="$(basename "$REPO_ROOT" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_-' '-')"
fi

echo "==> 1/3 Checking :previous image tags for project '$PROJECT_NAME'..."
for svc in "${SERVICES[@]}"; do
  cid="$(compose ps -q "$svc" 2>/dev/null | head -n 1 || true)"
  img_name=""
  if [ -n "$cid" ]; then
    img_name="$(docker inspect --format='{{.Config.Image}}' "$cid" 2>/dev/null || true)"
  fi
  if [ -z "$img_name" ]; then
    img_name="${PROJECT_NAME}-${svc}:latest"
  fi
  repo="${img_name%:*}"
  if ! docker image inspect "${repo}:previous" >/dev/null 2>&1; then
    echo "ERROR: Missing rollback image '${repo}:previous'. Cannot roll back." >&2
    exit 1
  fi
done

echo "==> 2/3 Restoring :previous tags and restarting worker, api, web..."
for svc in "${SERVICES[@]}"; do
  cid="$(compose ps -q "$svc" 2>/dev/null | head -n 1 || true)"
  img_name=""
  if [ -n "$cid" ]; then
    img_name="$(docker inspect --format='{{.Config.Image}}' "$cid" 2>/dev/null || true)"
  fi
  if [ -z "$img_name" ]; then
    img_name="${PROJECT_NAME}-${svc}:latest"
  fi
  repo="${img_name%:*}"
  docker tag "${repo}:previous" "${img_name}"
  echo "    Restored ${img_name} from ${repo}:previous"
done

compose up -d --no-build --no-deps --force-recreate --timeout 20 worker
compose up -d --no-build --no-deps --force-recreate api web

echo "==> 3/3 Verifying /ready after rollback..."
CURL_EXTRA_FLAGS=()
if [ "$DOMAIN" = "localhost" ] || [ "$DOMAIN" = "127.0.0.1" ]; then
  CURL_EXTRA_FLAGS=(-k)
fi

for attempt in $(seq 1 20); do
  if compose exec -T api node -e "fetch('http://127.0.0.1:4000/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    if [ -z "$DOMAIN" ] || curl -fsS "${CURL_EXTRA_FLAGS[@]}" --max-time 5 "https://${DOMAIN}/ready" >/dev/null 2>&1; then
      echo "Rollback succeeded! Service is /ready."
      echo "Note: If the failed deploy included a database migration, check schema compatibility with 'prisma migrate status'."
      exit 0
    fi
  fi
  echo "    Waiting for /ready after rollback (attempt $attempt/20)..."
  sleep 3
done

echo "ERROR: Service did not become /ready after rollback. Inspect logs:" >&2
echo "  docker compose -f $COMPOSE_FILE --env-file $ENV_FILE logs --tail=100 api worker web caddy" >&2
exit 1
