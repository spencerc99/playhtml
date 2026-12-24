// ABOUTME: Cleans stored page URLs before a public endpoint returns them.
// ABOUTME: Page URLs lose credentials, fragment, and query (bar YouTube /watch ids); favicons keep their query.

/** Hosts whose /watch `v` query parameter names the page (a video), not a secret. */
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

/** A YouTube video id, as commutePolicy.ts matches it. */
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * A stored URL as public responses may show it: no username or password, no
 * fragment, and no query string, since query strings carry session tokens,
 * OAuth codes, signed-link keys, and search terms. YouTube's `v` on /watch
 * is the one kept, and only when it is an 11-character video id, because it
 * is the page itself and the site's page previews read it. Returns undefined for anything that is not a parseable URL.
 */
export function sanitizePublicUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  const videoId =
    YOUTUBE_HOSTS.has(url.hostname) && url.pathname === '/watch'
      ? url.searchParams.get('v')
      : null;
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  if (videoId && YOUTUBE_VIDEO_ID.test(videoId)) url.searchParams.set('v', videoId);
  return url.toString();
}

/**
 * A stored favicon link as public responses may show it. Unlike page URLs it
 * keeps its query string: many icon links only load with theirs (a version,
 * size, or signed-link key), and a key there unlocks only the icon. Drops the
 * username, password, and fragment. data: icons are returned as stored, since
 * they carry no credentials and a '#' inside one can be part of the image.
 * Returns undefined for anything that is not a parseable URL.
 */
export function sanitizePublicFaviconUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  if (url.protocol === 'data:') return value;
  url.username = '';
  url.password = '';
  url.hash = '';
  return url.toString();
}
