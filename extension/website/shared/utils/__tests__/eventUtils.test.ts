// ABOUTME: Tests shared event color selection for visualization sessions.
// ABOUTME: Verifies local-time color derivation and participant fallbacks.

import { describe, expect, it } from "vitest";
import type { CollectionEvent } from "../../types";
import {
  deriveSessionColor,
  extractDomain,
  getColorForEvent,
  getColorForParticipant,
  oldestTs,
  timeBoundsOf,
  parseColorToHsl,
} from "../eventUtils";

function event(
  overrides: Partial<CollectionEvent["meta"]> = {},
): CollectionEvent {
  return {
    id: "event",
    type: "cursor",
    ts: Date.UTC(2026, 0, 1, 12, 30),
    data: { x: 0.5, y: 0.5, event: "move" },
    meta: {
      pid: "participant",
      sid: "session",
      url: "https://example.com",
      vw: 1920,
      vh: 1080,
      tz: "UTC",
      ...overrides,
    },
  };
}

describe("getColorForEvent", () => {
  it("derives the selected cursor color from the event timestamp and timezone", () => {
    const source = event({ cursor_color: "#336699" });

    expect(getColorForEvent(source)).toBe(
      deriveSessionColor("#336699", source.ts, "UTC"),
    );
  });

  it("uses the supplied session start timestamp", () => {
    const source = event({ cursor_color: "#336699" });
    const sessionStart = Date.UTC(2026, 0, 1, 0, 15);

    expect(getColorForEvent(source, sessionStart)).toBe(
      deriveSessionColor("#336699", sessionStart, "UTC"),
    );
  });

  it("falls back to the participant palette without a selected cursor color", () => {
    const source = event({ cursor_color: null });

    expect(getColorForEvent(source)).toBe(
      getColorForParticipant(source.meta.pid),
    );
  });
});

describe("parseColorToHsl", () => {
  it("reads see-through hex colors by their RGB part", () => {
    expect(parseColorToHsl("#52b1e080")).toEqual(parseColorToHsl("#52b1e0"));
    expect(parseColorToHsl("#0f08")).toEqual(parseColorToHsl("#00ff00"));
    expect(parseColorToHsl("#52b1e0")).not.toBeNull();
  });
});

describe("extractDomain", () => {
  it("strips a leading www. label", () => {
    expect(extractDomain("https://www.example.com/page")).toBe("example.com");
  });

  it("keeps www. text that is not the leading label", () => {
    expect(extractDomain("https://awww.example.com")).toBe("awww.example.com");
    expect(extractDomain("https://shop.www.example.com")).toBe(
      "shop.www.example.com",
    );
  });

  it("accepts bare hostnames", () => {
    expect(extractDomain("www.example.com")).toBe("example.com");
  });
});

describe("timeBoundsOf", () => {
  it("handles more times than a function call can take arguments", () => {
    const times = Array.from({ length: 300_000 }, (_, i) => 10 + i);
    expect(timeBoundsOf(times)).toEqual({ min: 10, max: 300_009 });
  });
});

describe("oldestTs", () => {
  it("finds the earliest timestamp in a list too long to spread into Math.min", () => {
    // Safari's argument limit is 65,536; Node's is higher, so the list is long
    // enough that a spread would throw here too.
    const events = Array.from(
      { length: 500_000 },
      (_, i) => ({ ts: 1_000_000 - i }) as CollectionEvent,
    );
    events[40_000] = { ts: 5 } as CollectionEvent;
    expect(oldestTs(events)).toBe(5);
  });

  it("throws on an empty list", () => {
    expect(() => oldestTs([])).toThrow("oldestTs needs at least one event");
  });
});
