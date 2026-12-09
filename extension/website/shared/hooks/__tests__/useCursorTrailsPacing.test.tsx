// ABOUTME: Tests paced drawing in useCursorTrails: in stagger playback, fast or sparse trails draw over a readable span.
// ABOUTME: Checks segment length, paced duration, and that the loop outlasts every trail.
// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import type { CollectionEvent } from "../../types";
import {
  densifiedIndexLookup,
  densifiedProgress,
  useCursorTrails,
  type CursorTrailSettings,
  type UseCursorTrailsResult,
} from "../useCursorTrails";
import { MAX_DRAW_SPEED_PX_PER_SECOND } from "../../utils/trailAnimation";

const VIEWPORT = { width: 1000, height: 800 };
const URL_ = "https://example.com/page";

function cursorEvent(
  id: string,
  pid: string,
  ts: number,
  x: number,
  y: number,
): CollectionEvent {
  return {
    id,
    type: "cursor",
    ts,
    data: { event: "move", x, y },
    meta: { pid, sid: `s-${pid}`, url: URL_, vw: 1000, vh: 800, tz: "UTC" },
  } as CollectionEvent;
}

// One person flicks across the page in 10ms (two samples 800px apart); another
// moves slowly for four seconds.
const EVENTS: CollectionEvent[] = [
  cursorEvent("a1", "fast", 1_000, 0.1, 0.5),
  cursorEvent("a2", "fast", 1_010, 0.9, 0.5),
  ...Array.from({ length: 17 }, (_, step) =>
    cursorEvent(`b${step}`, "slow", 2_000 + step * 250, 0.2 + step * 0.01, 0.2),
  ),
];

function settings(
  trailAnimationMode: CursorTrailSettings["trailAnimationMode"],
): CursorTrailSettings {
  return {
    randomizeColors: false,
    filters: [],
    pidFilter: "",
    eventFilter: { move: true, click: true, hold: true, cursor_change: true },
    trailStyle: "chaotic",
    chaosIntensity: 1,
    trailAnimationMode,
    maxConcurrentTrails: 15,
    overlapFactor: 0.75,
    minGapBetweenTrails: 0.2,
    documentSpace: false,
  };
}

async function deriveTrails(
  trailAnimationMode: CursorTrailSettings["trailAnimationMode"],
) {
  const testGlobal = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  };
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  let result: UseCursorTrailsResult | null = null;
  const options = settings(trailAnimationMode);
  function Probe() {
    result = useCursorTrails(EVENTS, VIEWPORT, options);
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(Probe)));
  await act(async () => root.unmount());
  if (!result) throw new Error("useCursorTrails did not render");
  return result as UseCursorTrailsResult;
}

function fastTrail(result: UseCursorTrailsResult) {
  const state = result.trailStates.find((s) => s.trail.pid === "fast");
  if (!state) throw new Error("missing the fast trail");
  return state;
}

it("paces a fast flick in stagger playback instead of drawing it in one step", async () => {
  // Natural mode replays the captured timing as is.
  const unpaced = fastTrail(await deriveTrails("natural"));
  expect(unpaced.durationMs).toBe(10);

  const paced = fastTrail(await deriveTrails("stagger"));
  // 800px at the paced speed limit takes at least this long.
  expect(paced.durationMs).toBeGreaterThanOrEqual(
    (800 / MAX_DRAW_SPEED_PX_PER_SECOND) * 1000,
  );
  for (let index = 1; index < paced.variedPoints.length; index++) {
    const from = paced.variedPoints[index - 1];
    const to = paced.variedPoints[index];
    expect(Math.hypot(to.x - from.x, to.y - from.y)).toBeLessThanOrEqual(
      20.0001,
    );
  }
});

it("keeps the loop going until every paced trail has finished drawing", async () => {
  const result = await deriveTrails("stagger");
  for (const state of result.trailStates) {
    expect(state.startOffsetMs + state.durationMs).toBeLessThanOrEqual(
      result.cycleDuration,
    );
  }
});

it("leaves a slow trail's real timing and points alone", async () => {
  const natural = (await deriveTrails("natural")).trailStates.find(
    (s) => s.trail.pid === "slow",
  )!;
  const staggered = (await deriveTrails("stagger")).trailStates.find(
    (s) => s.trail.pid === "slow",
  )!;
  expect(staggered.durationMs).toBe(4_000);
  expect(staggered.variedPoints).toHaveLength(natural.variedPoints.length);
});

it("maps click progress onto a densified path", () => {
  // Two segments: 10px (one piece) then 100px (five pieces).
  const lookup = densifiedIndexLookup([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 110, y: 0 },
  ]);
  expect(lookup).toEqual([0, 1, 6]);
  expect(densifiedProgress(lookup, 0)).toBe(0);
  expect(densifiedProgress(lookup, 0.5)).toBeCloseTo(1 / 6);
  expect(densifiedProgress(lookup, 1)).toBe(1);
});
