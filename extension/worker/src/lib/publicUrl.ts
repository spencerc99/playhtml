// ABOUTME: Cleans stored page URLs before a public endpoint returns them.
// ABOUTME: Drops credentials, the fragment, and query parameters the page does not declare canonical.

/** Hosts whose `v` query parameter names the page (a video), not a secret. */
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

function canonicalParams(declaredCanonicalUrl: string | undefined): URLSearchParams | null {
  if (!declaredCanonicalUrl) return null;
  try {
    return new URL(declaredCanonicalUrl).searchParams;
  } catch {
    return null;
  }
}

/**
 * A stored URL as public responses may show it: no username or password, no
 * fragment, and only the query parameters that name the page. Query strings
 * otherwise carry session tokens, OAuth codes, signed-link keys, and search
 * terms, so a parameter is kept only when the page's own `<link
 * rel="canonical">` (`declaredCanonicalUrl`, recorded at ingest) has the same
 * name and value. YouTube's `v` is always kept, for pages recorded before
 * canonicals were. Returns undefined for anything that is not a parseable URL.
 */
export function sanitizePublicUrl(
  value: unknown,
  declaredCanonicalUrl?: string,
): string | undefined {
  if (typeof value !== 'string') return undefined;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  const declared = canonicalParams(declaredCanonicalUrl);
  const isYouTube = YOUTUBE_HOSTS.has(url.hostname);
  const kept = [...url.searchParams].filter(
    ([name, paramValue]) =>
      (isYouTube && name === 'v') ||
      (declared?.getAll(name).includes(paramValue) ?? false),
  );
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  for (const [name, paramValue] of kept) url.searchParams.append(name, paramValue);
  return url.toString();
}
