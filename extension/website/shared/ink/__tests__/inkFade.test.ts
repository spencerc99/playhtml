// ABOUTME: Checks the curve ink fades by: always downward, never in steps, never gone.

import { describe, expect, it } from "vitest";
import {
  ALL_GONE,
  INK_FADE,
  SLOW,
  fadeAt,
  stageAt,
  stageStarts,
} from "../inkFade";

const CURVES = [0, 0.2, 1].map((linger) => ({ ...INK_FADE, linger }));

describe.each(CURVES)("fadeAt with $linger lingering", (fade) => {
  it("starts whole, only ever fades, and never reaches nothing", () => {
    expect(fadeAt(0, fade)).toBe(1);
    let before = 1;
    for (let ms = 100; ms < fade.halfLifeMs * SLOW * 20; ms *= 1.02) {
      const now = fadeAt(ms, fade);
      expect(now).toBeLessThanOrEqual(before);
      expect(now).toBeGreaterThanOrEqual(fade.minimum);
      before = now;
    }
    expect(fade.minimum).toBeGreaterThan(0);
    expect(before).toBeCloseTo(fade.minimum, 3);
  });

  it("never fades enough in one frame to see", () => {
    for (let ms = 0; ms < fade.halfLifeMs * 10; ms += 16) {
      expect(fadeAt(ms, fade) - fadeAt(ms + 16, fade)).toBeLessThan(1 / 255);
    }
  });
});

describe("fadeAt", () => {
  it("loses half of what it can lose in one half-life", () => {
    const fade = { halfLifeMs: 1000, minimum: 0.1, linger: 0 };
    expect(fadeAt(1000, fade)).toBeCloseTo(0.55);
    expect(fadeAt(2000, fade)).toBeCloseTo(0.325);
  });

  it("keeps ink that lingers visible for longer", () => {
    const all = { ...INK_FADE, linger: 0 };
    const some = { ...INK_FADE, linger: 0.3 };
    const later = INK_FADE.halfLifeMs * 8;
    expect(fadeAt(later, some)).toBeGreaterThan(fadeAt(later, all) + 0.1);
  });
});

describe("stages of a fade", () => {
  it("go from fading to lingering to faintest, once each", () => {
    const { lingering, faintest } = stageStarts(INK_FADE);
    expect(lingering).toBeLessThan(faintest);
    for (let ms = 0; ms < faintest * 2; ms += 500) {
      expect(stageAt(ms, INK_FADE)).toBe(
        ms < lingering ? "fading" : ms < faintest ? "lingering" : "faintest",
      );
    }
  });

  it("reach the faintest once no more fading can be seen", () => {
    const { faintest } = stageStarts(INK_FADE);
    expect(fadeAt(faintest, INK_FADE)).toBeCloseTo(
      INK_FADE.minimum + ALL_GONE,
      4,
    );
  });

  it("skip lingering when nothing lingers, and start with it when all does", () => {
    const none = stageStarts({ ...INK_FADE, linger: 0 });
    expect(none.lingering).toBe(none.faintest);
    expect(stageStarts({ ...INK_FADE, linger: 1 }).lingering).toBe(0);
  });

  it("are all at the faintest when ink never fades", () => {
    const { lingering, faintest } = stageStarts({ ...INK_FADE, minimum: 1 });
    expect([lingering, faintest]).toEqual([0, 0]);
  });
});
