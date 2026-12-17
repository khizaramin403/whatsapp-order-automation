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

echo "==> 1/7 Validating environment ($ENV_FILE)..."
bash scripts/prod-check-env.sh "$ENV_FILE"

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
if [ -z "$DOMAIN" ]; then
  echo "ERROR: DOMAIN is missing in '$ENV_FILE'." >&2
  exit 1
fi

compose() {
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

echo "==> 2/7 Saving previous image tags for rollback..."
SAVED_PREVIOUS=0
for svc in "${SERVICES[@]}"; do
  cid="$(compose ps -q "$svc" 2>/dev/null | head -n 1 || true)"
  if [ -n "$cid" ]; then
    img_name="$(docker inspect --format='{{.Config.Image}}' "$cid" 2>/dev/null || true)"
    img_id="$(docker inspect --format='{{.Image}}' "$cid" 2>/dev/null || true)"
    if [ -n "$img_name" ] && [ -n "$img_id" ]; then
      repo="${img_name%:*}"
      docker tag "$img_id" "${repo}:previous"
      echo "    Tagged ${repo}:previous -> $img_id"
      SAVED_PREVIOUS=1
    fi
  fi
done

if [ "$SAVED_PREVIOUS" -eq 0 ]; then
  echo "    No running containers found to tag as :previous (initial deploy)."
fi

echo "==> 3/7 Pulling latest code (fast-forward only)..."
git pull --ff-only

echo "==> 4/7 Building updated images (api, worker, web, migrator)..."
compose build api worker web migrator

echo "==> 5/7 Running database migrations with migration role (DATABASE_MIGRATE_URL)..."
compose run --rm migrator pnpm --filter @app/api exec prisma migrate deploy

echo "==> 6/7 Restarting worker (graceful shutdown), api, web, and caddy..."
# Give worker time to finish in-flight BullMQ jobs before stopping
compose up -d --no-deps --timeout 20 worker
compose up -d --no-deps api web
compose up -d --no-deps caddy

echo "==> 7/7 Verifying /ready health check..."
READY_OK=0
CURL_EXTRA_FLAGS=()
if [ "$DOMAIN" = "localhost" ] || [ "$DOMAIN" = "127.0.0.1" ]; then
  CURL_EXTRA_FLAGS=(-k)
fi

for attempt in $(seq 1 20); do
  API_READY=0
  PROXY_READY=0

  if compose exec -T api node -e "fetch('http://127.0.0.1:4000/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    API_READY=1
  fi

  if curl -fsS "${CURL_EXTRA_FLAGS[@]}" --max-time 5 "https://${DOMAIN}/ready" >/dev/null 2>&1; then
    PROXY_READY=1
  fi

  if [ "$API_READY" -eq 1 ] && [ "$PROXY_READY" -eq 1 ]; then
    READY_OK=1
    break
  fi

  echo "    Waiting for /ready (attempt $attempt/20: api=$API_READY proxy=$PROXY_READY)..."
  sleep 3
done

if [ "$READY_OK" -eq 1 ]; then
  echo "Deploy succeeded! https://${DOMAIN}/ready is healthy."
  exit 0
fi

echo "ERROR: /ready failed after restart." >&2
if [ "$SAVED_PREVIOUS" -eq 1 ]; then
  echo "Triggering automatic rollback to :previous images..." >&2
  bash scripts/rollback.sh "$ENV_FILE"
else
  echo "No :previous images available for automatic rollback. Inspect logs with:" >&2
  echo "  docker compose -f $COMPOSE_FILE --env-file $ENV_FILE logs --tail=100 api worker web caddy" >&2
fi
exit 1
