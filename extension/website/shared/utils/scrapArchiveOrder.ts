// ABOUTME: Orders the scraps archive: sorts by newest or most seen, then gathers them into groups.
// ABOUTME: Site groups follow time (runs of one site); day groups gather each calendar day.

import type { ScrapItem } from "../components/ScrapCollage";

export type ScrapGroupBy = "none" | "site" | "day";
export type ScrapSort = "newest" | "most-seen";

export const SCRAP_GROUP_OPTIONS: readonly ScrapGroupBy[] = [
  "none",
  "site",
  "day",
];
export const SCRAP_SORT_OPTIONS: readonly ScrapSort[] = ["newest", "most-seen"];

/** One group in the ordered archive: what its label names, and how many it holds. */
export interface ScrapArchiveGroup {
  key: string;
  label: string;
  count: number;
  /** The group's first scrap, whose favicon a site label shows. */
  first: ScrapItem;
}

export interface ScrapArchiveOrder {
  items: ScrapItem[];
  /** The group of each item, by position; empty when nothing is grouped. */
  groupOf: number[];
  groups: ScrapArchiveGroup[];
}

/**
 * How close in time two stretches of one site must be for a short detour to
 * another site between them to fold in rather than split the site in two.
 */
export const SITE_DETOUR_WINDOW_MS = 5 * 60_000;
/** The most scraps a detour can hold and still be folded around. */
export const SITE_DETOUR_MAX = 2;

/** How many times a scrap was met: once per page per day for a photo, once per day otherwise. */
export function scrapEncounters(item: ScrapItem): number {
  return Math.max(1, item.encounterCount ?? 1);
}

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The calendar day a scrap was met on, as YYYY-MM-DD. Records carry the day
 * in the timezone they were captured in, which is also the day their
 * encounters are counted by; older inputs without one fall back to the
 * viewer's own day.
 */
function scrapDayKey(item: ScrapItem): string {
  return item.encounterDay && DAY_KEY.test(item.encounterDay)
    ? item.encounterDay
    : localDayKey(item.ts);
}

function localDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

let dayFormatter: Intl.DateTimeFormat | undefined;
let yearDayFormatter: Intl.DateTimeFormat | undefined;

/** Names a YYYY-MM-DD day key, read as that calendar day wherever it is viewed. */
function formatDay(dayKey: string, now: number): string {
  const [, year, month, day] = DAY_KEY.exec(dayKey)!;
  const date = Date.UTC(Number(year), Number(month) - 1, Number(day));
  if (Number(year) === new Date(now).getFullYear()) {
    // Short enough that a day with one scrap still fits its label.
    dayFormatter ??= new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
    });
    return dayFormatter.format(date);
  }
  yearDayFormatter ??= new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return yearDayFormatter.format(date);
}

interface GroupDraft {
  key: string;
  members: ScrapItem[];
}

/**
 * Site groups for an archive in time order. Each run of scraps from one site
 * is a group, so nothing is pulled out of order. A short detour (at most
 * SITE_DETOUR_MAX scraps from another site) inside a visit doesn't split the
 * visit: when the site comes back within SITE_DETOUR_WINDOW_MS, its scraps
 * join the run before the detour, and the detour follows it.
 */
function siteRuns(sorted: readonly ScrapItem[]): GroupDraft[] {
  const runs: GroupDraft[] = [];
  for (const item of sorted) {
    const last = runs[runs.length - 1];
    if (last && last.key === item.domain) {
      last.members.push(item);
      continue;
    }
    const before = runs[runs.length - 2];
    if (
      before &&
      before.key === item.domain &&
      last.members.length <= SITE_DETOUR_MAX &&
      Math.abs(before.members[before.members.length - 1].ts - item.ts) <=
        SITE_DETOUR_WINDOW_MS
    ) {
      before.members.push(item);
      continue;
    }
    runs.push({ key: item.domain, members: [item] });
  }
  return runs;
}

/** Gathers every scrap with the same key, in the order each key first appears. */
function gather(
  sorted: readonly ScrapItem[],
  keyOf: (item: ScrapItem) => string,
): GroupDraft[] {
  const members = new Map<string, ScrapItem[]>();
  for (const item of sorted) {
    const key = keyOf(item);
    const group = members.get(key);
    if (group) group.push(item);
    else members.set(key, [item]);
  }
  return [...members].map(([key, group]) => ({ key, members: group }));
}

/**
 * Orders the archive. Scraps sort by `rank` first when given (a search scored
 * by meaning), then newest first or most seen first. Sorted newest first, site
 * groups are runs in time (see siteRuns); sorted by how often they were seen
 * or by meaning, there is no time to keep, so each site gathers in one group
 * where its best scrap reached. Days always run newest first.
 */
export function orderScrapArchive(
  items: readonly ScrapItem[],
  options: {
    groupBy: ScrapGroupBy;
    sort: ScrapSort;
    rank?: ReadonlyMap<string, number> | null;
    now?: number;
  },
): ScrapArchiveOrder {
  const { groupBy, sort, rank } = options;
  const sorted = [...items].sort(
    (first, second) =>
      (rank
        ? (rank.get(second.key) ?? -Infinity) -
            (rank.get(first.key) ?? -Infinity) || 0
        : 0) ||
      (sort === "most-seen"
        ? scrapEncounters(second) - scrapEncounters(first)
        : 0) ||
      second.ts - first.ts ||
      first.key.localeCompare(second.key),
  );
  if (groupBy === "none") return { items: sorted, groupOf: [], groups: [] };

  const inTimeOrder = sort === "newest" && !(rank && rank.size > 0);
  let drafts: GroupDraft[];
  if (groupBy === "site") {
    drafts = inTimeOrder
      ? siteRuns(sorted)
      : gather(sorted, (item) => item.domain);
  } else {
    drafts = gather(sorted, scrapDayKey).sort((first, second) =>
      second.key.localeCompare(first.key),
    );
  }

  const now = options.now ?? Date.now();
  const ordered: ScrapItem[] = [];
  const groupOf: number[] = [];
  const groups: ScrapArchiveGroup[] = drafts.map((draft, index) => {
    for (const item of draft.members) {
      ordered.push(item);
      groupOf.push(index);
    }
    return {
      // A site can come back later as a group of its own.
      key: groupBy === "site" ? `${draft.key}#${index}` : draft.key,
      label: groupBy === "site" ? draft.key : formatDay(draft.key, now),
      count: draft.members.length,
      first: draft.members[0],
    };
  });
  return { items: ordered, groupOf, groups };
}
