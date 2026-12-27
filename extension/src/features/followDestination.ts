// ABOUTME: Decides which page a follower should go to, from what the person they follow shares.
// ABOUTME: Combines the page room (link clicks, focus) with the site-wide lobby (current page).

import {
  isWikipediaPortalArticleUrl,
  type WikiPresenceView,
} from "../custom-sites/wikipedia";

export interface FollowDestination {
  url: string;
  title: string;
}

interface FollowSignals {
  /** The person as this page's room sees them; undefined once they've left. */
  target: WikiPresenceView | undefined;
  /** The page they last shared in the lobby. */
  lobbyPage: WikiPresenceView["page"];
  /** Where they were heading when last seen on this page. */
  lastNav: FollowDestination | null;
  /** Addresses that count as already being here. */
  herePaths: (string | null)[];
}

/** Whether two addresses are the same article, ignoring section and query. */
export function isSameArticle(a: string, b: string): boolean {
  return articlePath(a) === articlePath(b);
}

function articlePath(url: string): string {
  const { origin, pathname } = new URL(url, location.href);
  try {
    return origin + decodeURIComponent(pathname);
  } catch {
    return origin + pathname;
  }
}

/** The page to follow someone to, or null while there is nowhere to go. */
export function findFollowDestination({
  target,
  lobbyPage,
  lastNav,
  herePaths,
}: FollowSignals): FollowDestination | null {
  const elsewhere = (
    page: FollowDestination | null | undefined,
  ): FollowDestination | null => {
    if (typeof page?.url !== "string") return null;
    // These come from other people's browsers, so check before opening them.
    if (!isWikipediaPortalArticleUrl(page.url)) return null;
    if (herePaths.some((here) => here && isSameArticle(page.url, here))) {
      return null;
    }
    const { url, title } = page;
    return { url, title: typeof title === "string" ? title : "" };
  };
  const lobbyDestination = lobbyPage?.visible ? elsewhere(lobbyPage) : null;

  if (!target) return lobbyDestination ?? elsewhere(lastNav);

  const clicked = elsewhere(target.navigatingTo);
  if (clicked) return clicked;
  // Still open here, but they're looking at another article in a new tab.
  return target.focused === false ? lobbyDestination : null;
}
