// ABOUTME: Describes the small set of pages a crowd lives on: where text, links and pictures sit.
// ABOUTME: Lets a simulated person look at a real page's layout without opening a browser.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextBlock extends Box {
  kind: "text" | "heading" | "picture";
  text: string;
  /** Where the block's first long run of text sits, as child positions from the article's root. */
  textPath?: { path: number[]; length: number };
}

export interface PageLink extends Box {
  to: string;
  text: string;
}

export interface TownPage {
  slug: string;
  title: string;
  height: number;
  blocks: TextBlock[];
  links: PageLink[];
}

export interface Town {
  origin: string;
  width: number;
  viewportHeight: number;
  pages: Record<string, TownPage>;
}

export function pageUrl(town: Town, slug: string): string {
  return `${town.origin}/wiki/${slug}`;
}

/** The town page an address points at, or null when it leads out of town. */
export function slugFromUrl(town: Town, url: string): string | null {
  try {
    const parsed = new URL(url, town.origin);
    if (parsed.origin !== town.origin) return null;
    const match = /^\/wiki\/(.+)$/.exec(parsed.pathname);
    const slug = match ? decodeURIComponent(match[1]) : "";
    return slug in town.pages ? slug : null;
  } catch {
    return null;
  }
}

/** One entry per destination, keeping the link nearest the top of the page. */
export function firstLinks(page: TownPage): PageLink[] {
  const byDestination = new Map<string, PageLink>();
  for (const link of page.links) {
    const known = byDestination.get(link.to);
    if (!known || link.y < known.y) byDestination.set(link.to, link);
  }
  return [...byDestination.values()].sort((a, b) => a.y - b.y);
}

/** Shrinks a town to some of its pages, dropping links that would lead out. */
export function keepOnly(town: Town, slugs: string[]): void {
  const kept = slugs
    .map((slug) => town.pages[slug])
    .filter((page) => page !== undefined);
  town.pages = Object.fromEntries(
    kept.map((page) => [
      page.slug,
      { ...page, links: page.links.filter((link) => slugs.includes(link.to)) },
    ]),
  );
}
