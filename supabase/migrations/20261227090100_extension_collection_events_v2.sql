-- ABOUTME: Adds collection_events_v2 (monthly partitions, integer keys) and a phase switch between the two tables.
-- ABOUTME: Every Worker function reads and writes whichever table the current phase names, so the move is SQL-only.

-- collection_events repeats long text on every row: a 133-character participant key,
-- the full page URL, its domain, a 40-character session id and an IANA timezone, about
-- 260 of its ~550 bytes. collection_events_v2 stores those once in lookup tables and
-- keeps integer keys on the row. It is partitioned by month on ts, so archiving a month
-- is a partition drop rather than a mass DELETE.
--
-- The move runs in phases, held in collection_events_storage, so each step is one
-- UPDATE and can be undone until the last one:
--   legacy        reads and writes collection_events only (the starting state)
--   dual          writes both tables, reads collection_events; backfill v2 now
--   dual_read_v2  writes both tables, reads collection_events_v2
--   v2            reads and writes collection_events_v2 only
-- Going back from dual_read_v2 to dual is safe, because both tables are still written.
-- After v2, collection_events stops receiving rows and can be exported and dropped.
--
-- Every function keeps the column shape the Worker has always read, joining the
-- lookups back, so the Worker never changes during the move.

-- --- phase switch ---------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.collection_events_storage (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  phase text NOT NULL DEFAULT 'legacy'
    CHECK (phase IN ('legacy', 'dual', 'dual_read_v2', 'v2')),
  changed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.collection_events_storage (only_row) VALUES (true) ON CONFLICT DO NOTHING;
ALTER TABLE public.collection_events_storage ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.collection_events_phase()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT phase FROM public.collection_events_storage WHERE only_row
$$;

-- --- lookups --------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.event_participants (
  participant_no integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pid text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS public.event_sessions (
  session_no integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS public.event_domains (
  domain_no integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  domain text NOT NULL UNIQUE
);
-- url_hash is md5(url), the digest page_events_page callers send.
CREATE TABLE IF NOT EXISTS public.event_pages (
  page_no integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  url text NOT NULL,
  url_hash text NOT NULL UNIQUE,
  domain_no integer REFERENCES public.event_domains (domain_no)
);
CREATE TABLE IF NOT EXISTS public.event_timezones (
  timezone_no integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  timezone text NOT NULL UNIQUE
);
ALTER TABLE public.event_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_timezones ENABLE ROW LEVEL SECURITY;

-- The domain collection_events derives in its generated column, for the same url.
CREATE OR REPLACE FUNCTION public.event_url_domain(p_url text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    p_url, '^https?://', ''), '^www\.', ''), '/.*$', ''), ':[0-9]+$', '')
$$;

-- --- the new table --------------------------------------------------------------

-- A partitioned table's unique key has to include the partition key, so the key is
-- (id, ts). A retried upload sends the same id and ts, so retries still dedupe.
CREATE TABLE IF NOT EXISTS public.collection_events_v2 (
  ts timestamptz NOT NULL,
  participant_no integer NOT NULL,
  session_no integer NOT NULL,
  page_no integer,
  domain_no integer,
  viewport_width integer,
  viewport_height integer,
  timezone_no integer,
  type text NOT NULL,
  id text NOT NULL,
  data jsonb NOT NULL,
  PRIMARY KEY (id, ts)
) PARTITION BY RANGE (ts);
ALTER TABLE public.collection_events_v2 ENABLE ROW LEVEL SECURITY;

-- Rows whose ts falls outside every month partition (a client clock far off) land here
-- instead of failing their whole batch.
CREATE TABLE IF NOT EXISTS public.collection_events_v2_default
  PARTITION OF public.collection_events_v2 DEFAULT;

-- The same reads as today's indexes on collection_events, keyed by integers.
CREATE INDEX IF NOT EXISTS idx_events_v2_page_type_ts
  ON public.collection_events_v2 (page_no, type, ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_v2_domain_type_ts
  ON public.collection_events_v2 (domain_no, type, ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_v2_participant_type_ts
  ON public.collection_events_v2 (participant_no, type, ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_v2_type_ts
  ON public.collection_events_v2 (type, ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_v2_ts
  ON public.collection_events_v2 (ts DESC);

-- Creates the month partitions from p_from through p_through that don't exist yet.
-- Rows already sitting in the default partition for a new month are moved into it.
CREATE OR REPLACE FUNCTION public.ensure_collection_events_v2_partitions(
  p_from date DEFAULT (date_trunc('month', now()) - interval '1 month')::date,
  p_through date DEFAULT (date_trunc('month', now()) + interval '3 months')::date
)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  month_start date := date_trunc('month', p_from)::date;
  month_end date;
  partition_name text;
  created integer := 0;
BEGIN
  WHILE month_start <= p_through LOOP
    month_end := (month_start + interval '1 month')::date;
    partition_name := 'collection_events_v2_' || to_char(month_start, 'YYYY_MM');
    IF to_regclass('public.' || partition_name) IS NULL THEN
      CREATE TEMP TABLE IF NOT EXISTS pg_temp.collection_events_v2_moving
        (LIKE public.collection_events_v2) ON COMMIT DROP;
      WITH moved AS (
        DELETE FROM public.collection_events_v2_default d
        WHERE d.ts >= month_start AND d.ts < month_end
        RETURNING d.*
      )
      INSERT INTO pg_temp.collection_events_v2_moving SELECT * FROM moved;
      EXECUTE format(
        'CREATE TABLE public.%I PARTITION OF public.collection_events_v2 FOR VALUES FROM (%L) TO (%L)',
        partition_name, month_start, month_end
      );
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', partition_name);
      INSERT INTO public.collection_events_v2 SELECT * FROM pg_temp.collection_events_v2_moving;
      TRUNCATE pg_temp.collection_events_v2_moving;
      created := created + 1;
    END IF;
    month_start := month_end;
  END LOOP;
  RETURN created;
END;
$$;

-- Months the kept data needs (3 back) and a few ahead.
SELECT public.ensure_collection_events_v2_partitions(
  (date_trunc('month', now()) - interval '3 months')::date,
  (date_trunc('month', now()) + interval '3 months')::date
);

-- --- writing v2 -----------------------------------------------------------------

-- Moves rows in collection_events' column shape into collection_events_v2, adding any
-- lookup values it hasn't seen. p_source is a query returning those columns (id, type,
-- ts, participant_id, session_id, url, viewport_width, viewport_height, timezone, data)
-- that may use $1 (p_rows), $2 (p_from) and $3 (p_to). Lookup values are added in
-- sorted order so concurrent batches take their locks in the same order. Duplicate
-- (id, ts) pairs are skipped. With p_count, each new row also adds to daily_counts,
-- which collection_events' own trigger does while that table is written. Returns how
-- many rows were new.
--
-- Each lookup insert skips values already stored before it reaches ON CONFLICT: an
-- identity column hands out a number for every row an INSERT attempts, including rows
-- that then conflict, so inserting every batch's values would spend numbers on each
-- upload. ON CONFLICT only handles two uploads adding the same new value at once.
CREATE OR REPLACE FUNCTION public.collection_events_v2_copy(
  p_source text,
  p_rows jsonb,
  p_from timestamptz,
  p_to timestamptz,
  p_count boolean
)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  inserted integer;
BEGIN
  EXECUTE 'INSERT INTO public.event_participants (pid)
    SELECT DISTINCT b.participant_id FROM (' || p_source || ') b
    WHERE b.participant_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.event_participants x WHERE x.pid = b.participant_id)
    ORDER BY 1
    ON CONFLICT (pid) DO NOTHING' USING p_rows, p_from, p_to;

  EXECUTE 'INSERT INTO public.event_sessions (session_id)
    SELECT DISTINCT b.session_id FROM (' || p_source || ') b
    WHERE b.session_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.event_sessions x WHERE x.session_id = b.session_id)
    ORDER BY 1
    ON CONFLICT (session_id) DO NOTHING' USING p_rows, p_from, p_to;

  EXECUTE 'INSERT INTO public.event_timezones (timezone)
    SELECT DISTINCT b.timezone FROM (' || p_source || ') b
    WHERE b.timezone IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.event_timezones x WHERE x.timezone = b.timezone)
    ORDER BY 1
    ON CONFLICT (timezone) DO NOTHING' USING p_rows, p_from, p_to;

  EXECUTE 'INSERT INTO public.event_domains (domain)
    SELECT DISTINCT public.event_url_domain(b.url) FROM (' || p_source || ') b
    WHERE b.url IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.event_domains x WHERE x.domain = public.event_url_domain(b.url))
    ORDER BY 1
    ON CONFLICT (domain) DO NOTHING' USING p_rows, p_from, p_to;

  EXECUTE 'INSERT INTO public.event_pages (url, url_hash, domain_no)
    SELECT DISTINCT ON (md5(b.url)) b.url, md5(b.url), d.domain_no
    FROM (' || p_source || ') b
    JOIN public.event_domains d ON d.domain = public.event_url_domain(b.url)
    WHERE b.url IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.event_pages x WHERE x.url_hash = md5(b.url))
    ORDER BY md5(b.url)
    ON CONFLICT (url_hash) DO NOTHING' USING p_rows, p_from, p_to;

  -- Left joins, so a row missing its participant or session fails on NOT NULL the
  -- way collection_events does, instead of being dropped.
  EXECUTE 'WITH added AS (
      INSERT INTO public.collection_events_v2 (
        ts, participant_no, session_no, page_no, domain_no,
        viewport_width, viewport_height, timezone_no, type, id, data
      )
      SELECT b.ts, p.participant_no, s.session_no, pg.page_no, pg.domain_no,
             b.viewport_width, b.viewport_height, tz.timezone_no, b.type, b.id, b.data
      FROM (' || p_source || ') b
      LEFT JOIN public.event_participants p ON p.pid = b.participant_id
      LEFT JOIN public.event_sessions s ON s.session_id = b.session_id
      LEFT JOIN public.event_pages pg ON pg.url_hash = md5(b.url)
      LEFT JOIN public.event_timezones tz ON tz.timezone = b.timezone
      ON CONFLICT (id, ts) DO NOTHING
      RETURNING type, ts
    ),
    counted AS (
      INSERT INTO public.daily_counts (day, type, count)
      SELECT date_trunc(''day'', a.ts)::date, a.type, count(*)
      FROM added a
      WHERE $4
      GROUP BY 1, 2
      ON CONFLICT (day, type) DO UPDATE SET count = public.daily_counts.count + EXCLUDED.count
    )
    SELECT count(*) FROM added'
  INTO inserted
  USING p_rows, p_from, p_to, p_count;

  RETURN inserted;
END;
$$;

-- Stores one ingest batch (a JSON array in the Worker's row shape) in v2.
CREATE OR REPLACE FUNCTION public.collection_events_v2_store(p_rows jsonb, p_count boolean)
RETURNS integer
LANGUAGE sql
SET search_path = ''
AS $$
  SELECT public.collection_events_v2_copy(
    'SELECT r.* FROM jsonb_to_recordset($1) AS r(
       id text, type text, ts timestamptz, participant_id text, session_id text, url text,
       viewport_width integer, viewport_height integer, timezone text, data jsonb)',
    p_rows, NULL, NULL, p_count)
$$;

-- Copies collection_events rows with p_from <= ts < p_to into v2 (backfill during
-- the dual phase). Rows already in v2 are skipped, so a range can be rerun, and
-- rerunning a range also fills in any rows a dual write missed. Does not touch
-- daily_counts: those rows were counted when they reached collection_events. Run it
-- an hour or so at a time; each call is one transaction.
CREATE OR REPLACE FUNCTION public.collection_events_v2_backfill(p_from timestamptz, p_to timestamptz)
RETURNS integer
LANGUAGE sql
SET search_path = ''
AS $$
  SELECT public.collection_events_v2_copy(
    'SELECT e.id, e.type, e.ts, e.participant_id, e.session_id, e.url,
            e.viewport_width, e.viewport_height, e.timezone, e.data
       FROM public.collection_events e
      WHERE e.ts >= $2 AND e.ts < $3',
    NULL, p_from, p_to, false)
$$;

-- Row counts of both tables for p_from <= ts < p_to, to check a backfilled range
-- before reading from v2. Keep ranges short on production (an hour or a day).
CREATE OR REPLACE FUNCTION public.collection_events_v2_compare(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (legacy_rows bigint, v2_rows bigint)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT
    (SELECT count(*) FROM public.collection_events e WHERE e.ts >= p_from AND e.ts < p_to),
    (SELECT count(*) FROM public.collection_events_v2 e WHERE e.ts >= p_from AND e.ts < p_to)
$$;

-- --- the Worker's functions, phase-aware ----------------------------------------

CREATE OR REPLACE FUNCTION public.ingest_collection_events(p_events jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  phase text := public.collection_events_phase();
  inserted integer := 0;
BEGIN
  IF jsonb_typeof(p_events) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'p_events must be a JSON array';
  END IF;

  IF phase <> 'v2' THEN
    INSERT INTO public.collection_events (
      id, type, ts, participant_id, session_id, url,
      viewport_width, viewport_height, timezone, data
    )
    SELECT e.id, e.type, e.ts, e.participant_id, e.session_id, e.url,
           e.viewport_width, e.viewport_height, e.timezone, e.data
    FROM jsonb_to_recordset(p_events) AS e(
      id text, type text, ts timestamptz, participant_id text, session_id text, url text,
      viewport_width integer, viewport_height integer, timezone text, data jsonb
    )
    ON CONFLICT (id) DO NOTHING;
    GET DIAGNOSTICS inserted = ROW_COUNT;
  END IF;

  IF phase IN ('dual', 'dual_read_v2') THEN
    -- collection_events' trigger already counted these rows. The copy is best effort:
    -- a failure here must not fail the upload (the extension retries a failed batch
    -- forever and holds back everything after it). collection_events_v2_backfill over
    -- the same range fills in anything this missed.
    BEGIN
      PERFORM public.collection_events_v2_store(p_events, false);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[collection_events_v2] dual write failed: % (%)', SQLERRM, SQLSTATE;
    END;
  ELSIF phase = 'v2' THEN
    inserted := public.collection_events_v2_store(p_events, true);
  END IF;

  RETURN inserted;
END;
$$;

CREATE OR REPLACE FUNCTION public.recent_participant_ids(
  p_since timestamptz,
  p_limit integer DEFAULT 1000
)
RETURNS SETOF text
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
BEGIN
  IF public.collection_events_phase() IN ('legacy', 'dual') THEN
    RETURN QUERY EXECUTE
      'SELECT e.participant_id FROM public.collection_events e
        WHERE e.ts >= $1 ORDER BY e.ts DESC LIMIT $2'
      USING p_since, least(greatest(p_limit, 1), 1000);
  ELSE
    RETURN QUERY EXECUTE
      'SELECT p.pid FROM (
         SELECT e.participant_no, e.ts FROM public.collection_events_v2 e
          WHERE e.ts >= $1 ORDER BY e.ts DESC LIMIT $2
       ) e JOIN public.event_participants p USING (participant_no)
       ORDER BY e.ts DESC'
      USING p_since, least(greatest(p_limit, 1), 1000);
  END IF;
END;
$$;

-- Output columns of every v2 read: collection_events' shape, lookups joined back.
-- Callers pass a query over collection_events_v2 aliased e that already applies the
-- order and limit, so the joins only touch the rows returned.
CREATE OR REPLACE FUNCTION public.collection_events_v2_select(p_inner text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT 'SELECT e.id, e.type, e.ts, p.pid, s.session_id, pg.url,
                 e.viewport_width, e.viewport_height, tz.timezone, e.data, d.domain
            FROM (' || p_inner || ') e
            JOIN public.event_participants p ON p.participant_no = e.participant_no
            JOIN public.event_sessions s ON s.session_no = e.session_no
            LEFT JOIN public.event_pages pg ON pg.page_no = e.page_no
            LEFT JOIN public.event_domains d ON d.domain_no = e.domain_no
            LEFT JOIN public.event_timezones tz ON tz.timezone_no = e.timezone_no
           ORDER BY e.ts DESC, e.id DESC'
$$;

CREATE OR REPLACE FUNCTION public.recent_events_page(
  p_type text DEFAULT NULL,
  p_domain text DEFAULT NULL,
  p_participant_id text DEFAULT NULL,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_before_ts timestamptz DEFAULT NULL,
  p_before_id text DEFAULT NULL,
  p_limit integer DEFAULT 1000
)
RETURNS TABLE (
  id text, type text, ts timestamptz, participant_id text, session_id text, url text,
  viewport_width integer, viewport_height integer, timezone text, data jsonb, domain text
)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  conditions text[] := ARRAY['true'];
  v2 boolean := public.collection_events_phase() IN ('dual_read_v2', 'v2');
  domain_no integer;
  participant_no integer;
BEGIN
  IF (p_before_ts IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'p_before_ts and p_before_id go together';
  END IF;

  IF v2 THEN
    IF p_domain IS NOT NULL THEN
      SELECT d.domain_no INTO domain_no FROM public.event_domains d WHERE d.domain = p_domain;
      IF domain_no IS NULL THEN RETURN; END IF;
    END IF;
    IF p_participant_id IS NOT NULL THEN
      SELECT p.participant_no INTO participant_no FROM public.event_participants p WHERE p.pid = p_participant_id;
      IF participant_no IS NULL THEN RETURN; END IF;
    END IF;
  END IF;

  IF p_type IS NOT NULL THEN conditions := array_append(conditions, 'e.type = $1'); END IF;
  IF p_domain IS NOT NULL THEN
    conditions := array_append(conditions, CASE WHEN v2 THEN 'e.domain_no = $9' ELSE 'e.domain = $2' END);
  END IF;
  IF p_participant_id IS NOT NULL THEN
    conditions := array_append(conditions, CASE WHEN v2 THEN 'e.participant_no = $10' ELSE 'e.participant_id = $3' END);
  END IF;
  IF p_from IS NOT NULL THEN conditions := array_append(conditions, 'e.ts >= $4'); END IF;
  IF p_to IS NOT NULL THEN conditions := array_append(conditions, 'e.ts <= $5'); END IF;
  IF p_before_ts IS NOT NULL THEN
    conditions := conditions || ARRAY['e.ts <= $6', '(e.ts, e.id) < ($6, $7)'];
  END IF;

  IF v2 THEN
    RETURN QUERY EXECUTE public.collection_events_v2_select(
      'SELECT * FROM public.collection_events_v2 e
        WHERE ' || array_to_string(conditions, ' AND ') || '
        ORDER BY e.ts DESC, e.id DESC LIMIT $8')
      USING p_type, p_domain, p_participant_id, p_from, p_to,
            p_before_ts, p_before_id, least(greatest(p_limit, 1), 1000),
            domain_no, participant_no;
  ELSE
    RETURN QUERY EXECUTE
      'SELECT e.id, e.type, e.ts, e.participant_id, e.session_id, e.url,
              e.viewport_width, e.viewport_height, e.timezone, e.data, e.domain
         FROM public.collection_events e
        WHERE ' || array_to_string(conditions, ' AND ') || '
        ORDER BY e.ts DESC, e.id DESC LIMIT $8'
      USING p_type, p_domain, p_participant_id, p_from, p_to,
            p_before_ts, p_before_id, least(greatest(p_limit, 1), 1000),
            domain_no, participant_no;
  END IF;
END;
$$;

-- page_events_page and participant_events_page returned SETOF collection_events,
-- which ties them to that table's row type. They now name their columns, the same
-- ones in the same order, so collection_events can be dropped later.
DROP FUNCTION IF EXISTS public.page_events_page(text[], text, timestamptz, timestamptz, timestamptz, text, integer);
CREATE FUNCTION public.page_events_page(
  p_url_hashes text[],
  p_type text,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_before_ts timestamptz DEFAULT 'infinity',
  p_before_id text DEFAULT '',
  p_limit integer DEFAULT 1000
)
RETURNS TABLE (
  id text, type text, ts timestamptz, participant_id text, session_id text, url text,
  viewport_width integer, viewport_height integer, timezone text, data jsonb, domain text
)
LANGUAGE plpgsql
STABLE
SET search_path = ''
-- See 20261118010100_extension_page_events.sql for why these hold the plan in place.
SET enable_bitmapscan = off
SET enable_sort = off
SET jit = off
AS $$
DECLARE
  page_limit integer := least(greatest(p_limit, 1), 1000);
BEGIN
  IF public.collection_events_phase() IN ('legacy', 'dual') THEN
    RETURN QUERY
    SELECT page.id, page.type, page.ts, page.participant_id, page.session_id, page.url,
           page.viewport_width, page.viewport_height, page.timezone, page.data, page.domain
    FROM (
      SELECT DISTINCT h FROM unnest(p_url_hashes[1:4]) AS h WHERE h ~ '^[0-9a-f]{32}$'
    ) AS target(url_hash)
    CROSS JOIN LATERAL (
      SELECT e.* FROM public.collection_events e
      WHERE md5(e.url) = target.url_hash
        AND e.type = p_type
        AND e.ts >= coalesce(p_from, '-infinity')
        AND e.ts <= least(coalesce(p_to, 'infinity'), p_before_ts)
        AND (e.ts, e.id) < (p_before_ts, p_before_id)
      ORDER BY e.ts DESC, e.id DESC
      LIMIT page_limit
    ) AS page
    ORDER BY page.ts DESC, page.id DESC
    LIMIT page_limit;
  ELSE
    RETURN QUERY
    SELECT page.id, page.type, page.ts, p.pid, s.session_id, target.url,
           page.viewport_width, page.viewport_height, tz.timezone, page.data, d.domain
    FROM (
      SELECT pg.page_no, pg.url FROM public.event_pages pg
      WHERE pg.url_hash IN (
        SELECT DISTINCT h FROM unnest(p_url_hashes[1:4]) AS h WHERE h ~ '^[0-9a-f]{32}$'
      )
    ) AS target
    CROSS JOIN LATERAL (
      SELECT e.* FROM public.collection_events_v2 e
      WHERE e.page_no = target.page_no
        AND e.type = p_type
        AND e.ts >= coalesce(p_from, '-infinity')
        AND e.ts <= least(coalesce(p_to, 'infinity'), p_before_ts)
        AND (e.ts, e.id) < (p_before_ts, p_before_id)
      ORDER BY e.ts DESC, e.id DESC
      LIMIT page_limit
    ) AS page
    JOIN public.event_participants p ON p.participant_no = page.participant_no
    JOIN public.event_sessions s ON s.session_no = page.session_no
    LEFT JOIN public.event_domains d ON d.domain_no = page.domain_no
    LEFT JOIN public.event_timezones tz ON tz.timezone_no = page.timezone_no
    ORDER BY page.ts DESC, page.id DESC
    LIMIT page_limit;
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.participant_events_page(text, text, timestamptz, text, integer);
CREATE FUNCTION public.participant_events_page(
  p_participant_id text,
  p_type text,
  p_before_ts timestamptz DEFAULT 'infinity',
  p_before_id text DEFAULT '',
  p_limit integer DEFAULT 1000
)
RETURNS TABLE (
  id text, type text, ts timestamptz, participant_id text, session_id text, url text,
  viewport_width integer, viewport_height integer, timezone text, data jsonb, domain text
)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  page_limit integer := least(greatest(p_limit, 1), 1000);
  wanted integer;
BEGIN
  IF public.collection_events_phase() IN ('legacy', 'dual') THEN
    RETURN QUERY
    SELECT e.id, e.type, e.ts, e.participant_id, e.session_id, e.url,
           e.viewport_width, e.viewport_height, e.timezone, e.data, e.domain
    FROM public.collection_events e
    WHERE ('x' || substr(md5(e.participant_id), 1, 8))::bit(32)::integer
        = ('x' || substr(md5(p_participant_id), 1, 8))::bit(32)::integer
      AND e.participant_id = p_participant_id
      AND e.type = p_type
      AND e.ts <= p_before_ts
      AND (e.ts, e.id) < (p_before_ts, p_before_id)
    ORDER BY e.ts DESC, e.id DESC
    LIMIT page_limit;
  ELSE
    SELECT p.participant_no INTO wanted FROM public.event_participants p WHERE p.pid = p_participant_id;
    IF wanted IS NULL THEN RETURN; END IF;
    RETURN QUERY
    SELECT e.id, e.type, e.ts, p_participant_id, s.session_id, pg.url,
           e.viewport_width, e.viewport_height, tz.timezone, e.data, d.domain
    FROM (
      SELECT * FROM public.collection_events_v2 v
      WHERE v.participant_no = wanted
        AND v.type = p_type
        AND v.ts <= p_before_ts
        AND (v.ts, v.id) < (p_before_ts, p_before_id)
      ORDER BY v.ts DESC, v.id DESC
      LIMIT page_limit
    ) e
    JOIN public.event_sessions s ON s.session_no = e.session_no
    LEFT JOIN public.event_pages pg ON pg.page_no = e.page_no
    LEFT JOIN public.event_domains d ON d.domain_no = e.domain_no
    LEFT JOIN public.event_timezones tz ON tz.timezone_no = e.timezone_no
    ORDER BY e.ts DESC, e.id DESC;
  END IF;
END;
$$;

-- Deletes from every table the phase writes, so a deleted site can't come back from
-- the other one. Returns the larger of the two counts: the Worker calls again until
-- it gets 0.
CREATE OR REPLACE FUNCTION public.delete_participant_site_events(
  p_participant_id text,
  p_host text,
  p_limit integer DEFAULT 5000
)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  phase text := public.collection_events_phase();
  batch integer := least(greatest(p_limit, 1), 5000);
  deleted_legacy integer := 0;
  deleted_v2 integer := 0;
  wanted integer;
BEGIN
  IF p_host IS NULL OR p_host !~ '^[a-z0-9_-]+(\.[a-z0-9_-]+)+$' THEN
    RAISE EXCEPTION 'invalid host';
  END IF;

  IF phase <> 'v2' THEN
    WITH doomed AS (
      SELECT e.ctid
      FROM public.collection_events e
      WHERE ('x' || substr(md5(e.participant_id), 1, 8))::bit(32)::integer
          = ('x' || substr(md5(p_participant_id), 1, 8))::bit(32)::integer
        AND e.participant_id = p_participant_id
        AND (lower(e.domain) = p_host OR right(lower(e.domain), length(p_host) + 1) = '.' || p_host)
      LIMIT batch
    )
    DELETE FROM public.collection_events e USING doomed WHERE e.ctid = doomed.ctid;
    GET DIAGNOSTICS deleted_legacy = ROW_COUNT;
  END IF;

  IF phase <> 'legacy' THEN
    SELECT p.participant_no INTO wanted FROM public.event_participants p WHERE p.pid = p_participant_id;
    IF wanted IS NOT NULL THEN
      WITH doomed AS (
        SELECT e.id, e.ts
        FROM public.collection_events_v2 e
        JOIN public.event_domains d ON d.domain_no = e.domain_no
        WHERE e.participant_no = wanted
          AND (lower(d.domain) = p_host OR right(lower(d.domain), length(p_host) + 1) = '.' || p_host)
        LIMIT batch
      )
      DELETE FROM public.collection_events_v2 e USING doomed
      WHERE e.id = doomed.id AND e.ts = doomed.ts;
      GET DIAGNOSTICS deleted_v2 = ROW_COUNT;
    END IF;
  END IF;

  RETURN greatest(deleted_legacy, deleted_v2);
END;
$$;

-- --- partition upkeep -----------------------------------------------------------

-- Each month, make sure the next three months have partitions. Rows only fall into the
-- default partition if this stops running.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'collection-events-v2-partitions',
      '17 3 1 * *',
      'SELECT public.ensure_collection_events_v2_partitions()'
    );
  END IF;
END;
$$;

-- --- grants -----------------------------------------------------------------------

-- Nothing here is for browsers. The Worker (service role) calls the five public
-- functions. They run with the caller's rights, so the service role also needs the
-- helpers they call and the tables they touch. The backfill, compare and partition
-- functions are for the operator (postgres) and cron.
REVOKE ALL ON TABLE public.collection_events_storage, public.collection_events_v2,
  public.event_participants, public.event_sessions, public.event_domains,
  public.event_pages, public.event_timezones
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.collection_events_storage TO service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.collection_events_v2 TO service_role;
GRANT SELECT, INSERT ON TABLE public.event_participants, public.event_sessions,
  public.event_domains, public.event_pages, public.event_timezones TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.daily_counts TO service_role;

REVOKE ALL ON FUNCTION public.collection_events_phase() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collection_events_phase() TO service_role;
REVOKE ALL ON FUNCTION public.event_url_domain(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_url_domain(text) TO service_role;
REVOKE ALL ON FUNCTION public.collection_events_v2_copy(text, jsonb, timestamptz, timestamptz, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collection_events_v2_copy(text, jsonb, timestamptz, timestamptz, boolean)
  TO service_role;
REVOKE ALL ON FUNCTION public.collection_events_v2_store(jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collection_events_v2_store(jsonb, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.collection_events_v2_select(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collection_events_v2_select(text) TO service_role;

REVOKE ALL ON FUNCTION public.ensure_collection_events_v2_partitions(date, date)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.collection_events_v2_backfill(timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.collection_events_v2_compare(timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.ingest_collection_events(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_collection_events(jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.recent_participant_ids(timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recent_participant_ids(timestamptz, integer) TO service_role;
REVOKE ALL ON FUNCTION public.recent_events_page(text, text, text, timestamptz, timestamptz, timestamptz, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recent_events_page(text, text, text, timestamptz, timestamptz, timestamptz, text, integer)
  TO service_role;
REVOKE ALL ON FUNCTION public.page_events_page(text[], text, timestamptz, timestamptz, timestamptz, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.page_events_page(text[], text, timestamptz, timestamptz, timestamptz, text, integer)
  TO service_role;
REVOKE ALL ON FUNCTION public.participant_events_page(text, text, timestamptz, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.participant_events_page(text, text, timestamptz, text, integer)
  TO service_role;
REVOKE ALL ON FUNCTION public.delete_participant_site_events(text, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_participant_site_events(text, text, integer)
  TO service_role;
