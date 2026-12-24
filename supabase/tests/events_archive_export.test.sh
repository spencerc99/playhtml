#!/usr/bin/env bash
# ABOUTME: Runs the events archive export and site-delete erase tests against a throwaway PostgreSQL 15.
# ABOUTME: The tests themselves live in extension/worker/src/__tests__/eventsArchiveExport.test.ts.

set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
worker_dir="$script_dir/../../extension/worker"

# EVENTS_ARCHIVE_TEST_PG="host=... dbname=..." runs against an existing (empty) database
# instead of starting a Docker container. The test needs psql on PATH (or PSQL=...).
if [[ -z "${EVENTS_ARCHIVE_TEST_PG:-}" ]]; then
  container="events-archive-export-test-$$"
  cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
  trap cleanup EXIT
  docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=playhtml \
    -p 127.0.0.1::5432 postgres:15-alpine >/dev/null
  port="$(docker port "$container" 5432/tcp | head -1 | sed 's/.*://')"
  export EVENTS_ARCHIVE_TEST_PG="host=127.0.0.1 port=$port dbname=playhtml user=postgres password=postgres"
  until docker exec "$container" pg_isready -U postgres -d playhtml >/dev/null 2>&1 \
    && psql "$EVENTS_ARCHIVE_TEST_PG" -XAtc 'select 1' >/dev/null 2>&1; do
    sleep 0.2
  done
fi

cd "$worker_dir"
bunx vitest run src/__tests__/eventsArchiveExport.test.ts
