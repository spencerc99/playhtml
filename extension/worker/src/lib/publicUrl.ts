// ABOUTME: Cleans stored page URLs before a public endpoint returns them.
// ABOUTME: Page URLs keep only params the page declares canonical; favicons keep their query.

/** A YouTube video id, as commutePolicy.ts matches it. */
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Whether `name=value` on a YouTube URL is the /watch video id. */
function isYouTubeVideoId(url: URL, name: string, value: string): boolean {
  return url.pathname === '/watch' && name === 'v' && YOUTUBE_VIDEO_ID.test(value);
}

/** Whether `name=value` on an Apple Podcasts URL is an episode id. */
function isApplePodcastEpisode(url: URL, name: string, value: string): boolean {
  return url.pathname.includes('/podcast/') && name === 'i' && /^\d{1,20}$/.test(value);
}

/**
 * Query parameters that name the page on sites whose canonical link does not
 * say so (Apple Podcasts episodes have no canonical at all), or for pages
 * recorded before canonicals were. Keyed by hostname; each test sees the
 * parameter's name and value and accepts only the page id itself.
 */
const PAGE_PARAMS_BY_HOST: Record<
  string,
  (url: URL, name: string, value: string) => boolean
> = {
  'youtube.com': isYouTubeVideoId,
  'www.youtube.com': isYouTubeVideoId,
  'm.youtube.com': isYouTubeVideoId,
  'music.youtube.com': isYouTubeVideoId,
  'podcasts.apple.com': isApplePodcastEpisode,
};

/**
 * Search terms are never kept, even when a page's canonical repeats them
 * (Craigslist and some stores canonicalize their search results).
 */
const SEARCH_PARAMS = new Set([
  'q',
  'query',
  'search',
  'search_query',
  'search_term',
  'searchterm',
  'keyword',
  'keywords',
  'k',
  'text',
  '_nkw',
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
 * name and value, and it is not a search term. A few hosts' page parameters
 * (PAGE_PARAMS_BY_HOST) are always kept. Returns undefined for anything that
 * is not a parseable URL.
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
  const isPageParam = PAGE_PARAMS_BY_HOST[url.hostname];
  const kept = [...url.searchParams].filter(
    ([name, paramValue]) =>
      (isPageParam?.(url, name, paramValue) ?? false) ||
      (!SEARCH_PARAMS.has(name.toLowerCase()) &&
        (declared?.getAll(name).includes(paramValue) ?? false)),
  );
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  for (const [name, paramValue] of kept) url.searchParams.append(name, paramValue);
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
