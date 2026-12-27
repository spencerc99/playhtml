#!/usr/bin/env bash
# ABOUTME: Walks collection_events_v2 through every storage phase against real PostgreSQL.
# ABOUTME: Checks dual writes, backfill, identical reads from both tables, counts, deletes, partitions and grants.

set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
migrations_dir="$script_dir/../migrations"
migrations=(
  20261030014153_extension_participant_restore_index.sql
  20261108220000_extension_delete_participant_site_events.sql
  20261118010000_extension_events_urlhash_type_ts_index.sql
  20261118010100_extension_page_events.sql
  20261226200000_extension_delete_site_events_underscore.sql
  20261227090000_extension_collection_events_rpcs.sql
  20261227090100_extension_collection_events_v2.sql
)
container="collection-events-v2-test-$$"

# COLLECTION_EVENTS_TEST_PSQL="psql -h ... -U postgres -d db" runs against an existing
# (empty) database instead of starting a Docker container.
if [[ -n "${COLLECTION_EVENTS_TEST_PSQL:-}" ]]; then
  run_sql() { $COLLECTION_EVENTS_TEST_PSQL -X -v ON_ERROR_STOP=1 -At -c "$1"; }
  apply_migration() { $COLLECTION_EVENTS_TEST_PSQL -X -v ON_ERROR_STOP=1 -q -1 -f "$migrations_dir/$1" >/dev/null; }
  cleanup() { :; }
else
  run_sql() { docker exec "$container" psql -X -v ON_ERROR_STOP=1 -At -U postgres -d playhtml -c "$1"; }
  apply_migration() {
    docker cp "$migrations_dir/$1" "$container:/$1"
    docker exec "$container" psql -X -v ON_ERROR_STOP=1 -q -1 -U postgres -d playhtml -f "/$1" >/dev/null
  }
  cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
  docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=playhtml postgres:15-alpine >/dev/null
fi
trap cleanup EXIT

until run_sql "select 1" >/dev/null 2>&1; do
  sleep 0.1
done

# Runs SQL as the Worker does.
as_worker() { run_sql "set role service_role; $1" | sed '/^SET$/d'; }

assert_equals() {
  if [[ "$1" != "$2" ]]; then
    echo "Expected '${1:0:400}', got '${2:0:400}'" >&2
    exit 1
  fi
}

set_phase() { run_sql "update public.collection_events_storage set phase = '$1'" >/dev/null; }

# --- production shape ---------------------------------------------------------

# Roles are per server, so an existing server may already have them.
run_sql "do \$\$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
  alter role service_role bypassrls;
end \$\$" >/dev/null
run_sql "create table public.collection_events (
  id text primary key, type text not null, ts timestamptz not null,
  participant_id text not null, session_id text not null, url text,
  viewport_width integer, viewport_height integer, timezone text, data jsonb not null,
  domain text generated always as (regexp_replace(regexp_replace(regexp_replace(regexp_replace(url, '^https?://', ''), '^www\.', ''), '/.*$', ''), ':[0-9]+$', '')) stored)" >/dev/null
run_sql "create index idx_events_ts on public.collection_events (ts desc);
  create index idx_events_type_ts_desc on public.collection_events (type, ts desc);
  create index idx_events_domain_type_ts on public.collection_events (domain, type, ts desc)" >/dev/null
run_sql "create table public.daily_counts (day date not null, type text not null, count integer not null default 0, primary key (day, type));
  create function public.increment_daily_count() returns trigger language plpgsql as \$\$
  begin
    insert into daily_counts (day, type, count) values (date_trunc('day', new.ts)::date, new.type, 1)
    on conflict (day, type) do update set count = daily_counts.count + 1;
    return new;
  end; \$\$;
  create trigger trg_daily_count after insert on public.collection_events for each row execute function public.increment_daily_count();
  alter table public.collection_events enable row level security;
  alter table public.daily_counts enable row level security;
  grant all on public.collection_events, public.daily_counts to service_role" >/dev/null

for migration in "${migrations[@]}"; do
  apply_migration "$migration"
done

assert_equals "legacy" "$(run_sql "select public.collection_events_phase()")"
# The current month and its neighbours have partitions.
assert_equals "7" "$(run_sql "select count(*) from pg_inherits where inhparent = 'public.collection_events_v2'::regclass and inhrelid::regclass::text <> 'collection_events_v2_default'")"

# Rows in the Worker's upload shape: n is the row number, base the first timestamp.
# 3 participants, 2 sessions each, 4 pages over 2 domains plus rows with no url, two
# timezones and a null one, 3 types, and every 7th pair of rows sharing a timestamp.
batch_sql() {
  local from="$1" to="$2" prefix="$3"
  echo "(select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', '$prefix' || lpad(n::text, 5, '0'),
      'type', (array['cursor','viewport','navigation'])[1 + n % 3],
      'ts', to_char((date_trunc('month', now()) - interval '1 month' + (n - n % 7 / 6) * interval '1 second') at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
      'participant_id', 'pk_' || n % 3,
      'session_id', 'sid_' || n % 3 || '_' || n % 2,
      'url', (array['https://www.a.example/one', 'https://a.example/two?x=1', 'http://b.example:8080/', 'https://sub.b.example/p', null])[1 + n % 5],
      'viewport_width', 1000 + n % 4,
      'viewport_height', case when n % 9 = 0 then null else 700 end,
      'timezone', (array['UTC', 'Australia/Hobart', null])[1 + n % 3],
      'data', jsonb_build_object('event', 'move', 'x', n)
    ))) from generate_series($from, $to) n)"
}

# --- legacy: only collection_events is written ----------------------------------

assert_equals "600" "$(as_worker "select public.ingest_collection_events($(batch_sql 1 600 a))")"
assert_equals "600|0" "$(run_sql "select (select count(*) from public.collection_events), (select count(*) from public.collection_events_v2)")"
assert_equals "600" "$(run_sql "select sum(count) from public.daily_counts")"

# --- dual: both tables are written, counted once --------------------------------

set_phase dual
assert_equals "600" "$(as_worker "select public.ingest_collection_events($(batch_sql 601 1200 a))")"
# A retried batch stores nothing new in either table.
assert_equals "0" "$(as_worker "select public.ingest_collection_events($(batch_sql 601 1200 a))")"
assert_equals "1200|600|1200" "$(run_sql "select (select count(*) from public.collection_events), (select count(*) from public.collection_events_v2), (select sum(count) from public.daily_counts)")"

# A failed v2 copy does not fail the upload; backfill fills the gap later.
run_sql "revoke insert on public.collection_events_v2 from service_role" >/dev/null
assert_equals "300" "$(as_worker "select public.ingest_collection_events($(batch_sql 1201 1500 a))" 2>/dev/null)"
run_sql "grant insert on public.collection_events_v2 to service_role" >/dev/null
assert_equals "1500|600" "$(run_sql "select (select count(*) from public.collection_events), (select count(*) from public.collection_events_v2)")"

# Backfill copies the rest, is safe to rerun, and leaves daily_counts alone.
assert_equals "900" "$(run_sql "select public.collection_events_v2_backfill('-infinity', 'infinity')")"
assert_equals "0" "$(run_sql "select public.collection_events_v2_backfill('-infinity', 'infinity')")"
assert_equals "1500|1500" "$(run_sql "select legacy_rows || '|' || v2_rows from public.collection_events_v2_compare('-infinity', 'infinity')")"
assert_equals "1500" "$(run_sql "select sum(count) from public.daily_counts")"
# Each distinct value is stored once.
assert_equals "3|6|4|2|3" "$(run_sql "select (select count(*) from public.event_participants) || '|' || (select count(*) from public.event_sessions) || '|' || (select count(*) from public.event_pages) || '|' || (select count(*) from public.event_timezones) || '|' || (select count(*) from public.event_domains)")"

# --- every read returns the same rows from both tables --------------------------

hashes="array[md5('https://www.a.example/one'), md5('http://b.example:8080/'), md5('https://nowhere.example/')]"
cursor="(select ts from public.collection_events order by ts desc, id desc offset 40 limit 1)"
cursor_id="(select id from public.collection_events order by ts desc, id desc offset 40 limit 1)"
reads=(
  "public.recent_events_page()"
  "public.recent_events_page(p_type => 'cursor', p_limit => 50)"
  "public.recent_events_page(p_domain => 'a.example')"
  "public.recent_events_page(p_domain => 'b.example', p_type => 'viewport')"
  "public.recent_events_page(p_participant_id => 'pk_1', p_limit => 30)"
  "public.recent_events_page(p_from => $cursor - interval '2 minutes', p_to => $cursor)"
  "public.recent_events_page(p_before_ts => $cursor, p_before_id => $cursor_id, p_limit => 25)"
  "public.recent_events_page(p_domain => 'unknown.example')"
  "public.recent_events_page(p_participant_id => 'pk_unknown')"
  "public.page_events_page($hashes, 'cursor')"
  "public.page_events_page($hashes, 'viewport', p_limit => 7)"
  "public.page_events_page($hashes, 'navigation', p_before_ts => $cursor, p_before_id => $cursor_id, p_limit => 20)"
  "public.page_events_page($hashes, 'cursor', p_from => $cursor - interval '3 minutes', p_to => $cursor)"
  "public.participant_events_page('pk_2', 'cursor')"
  "public.participant_events_page('pk_0', 'navigation', $cursor, $cursor_id, 15)"
  "public.participant_events_page('pk_unknown', 'cursor')"
)
# Cursor colors live in participants, keyed by the full pid string; the Worker joins
# them onto rows by participant_id, so the same pids must come back in every phase.
run_sql "create table if not exists public.participants (pid text primary key, cursor_color text)" >/dev/null
run_sql "insert into public.participants values ('pk_0', '#ff6600'), ('pk_1', '#3366ff') on conflict do nothing" >/dev/null
read_all() {
  local out=""
  for read in "${reads[@]}"; do
    out+="$(as_worker "select coalesce(string_agg(to_jsonb(r)::text, ',' order by r.ts desc, r.id desc), 'none') || ' n=' || count(*) from $read r")"$'\n'
  done
  for read in "public.recent_events_page(p_limit => 1000)" "public.participant_events_page('pk_0', 'cursor')" "public.page_events_page($hashes, 'cursor')"; do
    out+="colors $(run_sql "select string_agg(r.id || ':' || coalesce(p.cursor_color, 'none'), ',' order by r.ts desc, r.id desc) from $read r left join public.participants p on p.pid = r.participant_id")"$'\n'
  done
  # Rows with equal timestamps come back in either order; the Worker uses these as a set.
  out+="$(as_worker "select string_agg(distinct r, ',') || ' n=' || count(*) from public.recent_participant_ids('-infinity', 20) r")"
  echo "$out"
}

legacy_reads="$(read_all)"
set_phase dual_read_v2
v2_reads="$(read_all)"
if [[ "$legacy_reads" != "$v2_reads" ]]; then
  diff <(echo "$legacy_reads" | tr ',' '\n') <(echo "$v2_reads" | tr ',' '\n') | head -20 >&2
  echo "reads differ between collection_events and collection_events_v2" >&2
  exit 1
fi
# Colors came back for the participants that have one, in both phases.
colors="$(grep '^colors' <<<"$v2_reads")"
[[ "$colors" == *':#ff6600'* && "$colors" == *':#3366ff'* && "$colors" == *':none'* ]] || { echo "colors missing: ${colors:0:300}" >&2; exit 1; }
# The reads actually returned rows, and every column came back.
assert_equals "1000" "$(as_worker "select count(*) from public.recent_events_page()")"
assert_equals "a.example|https://a.example/two?x=1|Australia/Hobart|1001" "$(as_worker "select domain || '|' || url || '|' || timezone || '|' || viewport_width from public.recent_events_page(p_participant_id => 'pk_1') where id = 'a00001'")"
assert_equals "t" "$(as_worker "select url is null and domain is null and timezone is null from public.recent_events_page(p_participant_id => 'pk_2', p_limit => 1000) where id = 'a00014'")"

# --- v2: only collection_events_v2 is written, and it counts --------------------

set_phase v2
assert_equals "100" "$(as_worker "select public.ingest_collection_events($(batch_sql 1501 1600 a))")"
assert_equals "0" "$(as_worker "select public.ingest_collection_events($(batch_sql 1501 1600 a))")"
assert_equals "1500|1600|1600" "$(run_sql "select (select count(*) from public.collection_events), (select count(*) from public.collection_events_v2), (select sum(count) from public.daily_counts)")"
assert_equals "a01600" "$(as_worker "select id from public.recent_events_page(p_limit => 1)")"
# Repeated uploads of known values spend no lookup numbers: after every batch and
# retry above, each lookup's counter still equals its row count.
for _ in 1 2 3 4 5; do
  as_worker "select public.ingest_collection_events($(batch_sql 1501 1600 a))" >/dev/null
done
counter_matches() { echo "(select coalesce(pg_sequence_last_value(pg_get_serial_sequence('public.$1', '$2')), 0) = count(*) from public.$1)"; }
assert_equals "true|true|true|true|true" "$(run_sql "select $(counter_matches event_participants participant_no) || '|' || $(counter_matches event_sessions session_no) || '|' || $(counter_matches event_pages page_no) || '|' || $(counter_matches event_domains domain_no) || '|' || $(counter_matches event_timezones timezone_no)")"
# A row without a session fails the way collection_events would, instead of vanishing.
if as_worker "select public.ingest_collection_events('[{\"id\":\"bad\",\"type\":\"cursor\",\"ts\":\"2026-12-01T00:00:00Z\",\"participant_id\":\"pk_0\",\"data\":{}}]')" >/dev/null 2>&1; then
  echo "v2 ingest accepted a row without a session_id" >&2
  exit 1
fi
if as_worker "select public.ingest_collection_events('{\"id\":\"x\"}')" >/dev/null 2>&1; then
  echo "v2 ingest accepted a non-array" >&2
  exit 1
fi

# --- site delete ------------------------------------------------------------------

# In a dual phase it clears both tables; b.example takes sub.b.example with it.
set_phase dual_read_v2
before_v2="$(run_sql "select count(*) from public.collection_events_v2 e join public.event_participants p using (participant_no) join public.event_domains d using (domain_no) where p.pid = 'pk_1' and d.domain like '%b.example'")"
before_legacy="$(run_sql "select count(*) from public.collection_events where participant_id = 'pk_1' and domain like '%b.example'")"
deleted="$(as_worker "select public.delete_participant_site_events('pk_1', 'b.example')")"
assert_equals "$(( before_v2 > before_legacy ? before_v2 : before_legacy ))" "$deleted"
assert_equals "0" "$(as_worker "select public.delete_participant_site_events('pk_1', 'b.example')")"
assert_equals "0|0" "$(run_sql "select (select count(*) from public.collection_events where participant_id = 'pk_1' and domain like '%b.example'), (select count(*) from public.collection_events_v2 e join public.event_domains d using (domain_no) join public.event_participants p using (participant_no) where p.pid = 'pk_1' and d.domain like '%b.example')")"
# Other participants and sites are untouched.
assert_equals "t" "$(run_sql "select count(*) > 0 from public.collection_events_v2 e join public.event_participants p using (participant_no) join public.event_domains d using (domain_no) where p.pid = 'pk_1' and d.domain = 'a.example'")"
assert_equals "t" "$(run_sql "select count(*) > 0 from public.collection_events_v2 e join public.event_participants p using (participant_no) join public.event_domains d using (domain_no) where p.pid = 'pk_2' and d.domain like '%b.example'")"
# A site with an underscore in its name: the underscore is matched literally, not as LIKE's
# any-character wildcard, so myzapp.example survives a delete of my_app.example.
as_worker "select public.ingest_collection_events('[{\"id\":\"us_1\",\"type\":\"cursor\",\"ts\":\"2026-12-02T00:00:00Z\",\"participant_id\":\"pk_3\",\"session_id\":\"sid_3\",\"url\":\"https://x.my_app.example/\",\"data\":{}},{\"id\":\"us_2\",\"type\":\"cursor\",\"ts\":\"2026-12-02T00:00:01Z\",\"participant_id\":\"pk_3\",\"session_id\":\"sid_3\",\"url\":\"https://x.myzapp.example/\",\"data\":{}}]')" >/dev/null
assert_equals "1" "$(as_worker "select public.delete_participant_site_events('pk_3', 'my_app.example')")"
assert_equals "us_2|us_2" "$(run_sql "select (select string_agg(id, ',') from public.collection_events where participant_id = 'pk_3') || '|' || (select string_agg(e.id, ',') from public.collection_events_v2 e join public.event_participants p using (participant_no) where p.pid = 'pk_3')")"
# In v2 it deletes in batches.
set_phase v2
remaining="$(run_sql "select count(*) from public.collection_events_v2 e join public.event_participants p using (participant_no) join public.event_domains d using (domain_no) where p.pid = 'pk_0' and d.domain = 'a.example'")"
assert_equals "5" "$(as_worker "select public.delete_participant_site_events('pk_0', 'a.example', 5)")"
assert_equals "$(( remaining - 5 ))" "$(as_worker "select public.delete_participant_site_events('pk_0', 'a.example')")"

# --- partitions -------------------------------------------------------------------

# Rows from a far-off clock land in the default partition, and move into their month
# when its partition is created.
as_worker "select public.ingest_collection_events('[{\"id\":\"future\",\"type\":\"cursor\",\"ts\":\"2031-05-02T00:00:00Z\",\"participant_id\":\"pk_0\",\"session_id\":\"sid_0_0\",\"data\":{}}]')" >/dev/null
assert_equals "collection_events_v2_default" "$(run_sql "select tableoid::regclass from public.collection_events_v2 where id = 'future'")"
assert_equals "1" "$(run_sql "select public.ensure_collection_events_v2_partitions('2031-05-01', '2031-05-01')")"
assert_equals "collection_events_v2_2031_05" "$(run_sql "select tableoid::regclass from public.collection_events_v2 where id = 'future'")"
assert_equals "0" "$(run_sql "select public.ensure_collection_events_v2_partitions('2031-05-01', '2031-05-01')")"
assert_equals "0" "$(run_sql "select count(*) from public.collection_events_v2_default")"
# The same event retried still dedupes after the move.
assert_equals "0" "$(as_worker "select public.ingest_collection_events('[{\"id\":\"future\",\"type\":\"cursor\",\"ts\":\"2031-05-02T00:00:00Z\",\"participant_id\":\"pk_0\",\"session_id\":\"sid_0_0\",\"data\":{}}]')")"

# A page read goes through the page index on each partition, newest first, no sort.
plan="$(run_sql "set enable_seqscan = off; explain (costs off) select * from public.collection_events_v2 where page_no = 1 and type = 'cursor' order by ts desc limit 10")"
if ! grep -q "page_no_type_ts" <<<"$plan" || grep -qE '(^|-> +)(Incremental )?Sort +\(' <<<"$plan"; then
  echo "page read does not use the page index in order: $plan" >&2
  exit 1
fi

# --- grants -----------------------------------------------------------------------

for role in anon authenticated; do
  assert_equals "false|false|false|false" "$(run_sql "select has_function_privilege('$role', 'public.ingest_collection_events(jsonb)', 'execute') || '|' || has_function_privilege('$role', 'public.collection_events_v2_store(jsonb, boolean)', 'execute') || '|' || has_table_privilege('$role', 'public.collection_events_v2', 'select') || '|' || has_table_privilege('$role', 'public.event_participants', 'select')")"
done
assert_equals "false|false|false" "$(run_sql "select has_function_privilege('service_role', 'public.collection_events_v2_backfill(timestamptz, timestamptz)', 'execute') || '|' || has_function_privilege('service_role', 'public.ensure_collection_events_v2_partitions(date, date)', 'execute') || '|' || has_table_privilege('service_role', 'public.collection_events_storage', 'update')")"

echo "collection events v2: ok"
