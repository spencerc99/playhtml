// ABOUTME: Traces one outline around a group of scattered boxes, for the packed scraps view.
// ABOUTME: Boxes are filled into a coarse grid and the grid's edge is walked into SVG paths.

export interface OutlineBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GroupOutline {
  /** SVG path data, one closed loop per separate stretch of the group. */
  path: string;
  /** Where a label sits on the outline: the left end of its topmost edge. */
  labelX: number;
  labelY: number;
}

/**
 * Outlines the area every box covers once grown by `pad`, on a grid of
 * `cell` pixels. Boxes that touch once grown share one loop; a box off on
 * its own gets a loop of its own. Gaps enclosed by the group are not drawn.
 */
export function traceGroupOutline(
  boxes: readonly OutlineBox[],
  pad: number,
  cell = 4,
): GroupOutline | null {
  if (boxes.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const box of boxes) {
    left = Math.min(left, box.x - pad);
    top = Math.min(top, box.y - pad);
    right = Math.max(right, box.x + box.width + pad);
    bottom = Math.max(bottom, box.y + box.height + pad);
  }
  const originX = Math.floor(left / cell) * cell;
  const originY = Math.floor(top / cell) * cell;
  // One empty cell all round, so every loop closes inside the grid.
  const columns = Math.ceil((right - originX) / cell) + 2;
  const rows = Math.ceil((bottom - originY) / cell) + 2;
  const filled = new Uint8Array(columns * rows);
  for (const box of boxes) {
    const fromColumn = Math.floor((box.x - pad - originX) / cell) + 1;
    const toColumn = Math.ceil((box.x + box.width + pad - originX) / cell) + 1;
    const fromRow = Math.floor((box.y - pad - originY) / cell) + 1;
    const toRow = Math.ceil((box.y + box.height + pad - originY) / cell) + 1;
    for (let row = fromRow; row < toRow; row += 1) {
      filled.fill(1, row * columns + fromColumn, row * columns + toColumn);
    }
  }
  const inside = (column: number, row: number) =>
    column >= 0 &&
    row >= 0 &&
    column < columns &&
    row < rows &&
    filled[row * columns + column] === 1;

  // Each edge between a filled and an empty cell, pointed so the filled side
  // is on its right. Corners are numbered row * (columns + 1) + column.
  const stride = columns + 1;
  const next = new Map<number, number[]>();
  const addEdge = (from: number, to: number) => {
    const list = next.get(from);
    if (list) list.push(to);
    else next.set(from, [to]);
  };
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      if (!inside(column, row)) continue;
      const topLeft = row * stride + column;
      const topRight = topLeft + 1;
      const bottomLeft = topLeft + stride;
      const bottomRight = bottomLeft + 1;
      if (!inside(column, row - 1)) addEdge(topLeft, topRight);
      if (!inside(column + 1, row)) addEdge(topRight, bottomRight);
      if (!inside(column, row + 1)) addEdge(bottomRight, bottomLeft);
      if (!inside(column - 1, row)) addEdge(bottomLeft, topLeft);
    }
  }

  const pointX = (corner: number) => originX + ((corner % stride) - 1) * cell;
  const pointY = (corner: number) =>
    originY + (Math.floor(corner / stride) - 1) * cell;
  const loops: string[] = [];
  let labelCorner = -1;
  for (const start of [...next.keys()].sort((a, b) => a - b)) {
    while ((next.get(start)?.length ?? 0) > 0) {
      // The lowest-numbered corner left is a loop's top-left corner.
      if (labelCorner < 0) labelCorner = start;
      const points: number[] = [start];
      let corner = start;
      do {
        const outgoing = next.get(corner)!;
        corner = outgoing.pop()!;
        points.push(corner);
      } while (corner !== start && (next.get(corner)?.length ?? 0) > 0);
      // Keep only the corners where the outline turns.
      const turns: number[] = [];
      for (let index = 0; index < points.length - 1; index += 1) {
        const before =
          points[(index - 1 + points.length - 1) % (points.length - 1)];
        const here = points[index];
        const after = points[index + 1];
        if (here - before !== after - here) turns.push(here);
      }
      if (turns.length === 0) continue;
      // Edges run with the filled side on their right, so an outer edge winds
      // clockwise on screen and a hole's runs the other way. Holes are gaps
      // inside the group, not its edge, and are left out.
      let area = 0;
      for (let index = 0; index < turns.length; index += 1) {
        const here = turns[index];
        const after = turns[(index + 1) % turns.length];
        area += pointX(here) * pointY(after) - pointX(after) * pointY(here);
      }
      if (area <= 0) continue;
      loops.push(
        `M${turns.map((turn) => `${pointX(turn)} ${pointY(turn)}`).join("L")}Z`,
      );
    }
  }
  if (loops.length === 0) return null;
  return {
    path: loops.join(""),
    labelX: pointX(labelCorner),
    labelY: pointY(labelCorner),
  };
}
