// ABOUTME: Tests that kept finished trails never vanish, across eviction and loop wraps.
// ABOUTME: Drives the trail loop frame by frame and reads each trail's drawn opacity.
// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrailState } from "../../types";
import { AnimatedTrails } from "../AnimatedTrails";
import { DEFAULT_SETTINGS } from "../settingsDefaults";
import { RESTING_OPACITY } from "../trailPrimitives";

const COLORS = ["#110000", "#002200", "#000033"];
const CYCLE_MS = 8000;

function trailState(index: number): TrailState {
  return {
    trail: {
      id: `trail-${index}`,
      pid: `participant-${index}`,
      points: [
        { x: 0, y: index * 50, ts: 0 },
        { x: 200, y: index * 50, ts: 500 },
      ],
      color: COLORS[index],
      opacity: 1,
      startTime: 0,
      endTime: 500,
      clicks: [],
    },
    startOffsetMs: index * 600,
    durationMs: 500,
    variedPoints: Array.from({ length: 11 }, (_, step) => ({
      x: step * 20,
      y: index * 50,
    })),
    clicksWithProgress: [],
  };
}

/**
 * Each trail's strongest drawn opacity (its group's opacity times its base or
 * redrawing path's, relative to the trail opacity setting) and whether it has
 * a drawn line, per frame.
 */
async function playFrames(
  keepFinishedTrails: boolean,
  untilMs: number,
  trailStates: TrailState[] = [0, 1, 2].map(trailState),
  cycleMs = CYCLE_MS,
  maxKeptTrails?: number,
) {
  const testGlobal = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  };
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  const scheduledFrames: FrameRequestCallback[] = [];
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((callback: FrameRequestCallback) => {
      scheduledFrames.push(callback);
      return scheduledFrames.length;
    }),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      React.createElement(AnimatedTrails, {
        trailStates,
        timeRange: { min: 0, max: cycleMs, duration: cycleMs },
        showClickRipples: false,
        windowSize: 1,
        keepFinishedTrails,
        ...(maxKeptTrails === undefined ? {} : { maxKeptTrails }),
        settings: DEFAULT_SETTINGS,
      }),
    );
  });

  const frames: Array<{ atMs: number; opacity: number[]; drawn: boolean[] }> =
    [];
  for (let atMs = 0; atMs <= untilMs; atMs += 50) {
    act(() => scheduledFrames.shift()?.(atMs));
    const opacity: number[] = [];
    const drawn: boolean[] = [];
    for (const color of COLORS) {
      const [path, activePath] = Array.from(
        container.querySelectorAll<SVGPathElement>(`path[fill="${color}"]`),
      );
      const group = path?.parentElement;
      const pathOpacity = (element: SVGPathElement | undefined) =>
        element && element.style.display !== "none"
          ? Number(element.getAttribute("opacity") ?? 0)
          : 0;
      opacity.push(
        (Number(group?.getAttribute("opacity") ?? 0) *
          Math.max(pathOpacity(path), pathOpacity(activePath))) /
          DEFAULT_SETTINGS.trailOpacity,
      );
      drawn.push(
        Boolean(path?.getAttribute("d")) &&
          (path as SVGPathElement).style.display !== "none",
      );
    }
    frames.push({ atMs, opacity, drawn });
  }

  await act(async () => root.unmount());
  container.remove();
  return frames;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AnimatedTrails keepFinishedTrails", () => {
  it("keeps every trail on screen once drawn, through eviction and wraps", async () => {
    const frames = await playFrames(true, CYCLE_MS * 2 + 1500);
    for (let trail = 0; trail < COLORS.length; trail++) {
      const firstSeen = frames.findIndex((frame) => frame.drawn[trail]);
      expect(firstSeen).toBeGreaterThanOrEqual(0);
      for (const frame of frames.slice(firstSeen)) {
        expect(
          frame.opacity[trail],
          `trail ${trail} at ${frame.atMs}ms`,
        ).toBeGreaterThan(0);
        expect(frame.drawn[trail], `trail ${trail} at ${frame.atMs}ms`).toBe(
          true,
        );
      }
    }
  });

  it("rests evicted trails at the resting opacity instead of removing them", async () => {
    const frames = await playFrames(true, CYCLE_MS - 100);
    const last = frames[frames.length - 1];
    // With a window of one, the first two trails have been pushed out and
    // eased all the way down; the newest stays at the completed dim or above.
    expect(last.opacity[0]).toBeCloseTo(RESTING_OPACITY, 2);
    expect(last.opacity[2]).toBeGreaterThan(RESTING_OPACITY);
  });

  it("never drops a kept line's opacity in one step, across a wrap", async () => {
    const frames = await playFrames(true, CYCLE_MS * 2);
    for (let trail = 0; trail < COLORS.length; trail++) {
      for (let index = 1; index < frames.length; index++) {
        // Rising is a stroke drawing in; only a sudden fall would read as a
        // line flashing out.
        const drop =
          frames[index - 1].opacity[trail] - frames[index].opacity[trail];
        expect(drop, `trail ${trail} at ${frames[index].atMs}ms`).toBeLessThan(
          0.05,
        );
      }
    }
  });

  it("keeps a trail that ends exactly when the loop wraps", async () => {
    // No frame lands after this trail finishes and before the wrap, so it is
    // never seen finished within the pass.
    const only = { ...trailState(0), startOffsetMs: 0, durationMs: 1000 };
    const frames = await playFrames(true, 3000, [only], 1000);
    const firstDrawn = frames.findIndex((frame) => frame.drawn[0]);
    for (const frame of frames.slice(firstDrawn)) {
      expect(frame.opacity[0], `at ${frame.atMs}ms`).toBeGreaterThan(0.9);
      expect(frame.drawn[0], `at ${frame.atMs}ms`).toBe(true);
    }
  });

  it("fades out only the oldest trails past the kept cap", async () => {
    const frames = await playFrames(
      true,
      CYCLE_MS * 2 - 100,
      [0, 1, 2].map(trailState),
      CYCLE_MS,
      2,
    );
    const endOfFirstPass = frames.find(
      (frame) => frame.atMs === CYCLE_MS - 100,
    )!;
    expect(endOfFirstPass.opacity[0]).toBe(0);
    expect(endOfFirstPass.opacity[1]).toBeCloseTo(RESTING_OPACITY, 2);
    expect(endOfFirstPass.opacity[2]).toBeGreaterThan(RESTING_OPACITY);
    // Across the wrap, the two newest stay held; the oldest redraws fresh.
    const justAfterWrap = frames.find(
      (frame) => frame.atMs === CYCLE_MS + 100,
    )!;
    expect(justAfterWrap.opacity[1]).toBeGreaterThan(0);
    expect(justAfterWrap.opacity[2]).toBeGreaterThan(0);
    // Every line fades rather than snapping off.
    for (let trail = 0; trail < COLORS.length; trail++) {
      for (let index = 1; index < frames.length; index++) {
        const drop =
          frames[index - 1].opacity[trail] - frames[index].opacity[trail];
        expect(drop, `trail ${trail} at ${frames[index].atMs}ms`).toBeLessThan(
          0.05,
        );
      }
    }
  });

  it("without keeping, evicted trails leave the screen", async () => {
    const frames = await playFrames(false, CYCLE_MS - 100);
    const last = frames[frames.length - 1];
    expect(last.opacity[0]).toBe(0);
  });
});
