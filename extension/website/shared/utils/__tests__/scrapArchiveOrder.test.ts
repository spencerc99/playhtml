// ABOUTME: Verifies the archive's sort (newest, most seen) and grouping (site runs, day).
// ABOUTME: Also checks that repeat encounters of non-photo scraps fold into one counted scrap.

import { describe, expect, it } from "vitest";
import type { ScrapItem } from "../../components/ScrapCollage";
import { canonicalScrapKey } from "../../components/ScrapCollage";
import { orderScrapArchive, scrapEncounters } from "../scrapArchiveOrder";
import { groupScrapEncounters } from "../scrapPhotoGroups";

const DAY = 86_400_000;
const NOON = new Date(2026, 10, 19, 12).getTime();

function button(
  id: string,
  domain: string,
  ts: number,
  extra: Partial<ScrapItem> = {},
): ScrapItem {
  return {
    id,
    key: id,
    kind: "button",
    text: `Button ${id}`,
    styles: {},
    pageTitle: id,
    domain,
    pageUrl: `https://${domain}/${id}`,
    ts,
    ...extra,
  } as ScrapItem;
}

function heading(id: string, domain: string, ts: number): ScrapItem {
  return {
    id,
    key: id,
    kind: "heading",
    text: `Heading ${id}`,
    level: 1,
    styles: {},
    pageTitle: id,
    domain,
    pageUrl: `https://${domain}/${id}`,
    ts,
  };
}

describe("orderScrapArchive", () => {
  const items = [
    button("a", "a.example", NOON, { encounterCount: 1 }),
    button("b", "b.example", NOON - 1_000, { encounterCount: 5 }),
    heading("c", "a.example", NOON - DAY),
    button("d", "b.example", NOON - 2 * DAY, { encounterCount: 2 }),
  ];

  it("sorts newest first, or most seen first", () => {
    const newest = orderScrapArchive(items, {
      groupBy: "none",
      sort: "newest",
    });
    expect(newest.items.map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
    expect(newest.groupOf).toEqual([]);

    const mostSeen = orderScrapArchive(items, {
      groupBy: "none",
      sort: "most-seen",
    });
    expect(mostSeen.items.map((item) => item.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("gathers each site where its best scrap reached when sorted by most seen", () => {
    const order = orderScrapArchive(items, {
      groupBy: "site",
      sort: "most-seen",
    });
    expect(order.items.map((item) => item.id)).toEqual(["b", "d", "a", "c"]);
    expect(order.groupOf).toEqual([0, 0, 1, 1]);
    expect(order.groups.map((group) => [group.label, group.count])).toEqual([
      ["b.example", 2],
      ["a.example", 2],
    ]);
  });

  it("groups by day, newest day first, whatever the sort", () => {
    const order = orderScrapArchive(items, {
      groupBy: "day",
      sort: "most-seen",
      now: NOON,
    });
    expect(order.items.map((item) => item.id)).toEqual(["b", "a", "c", "d"]);
    expect(order.groups.map((group) => group.label)).toEqual([
      "Nov 19",
      "Nov 18",
      "Nov 17",
    ]);
  });

  it("groups by the day a scrap was captured on, not the viewer's day", () => {
    // Captured at 11:30 PM in Los Angeles, which is already Nov 20 in UTC.
    const lateNight = Date.UTC(2026, 10, 20, 7, 30);
    const order = orderScrapArchive(
      [
        button("late", "a.example", lateNight, {
          encounterDay: "2026-11-19",
        }),
        button("legacy", "a.example", NOON - 2 * DAY),
      ],
      { groupBy: "day", sort: "newest", now: NOON },
    );
    expect(order.groups.map((group) => [group.key, group.label])).toEqual([
      ["2026-11-19", "Nov 19"],
      ["2026-11-17", "Nov 17"],
    ]);
  });

  it("groups newest-first scraps into runs of one site, keeping time order", () => {
    const minute = 60_000;
    const order = orderScrapArchive(
      [
        button("a1", "a.example", NOON),
        button("a2", "a.example", NOON - minute),
        button("b1", "b.example", NOON - 2 * minute),
        button("a3", "a.example", NOON - 3 * minute),
        button("c1", "c.example", NOON - 30 * minute),
        button("c2", "c.example", NOON - 31 * minute),
        button("c3", "c.example", NOON - 32 * minute),
        button("a4", "a.example", NOON - 33 * minute),
        button("a5", "a.example", NOON - 3 * 60 * minute),
      ],
      { groupBy: "site", sort: "newest" },
    );
    // b1 is a one-scrap detour inside a minutes-long visit to a.example, so
    // the visit stays whole and the detour follows it. c is three scraps, too
    // long to fold around, so a.example after it starts a new group.
    expect(order.items.map((item) => item.id)).toEqual([
      "a1",
      "a2",
      "a3",
      "b1",
      "c1",
      "c2",
      "c3",
      "a4",
      "a5",
    ]);
    expect(order.groups.map((group) => [group.label, group.count])).toEqual([
      ["a.example", 3],
      ["b.example", 1],
      ["c.example", 3],
      ["a.example", 2],
    ]);
    expect(new Set(order.groups.map((group) => group.key)).size).toBe(4);
  });

  it("doesn't fold a detour when the site comes back much later", () => {
    const order = orderScrapArchive(
      [
        button("a1", "a.example", NOON),
        button("b1", "b.example", NOON - 60_000),
        button("a2", "a.example", NOON - 20 * 60_000),
      ],
      { groupBy: "site", sort: "newest" },
    );
    expect(order.items.map((item) => item.id)).toEqual(["a1", "b1", "a2"]);
    expect(order.groupOf).toEqual([0, 1, 2]);
  });

  it("puts a scored search ahead of the chosen sort", () => {
    const order = orderScrapArchive(items, {
      groupBy: "none",
      sort: "most-seen",
      rank: new Map([["c", 0.9]]),
    });
    expect(order.items[0].id).toBe("c");
  });
});

describe("groupScrapEncounters for scraps that are not photos", () => {
  it("folds one button met on three days into one scrap seen three times", () => {
    const records = [0, 1, 2].map((daysAgo) =>
      button(`r${daysAgo}`, "a.example", NOON - daysAgo * DAY, {
        text: "Subscribe",
        encounterDay: `2026-11-${19 - daysAgo}`,
        pageUrl: `https://a.example/post-${daysAgo}`,
      } as Partial<ScrapItem>),
    );
    const grouped = groupScrapEncounters(records, canonicalScrapKey);

    expect(grouped).toHaveLength(1);
    expect(grouped[0].id).toBe("r0");
    expect(scrapEncounters(grouped[0])).toBe(3);
    expect(
      grouped[0].sources?.flatMap((source) => source.encounterDays),
    ).toEqual(
      expect.arrayContaining(["2026-11-17", "2026-11-18", "2026-11-19"]),
    );
  });

  it("leaves other kinds alone without an identity, and keeps distinct buttons apart", () => {
    const records = [
      button("x", "a.example", NOON, { text: "Sign in" } as Partial<ScrapItem>),
      button("y", "a.example", NOON, { text: "Sign up" } as Partial<ScrapItem>),
    ];
    expect(groupScrapEncounters(records)).toEqual(records);
    expect(groupScrapEncounters(records, canonicalScrapKey)).toHaveLength(2);
  });

  it("counts the same fold twice only once", () => {
    const records = [0, 1].map((daysAgo) =>
      button(`r${daysAgo}`, "a.example", NOON - daysAgo * DAY, {
        text: "Subscribe",
        encounterDay: `2026-11-${19 - daysAgo}`,
      } as Partial<ScrapItem>),
    );
    const once = groupScrapEncounters(records, canonicalScrapKey);
    const twice = groupScrapEncounters(once, canonicalScrapKey);
    expect(scrapEncounters(twice[0])).toBe(2);
  });
});
