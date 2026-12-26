// ABOUTME: Tests the portrait page's numbers for a chosen day and what it shows when a range won't load.
// ABOUTME: Runs the real entrypoint against a fake background, without the animated canvas.

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DAY = "2026-07-15";
const at = (hour: number) => new Date(2026, 6, 15, hour).getTime();
const cursor = (url: string, ts: number) => ({
  id: `c-${ts}`,
  type: "cursor",
  ts,
  data: { event: "move", x: 0.1, y: 0.1 },
  meta: { pid: "pk", sid: "sid", url, vw: 1000, vh: 800, tz: "UTC" },
});

const mocks = vi.hoisted(() => ({ sendMessage: vi.fn() }));

vi.mock("webextension-polyfill", () => ({
  default: {
    runtime: { sendMessage: mocks.sendMessage },
    storage: { onChanged: { addListener: vi.fn() } },
  },
}));
vi.mock("@movement/components/MovementCanvas", () => ({
  MovementCanvas: ({ events }: { events: unknown[] }) => (
    <div data-canvas>{events.length}</div>
  ),
}));
vi.mock("../components/ExtensionPageNav", () => ({
  ExtensionPageNav: () => null,
}));

describe("portrait page", () => {
  let root: HTMLElement;

  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(console, "error").mockImplementation(() => {});
    window.history.replaceState(null, "", `/portrait.html?day=${DAY}`);
    document.body.innerHTML = '<div id="root"></div>';
    root = document.getElementById("root")!;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  async function open(events: () => Promise<unknown>) {
    const session = (url: string, hour: number) => ({
      url,
      focusTs: at(hour),
      blurTs: at(hour) + 60_000,
      durationMs: 60_000,
    });
    mocks.sendMessage.mockImplementation(({ type }: { type: string }) => {
      if (type === "GET_EVENT_PAGE") return events();
      if (type === "GET_SCREEN_TIME") {
        return Promise.resolve({
          success: true,
          totalMs: 180_000,
          sessions: [
            session("https://a.example/", 9),
            session("https://b.example/", 10),
            session("https://b.example/two", 11),
          ],
        });
      }
      return Promise.resolve({ success: true });
    });
    await act(async () => {
      await import("../entrypoints/portrait/portrait");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("counts every page visited that day, not only those the cursor moved on", async () => {
    await open(async () => ({
      success: true,
      events: [cursor("https://a.example/", at(9))],
      nextCursor: null,
    }));
    expect(root.textContent).toContain("3 min");
    expect(root.textContent).toContain("3pages");
  });

  it("says so when trails can't load, instead of keeping the last ones", async () => {
    await open(async () => ({ success: false }));
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      "couldn't load your trails",
    );
    expect(root.querySelector("[data-canvas]")?.textContent).toBe("0");
  });

  it("shows how far a slow load is, then every page's events", async () => {
    let sendSecondPage = (_page: unknown) => {};
    const pages = [
      Promise.resolve({
        success: true,
        events: [cursor("https://a.example/", at(12))],
        nextCursor: { ts: at(12), id: "c" },
      }),
      new Promise((resolve) => (sendSecondPage = resolve)),
    ];
    await open(() => pages.shift()!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 850)));
    expect(root.querySelector('[role="status"]')?.textContent).toBe(
      "loading trails 49%",
    );
    // The card waits too: its distance and pages come from the same events.
    expect(root.textContent).not.toContain("3 min");

    await act(async () =>
      sendSecondPage({
        success: true,
        events: [cursor("https://a.example/", at(9))],
        nextCursor: null,
      }),
    );
    expect(root.querySelector('[role="status"]')).toBeNull();
    expect(root.querySelector("[data-canvas]")?.textContent).toBe("2");
    expect(root.textContent).toContain("3 min");
  });
});
