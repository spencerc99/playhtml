-- ABOUTME: Lets a participant delete their events from a site with an underscore in its name.
-- ABOUTME: Matches subdomains by their exact ending, since an underscore is a wildcard in LIKE.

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
  v_deleted integer;
BEGIN
  IF p_host IS NULL OR p_host !~ '^[a-z0-9_-]+(\.[a-z0-9_-]+)+$' THEN
    RAISE EXCEPTION 'invalid host';
  END IF;

  WITH doomed AS (
    SELECT e.ctid
    FROM public.collection_events e
    WHERE ('x' || substr(md5(e.participant_id), 1, 8))::bit(32)::integer
        = ('x' || substr(md5(p_participant_id), 1, 8))::bit(32)::integer
      AND e.participant_id = p_participant_id
      AND (
        lower(e.domain) = p_host
        OR right(lower(e.domain), length(p_host) + 1) = '.' || p_host
      )
    LIMIT least(greatest(p_limit, 1), 5000)
  )
  DELETE FROM public.collection_events e
  USING doomed
  WHERE e.ctid = doomed.ctid;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;
