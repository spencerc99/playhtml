#!/usr/bin/env bash
# ABOUTME: Verifies the Worker's collection_events write and read functions against real PostgreSQL.
# ABOUTME: Checks dedupe on ingest, optional filters, keyset paging, index use, and function grants.

set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
migration_path="$script_dir/../migrations/20261221070000_extension_collection_events_rpcs.sql"
container="collection-events-rpcs-test-$$"

# COLLECTION_EVENTS_TEST_PSQL="psql -h ... -U postgres -d db" runs against an existing
# server instead of starting a Docker container.
if [[ -n "${COLLECTION_EVENTS_TEST_PSQL:-}" ]]; then
  run_sql() { $COLLECTION_EVENTS_TEST_PSQL -X -v ON_ERROR_STOP=1 -At -c "$1"; }
  apply_migration() { $COLLECTION_EVENTS_TEST_PSQL -X -v ON_ERROR_STOP=1 -q -f "$migration_path" >/dev/null; }
  cleanup() { :; }
else
  run_sql() { docker exec "$container" psql -X -v ON_ERROR_STOP=1 -At -U postgres -d playhtml -c "$1"; }
  apply_migration() {
    docker cp "$migration_path" "$container:/collection_events_rpcs.sql"
    docker exec "$container" psql -X -v ON_ERROR_STOP=1 -q -U postgres -d playhtml -f /collection_events_rpcs.sql >/dev/null
  }
  cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
  docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=playhtml postgres:15-alpine >/dev/null
fi
trap cleanup EXIT

until run_sql "select 1" >/dev/null 2>&1; do
  sleep 0.1
done

assert_equals() {
  if [[ "$1" != "$2" ]]; then
    echo "Expected '${1:0:300}', got '${2:0:300}'" >&2
    exit 1
  fi
}

run_sql "do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if; if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if; if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if; end \$\$" >/dev/null
# The production shape, including the generated domain column and the indexes the reads use.
run_sql "create table public.collection_events (
  id text primary key, type text not null, ts timestamptz not null,
  participant_id text not null, session_id text not null, url text,
  viewport_width integer, viewport_height integer, timezone text, data jsonb not null,
  domain text generated always as (regexp_replace(regexp_replace(regexp_replace(regexp_replace(url, '^https?://', ''), '^www\.', ''), '/.*$', ''), ':[0-9]+$', '')) stored)" >/dev/null
run_sql "create index idx_events_ts on public.collection_events (ts desc);
  create index idx_events_type_ts_desc on public.collection_events (type, ts desc);
  create index idx_events_domain_type_ts on public.collection_events (domain, type, ts desc)" >/dev/null

# daily_counts and its trigger as production defines them: the trigger function
# names the table without a schema.
run_sql "create table public.daily_counts (day date not null, type text not null, count integer not null default 0, primary key (day, type));
  create function public.increment_daily_count() returns trigger language plpgsql as \$\$
  begin
    insert into daily_counts (day, type, count) values (date_trunc('day', new.ts)::date, new.type, 1)
    on conflict (day, type) do update set count = daily_counts.count + 1;
    return new;
  end; \$\$;
  create trigger trg_daily_count after insert on public.collection_events for each row execute function public.increment_daily_count()" >/dev/null

apply_migration

# --- ingest_collection_events ---------------------------------------------------

batch='[
  {"id":"a","type":"cursor","ts":"2026-03-01T00:00:00.000Z","participant_id":"pk_1","session_id":"sid_1",
   "url":"https://www.example.com:8080/x","viewport_width":1024,"viewport_height":768,"timezone":"UTC","data":{"event":"move","x":0.5}},
  {"id":"b","type":"navigation","ts":"2026-03-01T00:00:01.000Z","participant_id":"pk_1","session_id":"sid_1","data":{"event":"focus"}},
  {"id":"a","type":"cursor","ts":"2026-03-01T00:00:00.000Z","participant_id":"pk_1","session_id":"sid_1","data":{"event":"move"}}
]'
assert_equals "2" "$(run_sql "select public.ingest_collection_events('$batch'::jsonb)")"
# A retried batch stores nothing new.
assert_equals "0" "$(run_sql "select public.ingest_collection_events('$batch'::jsonb)")"
assert_equals "2" "$(run_sql "select count(*) from public.collection_events")"
# Each new row is counted once, through the trigger, under the function's empty search_path.
assert_equals "cursor:1,navigation:1" "$(run_sql "select string_agg(type || ':' || count, ',' order by type) from public.daily_counts")"
# Fields arrive as given, the domain is derived, and missing keys are NULL.
assert_equals "example.com|1024|768|UTC|0.5" "$(run_sql "select domain || '|' || viewport_width || '|' || viewport_height || '|' || timezone || '|' || (data->>'x') from public.collection_events where id = 'a'")"
assert_equals "t" "$(run_sql "select url is null and viewport_width is null and timezone is null from public.collection_events where id = 'b'")"
if run_sql "select public.ingest_collection_events('{\"id\":\"x\"}'::jsonb)" >/dev/null 2>&1; then
  echo "ingest_collection_events accepted a non-array" >&2
  exit 1
fi
run_sql "truncate public.collection_events" >/dev/null

# --- recent_events_page ---------------------------------------------------------

# 3 types x 2 domains x 3 participants, 3,000 rows one second apart, plus 25 rows
# sharing one timestamp so the id tiebreak has to page them.
run_sql "insert into public.collection_events (id, type, ts, participant_id, session_id, url, data)
  select 'e' || lpad(n::text, 5, '0'),
         (array['cursor','viewport','navigation'])[1 + n % 3],
         timestamptz '2026-01-01' + n * interval '1 second',
         'pk_' || (n % 3), 's',
         case when n % 2 = 0 then 'https://one.example/p' || n else 'https://two.example/p' || n end,
         '{}'::jsonb
  from generate_series(1, 3000) n" >/dev/null
run_sql "insert into public.collection_events (id, type, ts, participant_id, session_id, url, data)
  select 'tie-' || lpad(n::text, 2, '0'), 'cursor', timestamptz '2026-01-01 00:30:00.5', 'pk_9', 's', 'https://one.example/', '{}'::jsonb
  from generate_series(1, 25) n" >/dev/null
run_sql "analyze public.collection_events" >/dev/null

# Each filter matches the same query written by hand.
check_filter() {
  local args="$1" where="$2" limit="${3:-1000}"
  local got expected
  got="$(run_sql "select coalesce(string_agg(id, ',' order by ts desc, id desc), '') from public.recent_events_page($args)")"
  expected="$(run_sql "select coalesce(string_agg(id, ',' order by ts desc, id desc), '') from (select id, ts from public.collection_events where $where order by ts desc, id desc limit $limit) t")"
  assert_equals "$expected" "$got"
}
check_filter "p_limit => 50" "true" 50
check_filter "p_type => 'viewport', p_limit => 200" "type = 'viewport'" 200
check_filter "p_domain => 'two.example', p_limit => 200" "domain = 'two.example'" 200
check_filter "p_participant_id => 'pk_2', p_type => 'cursor'" "participant_id = 'pk_2' and type = 'cursor'"
check_filter "p_from => '2026-01-01 00:10:00', p_to => '2026-01-01 00:20:00'" "ts between '2026-01-01 00:10:00' and '2026-01-01 00:20:00'"
check_filter "p_type => 'cursor', p_domain => 'one.example', p_participant_id => 'pk_0', p_from => '2026-01-01 00:05:00'" \
  "type = 'cursor' and domain = 'one.example' and participant_id = 'pk_0' and ts >= '2026-01-01 00:05:00'"
# The limit is clamped to one Supabase page.
assert_equals "1000" "$(run_sql "select count(*) from public.recent_events_page(p_limit => 5000)")"
assert_equals "1" "$(run_sql "select count(*) from public.recent_events_page(p_limit => 0)")"
# The columns /events/recent reads, domain included.
assert_equals "one.example" "$(run_sql "select domain from public.recent_events_page(p_participant_id => 'pk_9', p_limit => 1)")"

# Paging 7 rows at a time through every cursor event returns each exactly once, in order.
expected_ids="$(run_sql "select string_agg(id, ',' order by ts desc, id desc) from public.collection_events where type = 'cursor'")"
before_ts=""
before_id=""
ids=""
while :; do
  if [[ -z "$before_id" ]]; then
    page="$(run_sql "select id || '|' || to_char(ts at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') from public.recent_events_page(p_type => 'cursor', p_limit => 7)")"
  else
    page="$(run_sql "select id || '|' || to_char(ts at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') from public.recent_events_page(p_type => 'cursor', p_before_ts => '$before_ts', p_before_id => '$before_id', p_limit => 7)")"
  fi
  [[ -z "$page" ]] && break
  page_ids="$(printf '%s\n' "$page" | cut -d'|' -f1 | paste -sd, -)"
  ids="${ids:+$ids,}$page_ids"
  last="$(printf '%s\n' "$page" | tail -1)"
  before_id="${last%%|*}"
  before_ts="${last##*|}"
  [[ "$(printf '%s\n' "$page" | wc -l | tr -d ' ')" -lt 7 ]] && break
done
assert_equals "$expected_ids" "$ids"

# A cursor needs both halves.
if run_sql "select count(*) from public.recent_events_page(p_before_ts => now())" >/dev/null 2>&1; then
  echo "recent_events_page accepted a cursor without an id" >&2
  exit 1
fi

# Each filter reads through its index instead of scanning the table.
run_sql "insert into public.collection_events (id, type, ts, participant_id, session_id, url, data)
  select 'bulk' || n, case when n % 1000 = 0 then 'keyboard' else (array['cursor','viewport','navigation'])[1 + n % 3] end,
         timestamptz '2025-06-01' + n * interval '1 second', 'pk_bulk', 's',
         'https://d' || (n % 500) || '.example/', '{}'::jsonb
  from generate_series(1, 200000) n" >/dev/null
run_sql "analyze public.collection_events" >/dev/null
plan_for() {
  run_sql "load 'auto_explain'; set auto_explain.log_min_duration = 0; set auto_explain.log_nested_statements = on; set client_min_messages = log; set auto_explain.log_level = notice; select count(*) from public.recent_events_page($1)" 2>&1
}
assert_plan_uses() {
  local args="$1" index="$2" plan
  plan="$(plan_for "$args")"
  if ! grep -q "$index" <<<"$plan"; then
    echo "Expected $index for recent_events_page($args):" >&2
    echo "$plan" >&2
    exit 1
  fi
}
assert_plan_uses "p_type => 'keyboard', p_limit => 1000" "idx_events_type_ts_desc"
assert_plan_uses "p_domain => 'd7.example', p_type => 'cursor', p_limit => 1000" "idx_events_domain_type_ts"
assert_plan_uses "p_from => '2026-01-01 00:40:00', p_limit => 1000" "idx_events_ts"

# --- recent_participant_ids -----------------------------------------------------

assert_equals "pk_0,pk_2,pk_1" "$(run_sql "select string_agg(p, ',') from public.recent_participant_ids('2026-01-01 00:49:58', 3) p")"
assert_equals "1000" "$(run_sql "select count(*) from public.recent_participant_ids('2025-01-01', 5000)")"
assert_equals "0" "$(run_sql "select count(*) from public.recent_participant_ids('2027-01-01', 10)")"

# --- grants -----------------------------------------------------------------------

for role in anon authenticated; do
  for call in "public.ingest_collection_events('[]'::jsonb)" "public.recent_events_page()" "public.recent_participant_ids(now())"; do
    if run_sql "set role $role; select * from $call" >/dev/null 2>&1; then
      echo "$role was able to call $call" >&2
      exit 1
    fi
  done
done
run_sql "grant usage on schema public to service_role; grant select, insert on public.collection_events to service_role" >/dev/null
assert_equals "0" "$(run_sql "set role service_role; select public.ingest_collection_events('[]'::jsonb)" | tail -1)"
assert_equals "5" "$(run_sql "set role service_role; select count(*) from public.recent_events_page(p_limit => 5)" | tail -1)"

echo "collection events rpcs: ok"
