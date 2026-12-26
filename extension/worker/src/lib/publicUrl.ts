// ABOUTME: Cleans stored page and favicon URLs before a public endpoint returns them.
// ABOUTME: Page URLs keep params the page declares canonical or known page ids; secrets never pass.

import {
  isPersonalParam,
  isSecretParam,
  isSecretParamName,
  valueCarriesSecret,
} from "./secretParams";

/** A YouTube video id, as commutePolicy.ts matches it. */
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * What a page parameter is: an `id` matched to a strict format, or free-text
 * `words` (a search), which must also not reveal a person.
 */
type PageParamKind = "id" | "words";
type PageParamTest = (
  url: URL,
  name: string,
  value: string,
) => PageParamKind | null;

/** The /watch video id, or the search words on /results. */
const youTubeParam: PageParamTest = (url, name, value) => {
  if (url.pathname === "/watch" && name === "v" && YOUTUBE_VIDEO_ID.test(value))
    return "id";
  if (url.pathname === "/results" && name === "search_query") return "words";
  return null;
};

/** An episode id (Apple Podcasts episode pages have no canonical link). */
const applePodcastsParam: PageParamTest = (url, name, value) =>
  url.pathname.includes("/podcast/") && name === "i" && /^\d{1,20}$/.test(value)
    ? "id"
    : null;

/** A search engine's query parameter, on its results path. */
function searchParam(paths: string[], param: string): PageParamTest {
  return (url, name) =>
    name === param && paths.includes(url.pathname) ? "words" : null;
}

/**
 * Query parameters that name the page, by hostname: video and episode ids,
 * and the search words on major search engines so each search stays its own
 * page. Each test sees the parameter's name and value and accepts only that.
 */
const PAGE_PARAMS_BY_HOST: Record<string, PageParamTest> = {
  "youtube.com": youTubeParam,
  "www.youtube.com": youTubeParam,
  "m.youtube.com": youTubeParam,
  "music.youtube.com": youTubeParam,
  "podcasts.apple.com": applePodcastsParam,
  "www.bing.com": searchParam(
    ["/search", "/images/search", "/videos/search"],
    "q",
  ),
  "bing.com": searchParam(["/search"], "q"),
  "duckduckgo.com": searchParam(["/"], "q"),
  "html.duckduckgo.com": searchParam(["/html", "/html/"], "q"),
  "kagi.com": searchParam(["/search"], "q"),
  "search.brave.com": searchParam(
    ["/search", "/images", "/videos", "/news"],
    "q",
  ),
  "www.ecosia.org": searchParam(["/search"], "q"),
  "search.yahoo.com": searchParam(["/search"], "p"),
  "www.baidu.com": searchParam(["/s"], "wd"),
  "yandex.com": searchParam(["/search", "/search/"], "text"),
  "yandex.ru": searchParam(["/search", "/search/"], "text"),
};

/** google.com and its country domains (google.co.uk, google.com.au, google.de...). */
const GOOGLE_HOST =
  /^(www\.)?google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/;
const googleSearchParam = searchParam(["/search"], "q");

/** A path without its trailing slash, as canonicalizeUrl compares pages. */
function pagePath(url: URL): string {
  return url.pathname.length > 1
    ? url.pathname.replace(/\/+$/, "")
    : url.pathname;
}

/**
 * The declared canonical's query parameters, when the canonical names the
 * same page as `url` (same host, ignoring `www.`, and same path). A canonical
 * stored for another page, such as one whose page reference collides, never
 * keeps anything.
 */
function canonicalParams(
  declaredCanonicalUrl: string | undefined,
  url: URL,
): URLSearchParams | null {
  if (!declaredCanonicalUrl) return null;
  try {
    const canonical = new URL(declaredCanonicalUrl);
    const sameHost =
      canonical.hostname.replace(/^www\./, "") ===
      url.hostname.replace(/^www\./, "");
    return sameHost && pagePath(canonical) === pagePath(url)
      ? canonical.searchParams
      : null;
  } catch {
    return null;
  }
}

function pageParamTestFor(hostname: string): PageParamTest | undefined {
  return (
    PAGE_PARAMS_BY_HOST[hostname] ??
    (GOOGLE_HOST.test(hostname) ? googleSearchParam : undefined)
  );
}

/**
 * A stored URL as public responses may show it: no username or password, no
 * fragment, and only the query parameters that name the page. A parameter is
 * kept when the page's own `<link rel="canonical">` (`declaredCanonicalUrl`,
 * recorded at ingest) names the same host and path and has the same name and
 * value, or when PAGE_PARAMS_BY_HOST
 * names it (YouTube and Apple Podcasts ids, search engines' search words).
 * Every other parameter is dropped, since query strings carry session tokens,
 * OAuth codes, and signed-link keys, and a kept one is still dropped if it
 * carries a secret itself (see isSecretParam), such as a searched-for login
 * link or a canonical that repeats a token. Search words and canonical values
 * are also dropped when they would reveal a person (see isPersonalParam),
 * such as an email address or phone number. Returns undefined for anything
 * that is not a parseable URL.
 */
export function sanitizePublicUrl(
  value: unknown,
  declaredCanonicalUrl?: string,
): string | undefined {
  if (typeof value !== "string") return undefined;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  const declared = canonicalParams(declaredCanonicalUrl, url);
  const isPageParam = pageParamTestFor(url.hostname);
  const kept = [...url.searchParams].filter(([name, paramValue]) => {
    if (isSecretParam(name, paramValue)) return false;
    const kind = isPageParam?.(url, name, paramValue) ?? null;
    if (kind === "id") return true;
    const declaredHere = declared?.getAll(name).includes(paramValue) ?? false;
    if (kind === null && !declaredHere) return false;
    return !isPersonalParam(name, paramValue);
  });
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  for (const [name, paramValue] of kept)
    url.searchParams.append(name, paramValue);
  return url.toString();
}

/**
 * A stored favicon link as public responses may show it. Unlike page URLs it
 * keeps its query string, since many icon links only load with theirs (a
 * version, size, or crop), but drops the username, password, fragment, and
 * any parameter that carries a login, session, or signing secret. A signed
 * link that loses its signature can no longer load, so it is dropped whole.
 * data: icons are returned as stored, since they carry no credentials and a
 * '#' inside one can be part of the image. Returns undefined for anything
 * that is not a parseable URL.
 */
export function sanitizePublicFaviconUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  if (url.protocol === "data:") return value;
  const params = [...url.searchParams];
  const secret = params.filter(
    ([name, paramValue]) =>
      isSecretParamName(name) ||
      valueCarriesSecret(paramValue, { tokens: false }),
  );
  if (secret.some(([name]) => /sig/i.test(name))) return undefined;
  url.username = "";
  url.password = "";
  url.hash = "";
  if (secret.length > 0) {
    url.search = "";
    for (const param of params) {
      if (!secret.includes(param)) url.searchParams.append(param[0], param[1]);
    }
  }
  return url.toString();
}
