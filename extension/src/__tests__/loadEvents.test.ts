// ABOUTME: Tests loading a range of saved events page by page from the background.
// ABOUTME: Uses a fake background that pages newest first, like LocalEventStore.queryEventPage.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock("webextension-polyfill", () => ({
  default: { runtime: { sendMessage: mocks.sendMessage } },
}));

import { loadEvents } from "../utils/loadEvents";

const event = (type: string, ts: number, url = "https://a.example/") => ({
  id: `${type}-${String(ts).padStart(6, "0")}`,
  type,
  ts,
  data: { x: 0.1, y: 0.1 },
  meta: { pid: "pk", sid: "sid", url, vw: 1000, vh: 800, tz: "UTC" },
  domain: "a.example",
  normalizedUrl: url,
});

/** Answers GET_EVENT_PAGE from `stored`, never more than `mostPerPage` at once. */
function backgroundWith(
  stored: ReturnType<typeof event>[],
  mostPerPage = Infinity,
) {
  mocks.sendMessage.mockImplementation(async (message: any) => {
    const matching = stored
      .filter(
        ({ type, ts }) =>
          type === message.eventType &&
          (!message.range ||
            (ts >= message.range.startTs && ts <= message.range.endTs)) &&
          (!message.cursor || ts < message.cursor.ts),
      )
      .sort((a, b) => b.ts - a.ts);
    // Messages are parsed into fresh objects on arrival.
    const events = structuredClone(
      matching.slice(0, Math.min(message.limit, mostPerPage)),
    );
    const last = events.at(-1);
    return {
      success: true,
      events,
      nextCursor:
        last && events.length < matching.length
          ? { ts: last.ts, id: last.id }
          : null,
    };
  });
}

describe("loadEvents", () => {
  beforeEach(() => {
    mocks.sendMessage.mockReset();
  });

  it("reads every page of a range, oldest first", async () => {
    const stored = Array.from({ length: 2_500 }, (_, i) => event("cursor", i));
    backgroundWith(stored);
    const progress: number[] = [];

    const events = await loadEvents({
      types: ["cursor"],
      range: { startTs: 100, endTs: 2_399 },
      onProgress: (fraction) => progress.push(fraction),
    });

    expect(events?.map(({ ts }) => ts)).toEqual(
      Array.from({ length: 2_300 }, (_, i) => i + 100),
    );
    expect(mocks.sendMessage).toHaveBeenCalledTimes(3);
    expect(progress).toHaveLength(2);
    expect(progress[0]).toBeCloseTo(999 / 2_299);
    expect(progress[1]).toBeCloseTo(1_999 / 2_299);
  });

  it("keeps reading when heavy events make the pages short", async () => {
    backgroundWith(
      Array.from({ length: 10 }, (_, i) => event("navigation", i)),
      3,
    );
    const events = await loadEvents({
      types: ["navigation"],
      range: { startTs: 0, endTs: 9 },
    });
    expect(events).toHaveLength(10);
  });

  it("returns the newest events across types when limited", async () => {
    backgroundWith([
      ...Array.from({ length: 5 }, (_, i) => event("cursor", i * 2)),
      ...Array.from({ length: 5 }, (_, i) => event("keyboard", i * 2 + 1)),
    ]);
    const events = await loadEvents({
      types: ["cursor", "keyboard"],
      limit: 4,
    });
    expect(events?.map(({ ts }) => ts)).toEqual([6, 7, 8, 9]);
  });

  it("stops asking for pages once the load is no longer wanted", async () => {
    backgroundWith(Array.from({ length: 5_000 }, (_, i) => event("cursor", i)));
    const events = await loadEvents({
      types: ["cursor"],
      range: { startTs: 0, endTs: 5_000 },
      isCurrent: () => mocks.sendMessage.mock.calls.length < 2,
    });
    expect(events).toBeNull();
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
  });

  it("holds one copy of the details events on a page visit share", async () => {
    backgroundWith([
      event("cursor", 1),
      event("cursor", 2),
      event("cursor", 3, "https://a.example/other"),
    ]);
    const [first, second, other] = (await loadEvents({ types: ["cursor"] }))!;
    expect(first.meta).toBe(second.meta);
    expect(other.meta.url).toBe("https://a.example/other");
    expect(other.normalizedUrl).toBe("https://a.example/other");
  });

  it("fails rather than returning part of a range", async () => {
    mocks.sendMessage.mockResolvedValue({ success: false });
    await expect(loadEvents({ types: ["cursor"] })).rejects.toThrow();
  });
});
