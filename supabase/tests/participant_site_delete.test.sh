#!/usr/bin/env bash
# ABOUTME: Verifies deleting one participant's events from one site against real PostgreSQL.
# ABOUTME: Checks subdomains, names with underscores, participant isolation, batches, and function grants.

set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
container="participant-site-delete-test-$$"

cleanup() {
  docker rm -fv "$container" >/dev/null 2>&1 || true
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

docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=playhtml postgres:15-alpine >/dev/null

until run_sql "select 1" >/dev/null 2>&1; do
  sleep 0.1
done

run_sql "create role anon nologin; create role authenticated nologin; create role service_role nologin" >/dev/null
run_sql "create table public.collection_events (id text primary key, participant_id text not null, domain text)" >/dev/null

for migration in \
  20261108220000_extension_delete_participant_site_events.sql \
  20261226200000_extension_delete_site_events_underscore.sql; do
  docker cp "$script_dir/../migrations/$migration" "$container:/$migration"
  docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d playhtml -f "/$migration" >/dev/null
done

run_sql "insert into public.collection_events (id, participant_id, domain) values
  ('own', 'me', 'my_app.example.com'),
  ('sub', 'me', 'Beta.my_app.example.com'),
  ('wildcard', 'me', 'beta.my-app.example.com'),
  ('suffix', 'me', 'notmy_app.example.com'),
  ('parent', 'me', 'example.com'),
  ('none', 'me', null),
  ('theirs', 'them', 'my_app.example.com')" >/dev/null

assert_equals "2" "$(run_sql "select public.delete_participant_site_events('me', 'my_app.example.com')")"
assert_equals "none,parent,suffix,theirs,wildcard" "$(run_sql "select string_agg(id, ',' order by id) from public.collection_events")"

# A plain host still takes its subdomains, a batch at a time.
assert_equals "2" "$(run_sql "select public.delete_participant_site_events('me', 'example.com', 2)")"
assert_equals "1" "$(run_sql "select public.delete_participant_site_events('me', 'example.com', 2)")"
assert_equals "none,theirs" "$(run_sql "select string_agg(id, ',' order by id) from public.collection_events")"

for host in "%.com" "localhost" "Example.com" "a.com/x"; do
  if run_sql "select public.delete_participant_site_events('me', '$host')" >/dev/null 2>&1; then
    echo "accepted '$host' as a site" >&2
    exit 1
  fi
done

for role in anon authenticated; do
  if run_sql "set role $role; select public.delete_participant_site_events('them', 'my_app.example.com')" >/dev/null 2>&1; then
    echo "$role was able to call delete_participant_site_events" >&2
    exit 1
  fi
done

echo "participant site delete: ok"
