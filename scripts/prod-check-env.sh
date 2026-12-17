#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${1:-.env.production}"

if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: Environment file '$ENV_FILE' not found." >&2
  echo "Copy .env.production.example to .env.production and fill in all required secrets." >&2
  exit 1
fi

# Load variables safely without executing arbitrary shell commands
while IFS= read -r line || [ -n "$line" ]; do
  # Strip optional CR (CRLF safety)
  line="${line%$'\r'}"
  # Skip blank lines and comments
  case "$line" in
    ""|\#*) continue ;;
  esac
  # Strip optional leading 'export '
  line="${line#export }"
  key="${line%%=*}"
  val="${line#*=}"
  # Trim surrounding quotes if present
  if [[ "$val" =~ ^\"(.*)\"$ ]]; then
    val="${BASH_REMATCH[1]}"
  elif [[ "$val" =~ ^\'(.*)\'$ ]]; then
    val="${BASH_REMATCH[1]}"
  fi
  if [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    export "$key=$val"
  fi
done < "$ENV_FILE"

ERRORS=0

fail() {
  echo "  [FAIL] $1" >&2
  ERRORS=$((ERRORS + 1))
}

require_non_empty() {
  local name="$1"
  local val="${!name:-}"
  if [ -z "$val" ]; then
    fail "$name is missing or empty"
    return 1
  fi
  return 0
}

reject_placeholders() {
  local name="$1"
  local val="${!name:-}"
  local lower
  lower="$(printf '%s' "$val" | tr '[:upper:]' '[:lower:]')"
  if [[ "$lower" == *"change_me"* ]] || [[ "$lower" == *"your_"* ]] || [[ "$lower" == *"replace_me"* ]] || [[ "$lower" == *"placeholder"* ]]; then
    fail "$name still contains an example placeholder value"
  fi
}

check_min_length() {
  local name="$1"
  local min_len="$2"
  local val="${!name:-}"
  if [ "${#val}" -lt "$min_len" ]; then
    fail "$name must be at least $min_len characters long (got ${#val})"
  fi
}

echo "Checking production environment in '$ENV_FILE'..."

REQUIRED_VARS=(
  DOMAIN
  NODE_ENV
  POSTGRES_USER
  POSTGRES_PASSWORD
  POSTGRES_DB
  POSTGRES_APP_USER
  POSTGRES_APP_PASSWORD
  DATABASE_URL
  DATABASE_MIGRATE_URL
  REDIS_PASSWORD
  REDIS_URL
  CORS_ORIGIN
  APP_BASE_URL
  NEXT_PUBLIC_API_URL
  JWT_SECRET
  WA_APP_SECRET
  WA_VERIFY_TOKEN
  WA_TOKEN_ENC_KEY
  VAPID_PUBLIC_KEY
  VAPID_PRIVATE_KEY
  VAPID_SUBJECT
  NEXT_PUBLIC_VAPID_PUBLIC_KEY
  SMTP_HOST
  SMTP_PORT
  SMTP_USER
  SMTP_PASSWORD
  MAIL_FROM
)

for var in "${REQUIRED_VARS[@]}"; do
  if require_non_empty "$var"; then
    reject_placeholders "$var"
  fi
done

# Specific production rules matching apps/api/src/config/env.ts
if [ "${NODE_ENV:-}" != "production" ]; then
  fail "NODE_ENV must be 'production' (got '${NODE_ENV:-}')"
fi

if [ "${DOMAIN:-}" = "app.example.com" ] || [ "${DOMAIN:-}" = "example.com" ]; then
  fail "DOMAIN still uses example value '${DOMAIN:-}'"
fi

if [ "${POSTGRES_PASSWORD:-}" = "postgres" ] || [ "${POSTGRES_PASSWORD:-}" = "password" ]; then
  fail "POSTGRES_PASSWORD uses an insecure default"
fi
check_min_length POSTGRES_PASSWORD 12

if [ "${POSTGRES_APP_PASSWORD:-}" = "whatsapp_app_dev" ] || [ "${POSTGRES_APP_PASSWORD:-}" = "postgres" ]; then
  fail "POSTGRES_APP_PASSWORD uses an insecure default"
fi
check_min_length POSTGRES_APP_PASSWORD 12

if [ "${POSTGRES_APP_USER:-}" = "${POSTGRES_USER:-}" ]; then
  fail "POSTGRES_APP_USER must differ from POSTGRES_USER so RLS applies to a non-owner role"
fi

if [ "${POSTGRES_APP_PASSWORD:-}" = "${POSTGRES_PASSWORD:-}" ]; then
  fail "POSTGRES_APP_PASSWORD should differ from POSTGRES_PASSWORD"
fi

check_min_length REDIS_PASSWORD 12

# JWT_SECRET >= 32 chars and not dev default
check_min_length JWT_SECRET 32
if [[ "${JWT_SECRET:-}" == *"dev_jwt_secret"* ]] || [ "$(printf '%s' "${JWT_SECRET:-}" | tr '[:upper:]' '[:lower:]')" = "secret" ]; then
  fail "JWT_SECRET uses a development default"
fi

# WhatsApp secrets and 32-byte encryption key
if [[ "${WA_APP_SECRET:-}" == *"dev_wa_app_secret"* ]]; then
  fail "WA_APP_SECRET uses a development default"
fi
check_min_length WA_APP_SECRET 16

if [[ "${WA_VERIFY_TOKEN:-}" == *"dev_wa_verify_token"* ]]; then
  fail "WA_VERIFY_TOKEN uses a development default"
fi
check_min_length WA_VERIFY_TOKEN 16

DEV_ENC_KEY="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
if [ "${WA_TOKEN_ENC_KEY:-}" = "$DEV_ENC_KEY" ]; then
  fail "WA_TOKEN_ENC_KEY uses the development default key"
fi
if ! [[ "${WA_TOKEN_ENC_KEY:-}" =~ ^[0-9a-fA-F]{64}$ ]] && [ "${#WA_TOKEN_ENC_KEY}" -lt 43 ]; then
  fail "WA_TOKEN_ENC_KEY must be a 64-char hex string or 32-byte base64 key"
fi

# VAPID keys
check_min_length VAPID_PUBLIC_KEY 20
check_min_length VAPID_PRIVATE_KEY 20
if [ "${NEXT_PUBLIC_VAPID_PUBLIC_KEY:-}" != "${VAPID_PUBLIC_KEY:-}" ]; then
  fail "NEXT_PUBLIC_VAPID_PUBLIC_KEY must match VAPID_PUBLIC_KEY"
fi
if [[ "${VAPID_SUBJECT:-}" != mailto:* ]] && [[ "${VAPID_SUBJECT:-}" != https://* ]]; then
  fail "VAPID_SUBJECT must start with mailto: or https://"
fi
if [ "${VAPID_SUBJECT:-}" = "mailto:admin@example.com" ] && [ "${DOMAIN:-}" != "localhost" ]; then
  fail "VAPID_SUBJECT still uses example email 'mailto:admin@example.com'"
fi

# CORS and URLs
if [[ "${CORS_ORIGIN:-}" == *"*"* ]]; then
  fail "CORS_ORIGIN cannot contain '*' in production"
fi
if [ "${DOMAIN:-}" != "localhost" ]; then
  if [[ "${CORS_ORIGIN:-}" == *"example.com"* ]] || [[ "${APP_BASE_URL:-}" == *"example.com"* ]] || [[ "${NEXT_PUBLIC_API_URL:-}" == *"example.com"* ]] || [[ "${MAIL_FROM:-}" == *"example.com"* ]]; then
    fail "Production URLs or MAIL_FROM still reference 'example.com'"
  fi
fi

if [ "$ERRORS" -gt 0 ]; then
  echo "Environment check FAILED with $ERRORS error(s)." >&2
  exit 1
fi

echo "Environment check PASSED."
