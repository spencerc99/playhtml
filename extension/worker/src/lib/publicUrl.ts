// ABOUTME: Cleans stored page URLs before a public endpoint returns them.
// ABOUTME: Drops credentials, the fragment, and the query string (bar YouTube's video id).

/** Hosts whose `v` query parameter names the page (a video), not a secret. */
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

/**
 * A stored URL as public responses may show it: no username or password, no
 * fragment, and no query string, since query strings carry session tokens,
 * OAuth codes, signed-link keys, and search terms. YouTube's `v` parameter is
 * the one kept, because it is the page itself and the site's page previews
 * read it. Returns undefined for anything that is not a parseable URL.
 */
export function sanitizePublicUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  const videoId = YOUTUBE_HOSTS.has(url.hostname)
    ? url.searchParams.get('v')
    : null;
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  if (videoId) url.searchParams.set('v', videoId);
  return url.toString();
}
