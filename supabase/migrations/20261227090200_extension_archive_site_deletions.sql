-- ABOUTME: Records site deletes so rows already archived to R2 are hidden at once and erased by a weekly rewrite.
-- ABOUTME: delete_participant_site_events adds the record; the Worker filters archive reads by the pending ones.

-- Archived events live in Parquet files in R2, which the Worker can read but not
-- rewrite. A site delete therefore records (participant, host) here. Every archive read
-- leaves out rows matching a pending record, and the weekly rewrite
-- (extension/worker/scripts/events-archive/apply-deletions.ts) removes them from the
-- files and sets applied_at. Hosts match the same way as the Postgres delete: the host
-- itself and its subdomains.
CREATE TABLE IF NOT EXISTS public.archive_site_deletions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  participant_id text NOT NULL,
  host text NOT NULL CHECK (host ~ '^[a-z0-9_-]+(\.[a-z0-9_-]+)+$'),
  requested_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz
);
-- At most one pending record per person and host, however many batches a delete takes.
CREATE UNIQUE INDEX IF NOT EXISTS archive_site_deletions_pending
  ON public.archive_site_deletions (participant_id, host) WHERE applied_at IS NULL;
ALTER TABLE public.archive_site_deletions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.archive_site_deletions FROM PUBLIC, anon, authenticated;
-- The Worker reads the pending records; the delete function (run as the service role)
-- adds them.
GRANT SELECT, INSERT ON TABLE public.archive_site_deletions TO service_role;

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

  -- Rows already moved to the R2 archive are hidden from every read from now on and
  -- erased from the files by the weekly rewrite. One pending row per person and host.
  INSERT INTO public.archive_site_deletions (participant_id, host)
  SELECT p_participant_id, p_host
  WHERE NOT EXISTS (
    SELECT 1 FROM public.archive_site_deletions a
    WHERE a.participant_id = p_participant_id AND a.host = p_host AND a.applied_at IS NULL
  )
  ON CONFLICT DO NOTHING;

  RETURN greatest(deleted_legacy, deleted_v2);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_participant_site_events(text, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_participant_site_events(text, text, integer)
  TO service_role;
