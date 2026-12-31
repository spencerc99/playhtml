// ABOUTME: Picks which trails get a label, so labels never pile up on a crowded page.
// ABOUTME: The newest trail wins a spot, since its ink is what lies on top there.

export interface LabelSpot {
  x: number;
  y: number;
  newest: number;
}

/** Those that fit at least this far apart, newest first. */
export function spreadOut<T extends LabelSpot>(
  spots: readonly T[],
  gapX: number,
  gapY: number,
): T[] {
  const placed = new Map<string, T[]>();
  return [...spots]
    .sort((a, b) => b.newest - a.newest)
    .filter((spot) => {
      const col = Math.floor(spot.x / gapX);
      const row = Math.floor(spot.y / gapY);
      for (let x = col - 1; x <= col + 1; x++) {
        for (let y = row - 1; y <= row + 1; y++) {
          const near = placed.get(`${x},${y}`);
          const clashes = near?.some(
            (other) =>
              Math.abs(other.x - spot.x) < gapX &&
              Math.abs(other.y - spot.y) < gapY,
          );
          if (clashes) return false;
        }
      }
      const key = `${col},${row}`;
      placed.set(key, [...(placed.get(key) ?? []), spot]);
      return true;
    });
}
