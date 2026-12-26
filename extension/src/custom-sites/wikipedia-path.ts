// ABOUTME: Gives every spelling of a Wikipedia address the one path Wikipedia itself uses.
// ABOUTME: Keeps readers who followed differently escaped links in the same room.

/**
 * Links shared through other apps often escape characters Wikipedia leaves
 * plain, or the reverse: `/wiki/Orca_%28film%29` is `/wiki/Orca_(film)`.
 * Browsers keep whichever spelling was used, so escape the path the way
 * MediaWiki does (its `wfUrlencode`).
 */
export function canonicalWikipediaPath(pathname: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(pathname))
      .replace(/%(3B|40|24|2C|2F|3A)/g, decodeURIComponent)
      .replace(/'/g, "%27");
  } catch {
    return pathname;
  }
}
