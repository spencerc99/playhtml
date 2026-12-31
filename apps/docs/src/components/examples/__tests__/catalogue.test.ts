// ABOUTME: Verifies Are.na mapping, destination deduplication, and catalogue search.
// ABOUTME: Keeps malformed external blocks from breaking the examples index.

import { describe, expect, it } from "vitest";
import {
  deduplicateSitesByUrl,
  filterExamples,
  filterSites,
  isArenaContentsResponse,
  isUsefulSiteDescription,
  mapArenaSites,
  mergeSubmittedSites,
  type SiteSummary,
} from "../catalogue";
import { catalogueExamples, type CatalogueExampleSummary } from "../examples";
import { submittedSites } from "../submittedSites";

const EXAMPLE: CatalogueExampleSummary = {
  id: "shared-transport",
  title: "Synchronized sound",
  description: "Play a cue and keep a shared audio timeline in sync.",
  tags: ["audio", "events"],
  capabilities: ["can-play"],
  difficulty: "advanced",
  docsHref: "/docs/examples/shared-transport/",
  kind: "recipe",
  remixId: "shared-transport",
};

describe("catalogueExamples", () => {
  it("includes complete recipes and inline docs demos without duplicate ids", () => {
    expect(
      catalogueExamples.filter((example) => example.kind === "recipe"),
    ).toHaveLength(20);
    expect(
      catalogueExamples.filter((example) => example.kind === "docs-demo"),
    ).toHaveLength(4);
    expect(new Set(catalogueExamples.map((example) => example.id)).size).toBe(
      catalogueExamples.length,
    );
    expect(filterExamples(catalogueExamples, "docs demo")).toHaveLength(4);
    expect(filterExamples(catalogueExamples, "can-move")).toEqual([
      expect.objectContaining({ id: "can-move", remixId: "can-move" }),
    ]);
  });
});

describe("mapArenaSites", () => {
  it("maps public V3 Link blocks and prefers the small image rendition", () => {
    const sites = mapArenaSites({
      meta: { total_count: 1 },
      data: [
        {
          id: 42,
          type: "Link",
          visibility: "public",
          title: "Music Room by Casey",
          description: { plain: "Make a beat together." },
          source: {
            url: "https://music.example/room",
            title: "Music Room",
          },
          image: {
            alt_text: "A shared sequencer",
            src: "https://images.example/original.png",
            small: { src: "https://images.example/small.png" },
          },
        },
      ],
    });

    expect(sites).toEqual([
      {
        id: "arena-42",
        title: "Music Room",
        description: "Make a beat together.",
        author: "Casey",
        href: "https://music.example/room",
        hostname: "music.example",
        imageUrl: "https://images.example/small.png",
        imageAlt: "A shared sequencer",
      },
    ]);
  });

  it("ignores non-links, private blocks, and invalid destinations", () => {
    expect(
      mapArenaSites({
        data: [
          { id: 1, type: "Text", visibility: "public" },
          {
            id: 2,
            type: "Link",
            visibility: "private",
            source: { url: "https://private.example" },
          },
          {
            id: 3,
            type: "Link",
            visibility: "public",
            source: { url: "javascript:alert(1)" },
          },
          { id: 4, type: "Link", visibility: "public" },
        ],
      }),
    ).toEqual([]);
  });

  it("returns an empty list for a malformed response", () => {
    expect(isArenaContentsResponse({ contents: [] })).toBe(false);
    expect(isArenaContentsResponse({ data: [] })).toBe(true);
    expect(mapArenaSites({ contents: [] })).toEqual([]);
    expect(mapArenaSites(null)).toEqual([]);
  });

  it("hides loading and punctuation placeholders from site descriptions", () => {
    expect(isUsefulSiteDescription("A collaborative music room.")).toBe(true);
    expect(isUsefulSiteDescription("connecting…")).toBe(false);
    expect(isUsefulSiteDescription("?")).toBe(false);
  });

  it("extracts an author marker from the first description line", () => {
    const [site] = mapArenaSites({
      data: [
        {
          id: 43,
          type: "Link",
          visibility: "public",
          title: "Casey",
          description: { plain: "By: Casey Example\n\nMake a beat together." },
          source: {
            url: "https://music.example/room",
            title: "Music Room",
          },
        },
      ],
    });

    expect(site.author).toBe("Casey Example");
    expect(site.description).toBe("Make a beat together.");
    expect(filterSites([site], "Casey Example")).toEqual([site]);
  });

  it("prefers the edited block title over the scraped page title", () => {
    const [site] = mapArenaSites({
      data: [
        {
          id: 45,
          type: "Link",
          visibility: "public",
          title: "Bench by Max Zlotskiy",
          source: { url: "https://bench.example/", title: "Birdies" },
        },
      ],
    });

    expect(site.title).toBe("Bench");
    expect(site.author).toBe("Max Zlotskiy");
  });

  it("falls back to the page title when the block title is the hostname", () => {
    const [site] = mapArenaSites({
      data: [
        {
          id: 46,
          type: "Link",
          visibility: "public",
          title: "www.bench.example",
          source: { url: "https://www.bench.example/", title: "Birdies" },
        },
      ],
    });

    expect(site.title).toBe("Birdies");
  });

  it("maps the author field from Are.na metadata", () => {
    const [site] = mapArenaSites({
      data: [
        {
          id: 44,
          type: "Link",
          visibility: "public",
          description: { plain: "A collaborative drawing surface." },
          metadata: { author: "João Bernardo Narciso" },
          source: {
            url: "https://drawing.example/",
            title: "Shared Drawing",
          },
        },
      ],
    });

    expect(site.author).toBe("João Bernardo Narciso");
    expect(filterSites([site], "João Bernardo Narciso")).toEqual([site]);
  });
});

describe("deduplicateSitesByUrl", () => {
  it("keeps the newest channel entry for equivalent destination URLs", () => {
    const newest: SiteSummary = {
      id: "arena-9",
      title: "Current listing",
      description: "",
      href: "https://example.com/project/#about",
      hostname: "example.com",
    };
    const older: SiteSummary = {
      id: "arena-4",
      title: "Earlier listing",
      description: "",
      href: "https://example.com/project",
      hostname: "example.com",
    };
    const other: SiteSummary = {
      id: "arena-3",
      title: "Another site",
      description: "",
      href: "https://another.example/",
      hostname: "another.example",
    };

    expect(deduplicateSitesByUrl([newest, older, other])).toEqual([
      newest,
      other,
    ]);
  });
});

describe("mergeSubmittedSites", () => {
  const arenaSite = (id: number, addedAt: string): SiteSummary => ({
    id: `arena-${id}`,
    title: `Site ${id}`,
    description: "",
    href: `https://site-${id}.example/`,
    hostname: `site-${id}.example`,
    addedAt,
  });
  // The channel is arranged by hand, so its dates aren't in order.
  const channel = [
    arenaSite(3, "2026-12-06T00:00:00Z"),
    arenaSite(1, "2026-07-22T00:00:00Z"),
    arenaSite(2, "2026-10-25T00:00:00Z"),
  ];
  const submitted = {
    slug: "garden-example",
    title: "Garden",
    author: "Ana",
    href: "https://www.garden.example",
    addedAt: "2026-12-29T00:00:00Z",
  };

  it("slots sites in by date without reordering the channel", () => {
    const older = {
      ...submitted,
      slug: "older",
      href: "https://older.example",
      addedAt: "2026-11-01T00:00:00Z",
    };
    const oldest = {
      ...submitted,
      slug: "oldest",
      href: "https://oldest.example",
      addedAt: "2026-01-01T00:00:00Z",
    };
    expect(
      mergeSubmittedSites(channel, [oldest, submitted, older]).map(
        (site) => site.id,
      ),
    ).toEqual([
      "site-garden-example",
      "arena-3",
      "site-older",
      "arena-1",
      "arena-2",
      "site-oldest",
    ]);
  });

  it("credits the submitter and shows the bare hostname", () => {
    expect(mergeSubmittedSites([], [submitted])[0]).toMatchObject({
      title: "Garden",
      author: "Ana",
      description: "",
      hostname: "garden.example",
    });
  });

  it("shows a site once when it is also on Are.na", () => {
    const onArena = { ...submitted, href: "https://site-3.example" };
    expect(mergeSubmittedSites(channel, [onArena])).toEqual(channel);
  });
});

describe("submittedSites", () => {
  it("has a title, a link and a date for every site", () => {
    for (const site of submittedSites) {
      expect(site.title, site.slug).toBeTruthy();
      expect(site.href, site.slug).toMatch(/^https?:\/\//);
      expect(Date.parse(site.addedAt), site.slug).not.toBeNaN();
    }
  });
});

describe("catalogue filtering", () => {
  const site: SiteSummary = {
    id: "arena-8",
    title: "Cinderblock Yard",
    description: "A collaborative physics playground.",
    href: "https://yard.example/",
    hostname: "yard.example",
  };

  it("searches example metadata and capability names", () => {
    expect(filterExamples([EXAMPLE], "CAN-PLAY")).toEqual([EXAMPLE]);
    expect(filterExamples([EXAMPLE], "audio")).toEqual([EXAMPLE]);
    expect(filterExamples([EXAMPLE], "recipe")).toEqual([EXAMPLE]);
    expect(filterExamples([EXAMPLE], "drawing")).toEqual([]);
  });

  it("searches site titles, descriptions, and hostnames", () => {
    expect(filterSites([site], "physics")).toEqual([site]);
    expect(filterSites([site], "yard.example")).toEqual([site]);
    expect(filterSites([site], "sound")).toEqual([]);
  });
});
