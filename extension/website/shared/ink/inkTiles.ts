// ABOUTME: Tile math for the ink cache: which square of the page each cached texture covers.
// ABOUTME: Works like a web map: tiles at power-of-two zoom levels, drawn once and reused.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TileId {
  level: number;
  col: number;
  row: number;
}

/** Tile texture size, and the border repeated from its neighbors so filtering
 * at a tile's edge never shows a seam. */
export const TILE_PX = 512;
export const TILE_GUTTER_PX = 2;
export const TILE_INNER_PX = TILE_PX - TILE_GUTTER_PX * 2;

export const tileKey = (id: TileId) => `${id.level}/${id.col}/${id.row}`;

/** Side of a tile in page units. `baseScale` is device px per page unit at level 0. */
export function tileSpan(level: number, baseScale: number): number {
  return TILE_INNER_PX / (baseScale * 2 ** level);
}

/** The level whose tiles have at least one texel per screen pixel. */
export function levelForScale(scale: number, baseScale: number): number {
  // The slack keeps float noise in an exact scale from picking a level twice as
  // detailed as needed.
  return Math.ceil(Math.log2(scale / baseScale) - 0.02);
}

export function tileRect(id: TileId, baseScale: number): Rect {
  const span = tileSpan(id.level, baseScale);
  return { x: id.col * span, y: id.row * span, w: span, h: span };
}

/** The area a tile's texture covers, gutter included. */
export function tileTextureRect(id: TileId, baseScale: number): Rect {
  const span = tileSpan(id.level, baseScale);
  const gutter = (span * TILE_GUTTER_PX) / TILE_INNER_PX;
  return {
    x: id.col * span - gutter,
    y: id.row * span - gutter,
    w: span + gutter * 2,
    h: span + gutter * 2,
  };
}

/** Tiles covering `area`, nearest its center first. */
export function tilesCovering(
  area: Rect,
  level: number,
  baseScale: number,
): TileId[] {
  if (!(area.w > 0) || !(area.h > 0)) return [];
  const span = tileSpan(level, baseScale);
  // An edge landing exactly on a tile border needs no extra row.
  const epsilon = span * 1e-6;
  const firstCol = Math.floor((area.x + epsilon) / span);
  const lastCol = Math.floor((area.x + area.w - epsilon) / span);
  const firstRow = Math.floor((area.y + epsilon) / span);
  const lastRow = Math.floor((area.y + area.h - epsilon) / span);
  const tiles: TileId[] = [];
  for (let row = firstRow; row <= lastRow; row++) {
    for (let col = firstCol; col <= lastCol; col++) {
      tiles.push({ level, col, row });
    }
  }
  const centerCol = (area.x + area.w / 2) / span - 0.5;
  const centerRow = (area.y + area.h / 2) / span - 0.5;
  const distance = (tile: TileId) =>
    (tile.col - centerCol) ** 2 + (tile.row - centerRow) ** 2;
  return tiles.sort((a, b) => distance(a) - distance(b));
}

export function parentTile(id: TileId): TileId {
  return {
    level: id.level - 1,
    col: Math.floor(id.col / 2),
    row: Math.floor(id.row / 2),
  };
}

export function childTiles(id: TileId): TileId[] {
  const level = id.level + 1;
  const col = id.col * 2;
  const row = id.row * 2;
  return [
    { level, col, row },
    { level, col: col + 1, row },
    { level, col, row: row + 1 },
    { level, col: col + 1, row: row + 1 },
  ];
}

/** The most detailed level at which `area` fits in `maxTiles` tiles, up to
 * `maxLevel`. Kept in memory so any view has something to show right away. */
export function overviewLevel(
  area: Rect,
  baseScale: number,
  maxTiles: number,
  maxLevel: number,
): number {
  for (let level = maxLevel; level > maxLevel - 24; level--) {
    const span = tileSpan(level, baseScale);
    const cols =
      Math.floor((area.x + area.w) / span) - Math.floor(area.x / span) + 1;
    const rows =
      Math.floor((area.y + area.h) / span) - Math.floor(area.y / span) + 1;
    if (cols * rows <= maxTiles) return level;
  }
  return maxLevel - 24;
}

export const rectsTouch = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
