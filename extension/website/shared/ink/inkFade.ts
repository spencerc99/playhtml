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
  halfLifeMs: 8000,
  minimum: 0.06,
  linger: 0.2,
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
