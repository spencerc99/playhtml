// ABOUTME: Folds repeat encounters of one scrap into a single item, keeping each source page and day.
// ABOUTME: Photos match by the picture they show, exact fingerprint or URL; other kinds match by the identity the caller passes.

import {
  canonicalImageKey,
  canonicalScrapPageUrl,
  isImageContentHash,
} from "./scrapIdentity";

import { scrapEncounterDay } from "./scrapEncounterDay";

interface SourcePage {
  pageUrl: string;
  pageTitle: string;
  domain: string;
  ts: number;
}

export interface ScrapSource extends SourcePage {
  encounters: (SourcePage & { day: string })[];
  encounterDays: string[];
  encounterCount: number;
}

type PhotoEncounter = SourcePage & {
  encounterDay?: string;
  encounterCount?: number;
  kind: string;
  src?: string;
  contentHash?: string;
  picture?: string;
  alt?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  sources?: ScrapSource[];
};

/**
 * A photo's identity from what is in it rather than where it was: the picture
 * it was found to show, or else its own fingerprint. The two read alike because
 * a picture is named after the fingerprint of its first copy.
 */
export function photoKey(photo: {
  picture?: string;
  contentHash?: string;
}): string | undefined {
  const name = photo.picture ?? photo.contentHash;
  return isImageContentHash(name) ? `image:sha256:${name}` : undefined;
}

function pixelCount(photo: PhotoEncounter): number {
  return (photo.naturalWidth ?? 0) * (photo.naturalHeight ?? 0);
}

/**
 * The newest record, showing the largest copy of its picture. The same picture
 * can be met as a thumbnail and as its original in either order.
 */
function mergePhoto<T extends PhotoEncounter>(current: T, incoming: T): T {
  const newest = incoming.ts > current.ts ? incoming : current;
  if (!current.picture || current.picture !== incoming.picture) return newest;
  const other = newest === current ? incoming : current;
  if (pixelCount(other) <= pixelCount(newest)) return newest;
  const { src, contentHash, alt, naturalWidth, naturalHeight } = other;
  return {
    ...newest,
    src,
    contentHash,
    naturalWidth,
    naturalHeight,
    ...(alt ? { alt } : {}),
  };
}

/**
 * Folds the stored encounters of each scrap into one item: the newest record,
 * with every source page it was met on and the days it was met there. Photos
 * are matched by the picture they show, their fingerprint or their URL. Other kinds are matched only when
 * `identify` names them, by the identity it returns; without it they pass
 * through untouched.
 */
export function groupScrapEncounters<T extends PhotoEncounter>(
  items: T[],
  identify?: (item: T) => string | undefined,
): T[] {
  const groups = new Map<string, T>();
  const sourcesByKey = new Map<string, Map<string, ScrapSource>>();
  const otherItems: T[] = [];
  for (const original of items) {
    let item = original;
    let key: string;
    if (original.kind === "image" && original.src) {
      const identity = photoKey(original);
      if (identity) item = { ...original, key: identity };
      key = identity ?? canonicalImageKey(original.src);
    } else {
      const identity =
        original.kind === "image" ? undefined : identify?.(original);
      if (identity === undefined) {
        otherItems.push(original);
        continue;
      }
      key = `${original.kind}\u0000${identity}`;
    }
    const current = groups.get(key);
    groups.set(key, current ? mergePhoto(current, item) : item);
    let sources = sourcesByKey.get(key);
    if (!sources) {
      sources = new Map();
      sourcesByKey.set(key, sources);
    }
    for (const source of item.sources ?? [item]) {
      const pageKey = canonicalScrapPageUrl(source.pageUrl);
      const previous = sources.get(pageKey);
      // Standalone collage inputs without a capture day use UTC.
      const encountersByDay = new Map(
        (previous?.encounters ?? []).map((encounter) => [
          encounter.day,
          encounter,
        ]),
      );
      const incoming =
        "encounters" in source
          ? source.encounters
          : [
              {
                pageUrl: source.pageUrl,
                pageTitle: source.pageTitle,
                domain: source.domain,
                ts: source.ts,
                day: item.encounterDay ?? scrapEncounterDay(source.ts, "UTC"),
              },
            ];
      for (const encounter of incoming) {
        const existing = encountersByDay.get(encounter.day);
        if (!existing || encounter.ts > existing.ts)
          encountersByDay.set(encounter.day, encounter);
      }
      const encounters = [...encountersByDay.values()].sort(
        (a, b) => b.ts - a.ts,
      );
      const encounterDays = [...encountersByDay.keys()].sort();
      const latest = previous && previous.ts > source.ts ? previous : source;
      sources.set(pageKey, {
        pageUrl: latest.pageUrl,
        pageTitle: latest.pageTitle,
        domain: latest.domain,
        ts: latest.ts,
        encounters,
        encounterDays,
        encounterCount: encounterDays.length,
      });
    }
  }
  for (const [key, sources] of sourcesByKey) {
    groups.set(key, {
      ...groups.get(key)!,
      sources: [...sources.values()].sort((a, b) => b.ts - a.ts),
      encounterCount: [...sources.values()].reduce(
        (total, source) => total + source.encounterCount,
        0,
      ),
    });
  }

  return [...otherItems, ...groups.values()];
}

/** Folds repeat encounters of photos only; other kinds pass through untouched. */
export function groupPhotoEncounters<T extends PhotoEncounter>(
  items: T[],
): T[] {
  return groupScrapEncounters(items);
}
