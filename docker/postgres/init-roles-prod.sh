#!/bin/sh
set -eu

APP_USER="${POSTGRES_APP_USER:-whatsapp_app}"
APP_PASSWORD="${POSTGRES_APP_PASSWORD:-}"

if [ -z "$APP_PASSWORD" ]; then
  echo "ERROR: POSTGRES_APP_PASSWORD must be set for non-owner RLS role initialization." >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set=app_user="$APP_USER" \
  --set=app_password="$APP_PASSWORD" \
  --set=owner_user="$POSTGRES_USER" <<'EOSQL'
SELECT format(
  'DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = %L) THEN CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L; ELSE ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L; END IF; END $$;',
  :'app_user', :'app_user', :'app_password', :'app_user', :'app_password'
) \gexec

SELECT format('GRANT USAGE ON SCHEMA public TO %I;', :'app_user') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I;', :'app_user') \gexec
SELECT format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I;', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I;', :'owner_user', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I;', :'owner_user', :'app_user') \gexec
EOSQL
