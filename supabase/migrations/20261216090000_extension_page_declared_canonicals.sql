-- ABOUTME: Stores each page's declared <link rel="canonical"> when it carries a query string.
-- ABOUTME: Public event reads keep a stored URL's query parameter only where its page's canonical declares it.

-- declared_canonical_url is null once a newer visit saw the page declare no
-- usable canonical, so a withdrawn canonical stops counting.

CREATE TABLE IF NOT EXISTS public.page_declared_canonicals (
  page_ref text PRIMARY KEY,
  declared_canonical_url text,
  observed_at_ts timestamptz NOT NULL
);

ALTER TABLE public.page_declared_canonicals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.page_declared_canonicals FROM anon, authenticated;

-- Records a batch of observations ({page_ref, declared_canonical_url,
-- observed_at_ts} objects; a null declared_canonical_url records that the
-- page declares none). The newest observation per page wins, so a batch that
-- arrives late never replaces a newer one. A "declares none" observation only
-- updates a page that already has a row, so pages that never declared a
-- canonical add nothing. Rows missing the declared_canonical_url key are
-- skipped. Returns rows changed.
CREATE OR REPLACE FUNCTION public.record_page_declared_canonicals(p_rows jsonb)
RETURNS integer
LANGUAGE sql
SET search_path = public
AS $$
  WITH input AS (
    SELECT DISTINCT ON (page_ref) page_ref, declared_canonical_url, observed_at_ts
    FROM (
      SELECT
        row ->> 'page_ref' AS page_ref,
        row ->> 'declared_canonical_url' AS declared_canonical_url,
        (row ->> 'observed_at_ts')::timestamptz AS observed_at_ts
      FROM jsonb_array_elements(p_rows) AS rows(row)
      WHERE jsonb_typeof(row) = 'object' AND row ? 'declared_canonical_url'
    ) AS r
    WHERE page_ref IS NOT NULL AND observed_at_ts IS NOT NULL
    ORDER BY page_ref, observed_at_ts DESC
  ),
  inserted AS (
    INSERT INTO public.page_declared_canonicals AS current
      (page_ref, declared_canonical_url, observed_at_ts)
    SELECT page_ref, declared_canonical_url, observed_at_ts
    FROM input
    WHERE declared_canonical_url IS NOT NULL
    ON CONFLICT (page_ref) DO UPDATE
      SET declared_canonical_url = excluded.declared_canonical_url,
          observed_at_ts = excluded.observed_at_ts
      WHERE excluded.observed_at_ts > current.observed_at_ts
    RETURNING 1
  ),
  withdrawn AS (
    UPDATE public.page_declared_canonicals AS current
    SET declared_canonical_url = NULL,
        observed_at_ts = input.observed_at_ts
    FROM input
    WHERE input.declared_canonical_url IS NULL
      AND current.page_ref = input.page_ref
      AND input.observed_at_ts > current.observed_at_ts
    RETURNING 1
  )
  SELECT ((SELECT count(*) FROM inserted) + (SELECT count(*) FROM withdrawn))::integer;
$$;

REVOKE ALL ON FUNCTION public.record_page_declared_canonicals(jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_page_declared_canonicals(jsonb)
  TO service_role;
