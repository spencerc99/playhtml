// ABOUTME: Checks how InkCanvas shares its memory between strokes once it is full.
// ABOUTME: Runs on a stand-in for WebGL that accepts every call and draws nothing.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { InkCanvas } from "../InkCanvas";

const MAX_POINTS = 20_000;
const DURATION_MS = 1000;

/** Every constant is a number, and every call returns something truthy. */
function fakeGl(): WebGL2RenderingContext {
  const calls: Record<string, unknown> = {
    getParameter: () => 8192,
    isContextLost: () => false,
  };
  return new Proxy(calls, {
    get: (target, name: string) =>
      (target[name] ??= /^[A-Z]/.test(name) ? name.length : () => ({})),
  }) as unknown as WebGL2RenderingContext;
}

const line = (y: number, length = 100) =>
  Array.from({ length }, (_, i) => ({ x: i * 12, y: y + (i % 2) * 9 }));

describe("InkCanvas at its memory limit", () => {
  const tone = { color: "#ff6b6b", variant: 1 };
  let ink: InkCanvas;
  let now: number;

  beforeEach(() => {
    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue(fakeGl() as never);
    ink = InkCanvas.create(canvas, { maxPoints: MAX_POINTS })!;
    now = 0;
  });

  /** Draws a whole stroke and lets it dry. */
  function draw(slot: number) {
    now += DURATION_MS;
    ink.traceStroke(slot, 1, now, DURATION_MS);
    ink.finishStroke(slot, now);
    ink.advanceInk((now += DURATION_MS));
    ink.advanceInk((now += DURATION_MS));
  }

  it("gives up only as many old strokes as new ones need", () => {
    const slots: number[] = [];
    let most = 0;
    for (let i = 0; i < 400; i++) {
      slots.push(ink.addStroke(line(i), tone));
      draw(slots[i]);
      const kept = slots.filter((slot) => ink.hasStroke(slot)).length;
      most = Math.max(most, kept);
      expect(kept).toBeGreaterThan(most * 0.85);
      expect(ink.stats.points).toBeLessThanOrEqual(MAX_POINTS);
    }
    expect(most).toBeLessThan(400);
    // The newest are the ones left.
    expect(slots.slice(-20).every((slot) => ink.hasStroke(slot))).toBe(true);
  });

  it("never gives two strokes the same place", () => {
    const slots: number[] = [];
    const add = (i: number) => {
      slots.push(ink.addStroke(line(i), tone));
      draw(slots.at(-1)!);
    };
    add(0);
    for (let i = 1; ink.hasStroke(slots[0]); i++) {
      add(i);
      const { points } = ink.stats;
      const share = points / slots.length;
      // Full but for less than one more: the oldest now grows.
      if (points + share > MAX_POINTS) break;
    }
    expect(ink.hasStroke(slots[0])).toBe(true);
    ink.growStroke(slots[0], line(0, 130), {});
    expect(ink.hasStroke(slots[0])).toBe(true);
    for (let i = 0; i < 6; i++) add(1000 + i);

    const { slots: strokes } = ink as unknown as {
      slots: ({ first: number; capacity: number } | null)[];
    };
    const ranges = strokes
      .filter((stroke) => stroke !== null)
      .sort((a, b) => a.first - b.first);
    ranges.slice(1).forEach(({ first }, i) => {
      const before = ranges[i];
      expect(first).toBeGreaterThanOrEqual(before.first + before.capacity);
    });
  });
});
