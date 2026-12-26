// ABOUTME: DOM-side helpers for page metadata extraction. The pure
// ABOUTME: canonicalization helpers live in @playhtml/extension-types so
// ABOUTME: the worker (which has no DOM) can share the same algorithm.

import {
  canonicalizeUrl,
  buildPageRef,
  buildMetadataHash,
} from "@playhtml/extension-types";

// Re-export so existing call sites keep working.
export { canonicalizeUrl, buildPageRef, buildMetadataHash };

/**
 * Capture-time page metadata snapshot used by the extension's collectors.
 * The worker's database-row shape (with `metadata_hash` and `observed_at_ts`)
 * lives in @playhtml/extension-types under the same name; they're related
 * but not identical, so the extension keeps a local definition for clarity.
 */
export interface PageMetadataSnapshot {
  page_ref: string;
  canonical_url: string;
  title: string;
  favicon_url: string;
  /** The page's `<link rel="canonical">` when it has a query string; omitted otherwise. */
  /** The page's canonical with a query string, or "" when it declares none (see getDeclaredCanonicalUrl). */
  declared_canonical_url?: string;
}

export function getPageTitle(fallback?: string): string {
  const safeFallback =
    fallback ||
    (typeof window.location.hostname === "string" && window.location.hostname.length > 0
      ? window.location.hostname
      : "unknown");

  return (document.title || safeFallback).trim() || safeFallback;
}

export function getFaviconUrl(): string {
  const faviconLink = document.querySelector(
    'link[rel~="icon"], link[rel="shortcut icon"]'
  ) as HTMLLinkElement | null;

  // Return the declared icon href, or empty string if the page hasn't declared
  // one. Consumers fall back to Google's S2 favicon service — the naive
  // `${hostname}/favicon.ico` path 404s on many major sites (GitHub, HN, are.na,
  // etc.) and pollutes the event store with broken URLs.
  return faviconLink?.href ?? "";
}

/** Longest declared canonical URL sent with a snapshot. */
const MAX_DECLARED_CANONICAL_LENGTH = 2048;

function siteHostname(hostname: string): string {
  return hostname.replace(/^www\./, "");
}

/**
 * The page's own `<link rel="canonical">`, when it declares query parameters.
 * The Worker shows a stored URL's query parameters publicly only where this
 * declares the same name and value (YouTube's canonical is `watch?v=...`; a
 * password-reset page never puts its token there). Returns "" when the page
 * declares none, the link is on another host, it is not http(s), or it has
 * no query string, since then it keeps nothing.
 */
export function getDeclaredCanonicalUrl(url = window.location.href): string {
  const link = document.querySelector('link[rel~="canonical"][href]');
  const href = link?.getAttribute("href");
  if (!href) return "";
  try {
    const page = new URL(url);
    const canonical = new URL(href, page);
    if (canonical.protocol !== "http:" && canonical.protocol !== "https:") return "";
    if (siteHostname(canonical.hostname) !== siteHostname(page.hostname)) return "";
    if (!canonical.search) return "";
    canonical.username = "";
    canonical.password = "";
    canonical.hash = "";
    const declared = canonical.toString();
    return declared.length <= MAX_DECLARED_CANONICAL_LENGTH ? declared : "";
  } catch {
    return "";
  }
}

export function getCurrentPageMetadata(url = window.location.href): PageMetadataSnapshot {
  const canonicalUrl = canonicalizeUrl(url);
  const declaredCanonicalUrl = getDeclaredCanonicalUrl(url);
  return {
    page_ref: buildPageRef(canonicalUrl),
    canonical_url: canonicalUrl,
    title: getPageTitle(),
    favicon_url: getFaviconUrl(),
    // Always sent, "" when the page declares no usable canonical, so the
    // Worker can tell a withdrawn canonical from an older build that never
    // reads one.
    declared_canonical_url: declaredCanonicalUrl,
  };
}
