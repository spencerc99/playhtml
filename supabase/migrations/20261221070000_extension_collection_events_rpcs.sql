-- ABOUTME: Moves the Worker's remaining direct collection_events reads and writes behind functions.
-- ABOUTME: Lets the table be rebuilt (slim columns, monthly partitions) by redefining SQL, not redeploying.

-- The Worker inserted with a PostgREST upsert and read with PostgREST filters on
-- collection_events itself, so any change to that table's shape needed a Worker
-- deploy at the same moment. These functions return today's column shape, and
-- their bodies can later read and write a rebuilt table while every caller keeps
-- working unchanged.
--
-- Each one is plpgsql that builds its query with EXECUTE ... USING, so every call
-- is planned with its real filter values: an optional filter that is absent adds
-- no condition, and the planner picks the index that fits the filters present.

-- collection_events' AFTER INSERT trigger names daily_counts without a schema, so
-- it fails inside any function that runs with an empty search_path, as these do.
-- It now names the schema and sets its own search_path, and counts the same way.
CREATE OR REPLACE FUNCTION public.increment_daily_count()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.daily_counts (day, type, count)
  VALUES (date_trunc('day', NEW.ts)::date, NEW.type, 1)
  ON CONFLICT (day, type)
  DO UPDATE SET count = public.daily_counts.count + 1;
  RETURN NEW;
END;
$$;

-- Stores one ingest batch. Duplicate ids, including repeats inside the batch, are
-- skipped as the upsert with ignoreDuplicates skipped them. Missing keys are stored
-- as NULL. Returns how many rows were new.
CREATE OR REPLACE FUNCTION public.ingest_collection_events(p_events jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  inserted integer;
BEGIN
  IF jsonb_typeof(p_events) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'p_events must be a JSON array';
  END IF;

  INSERT INTO public.collection_events (
    id, type, ts, participant_id, session_id, url,
    viewport_width, viewport_height, timezone, data
  )
  SELECT
    e.id, e.type, e.ts, e.participant_id, e.session_id, e.url,
    e.viewport_width, e.viewport_height, e.timezone, e.data
  FROM jsonb_to_recordset(p_events) AS e(
    id text,
    type text,
    ts timestamptz,
    participant_id text,
    session_id text,
    url text,
    viewport_width integer,
    viewport_height integer,
    timezone text,
    data jsonb
  )
  ON CONFLICT (id) DO NOTHING;

  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted;
END;
$$;

-- Participant ids of the newest events of any type at or after p_since, newest
-- first, one per event, at most 1000.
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
  RETURN QUERY EXECUTE
    'SELECT e.participant_id FROM public.collection_events e
      WHERE e.ts >= $1
      ORDER BY e.ts DESC
      LIMIT $2'
    USING p_since, least(greatest(p_limit, 1), 1000);
END;
$$;

-- One page of events newest first, by (ts, id), strictly before the
-- (p_before_ts, p_before_id) cursor. Every filter is optional: a NULL one adds no
-- condition. Columns are the ones /events/recent has always read.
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
  id text,
  type text,
  ts timestamptz,
  participant_id text,
  session_id text,
  url text,
  viewport_width integer,
  viewport_height integer,
  timezone text,
  data jsonb,
  domain text
)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  conditions text[] := ARRAY['true'];
BEGIN
  IF (p_before_ts IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'p_before_ts and p_before_id go together';
  END IF;

  IF p_type IS NOT NULL THEN conditions := array_append(conditions, 'e.type = $1'); END IF;
  IF p_domain IS NOT NULL THEN conditions := array_append(conditions, 'e.domain = $2'); END IF;
  IF p_participant_id IS NOT NULL THEN conditions := array_append(conditions, 'e.participant_id = $3'); END IF;
  IF p_from IS NOT NULL THEN conditions := array_append(conditions, 'e.ts >= $4'); END IF;
  IF p_to IS NOT NULL THEN conditions := array_append(conditions, 'e.ts <= $5'); END IF;
  IF p_before_ts IS NOT NULL THEN
    -- The plain ts bound narrows the index range; the row comparison only
    -- settles rows that share the cursor's timestamp.
    conditions := conditions || ARRAY['e.ts <= $6', '(e.ts, e.id) < ($6, $7)'];
  END IF;

  RETURN QUERY EXECUTE
    'SELECT e.id, e.type, e.ts, e.participant_id, e.session_id, e.url,
            e.viewport_width, e.viewport_height, e.timezone, e.data, e.domain
       FROM public.collection_events e
      WHERE ' || array_to_string(conditions, ' AND ') || '
      ORDER BY e.ts DESC, e.id DESC
      LIMIT $8'
    USING p_type, p_domain, p_participant_id, p_from, p_to,
          p_before_ts, p_before_id, least(greatest(p_limit, 1), 1000);
END;
$$;

-- Only the Worker (service role) reads and writes events through these.
REVOKE ALL ON FUNCTION public.ingest_collection_events(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_collection_events(jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.recent_participant_ids(timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recent_participant_ids(timestamptz, integer) TO service_role;

REVOKE ALL ON FUNCTION public.recent_events_page(text, text, text, timestamptz, timestamptz, timestamptz, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recent_events_page(text, text, text, timestamptz, timestamptz, timestamptz, text, integer)
  TO service_role;
