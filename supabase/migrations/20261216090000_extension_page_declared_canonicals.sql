-- ABOUTME: Stores each page's declared <link rel="canonical"> when it carries a query string.
-- ABOUTME: Public event reads keep a stored URL's query parameter only where its page's canonical declares it.

CREATE TABLE IF NOT EXISTS public.page_declared_canonicals (
  page_ref text PRIMARY KEY,
  declared_canonical_url text NOT NULL,
  observed_at_ts timestamptz NOT NULL
);

ALTER TABLE public.page_declared_canonicals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.page_declared_canonicals FROM anon, authenticated;

-- Records a batch of observations ({page_ref, declared_canonical_url,
-- observed_at_ts} objects). The newest observation per page wins, so a batch
-- that arrives late never replaces a newer canonical. Returns rows changed.
CREATE OR REPLACE FUNCTION public.record_page_declared_canonicals(p_rows jsonb)
RETURNS integer
LANGUAGE sql
SET search_path = public
AS $$
  WITH input AS (
    SELECT DISTINCT ON (page_ref) page_ref, declared_canonical_url, observed_at_ts
    FROM jsonb_to_recordset(p_rows)
      AS r(page_ref text, declared_canonical_url text, observed_at_ts timestamptz)
    WHERE page_ref IS NOT NULL
      AND declared_canonical_url IS NOT NULL
      AND observed_at_ts IS NOT NULL
    ORDER BY page_ref, observed_at_ts DESC
  ),
  written AS (
    INSERT INTO public.page_declared_canonicals AS current
      (page_ref, declared_canonical_url, observed_at_ts)
    SELECT page_ref, declared_canonical_url, observed_at_ts FROM input
    ON CONFLICT (page_ref) DO UPDATE
      SET declared_canonical_url = excluded.declared_canonical_url,
          observed_at_ts = excluded.observed_at_ts
      WHERE excluded.observed_at_ts > current.observed_at_ts
    RETURNING 1
  )
  SELECT count(*)::integer FROM written;
$$;

REVOKE ALL ON FUNCTION public.record_page_declared_canonicals(jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_page_declared_canonicals(jsonb)
  TO service_role;
