#!/usr/bin/env bash
# ABOUTME: Verifies record_page_declared_canonicals against real PostgreSQL.
# ABOUTME: Covers insert, newest-wins updates, late batches, withdrawals, duplicate pages in one batch, and grants.

set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
migration_path="$script_dir/../migrations/20261216090000_extension_page_declared_canonicals.sql"
container="page-declared-canonicals-test-$$"

cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
}
trap cleanup EXIT

run_sql() {
  docker exec "$container" psql -X -v ON_ERROR_STOP=1 -At -U postgres -d playhtml -c "$1"
}

assert_equals() {
  if [[ "$1" != "$2" ]]; then
    echo "Expected '$1', got '$2'" >&2
    exit 1
  fi
}

record() {
  run_sql "select public.record_page_declared_canonicals('$1'::jsonb)"
}

canonical_of() {
  run_sql "select declared_canonical_url from public.page_declared_canonicals where page_ref = '$1'"
}

docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=playhtml postgres:15-alpine >/dev/null

until run_sql "select 1" >/dev/null 2>&1; do
  sleep 0.1
done

# Supabase's roles, so the migration's grants apply.
run_sql "create role anon nologin; create role authenticated nologin; create role service_role nologin" >/dev/null

docker cp "$migration_path" "$container:/page_declared_canonicals.sql"
docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d playhtml -f /page_declared_canonicals.sql >/dev/null

assert_equals "1" "$(record '[{"page_ref":"a","declared_canonical_url":"https://example.com/w?v=1","observed_at_ts":"2026-01-01T00:00:10Z"}]')"
assert_equals "https://example.com/w?v=1" "$(canonical_of a)"

# A newer observation replaces the canonical; an older, late batch does not.
assert_equals "1" "$(record '[{"page_ref":"a","declared_canonical_url":"https://example.com/w?v=2","observed_at_ts":"2026-01-01T00:00:20Z"}]')"
assert_equals "0" "$(record '[{"page_ref":"a","declared_canonical_url":"https://example.com/w?v=old","observed_at_ts":"2026-01-01T00:00:15Z"}]')"
assert_equals "https://example.com/w?v=2" "$(canonical_of a)"

# Several observations of one page in a batch keep the newest; incomplete rows are skipped.
assert_equals "1" "$(record '[{"page_ref":"b","declared_canonical_url":"https://example.com/x?id=new","observed_at_ts":"2026-01-01T00:00:30Z"},{"page_ref":"b","declared_canonical_url":"https://example.com/x?id=old","observed_at_ts":"2026-01-01T00:00:05Z"},{"page_ref":"c","observed_at_ts":"2026-01-01T00:00:05Z"}]')"
assert_equals "https://example.com/x?id=new" "$(canonical_of b)"
assert_equals "0" "$(run_sql "select count(*) from public.page_declared_canonicals where page_ref = 'c'")"

# A newer "declares none" observation clears the canonical, and a late older one cannot restore it.
assert_equals "1" "$(record '[{"page_ref":"b","declared_canonical_url":null,"observed_at_ts":"2026-01-01T00:00:40Z"}]')"
assert_equals "" "$(canonical_of b)"
assert_equals "0" "$(record '[{"page_ref":"b","declared_canonical_url":"https://example.com/x?id=new","observed_at_ts":"2026-01-01T00:00:35Z"}]')"
assert_equals "" "$(canonical_of b)"
# A page that comes back with a canonical later counts again.
assert_equals "1" "$(record '[{"page_ref":"b","declared_canonical_url":"https://example.com/x?id=back","observed_at_ts":"2026-01-01T00:00:50Z"}]')"
assert_equals "https://example.com/x?id=back" "$(canonical_of b)"
# "Declares none" for a page with no row adds nothing; an older one for a row changes nothing.
assert_equals "0" "$(record '[{"page_ref":"d","declared_canonical_url":null,"observed_at_ts":"2026-01-01T00:00:40Z"}]')"
assert_equals "0" "$(run_sql "select count(*) from public.page_declared_canonicals where page_ref = 'd'")"
assert_equals "0" "$(record '[{"page_ref":"a","declared_canonical_url":null,"observed_at_ts":"2026-01-01T00:00:01Z"}]')"
assert_equals "https://example.com/w?v=2" "$(canonical_of a)"

# Only the Worker's service role may record canonicals or read the table.
assert_equals "t" "$(run_sql "select has_function_privilege('service_role', 'public.record_page_declared_canonicals(jsonb)', 'execute')")"
assert_equals "f" "$(run_sql "select has_function_privilege('anon', 'public.record_page_declared_canonicals(jsonb)', 'execute')")"
assert_equals "f" "$(run_sql "select has_table_privilege('anon', 'public.page_declared_canonicals', 'select')")"

echo "page_declared_canonicals: ok"
