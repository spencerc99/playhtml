// ABOUTME: Tests that long database work keeps the service worker from idling out.
// ABOUTME: Covers the repeated extension calls and that they stop with the work.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepAwake } from "../keepAwake";

const getPlatformInfo = vi.fn(() => Promise.resolve({}));

beforeEach(() => {
  vi.useFakeTimers();
  getPlatformInfo.mockClear();
  vi.stubGlobal("chrome", { runtime: { getPlatformInfo } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("keepAwake", () => {
  it("calls the extension at least every 30 seconds until the work is done", async () => {
    let finish!: (value: string) => void;
    const kept = keepAwake(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );
    for (let halfMinutes = 1; halfMinutes <= 10; halfMinutes++) {
      const before = getPlatformInfo.mock.calls.length;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(getPlatformInfo.mock.calls.length).toBeGreaterThan(before);
    }

    finish("done");
    await expect(kept).resolves.toBe("done");
    getPlatformInfo.mockClear();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(getPlatformInfo).not.toHaveBeenCalled();
  });

  it("stops and passes the error on when the work fails", async () => {
    await expect(keepAwake(Promise.reject(new Error("full")))).rejects.toThrow(
      "full",
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});
