// ABOUTME: Verifies the trail canvas starts over when other trails are chosen.
// ABOUTME: Drawn trails stay on a canvas for good, so a filter can't reuse it.

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Settings = Record<string, unknown>;
let setSettings: (update: (settings: Settings) => Settings) => void;
let selectTimeRange: (range: { startMs: number; endMs: number } | null) => void;
let canvases = 0;

vi.mock("../Controls", () => ({
  Controls: (props: {
    setSettings: typeof setSettings;
    onSelectTimeRange: typeof selectTimeRange;
  }) => {
    setSettings = props.setSettings;
    selectTimeRange = props.onSelectTimeRange;
    return null;
  },
}));

const countCanvas = () => {
  useEffect(() => {
    canvases++;
  }, []);
  return null;
};
vi.mock("../InkTrails", () => ({ InkTrails: () => countCanvas() }));
vi.mock("../InkLiveTrails", () => ({
  InkLiveTrails: () => countCanvas(),
  maxGrowingTrails: () => 300,
}));

import type { TimeOfDayFilter } from "../../config";
import { MovementCanvas } from "../MovementCanvas";

let container: HTMLElement;
let root: Root;

function render(
  live: boolean,
  playbackContextKey = "one",
  timeOfDay: TimeOfDayFilter | null = null,
) {
  act(() => {
    root.render(
      React.createElement(MovementCanvas, {
        events: [],
        loading: false,
        error: null,
        fetchEvents: () => {},
        activeVisualizations: ["trails"],
        onSetActiveVisualizations: () => {},
        defaultSoundEnabled: false,
        live,
        playbackContextKey,
        timeOfDay,
      }),
    );
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.localStorage.clear();
  canvases = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/");
});

it.each([
  ["archive", false],
  ["live", true],
])("starts the %s canvas over for another filter", (_, live) => {
  render(live);
  expect(canvases).toBe(1);
  act(() => setSettings((s) => ({ ...s, pidFilter: "pk_1" })));
  expect(canvases).toBe(2);
  act(() =>
    setSettings((s) => ({
      ...s,
      eventFilter: { ...(s.eventFilter as Settings), click: false },
    })),
  );
  expect(canvases).toBe(3);
  act(() => setSettings((s) => ({ ...s, strokeWidth: 9 })));
  expect(canvases).toBe(3);
});

it("starts over for another set of days, but not to draw the same ones", () => {
  render(false);
  render(false);
  expect(canvases).toBe(1);
  render(false, "two");
  expect(canvases).toBe(2);
});

it("starts over for another stretch of time", () => {
  render(false);
  act(() => selectTimeRange({ startMs: 1000, endMs: 2000 }));
  expect(canvases).toBe(2);
  act(() => selectTimeRange(null));
  expect(canvases).toBe(3);
  render(false, "one", { centerMinutes: 0, radiusMinutes: 15 });
  expect(canvases).toBe(4);
  render(false, "one", { centerMinutes: 0, radiusMinutes: 15 });
  expect(canvases).toBe(4);
});
