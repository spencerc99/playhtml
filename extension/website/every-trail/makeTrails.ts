// ABOUTME: Makes any number of believable cursor trails, for trying the ink renderer at scale.
// ABOUTME: Each one reaches from target to target the way a hand does, slowing in and resting.

import type { TrailState } from "@movement/types";
import { RISO_COLORS } from "@movement/utils/eventUtils";

const SAMPLE_PX = 16;
/** Drawing speed, near the pace the archive draws fast movements. */
const PX_PER_SECOND = 500;

/** Random numbers that come out the same every time for a seed. */
export function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Position along a reach at time t (0..1): the minimum-jerk curve. */
const reach = (t: number) => t * t * t * (10 - 15 * t + 6 * t * t);

const reflected = (value: number, limit: number) => {
  const inside = value < 0 ? -value : value > limit ? 2 * limit - value : value;
  return Math.min(limit, Math.max(0, inside));
};

export interface Walk {
  points: Array<{ x: number; y: number; cursor?: string }>;
  /** Indexes of the points where it clicked. */
  clicks: number[];
}

/** One visit: a hand reaching from target to target across the page. */
export function walk(
  random: () => number,
  width: number,
  height: number,
): Walk {
  const between = (low: number, high: number) => low + random() * (high - low);
  const points: Walk["points"] = [];
  const clicks: number[] = [];
  let x = between(0, width);
  let y = between(0, height);
  points.push({ x, y, cursor: "default" });
  const stops = 2 + Math.floor(random() ** 2 * 12);
  for (let stop = 0; stop < stops; stop++) {
    // Most reaches are short; now and then one crosses the page.
    const distance = 30 + random() ** 2.5 * width * 0.6;
    const angle = between(0, Math.PI * 2);
    // Turns back at the page's edge instead of running along it.
    const toX = reflected(x + Math.cos(angle) * distance, width);
    const toY = reflected(y + Math.sin(angle) * distance * 0.7, height);
    const length = Math.hypot(toX - x, toY - y);
    if (length < 4) continue;
    const bow = between(-0.18, 0.18) * length;
    const normalX = -(toY - y) / length;
    const normalY = (toX - x) / length;
    const cursor =
      random() < 0.35 ? "pointer" : random() < 0.15 ? "text" : "default";
    const steps = Math.max(3, Math.round(length / SAMPLE_PX));
    for (let step = 1; step <= steps; step++) {
      const along = reach(step / steps);
      const side = Math.sin(Math.PI * along) * bow;
      points.push({
        x: x + (toX - x) * along + normalX * side + between(-0.7, 0.7),
        y: y + (toY - y) * along + normalY * side + between(-0.7, 0.7),
        cursor: step > steps * 0.8 ? cursor : "default",
      });
    }
    if (cursor === "pointer" && random() < 0.6) clicks.push(points.length - 1);
    x = toX;
    y = toY;
  }
  return { points, clicks };
}

export interface TrailSet {
  trails: TrailState[];
  loopMs: number;
}

export function makeTrails(
  count: number,
  width: number,
  height: number,
  /** How many are drawing at any moment. */
  moving: number,
  seed = 7,
): TrailSet {
  const random = seeded(seed);
  const drawn = Array.from({ length: count }, () =>
    walk(random, width, height),
  ).filter(({ points }) => points.length > 1);

  const durations = drawn.map(({ points }) => {
    let length = 0;
    for (let i = 1; i < points.length; i++) {
      length += Math.hypot(
        points[i].x - points[i - 1].x,
        points[i].y - points[i - 1].y,
      );
    }
    return Math.max(600, (length / PX_PER_SECOND) * 1000);
  });
  const average =
    durations.reduce((sum, duration) => sum + duration, 0) /
    Math.max(1, durations.length);
  const spacing = average / Math.max(1, moving);

  let loopMs = 1;
  const trails = drawn.map(({ points, clicks }, index): TrailState => {
    const startOffsetMs = index * spacing;
    const durationMs = durations[index];
    loopMs = Math.max(loopMs, startOffsetMs + durationMs);
    const at = (i: number) =>
      startOffsetMs + (i / (points.length - 1)) * durationMs;
    const clickPoints = clicks.map((i) => ({
      x: points[i].x,
      y: points[i].y,
      ts: at(i),
    }));
    return {
      trail: {
        id: `made-${seed}-${index}`,
        pid: `person-${index % 400}`,
        color: RISO_COLORS[Math.floor(random() * RISO_COLORS.length)],
        opacity: 1,
        points: points.map((point, i) => ({ ...point, ts: at(i) })),
        startTime: startOffsetMs,
        endTime: startOffsetMs + durationMs,
        clicks: clickPoints,
      },
      startOffsetMs,
      durationMs,
      variedPoints: points.map((point) => ({ x: point.x, y: point.y })),
      clicksWithProgress: clicks.map((i, c) => ({
        ...clickPoints[c],
        progress: i / (points.length - 1),
      })),
    };
  });
  // A breath before it starts over.
  return { trails, loopMs: loopMs + 4000 };
}
