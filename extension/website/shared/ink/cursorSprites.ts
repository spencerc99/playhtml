// ABOUTME: Atlas of cursor icons for the GPU ink renderer, drawn from the shared cursor components.
// ABOUTME: Reads each icon's shapes and paints them with canvas 2D, so nothing goes through the DOM.

import type { ReactElement, ReactNode } from "react";
import {
  getCursorComponent,
  getCursorHotspot,
  getCursorScaleFactor,
} from "../cursors";

/** Icon size in page px, as TrailCursor draws it. */
const CURSOR_PX = 32;
const MARGIN_PX = 2;
/** Page px one atlas cell covers. */
export const SPRITE_PX = CURSOR_PX + MARGIN_PX * 2;
const ATLAS_PX = 2048;
const CELL_SIZES = [64, 128, 256];

export interface Sprite {
  /** Cell position and size as a fraction of the atlas. */
  u: number;
  v: number;
  size: number;
  /** From the cursor's hotspot to the sprite's top left, in page px. */
  offsetX: number;
  offsetY: number;
}

export interface SpriteUpload {
  x: number;
  y: number;
  source: HTMLCanvasElement;
}

type ShapeProps = {
  children?: ReactNode;
  transform?: string;
  d?: string;
  points?: string;
  x1?: string;
  y1?: string;
  x2?: string;
  y2?: string;
  fill?: string;
  fillOpacity?: string;
  stroke?: string;
  strokeWidth?: string;
  strokeLinecap?: CanvasLineCap;
  strokeLinejoin?: CanvasLineJoin;
};

function applyTransform(ctx: CanvasRenderingContext2D, transform: string) {
  for (const [, name, args] of transform.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const values = args.split(/[\s,]+/).map(Number);
    if (name === "scale") ctx.scale(values[0], values[1] ?? values[0]);
    else if (name === "translate") ctx.translate(values[0], values[1] ?? 0);
    else throw new Error(`Cursor icon uses an unsupported transform: ${name}`);
  }
}

function shapePath(type: string, props: ShapeProps): Path2D | null {
  if (type === "path") return new Path2D(props.d);
  if (type === "polygon") return new Path2D(`M${props.points}Z`);
  if (type === "line") {
    return new Path2D(`M${props.x1} ${props.y1}L${props.x2} ${props.y2}`);
  }
  return null;
}

/** Paints one element of a cursor icon, and everything inside it. */
function paintIcon(ctx: CanvasRenderingContext2D, node: ReactNode): void {
  if (Array.isArray(node)) {
    for (const child of node) paintIcon(ctx, child);
    return;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return;
  const { type, props } = node as ReactElement<ShapeProps>;
  ctx.save();
  if (props.transform) applyTransform(ctx, props.transform);
  if (type === "g") {
    paintIcon(ctx, props.children);
  } else {
    const path = shapePath(String(type), props);
    if (!path) throw new Error(`Cursor icon uses an unsupported <${type}>`);
    if (props.fill && props.fill !== "none") {
      ctx.globalAlpha = Number(props.fillOpacity ?? 1);
      ctx.fillStyle = props.fill;
      ctx.fill(path);
      ctx.globalAlpha = 1;
    }
    if (props.stroke && props.stroke !== "none") {
      ctx.strokeStyle = props.stroke;
      ctx.lineWidth = Number(props.strokeWidth ?? 1);
      ctx.lineCap = props.strokeLinecap ?? "butt";
      ctx.lineJoin = props.strokeLinejoin ?? "miter";
      ctx.stroke(path);
    }
  }
  ctx.restore();
}

export class CursorSprites {
  static readonly atlasPx = ATLAS_PX;
  private cellPx = 0;
  private sprites = new Map<string, Sprite>();
  private uploads: SpriteUpload[] = [];

  /** Picks the cell size for the current zoom. Changing it starts a new atlas. */
  setScale(devicePxPerPagePx: number): void {
    const needed = SPRITE_PX * devicePxPerPagePx;
    const cellPx =
      CELL_SIZES.find((size) => size >= needed * 0.9) ??
      CELL_SIZES[CELL_SIZES.length - 1];
    if (cellPx === this.cellPx) return;
    this.cellPx = cellPx;
    this.clear();
  }

  clear(): void {
    this.sprites.clear();
    this.uploads = [];
  }

  /** The icon's place in the atlas, painting it first if it is new. */
  get(cursorType: string | undefined, color: string): Sprite {
    const key = `${cursorType ?? "default"}|${color}`;
    const existing = this.sprites.get(key);
    if (existing) return existing;

    const perRow = ATLAS_PX / this.cellPx;
    // A full atlas starts over; icons still in use are painted again as they
    // are asked for.
    if (this.sprites.size >= perRow * perRow) this.clear();
    const index = this.sprites.size;
    const x = (index % perRow) * this.cellPx;
    const y = Math.floor(index / perRow) * this.cellPx;
    this.uploads.push({ x, y, source: this.paint(cursorType, color) });

    const scale = (CURSOR_PX / 24) * getCursorScaleFactor(cursorType);
    const hotspot = getCursorHotspot(cursorType);
    const sprite: Sprite = {
      u: x / ATLAS_PX,
      v: y / ATLAS_PX,
      size: this.cellPx / ATLAS_PX,
      offsetX: -hotspot.x * scale - MARGIN_PX,
      offsetY: -hotspot.y * scale - MARGIN_PX,
    };
    this.sprites.set(key, sprite);
    return sprite;
  }

  /** Icons painted since the last call, to copy into the texture. */
  takeUploads(): SpriteUpload[] {
    const uploads = this.uploads;
    this.uploads = [];
    return uploads;
  }

  private paint(cursorType: string | undefined, color: string) {
    const source = document.createElement("canvas");
    source.width = this.cellPx;
    source.height = this.cellPx;
    const ctx = source.getContext("2d");
    if (!ctx) throw new Error("Could not get a 2D context for a cursor icon");
    const scale = this.cellPx / SPRITE_PX;
    ctx.scale(scale, scale);
    ctx.translate(MARGIN_PX, MARGIN_PX);
    // The cursor components are plain functions of their props with no hooks,
    // so calling one gives its shapes directly.
    const Icon = getCursorComponent(cursorType) as (props: {
      color: string;
      size: number;
    }) => ReactNode;
    paintIcon(ctx, Icon({ color, size: CURSOR_PX }));
    return source;
  }
}
