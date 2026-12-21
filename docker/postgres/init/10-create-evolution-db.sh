#!/bin/sh
set -eu

: "${EVOLUTION_DB_NAME:?EVOLUTION_DB_NAME is required}"

psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=ON_ERROR_STOP=1 --set=evolution_db="$EVOLUTION_DB_NAME" <<'SQL'
SELECT format('CREATE DATABASE %I', :'evolution_db')
WHERE NOT EXISTS (
  SELECT 1 FROM pg_database WHERE datname = :'evolution_db'
) \gexec
SQL
