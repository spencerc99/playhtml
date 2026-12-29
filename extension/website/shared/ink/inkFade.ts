// ABOUTME: How ink fades with age: quickly at first, then ever slower, to a faint minimum it keeps.
// ABOUTME: The shaders work this out per pixel; this is the same curve for everything else.

export interface InkFade {
  /** Time in which ink loses half of what it will ever lose. */
  halfLifeMs: number;
  /** Opacity it never drops below, as a share of its opacity when fresh. */
  minimum: number;
  /** 0 to 1: how much of the ink lingers, fading SLOW times slower. */
  linger: number;
}

/** How much longer the half-life of lingering ink is. */
export const SLOW = 8;

export const INK_FADE: InkFade = {
  halfLifeMs: 12_000,
  minimum: 0.05,
  linger: 0.6,
};

/** Opacity of ink this old, as a share of its opacity when fresh. */
export function fadeAt(
  ageMs: number,
  { halfLifeMs, minimum, linger }: InkFade,
): number {
  const halvings = Math.max(0, ageMs) / halfLifeMs;
  const left = (1 - linger) * 2 ** -halvings + linger * 2 ** (-halvings / SLOW);
  return minimum + (1 - minimum) * left;
}

/** Where ink is on the way down: fading while its quick part still shows,
 * lingering once only the slow part does, then at its faintest. */
export type FadeStage = "fading" | "lingering" | "faintest";

/** Opacity too small to see: the quick part of a fade is over below the first,
 * and all of it below the second. */
export const QUICK_GONE = 0.01;
export const ALL_GONE = 0.005;

/** The stage of ink this old. The stage shader makes the same choice. */
export function stageAt(ageMs: number, fade: InkFade): FadeStage {
  const { halfLifeMs, minimum, linger } = fade;
  if (fadeAt(ageMs, fade) - minimum < ALL_GONE) return "faintest";
  const halvings = Math.max(0, ageMs) / halfLifeMs;
  const quick = (1 - minimum) * (1 - linger) * 2 ** -halvings;
  const slow = (1 - minimum) * linger * 2 ** (-halvings / SLOW);
  return quick < QUICK_GONE && slow > quick ? "lingering" : "fading";
}

/** Age in milliseconds at which each later stage begins. With nothing
 * lingering, both are the same. */
export function stageStarts(fade: InkFade): {
  lingering: number;
  faintest: number;
} {
  /** The first age past the given stages, which only ever come in order. */
  const firstPast = (stages: readonly FadeStage[]) => {
    let from = 0;
    let to = fade.halfLifeMs * SLOW * 10;
    if (!stages.includes(stageAt(from, fade))) return 0;
    while (to - from > 1) {
      const middle = (from + to) / 2;
      if (stages.includes(stageAt(middle, fade))) from = middle;
      else to = middle;
    }
    return to;
  };
  return {
    lingering: firstPast(["fading"]),
    faintest: firstPast(["fading", "lingering"]),
  };
}
