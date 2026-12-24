// ABOUTME: Snapping for pieces being carried: edges and middles catch on other pieces and the frame.
// ABOUTME: Returns the nudge that lines them up and the guide lines to draw while they hold.

import type { Bounds, Point } from "./collageGeometry";

/** A line drawn while a snap holds, in frame units. */
export interface SnapGuide {
  axis: "x" | "y";
  /** Where the line sits across its axis: an x for a vertical line. */
  at: number;
  /** Where it starts and ends along the other axis. */
  from: number;
  to: number;
}

export interface MoveSnap {
  /** The travel after snapping, to use in place of the raw travel. */
  delta: Point;
  guides: SnapGuide[];
  /**
   * Names what each axis caught on, so a caller can tell a fresh catch from
   * one that is still holding; null where that axis is free.
   */
  caught: { x: string | null; y: string | null };
}

/**
 * Upright bounds to snap against. A piece turned off the square has bounds
 * wider than what shows, so only its middle lines up: its edges would catch
 * on lines nobody can see.
 */
export interface SnapBox extends Bounds {
  middleOnly?: boolean;
}

interface Line {
  at: number;
  /** The span of the box the line belongs to, along the other axis. */
  from: number;
  to: number;
  key: string;
  /** How far the target's box sits from the carried one, in frame units. */
  gap: number;
}

function linesAcross(
  box: SnapBox,
  axis: "x" | "y",
  key: string,
  gap = 0,
): Line[] {
  const start = axis === "x" ? box.x : box.y;
  const size = axis === "x" ? box.width : box.height;
  const from = axis === "x" ? box.y : box.x;
  const to = from + (axis === "x" ? box.height : box.width);
  const middle = { at: start + size / 2, from, to, key: `${key}:middle`, gap };
  if (box.middleOnly) return [middle];
  return [
    { at: start, from, to, key: `${key}:start`, gap },
    middle,
    { at: start + size, from, to, key: `${key}:end`, gap },
  ];
}

/** The shortest distance between two boxes, zero where they overlap. */
function gapBetween(a: Bounds, b: Bounds): number {
  const dx = Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width));
  const dy = Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height));
  return Math.hypot(dx, dy);
}

/**
 * Finds the line on one axis the moving box catches on, within `reach`.
 * Edges catch edges and middles catch middles, as well as edges on middles,
 * so a piece can be lined up, centered or butted against another.
 *
 * Nearer pieces win: a line's pull is how far the box must shift to meet it
 * plus how far away its piece sits, scaled so a piece at the edge of `near`
 * counts as much as a full `reach` of shift. A line the box is already held
 * on keeps it while it stays within reach, so the catch does not flicker
 * between two lines that are about as close.
 */
function catchOn(
  moving: SnapBox,
  targets: readonly Line[],
  axis: "x" | "y",
  reach: number,
  near: number,
  holding: string | null,
): { shift: number; target: Line; own: Line } | null {
  let best: { shift: number; target: Line; own: Line; pull: number } | null =
    null;
  const distanceWeight = Number.isFinite(near) && near > 0 ? reach / near : 0;
  for (const own of linesAcross(moving, axis, "moving")) {
    for (const target of targets) {
      const shift = target.at - own.at;
      if (Math.abs(shift) > reach) continue;
      const pair = `${target.key}~${own.key}`;
      if (pair === holding) {
        return { shift, target, own };
      }
      const pull = Math.abs(shift) + target.gap * distanceWeight;
      if (!best || pull < best.pull) {
        best = { shift, target, own, pull };
      }
    }
  }
  return best;
}

/**
 * Snaps a carried group so its edges or middle line up with another piece or
 * the frame. `moving` is the group's upright bounds before the travel;
 * `others` are the upright bounds of the pieces staying put. Only pieces
 * within `near` of where the group has been carried are caught on, so a
 * piece lines up with its neighbors rather than with something across the
 * collage. `holding` is the last result's `caught`, which keeps a catch
 * steady while it is still in reach. `lock` keeps a shift-drag on its axis,
 * so only that axis snaps.
 */
export function snapMove(options: {
  moving: SnapBox;
  travel: Point;
  others: readonly SnapBox[];
  frame: { width: number; height: number };
  reach: number;
  near?: number;
  holding?: MoveSnap["caught"] | null;
  lock?: "x" | "y" | null;
}): MoveSnap {
  const {
    moving,
    travel,
    others,
    frame,
    reach,
    near = Infinity,
    holding = null,
    lock = null,
  } = options;
  const moved: SnapBox = {
    ...moving,
    x: moving.x + travel.x,
    y: moving.y + travel.y,
  };
  const frameBox: Bounds = { x: 0, y: 0, ...frame };
  const nearby = others
    .map((box, i) => ({ box, i, gap: gapBetween(moved, box) }))
    .filter(({ gap }) => gap <= near);
  const delta = { ...travel };
  const caught: MoveSnap["caught"] = { x: null, y: null };
  const held: { axis: "x" | "y"; target: Line }[] = [];

  for (const axis of ["x", "y"] as const) {
    if (lock && lock !== axis) continue;
    const targets = [
      ...linesAcross(frameBox, axis, "frame"),
      ...nearby.flatMap(({ box, i, gap }) =>
        linesAcross(box, axis, `piece${i}`, gap),
      ),
    ];
    const hit = catchOn(
      moved,
      targets,
      axis,
      reach,
      near,
      holding?.[axis] ?? null,
    );
    if (!hit) continue;
    delta[axis] += hit.shift;
    caught[axis] = `${hit.target.key}~${hit.own.key}`;
    held.push({ axis, target: hit.target });
  }

  // Each guide runs across both boxes where they ended up, so it shows what
  // lined up with what.
  const landed: Bounds = {
    ...moving,
    x: moving.x + delta.x,
    y: moving.y + delta.y,
  };
  const guides: SnapGuide[] = held.map(({ axis, target }) => {
    const from = axis === "x" ? landed.y : landed.x;
    const to = from + (axis === "x" ? landed.height : landed.width);
    return {
      axis,
      at: target.at,
      from: Math.min(target.from, from),
      to: Math.max(target.to, to),
    };
  });
  return { delta, guides, caught };
}
