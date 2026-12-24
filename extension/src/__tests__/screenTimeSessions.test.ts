// ABOUTME: Verifies how focus and blur events become screen time sessions.
// ABOUTME: Covers two windows on screen at once, reordered events, and pages that never blurred.

import { describe, expect, it } from "vitest";
import { ScreenTimeSessions } from "../storage/screenTimeSessions";

const MINUTE = 60_000;
type Step = [
  minute: number,
  kind: "focus" | "blur" | "beforeunload",
  url: string,
];

function sessionsFor(steps: Step[]) {
  const screenTime = new ScreenTimeSessions();
  for (const [minute, kind, url] of steps) {
    screenTime.add({
      ts: minute * MINUTE,
      data: { event: kind },
      meta: { pid: "pk", sid: "sid", url, vw: 1, vh: 1, tz: "UTC" },
    });
  }
  return screenTime
    .between()
    .map(({ url, focusTs, blurTs }) => [
      url,
      focusTs / MINUTE,
      blurTs / MINUTE,
    ]);
}

const DOCS = "https://docs.example/a";
const VIDEO = "https://video.example/b";

describe("screen time sessions", () => {
  it("keeps the time of a page left open beside another window", () => {
    expect(
      sessionsFor([
        [0, "focus", DOCS],
        [10, "focus", VIDEO],
        [20, "blur", VIDEO],
        [30, "blur", DOCS],
      ]),
    ).toEqual([
      [DOCS, 0, 10],
      [VIDEO, 10, 20],
      [DOCS, 20, 30],
    ]);
  });

  it("does not end a page when a window behind it closes", () => {
    expect(
      sessionsFor([
        [0, "focus", DOCS],
        [10, "focus", VIDEO],
        [20, "beforeunload", DOCS],
        [30, "blur", VIDEO],
      ]),
    ).toEqual([
      [DOCS, 0, 10],
      [VIDEO, 10, 30],
    ]);
  });

  it("leaves out a page whose closing was never recorded", () => {
    expect(
      sessionsFor([
        [0, "focus", DOCS],
        [10, "focus", VIDEO],
        [20, "blur", VIDEO],
        [60, "focus", DOCS],
        [65, "blur", DOCS],
      ]),
    ).toEqual([
      [VIDEO, 10, 20],
      [DOCS, 60, 65],
    ]);
  });

  it("pairs a blur with its page after the address changed in place", () => {
    expect(
      sessionsFor([
        [0, "focus", "https://video.example/"],
        [10, "blur", "https://video.example/watch"],
      ]),
    ).toEqual([["https://video.example/", 0, 10]]);
  });

  it("keeps both tabs of one site when a blur arrives after the next focus", () => {
    const late = 1 / MINUTE;
    expect(
      sessionsFor([
        [0, "focus", "https://docs.example/a"],
        [10, "focus", "https://docs.example/b"],
        [10 + late, "blur", "https://docs.example/a"],
        [20, "blur", "https://docs.example/b"],
        [20, "focus", "https://docs.example/a"],
        [30, "focus", "https://docs.example/a"],
        [30 + late, "blur", "https://docs.example/a"],
        [40, "blur", "https://docs.example/a"],
      ]),
    ).toEqual([
      ["https://docs.example/a", 0, 10],
      ["https://docs.example/b", 10, 20],
      ["https://docs.example/a", 20, 30],
      ["https://docs.example/a", 30, 40],
    ]);
  });

  it("does not end a page when a hidden tab of the same site closes", () => {
    expect(
      sessionsFor([
        [0, "focus", "https://docs.example/a"],
        [10, "blur", "https://docs.example/a"],
        [10, "focus", "https://docs.example/b"],
        [20, "beforeunload", "https://docs.example/a"],
        [30, "blur", "https://docs.example/b"],
      ]),
    ).toEqual([
      ["https://docs.example/a", 0, 10],
      ["https://docs.example/b", 10, 30],
    ]);
  });
});
