import { afterEach, describe, expect, it } from "vitest";
import type { CollectionEvent } from "../../collectors/types";
import {
  clearTrailsCache,
  getCachedTrails,
  sameTrails,
  setCachedTrails,
  trailsCacheKey,
} from "../trailsCache";

const request = {
  source: "mine" as const,
  mode: "url" as const,
  currentUrl: "https://en.wikipedia.org/wiki/Trail#History",
  types: ["cursor" as const],
  forceServerBackfill: false,
};

function trail(id: string): CollectionEvent {
  return {
    id,
    type: "cursor",
    ts: 1,
    data: { x: 0, y: 0 },
    meta: { pid: "p", sid: "s", url: "https://en.wikipedia.org/wiki/Trail", vw: 1, vh: 1, tz: "UTC" },
  };
}

afterEach(clearTrailsCache);

describe("trailsCache", () => {
  it("keys a page by its normalized URL and a site by its domain", () => {
    expect(trailsCacheKey(request)).toBe(
      trailsCacheKey({ ...request, currentUrl: "https://en.wikipedia.org/wiki/trail?x=1" }),
    );
    expect(trailsCacheKey(request)).not.toBe(
      trailsCacheKey({ ...request, currentUrl: "https://en.wikipedia.org/wiki/Other" }),
    );
    expect(trailsCacheKey({ ...request, mode: "domain" })).toBe(
      trailsCacheKey({
        ...request,
        mode: "domain",
        currentUrl: "https://en.wikipedia.org/wiki/Other",
      }),
    );
    expect(trailsCacheKey(request)).not.toBe(
      trailsCacheKey({ ...request, source: "everyone" }),
    );
  });

  it("keeps the most recently used entries", () => {
    for (let i = 0; i < 9; i++) setCachedTrails(`k${i}`, [trail(`e${i}`)]);
    expect(getCachedTrails("k0")).toBeUndefined();
    expect(getCachedTrails("k8")?.[0].id).toBe("e8");
  });

  it("compares loads by event ids in order", () => {
    expect(sameTrails([trail("a"), trail("b")], [trail("a"), trail("b")])).toBe(true);
    expect(sameTrails([trail("a")], [trail("a"), trail("b")])).toBe(false);
    expect(sameTrails([trail("a"), trail("b")], [trail("b"), trail("a")])).toBe(false);
  });
});
