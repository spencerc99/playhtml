// ABOUTME: WebGL2 renderer that keeps every trail on the page at a flat cost per frame.
// ABOUTME: Finished ink is drawn once into map-style tiles; only moving trails are drawn each frame.

import {
  CHUNK_SEGMENTS,
  WORDS_PER_POINT,
  buildInkGeometry,
  type Point,
} from "./inkGeometry";
import { RangeAllocator } from "./rangeAllocator";
import {
  TILE_PX,
  childTiles,
  levelForScale,
  overviewLevel,
  parentTile,
  rectsTouch,
  tileKey,
  tileRect,
  tileTextureRect,
  tilesCovering,
  type Rect,
  type TileId,
} from "./inkTiles";
import {
  FLOATS_PER_RIPPLE,
  PHASES,
  POINTS_WIDTH,
  SLOTS_PER_ROW,
  TABLE_WIDTH,
  TEXELS_PER_SLOT,
  VERTICES_PER_QUAD,
} from "./inkShaders";
import {
  createGpu,
  createSurface,
  deleteSurface,
  growPoints,
  type Gpu,
  type Surface,
} from "./inkGpu";
import { CursorSprites, SPRITE_PX } from "./cursorSprites";

type Rgb = readonly [number, number, number];

export interface InkStyle {
  color: Rgb;
  /** The color's own alpha. */
  alpha: number;
  width: number;
  /** A darker outline that keeps pale colors readable on pale paper. */
  plate: { color: Rgb; opacity: number; growth: number } | null;
  /** Wobbly edges, for the monochrome ink style. */
  textured: boolean;
}

/** What sets one stroke apart from the others, whatever style they share. */
export interface InkTone {
  color: string;
  /** 1 to 5. The ink style gives strokes five widths. */
  variant: number;
}

/** How to draw one moving stroke this frame. Progress runs 0 to 1. */
export interface StrokeState {
  from?: number;
  to: number;
  opacity: number;
  widthScale?: number;
  /** 0: blunt end, for a head still moving. 1: fully tapered. */
  endTaper?: number;
}

export interface InkRipple {
  x: number;
  y: number;
  outerRadius: number;
  coreRadius: number;
  /** Ring growth in page px per ms. */
  velocity: number;
  color: Rgb;
  opacity: number;
  /** What the rings fade to over `fadeMs` once open, and stay at. */
  restingOpacity: number;
  fadeMs: number;
}

export interface RippleStyle {
  rings: number;
  ringDelayMs: number;
  strokeWidth: number;
}

export interface InkCursor {
  x: number;
  y: number;
  type: string | undefined;
  color: string;
  opacity: number;
}

export interface InkFrame {
  /** The part of the page the canvas shows. */
  view: Rect;
  cursors?: readonly InkCursor[];
}

export interface InkStats {
  strokes: number;
  rested: number;
  moving: number;
  points: number;
  tiles: number;
  tilesDrawn: number;
  /** Megabytes of GPU memory held by tiles and geometry. */
  megabytes: number;
  waiting: number;
}

export interface InkCanvasOptions {
  /** Use WebGL even when the browser says it would run in software. */
  allowSoftware?: boolean;
  /** The GPU context was lost and the browser could not bring it back. */
  onFailure?: () => void;
  /** Points kept for redrawing at other zooms. Past this, the oldest finished
   * trails stay only as the pixels already drawn. */
  maxPoints?: number;
}

interface Slot {
  first: number;
  count: number;
  capacity: number;
  chunkBounds: Float32Array;
  tone: InkTone;
  style: InkStyle;
  bluntStart: boolean;
  length: number;
  bounds: Rect;
}

interface Tile {
  id: TileId;
  area: Rect;
  ink: Surface | null;
  ripples: Surface | null;
  /** How many rested strokes and ripples are already in this tile. */
  inkCount: number;
  rippleCount: number;
  usedAt: number;
  /** Drawn before the last change to all finished ink; shown until redrawn. */
  epoch: number;
}

interface LiveRipple extends InkRipple {
  startedAt: number;
  openAt: number;
  /** Replays over a ring already on the page, fading as it reaches it. */
  replay: boolean;
}

const FLOATS_PER_SLOT = TEXELS_PER_SLOT * 4;
// Paint order. Rested strokes use their index; moving ones come after them.
const MOVING_ORDER = 2 ** 20;
const ACTIVE_ORDER = MOVING_ORDER + 2 ** 19;
const MAX_RESTED = MOVING_ORDER;

const DEFAULT_MAX_POINTS = 8_000_000;

const OVERVIEW_TILES = 12;
const MIN_TILES = 64;
const MAX_TILES = 480;
/** Fixed cost of touching a tile, in vertices, for budgeting. */
const TILE_COST = 20_000;
const MIN_BUDGET = 300_000;
const START_BUDGET = 2_000_000;
const MAX_BUDGET = 8_000_000;
const SLOW_FRAME_MS = 24;
const SNAPSHOT_PX = 1024;
/** Extra reach around a stroke's points: ink wobble and antialiasing. */
const REACH_PAD_PX = 2.5;
/** Rings opening at once. Each covers a lot of pixels, so past this the oldest
 * go straight to where they end up. */
const MAX_OPENING_RIPPLES = 400;
/** Ink fainter than this is kept at 16 bits per channel. In 8 bits, thousands
 * of very faint strokes over each other round off to flat, wrong colors. */
const FAINT_OPACITY = 0.12;

function grown(array: Float32Array, length: number): Float32Array {
  if (array.length >= length) return array;
  const next = new Float32Array(Math.max(length, array.length * 2));
  next.set(array);
  return next;
}

const contextOptions = (allowSoftware: boolean): WebGLContextAttributes => ({
  alpha: true,
  antialias: false,
  depth: true,
  premultipliedAlpha: true,
  powerPreference: "high-performance",
  failIfMajorPerformanceCaveat: !allowSoftware,
});

let supported: boolean | undefined;

/** Whether this browser can draw trails on the GPU. */
export function canDrawInk(): boolean {
  if (supported !== undefined) return supported;
  try {
    const gl = document
      .createElement("canvas")
      .getContext("webgl2", contextOptions(false));
    supported = Boolean(gl);
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    supported = false;
  }
  return supported;
}

export class InkCanvas {
  private gpu: Gpu | null = null;
  private styleOf: (tone: InkTone) => InkStyle = () => ({
    color: [0, 0, 0],
    alpha: 1,
    width: 1,
    plate: null,
    textured: false,
  });
  private slots: (Slot | null)[] = [];
  private freeSlots: number[] = [];
  private allocator = new RangeAllocator();
  // CPU copies of the two data textures: they grow, and a lost context needs
  // them again.
  private pointWords = new Uint32Array(POINTS_WIDTH * WORDS_PER_POINT * 16);
  private dirtyPoints = { from: Infinity, to: 0 };
  private table: Float32Array = new Float32Array(TABLE_WIDTH * 4);
  private dirtyRows = new Set<number>();

  /** Finished strokes in paint order; -1 where one was taken back out. */
  private rested: number[] = [];
  private restedBounds: Float32Array = new Float32Array(1024);
  /** Rested strokes the tiles may use. The rest join a few at a time. */
  private ready = 0;
  /** Rested strokes that were on screen, drawn directly until they're ready. */
  private handover = new Set<number>();
  private restedArea: Rect | null = null;

  private rippleStyle: RippleStyle = { rings: 1, ringDelayMs: 0, strokeWidth: 1 };
  private restedRipples: Float32Array = new Float32Array(FLOATS_PER_RIPPLE * 64);
  private restedRippleTotal = 0;
  private liveRipples: LiveRipple[] = [];

  private tiles = new Map<string, Tile>();
  private spareSurfaces: Surface[] = [];
  private epoch = 0;
  /** Some finished ink is too faint for 8-bit tiles. */
  private faint = false;
  private frameNumber = 0;
  private budget = START_BUDGET;
  private bakedLastFrame = false;
  private lastRenderAt = 0;

  private movingResting: number[] = [];
  private movingActive: number[] = [];
  /** What the last frame showed on top of the tiles, for snapshots. */
  private shownResting: number[] = [];
  private shownActive: number[] = [];
  private shownCursors: readonly InkCursor[] = [];
  private shownAt = 0;

  private firsts = new Int32Array(1024);
  private counts = new Int32Array(1024);
  private ranges = 0;
  private rangeVertices = 0;

  private sprites = new CursorSprites();
  private spriteData: Float32Array = new Float32Array(8 * 32);
  private rippleData: Float32Array = new Float32Array(FLOATS_PER_RIPPLE * 32);

  private cssWidth = 0;
  private cssHeight = 0;
  private pixelRatio = 1;
  private lastFrameKey = "";
  private failed = false;

  /** Null when the browser has no WebGL2 (or only a software one). */
  static create(
    canvas: HTMLCanvasElement,
    options: InkCanvasOptions = {},
  ): InkCanvas | null {
    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext(
        "webgl2",
        contextOptions(options.allowSoftware ?? false),
      );
    } catch {
      // Some privacy modes throw instead of returning null.
    }
    if (!gl) return null;
    try {
      return new InkCanvas(canvas, gl, options);
    } catch (error) {
      console.warn("[InkCanvas] falling back to SVG:", error);
      return null;
    }
  }

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    private readonly options: InkCanvasOptions,
  ) {
    this.gpu = createGpu(gl);
    canvas.addEventListener("webglcontextlost", this.handleLost);
    canvas.addEventListener("webglcontextrestored", this.handleRestored);
  }

  dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.handleLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleRestored);
    // Browsers allow about 16 live contexts, and a removed canvas keeps its own
    // until it is collected, so give it back now.
    this.gpu?.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.gpu = null;
    this.tiles.clear();
    this.spareSurfaces = [];
  }

  /** Canvas size in CSS px, and device px per CSS px. */
  resize(cssWidth: number, cssHeight: number, pixelRatio: number): void {
    if (
      cssWidth === this.cssWidth &&
      cssHeight === this.cssHeight &&
      pixelRatio === this.pixelRatio
    ) {
      return;
    }
    if (pixelRatio !== this.pixelRatio) this.dropTiles();
    this.cssWidth = cssWidth;
    this.cssHeight = cssHeight;
    this.pixelRatio = pixelRatio;
    this.canvas.width = Math.max(1, Math.round(cssWidth * pixelRatio));
    this.canvas.height = Math.max(1, Math.round(cssHeight * pixelRatio));
    this.lastFrameKey = "";
  }

  // --- Strokes ---------------------------------------------------------------

  /** Sets how strokes look, changing the ones already on the page. */
  setStyle(styleOf: (tone: InkTone) => InkStyle): void {
    this.styleOf = styleOf;
    this.slots.forEach((stroke, slot) => {
      if (!stroke) return;
      stroke.style = styleOf(stroke.tone);
      stroke.bounds = boundsOf(stroke.chunkBounds, reachOf(stroke.style));
      this.writeStyle(slot, stroke.style);
    });
    this.rested.forEach((slot, index) => {
      const stroke = slot >= 0 ? this.slots[slot] : null;
      if (stroke) this.noteRestedBounds(index, stroke.bounds);
    });
    this.epoch++;
    this.lastFrameKey = "";
  }

  /** Makes room for this many points up front, so memory doesn't have to grow
   * while trails are playing. */
  reserve(points: number): void {
    const { maxPoints = DEFAULT_MAX_POINTS } = this.options;
    this.ensurePoints(Math.min(points, maxPoints));
  }

  /** `bluntStart` is for a stroke that carries on from the end of another. */
  addStroke(
    points: readonly Point[],
    tone: InkTone,
    bluntStart = false,
  ): number {
    const slot = this.freeSlots.pop() ?? this.slots.length;
    this.slots[slot] = null;
    this.ensureTable(slot);
    this.placeStroke(slot, points, tone, bluntStart);
    return slot;
  }

  /** Page px a stroke covers with ink. */
  strokeArea(slot: number): number {
    const stroke = this.slots[slot];
    return stroke ? stroke.length * stroke.style.width : 0;
  }

  /** Swaps in new geometry, for a live trail that gained points. */
  updateStroke(slot: number, points: readonly Point[]): void {
    const existing = this.slots[slot];
    if (!existing) return;
    this.placeStroke(slot, points, existing.tone, existing.bluntStart);
  }

  removeStroke(slot: number): void {
    const existing = this.slots[slot];
    if (!existing) return;
    const restedIndex = this.rested.indexOf(slot);
    if (restedIndex >= 0) {
      this.rested[restedIndex] = -1;
      this.handover.delete(slot);
      this.dropTiles(existing.bounds);
    }
    this.freeStroke(slot, existing);
  }

  removeAllStrokes(): void {
    this.slots = [];
    this.freeSlots = [];
    this.allocator.reset();
    this.dirtyPoints = { from: Infinity, to: 0 };
    this.clearRested();
  }

  /**
   * Hands a finished stroke to the tiles, where it stays at `opacity` without
   * being drawn again. `shown` means it was on screen last frame, so it must
   * not blink while it waits its turn.
   */
  rest(slot: number, opacity: number, shown: boolean, blunt = false): void {
    const stroke = this.slots[slot];
    if (!stroke) return;
    if (this.rested.length >= MAX_RESTED) this.compactRested();
    this.noteFaintInk(opacity);
    const index = this.rested.length;
    this.rested.push(slot);
    this.writeState(slot, 0, { to: 1, opacity, endTaper: blunt ? 0 : 1 }, index);
    this.restedBounds = grown(this.restedBounds, (index + 1) * 4);
    this.noteRestedBounds(index, stroke.bounds);
    if (shown) this.handover.add(slot);
  }

  /** Forgets which strokes are finished, keeping their geometry. */
  clearRested(): void {
    this.rested = [];
    this.ready = 0;
    this.handover.clear();
    this.restedArea = null;
    this.dropTiles();
    this.faint = false;
    const gpu = this.gpu;
    if (gpu) for (const spare of this.spareSurfaces) deleteSurface(gpu, spare);
    this.spareSurfaces = [];
  }

  /** Makes all finished ink fainter or stronger. The page keeps its old look
   * until each tile is redrawn. */
  scaleRested(factor: number): void {
    let faintest = Infinity;
    for (const slot of this.rested) {
      if (slot < 0) continue;
      const opacity = (this.table[slot * FLOATS_PER_SLOT + 14] *= factor);
      faintest = Math.min(faintest, opacity);
      this.markSlotDirty(slot);
    }
    this.noteFaintInk(faintest);
    for (let i = 0; i < this.restedRippleTotal; i++) {
      this.restedRipples[i * FLOATS_PER_RIPPLE + 7] *= factor;
    }
    this.epoch++;
    this.lastFrameKey = "";
  }

  /**
   * Stretches everything on the page from its top left corner, for ink that
   * outlives the data it was drawn from when the window changes size.
   */
  stretch(scaleX: number, scaleY: number): void {
    const floats = new Float32Array(this.pointWords.buffer);
    for (const stroke of this.slots) {
      if (!stroke) continue;
      const end = stroke.first + stroke.count;
      for (let point = stroke.first; point < end; point++) {
        floats[point * WORDS_PER_POINT] *= scaleX;
        floats[point * WORDS_PER_POINT + 1] *= scaleY;
      }
      const { chunkBounds } = stroke;
      for (let i = 0; i < chunkBounds.length; i += 2) {
        chunkBounds[i] *= scaleX;
        chunkBounds[i + 1] *= scaleY;
      }
      stroke.bounds = boundsOf(chunkBounds, reachOf(stroke.style));
    }
    this.dirtyPoints = { from: 0, to: this.allocator.extent };
    this.restedArea = null;
    this.rested.forEach((slot, index) => {
      const stroke = slot >= 0 ? this.slots[slot] : null;
      if (stroke) this.noteRestedBounds(index, stroke.bounds);
    });
    for (let i = 0; i < this.restedRippleTotal; i++) {
      this.restedRipples[i * FLOATS_PER_RIPPLE] *= scaleX;
      this.restedRipples[i * FLOATS_PER_RIPPLE + 1] *= scaleY;
    }
    for (const ripple of this.liveRipples) {
      ripple.x *= scaleX;
      ripple.y *= scaleY;
    }
    this.dropTiles();
  }

  /** The stroke's lasting line, for this frame, while it isn't in the tiles. */
  drawStroke(slot: number, state: StrokeState): void {
    if (!this.slots[slot] || state.opacity <= 0) return;
    this.writeState(slot, 0, state, MOVING_ORDER + this.movingResting.length);
    this.movingResting.push(slot);
  }

  /** A fresh pass over the stroke's own line, painted above everything else. */
  drawActiveStroke(slot: number, state: StrokeState): void {
    if (!this.slots[slot] || state.opacity <= 0) return;
    this.writeState(slot, 1, state, ACTIVE_ORDER + this.movingActive.length);
    this.movingActive.push(slot);
  }

  // --- Ripples ---------------------------------------------------------------

  setRippleStyle(style: RippleStyle): void {
    const now = this.rippleStyle;
    if (
      now.rings === style.rings &&
      now.ringDelayMs === style.ringDelayMs &&
      now.strokeWidth === style.strokeWidth
    ) {
      return;
    }
    this.rippleStyle = style;
    if (this.restedRippleTotal > 0) this.dropTiles();
  }

  /** Opens a click's rings now. With `replay` they fade into rings already there. */
  addRipple(ripple: InkRipple, now: number, replay = false): void {
    const opening = Math.max(1, ripple.outerRadius / ripple.velocity);
    const { rings, ringDelayMs } = this.rippleStyle;
    this.liveRipples.push({
      ...ripple,
      startedAt: now,
      openAt: now + Math.max(0, rings - 1) * ringDelayMs + opening,
      replay,
    });
    if (this.liveRipples.length > MAX_OPENING_RIPPLES) {
      const oldest = this.liveRipples.shift()!;
      if (!oldest.replay) this.addRestedRipple(oldest);
    }
  }

  /** Puts a click's rings on the page fully open. */
  addRestedRipple(ripple: InkRipple): void {
    const index = this.restedRippleTotal++;
    this.restedRipples = grown(
      this.restedRipples,
      this.restedRippleTotal * FLOATS_PER_RIPPLE,
    );
    writeRipple(
      this.restedRipples,
      index,
      ripple,
      1e9,
      ripple.restingOpacity,
      false,
    );
  }

  clearRipples(): void {
    this.liveRipples = [];
    if (this.restedRippleTotal === 0) return;
    this.restedRippleTotal = 0;
    this.dropTiles();
  }

  // --- Frame -----------------------------------------------------------------

  /** Draws the frame, then forgets the moving strokes given for it. */
  render(frame: InkFrame, now: number): void {
    const gpu = this.gpu;
    if (!gpu || this.failed || this.cssWidth === 0) {
      this.endFrame();
      return;
    }
    this.frameNumber++;
    this.retireRipples(now);
    this.adjustBudget(now);

    const scale = this.canvas.width / frame.view.w;
    const level = levelForScale(scale, this.pixelRatio);
    const view = this.alignedView(frame.view, scale, level);
    const cursors = frame.cursors ?? [];

    // Nothing moved and nothing is waiting: the last frame still stands.
    const idle =
      this.movingResting.length === 0 &&
      this.movingActive.length === 0 &&
      this.liveRipples.length === 0 &&
      cursors.length === 0;
    const frameKey = idle
      ? `${view.x},${view.y},${view.w},${view.h}|${this.rested.length}|${this.restedRippleTotal}|${this.tiles.size}`
      : "";
    if (idle && frameKey === this.lastFrameKey) {
      this.endFrame();
      return;
    }

    this.uploadPoints(gpu);
    this.uploadTable(gpu);

    const visible = tilesCovering(view, level, this.pixelRatio);
    const spent = this.bakeTiles(gpu, view, visible, level);

    this.drawLight(gpu, view, visible, now);
    const { gl } = gpu;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (gpu.light && this.hasRipples()) {
      this.copyTexture(gpu, gpu.light.texture, view, view, view, true);
    }
    this.copyTiles(gpu, view, visible, "ink");
    this.drawMoving(gpu, view, this.canvas.width);
    this.drawCursors(gpu, view, scale, cursors);

    this.shownCursors = cursors;
    this.shownAt = now;
    this.bakedLastFrame = spent > 0;
    this.lastFrameKey = spent > 0 || this.ready < this.rested.length ? "" : frameKey;
    this.endFrame();
    this.evictTiles(visible.length);
  }

  /** Whether another frame would change anything on its own. */
  get isSettled(): boolean {
    return (
      this.liveRipples.length === 0 &&
      this.ready >= this.rested.length &&
      this.lastFrameKey !== ""
    );
  }

  get stats(): InkStats {
    const surfaces = [
      ...this.spareSurfaces,
      ...[...this.tiles.values()].flatMap(({ ink, ripples }) => [ink, ripples]),
    ];
    const tileBytes = surfaces.reduce(
      (sum, surface) =>
        surface ? sum + TILE_PX * TILE_PX * (surface.precise ? 8 : 4) : sum,
      0,
    );
    const geometryBytes = (this.gpu?.pointRows ?? 0) * POINTS_WIDTH * 16;
    return {
      strokes: this.slots.length - this.freeSlots.length,
      rested: this.rested.length,
      moving: this.shownResting.length + this.shownActive.length,
      points: this.allocator.extent,
      tiles: this.tiles.size,
      tilesDrawn: this.tilesDrawnTotal,
      megabytes: (tileBytes + geometryBytes) / 1e6,
      waiting: this.rested.length - this.ready,
    };
  }
  private tilesDrawnTotal = 0;

  /**
   * The page as last drawn, as a picture of any size. The ink is redrawn at
   * that size rather than scaled from the screen.
   */
  snapshot(view: Rect, width: number, height: number): HTMLCanvasElement {
    const picture = document.createElement("canvas");
    picture.width = width;
    picture.height = height;
    const ctx = picture.getContext("2d");
    const gpu = this.gpu;
    if (!ctx || !gpu || this.failed) return picture;
    const { gl } = gpu;
    this.uploadPoints(gpu);
    this.uploadTable(gpu);

    const size = { width: SNAPSHOT_PX, height: SNAPSHOT_PX };
    const precise = this.faint && gpu.canBePrecise;
    const color = createSurface(gpu, { ...size, smooth: false, precise });
    // Pixels can only be read back as bytes from a surface made of bytes.
    const bytes = precise
      ? createSurface(gpu, { ...size, smooth: false })
      : color;
    const light = createSurface(gpu, { ...size, smooth: false, precise });
    const depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(
      gl.RENDERBUFFER,
      gl.DEPTH_COMPONENT24,
      SNAPSHOT_PX,
      SNAPSHOT_PX,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, color.framebuffer);
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.RENDERBUFFER,
      depth,
    );
    const pagePerPx = view.w / width;
    const pixels = new Uint8Array(SNAPSHOT_PX * SNAPSHOT_PX * 4);
    for (let top = 0; top < height; top += SNAPSHOT_PX) {
      for (let left = 0; left < width; left += SNAPSHOT_PX) {
        const area: Rect = {
          x: view.x + left * pagePerPx,
          y: view.y + top * pagePerPx,
          w: SNAPSHOT_PX * pagePerPx,
          h: SNAPSHOT_PX * pagePerPx,
        };
        gl.viewport(0, 0, SNAPSHOT_PX, SNAPSHOT_PX);
        gl.bindFramebuffer(gl.FRAMEBUFFER, light.framebuffer);
        gl.clearColor(1, 1, 1, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.drawRestedRipples(gpu, area, SNAPSHOT_PX, 0, this.restedRippleTotal);
        this.drawLiveRipples(gpu, area, SNAPSHOT_PX, this.shownAt);
        gl.bindFramebuffer(gl.FRAMEBUFFER, color.framebuffer);
        gl.clearColor(0, 0, 0, 0);
        gl.depthMask(true);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        this.copyTexture(gpu, light.texture, area, area, area, true);
        this.collectRested(area, 0, this.rested.length);
        this.drawStrokes(gpu, area, SNAPSHOT_PX, this.shownResting, 0);
        this.resetRanges();
        this.drawStrokes(gpu, area, SNAPSHOT_PX, this.shownActive, 1);
        this.drawCursors(gpu, area, 1 / pagePerPx, this.shownCursors);
        if (bytes !== color) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, bytes.framebuffer);
          gl.clear(gl.COLOR_BUFFER_BIT);
          this.copyTexture(gpu, color.texture, area, area, area, false);
        }
        gl.readPixels(
          0,
          0,
          SNAPSHOT_PX,
          SNAPSHOT_PX,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          pixels,
        );
        ctx.putImageData(toImageData(pixels, SNAPSHOT_PX), left, top);
      }
    }
    deleteSurface(gpu, color);
    if (bytes !== color) deleteSurface(gpu, bytes);
    deleteSurface(gpu, light);
    gl.deleteRenderbuffer(depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.lastFrameKey = "";
    return picture;
  }

  // --- Geometry --------------------------------------------------------------

  private noteRestedBounds(index: number, bounds: Rect): void {
    const { x, y, w, h } = bounds;
    this.restedBounds.set([x, y, x + w, y + h], index * 4);
    this.restedArea = union(this.restedArea, bounds);
  }

  private placeStroke(
    slot: number,
    points: readonly Point[],
    tone: InkTone,
    bluntStart: boolean,
  ): void {
    const style = this.styleOf(tone);
    const geometry = buildInkGeometry(points, bluntStart);
    const existing = this.slots[slot];
    let first = existing?.first ?? 0;
    let capacity = existing?.capacity ?? 0;
    if (geometry.count > capacity) {
      if (existing) this.allocator.release(first, capacity);
      // A stroke replaced once is growing; leave it room.
      capacity = existing ? Math.ceil(geometry.count * 1.5) : geometry.count;
      this.makeRoom(capacity);
      first = this.allocator.allocate(capacity);
      this.ensurePoints(first + capacity);
    }
    for (let i = 0; i < geometry.count; i++) {
      geometry.words[i * WORDS_PER_POINT + 3] = slot;
    }
    this.pointWords.set(geometry.words, first * WORDS_PER_POINT);
    this.dirtyPoints.from = Math.min(this.dirtyPoints.from, first);
    this.dirtyPoints.to = Math.max(this.dirtyPoints.to, first + geometry.count);

    this.slots[slot] = {
      first,
      count: geometry.count,
      capacity,
      chunkBounds: geometry.chunkBounds,
      tone,
      style,
      bluntStart,
      length: geometry.length,
      bounds: boundsOf(geometry.chunkBounds, reachOf(style)),
    };
    this.table.set([first, geometry.count], slot * FLOATS_PER_SLOT);
    this.writeStyle(slot, style);
  }

  private writeStyle(slot: number, style: InkStyle): void {
    const base = slot * FLOATS_PER_SLOT;
    const [r, g, b] = style.color;
    const plate = style.plate;
    this.table[base + 2] = style.textured ? 1 : 0;
    this.table.set([r, g, b, style.width / 2], base + 4);
    this.table.set(
      plate ? [...plate.color, plate.growth] : [0, 0, 0, 0],
      base + 8,
    );
    this.table.set([style.alpha, plate?.opacity ?? 0], base + 24);
    this.markSlotDirty(slot);
  }

  private freeStroke(slot: number, stroke: Slot): void {
    this.allocator.release(stroke.first, stroke.capacity);
    this.slots[slot] = null;
    this.freeSlots.push(slot);
  }

  /** Past the memory limit the oldest finished strokes give up their geometry.
   * Their ink stays wherever a tile already holds it. */
  private makeRoom(points: number): void {
    const limit = this.options.maxPoints ?? DEFAULT_MAX_POINTS;
    if (this.allocator.extent + points <= limit) return;
    let freed = 0;
    for (let i = 0; i < this.ready && freed < limit / 20; i++) {
      const slot = this.rested[i];
      const stroke = slot >= 0 ? this.slots[slot] : null;
      if (!stroke) continue;
      freed += stroke.capacity;
      this.rested[i] = -1;
      this.freeStroke(slot, stroke);
    }
  }

  /** Drops the gaps left by removed strokes so indices don't run out. */
  private compactRested(): void {
    const kept = this.rested.filter((slot) => slot >= 0);
    const shown = new Set(this.handover);
    const opacities = kept.map((slot) => this.table[slot * FLOATS_PER_SLOT + 14]);
    const tapers = kept.map((slot) => this.table[slot * FLOATS_PER_SLOT + 20]);
    this.clearRested();
    kept.slice(-Math.floor(MAX_RESTED / 2)).forEach((slot, i, list) => {
      const from = kept.length - list.length + i;
      this.rest(slot, opacities[from], shown.has(slot), tapers[from] === 0);
    });
  }

  private writeState(
    slot: number,
    layer: 0 | 1,
    state: StrokeState,
    order: number,
  ): void {
    const base = slot * FLOATS_PER_SLOT;
    const { table } = this;
    const at = base + 12 + layer * 4;
    table[at] = state.from ?? 0;
    table[at + 1] = state.to;
    table[at + 2] = state.opacity;
    table[at + 3] = state.widthScale ?? 1;
    table[base + 20 + layer] = state.endTaper ?? 0;
    table[base + 22 + layer] = order;
    this.markSlotDirty(slot);
  }

  private markSlotDirty(slot: number): void {
    this.dirtyRows.add(Math.floor(slot / SLOTS_PER_ROW));
  }

  private ensureTable(slot: number): void {
    this.table = grown(
      this.table,
      (Math.floor(slot / SLOTS_PER_ROW) + 1) * TABLE_WIDTH * 4,
    );
  }

  private ensurePoints(points: number): void {
    const words =
      Math.ceil(points / POINTS_WIDTH) * POINTS_WIDTH * WORDS_PER_POINT;
    if (this.pointWords.length >= words) return;
    const next = new Uint32Array(Math.max(words, this.pointWords.length * 2));
    next.set(this.pointWords);
    this.pointWords = next;
  }

  private uploadPoints(gpu: Gpu): void {
    const { gl } = gpu;
    const { from, to } = this.dirtyPoints;
    if (to <= from) return;
    gl.activeTexture(gl.TEXTURE0);
    const rows = this.pointWords.length / (POINTS_WIDTH * WORDS_PER_POINT);
    if (rows > gpu.pointRows) growPoints(gpu, rows);
    gl.bindTexture(gl.TEXTURE_2D, gpu.points);
    const firstRow = Math.floor(from / POINTS_WIDTH);
    const lastRow = Math.floor((to - 1) / POINTS_WIDTH);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      firstRow,
      POINTS_WIDTH,
      lastRow - firstRow + 1,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      this.pointWords,
      firstRow * POINTS_WIDTH * WORDS_PER_POINT,
    );
    this.dirtyPoints = { from: Infinity, to: 0 };
  }

  private uploadTable(gpu: Gpu): void {
    if (this.dirtyRows.size === 0) return;
    const { gl } = gpu;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gpu.table);
    const rows = this.table.length / (TABLE_WIDTH * 4);
    if (rows > gpu.tableRows) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA32F,
        TABLE_WIDTH,
        rows,
        0,
        gl.RGBA,
        gl.FLOAT,
        this.table,
      );
      gpu.tableRows = rows;
    } else {
      const dirty = [...this.dirtyRows].sort((a, b) => a - b);
      for (let i = 0; i < dirty.length; ) {
        let end = i + 1;
        while (end < dirty.length && dirty[end] === dirty[end - 1] + 1) end++;
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          dirty[i],
          TABLE_WIDTH,
          end - i,
          gl.RGBA,
          gl.FLOAT,
          this.table,
          dirty[i] * TABLE_WIDTH * 4,
        );
        i = end;
      }
    }
    this.dirtyRows.clear();
  }

  // --- Draw ranges -----------------------------------------------------------

  private resetRanges(): void {
    this.ranges = 0;
    this.rangeVertices = 0;
  }

  private addRange(first: number, count: number): void {
    const last = this.ranges - 1;
    this.rangeVertices += count;
    if (last >= 0 && this.firsts[last] + this.counts[last] === first) {
      this.counts[last] += count;
      return;
    }
    if (this.ranges === this.firsts.length) {
      const firsts = new Int32Array(this.ranges * 2);
      const counts = new Int32Array(this.ranges * 2);
      firsts.set(this.firsts);
      counts.set(this.counts);
      this.firsts = firsts;
      this.counts = counts;
    }
    this.firsts[this.ranges] = first;
    this.counts[this.ranges++] = count;
  }

  /** Adds the stretches of a stroke that cross `area`, phase by phase. */
  private addStrokeRanges(stroke: Slot, area: Rect): void {
    const { first, count, chunkBounds, style } = stroke;
    const chunks = chunkBounds.length / 4;
    const reach = reachOf(style);
    const left = area.x - reach;
    const top = area.y - reach;
    const right = area.x + area.w + reach;
    const bottom = area.y + area.h + reach;
    const phases = style.plate ? PHASES : PHASES - 1;
    for (let phase = 0; phase < phases; phase++) {
      const base = first * PHASES + phase * count;
      for (let chunk = 0; chunk < chunks; chunk++) {
        const at = chunk * 4;
        if (
          chunkBounds[at] > right ||
          chunkBounds[at + 1] > bottom ||
          chunkBounds[at + 2] < left ||
          chunkBounds[at + 3] < top
        ) {
          continue;
        }
        const start = chunk * CHUNK_SEGMENTS;
        const end = Math.min(count - 1, start + CHUNK_SEGMENTS);
        this.addRange(
          (base + start) * VERTICES_PER_QUAD,
          (end - start) * VERTICES_PER_QUAD,
        );
      }
    }
  }

  private collectRested(area: Rect, from: number, to: number): void {
    this.resetRanges();
    const bounds = this.restedBounds;
    const right = area.x + area.w;
    const bottom = area.y + area.h;
    for (let i = from; i < to; i++) {
      const at = i * 4;
      if (
        bounds[at] > right ||
        bounds[at + 1] > bottom ||
        bounds[at + 2] < area.x ||
        bounds[at + 3] < area.y
      ) {
        continue;
      }
      const slot = this.rested[i];
      const stroke = slot >= 0 ? this.slots[slot] : null;
      if (stroke) this.addStrokeRanges(stroke, area);
    }
  }

  /** Draws the collected ranges into the bound framebuffer. */
  private drawRanges(
    gpu: Gpu,
    view: Rect,
    widthPx: number,
    layer: 0 | 1,
  ): void {
    if (this.ranges === 0) return;
    const { gl, stroke, multiDraw } = gpu;
    gl.useProgram(stroke.program);
    gl.bindVertexArray(gpu.emptyVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gpu.points);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gpu.table);
    gl.uniform1i(stroke.uniform("uPoints"), 0);
    gl.uniform1i(stroke.uniform("uTable"), 1);
    gl.uniform4f(stroke.uniform("uView"), view.x, view.y, view.w, view.h);
    gl.uniform1f(stroke.uniform("uPx"), view.w / widthPx);
    gl.uniform1i(stroke.uniform("uLayer"), layer);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (multiDraw) {
      multiDraw.multiDrawArraysWEBGL(
        gl.TRIANGLES,
        this.firsts,
        0,
        this.counts,
        0,
        this.ranges,
      );
    } else {
      for (let i = 0; i < this.ranges; i++) {
        gl.drawArrays(gl.TRIANGLES, this.firsts[i], this.counts[i]);
      }
    }
    gl.disable(gl.DEPTH_TEST);
  }

  private drawMoving(gpu: Gpu, view: Rect, widthPx: number): void {
    this.resetRanges();
    // Finished strokes the tiles haven't taken yet.
    for (let i = this.ready; i < this.rested.length; i++) {
      const slot = this.rested[i];
      const stroke = slot >= 0 && this.handover.has(slot) && this.slots[slot];
      if (stroke) this.addStrokeRanges(stroke, view);
    }
    this.drawStrokes(gpu, view, widthPx, this.movingResting, 0);
    this.resetRanges();
    this.drawStrokes(gpu, view, widthPx, this.movingActive, 1);
  }

  /** Draws these strokes, and any ranges already collected, in one call. */
  private drawStrokes(
    gpu: Gpu,
    view: Rect,
    widthPx: number,
    slots: readonly number[],
    layer: 0 | 1,
  ): void {
    for (const slot of slots) {
      const stroke = this.slots[slot];
      if (stroke) this.addStrokeRanges(stroke, view);
    }
    this.drawRanges(gpu, view, widthPx, layer);
  }

  private endFrame(): void {
    [this.shownResting, this.movingResting] = [
      this.movingResting,
      this.shownResting,
    ];
    [this.shownActive, this.movingActive] = [
      this.movingActive,
      this.shownActive,
    ];
    this.movingResting.length = 0;
    this.movingActive.length = 0;
  }

  // --- Tiles -----------------------------------------------------------------

  /** Brings the tiles this view needs up to date, spending at most the frame's
   * budget on new ones. Returns the vertices spent. */
  private bakeTiles(
    gpu: Gpu,
    view: Rect,
    visible: TileId[],
    level: number,
  ): number {
    this.admitRested(view);
    let spent = 0;
    if (this.ready === 0 && this.restedRippleTotal === 0) return spent;

    const missing: TileId[] = [];
    for (const id of visible) {
      const tile = this.tiles.get(tileKey(id));
      if (tile?.epoch === this.epoch) spent += this.updateTile(gpu, tile);
      else missing.push(id);
    }
    let baked = 0;
    for (const id of missing) {
      if (baked > 0 && spent >= this.budget) break;
      spent += this.updateTile(gpu, this.addTile(id));
      baked++;
    }
    // Whatever stands in for a missing tile has to be current too.
    for (const id of missing.slice(baked)) {
      for (const tile of this.standIns(id)) {
        if (tile.epoch === this.epoch) spent += this.updateTile(gpu, tile);
      }
    }
    if (baked < missing.length) return spent;

    // Time left over goes to what the view may need next: the whole canvas at
    // low detail, then the area just outside the view.
    const area = this.restedArea;
    const upcoming: TileId[] = [];
    if (area) {
      const overview = overviewLevel(area, this.pixelRatio, OVERVIEW_TILES, -1);
      upcoming.push(...tilesCovering(area, overview, this.pixelRatio));
      const margin = 0.2;
      const around = intersect(
        {
          x: view.x - view.w * margin,
          y: view.y - view.h * margin,
          w: view.w * (1 + margin * 2),
          h: view.h * (1 + margin * 2),
        },
        area,
      );
      if (around) upcoming.push(...tilesCovering(around, level, this.pixelRatio));
    }
    for (const id of upcoming) {
      const existing = this.tiles.get(tileKey(id));
      if (existing) {
        existing.usedAt = this.frameNumber;
        if (this.isCurrent(existing)) continue;
      }
      if (spent >= this.budget / 2) break;
      spent += this.updateTile(
        gpu,
        existing?.epoch === this.epoch ? existing : this.addTile(id),
      );
    }
    return spent;
  }

  /** Lets waiting strokes into the tiles, as many as the budget allows. */
  private admitRested(view: Rect): void {
    let cost = 0;
    const perStroke = PHASES * VERTICES_PER_QUAD;
    while (this.ready < this.rested.length) {
      const slot = this.rested[this.ready];
      const stroke = slot >= 0 ? this.slots[slot] : null;
      if (stroke && rectsTouch(stroke.bounds, view)) {
        // Counted twice: a stroke usually crosses more than one tile.
        cost += stroke.count * perStroke * 2;
      }
      this.handover.delete(slot);
      this.ready++;
      if (cost >= this.budget) break;
    }
  }

  private isCurrent(tile: Tile): boolean {
    return (
      tile.epoch === this.epoch &&
      tile.inkCount >= this.ready &&
      tile.rippleCount >= this.restedRippleTotal
    );
  }

  /** An empty tile, in place of an outdated one if there was one. */
  private addTile(id: TileId): Tile {
    const key = tileKey(id);
    const outdated = this.tiles.get(key);
    if (outdated) this.releaseTile(key, outdated);
    const tile: Tile = {
      id,
      area: tileTextureRect(id, this.pixelRatio),
      ink: null,
      ripples: null,
      inkCount: 0,
      rippleCount: 0,
      usedAt: this.frameNumber,
      epoch: this.epoch,
    };
    this.tiles.set(key, tile);
    return tile;
  }

  /** Draws into a tile whatever came to rest since it was last drawn. */
  private updateTile(gpu: Gpu, tile: Tile): number {
    tile.usedAt = this.frameNumber;
    if (this.isCurrent(tile)) return 0;
    const { gl } = gpu;
    let cost = 0;
    if (tile.inkCount < this.ready) {
      this.collectRested(tile.area, tile.inkCount, this.ready);
      tile.inkCount = this.ready;
      if (this.ranges > 0) {
        const fresh = !tile.ink;
        tile.ink ??= this.takeSurface(gpu);
        gl.bindFramebuffer(gl.FRAMEBUFFER, tile.ink.framebuffer);
        gl.viewport(0, 0, TILE_PX, TILE_PX);
        gl.depthMask(true);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(
          gl.DEPTH_BUFFER_BIT | (fresh ? gl.COLOR_BUFFER_BIT : 0),
        );
        this.drawRanges(gpu, tile.area, TILE_PX, 0);
        gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
        cost += TILE_COST + this.rangeVertices;
        this.tilesDrawnTotal++;
      }
    }
    if (tile.rippleCount < this.restedRippleTotal) {
      const from = tile.rippleCount;
      tile.rippleCount = this.restedRippleTotal;
      if (this.collectRipples(tile.area, from, this.restedRippleTotal) > 0) {
        if (!tile.ripples) {
          tile.ripples = this.takeSurface(gpu);
          gl.bindFramebuffer(gl.FRAMEBUFFER, tile.ripples.framebuffer);
          gl.clearColor(1, 1, 1, 1);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, tile.ripples.framebuffer);
        gl.viewport(0, 0, TILE_PX, TILE_PX);
        this.drawRestedRipples(
          gpu,
          tile.area,
          TILE_PX,
          from,
          this.restedRippleTotal,
        );
        cost += TILE_COST;
      }
    }
    return cost;
  }

  /** Tiles at other levels that can fill in for a missing one. */
  private standIns(id: TileId): Tile[] {
    const children = childTiles(id).map((child) =>
      this.tiles.get(tileKey(child)),
    );
    if (children.every((tile) => tile !== undefined)) return children as Tile[];
    let ancestor = parentTile(id);
    for (let step = 0; step < 24; step++) {
      const tile = this.tiles.get(tileKey(ancestor));
      if (tile) return [tile];
      ancestor = parentTile(ancestor);
    }
    return [];
  }

  private copyTiles(
    gpu: Gpu,
    view: Rect,
    visible: TileId[],
    kind: "ink" | "ripples",
  ): void {
    for (const id of visible) {
      const tile = this.tiles.get(tileKey(id));
      const area = tileRect(id, this.pixelRatio);
      for (const source of tile ? [tile] : this.standIns(id)) {
        const surface = source[kind];
        if (!surface) continue;
        const own = tileRect(source.id, this.pixelRatio);
        const fill = own.w < area.w ? own : area;
        this.copyTexture(gpu, surface.texture, view, fill, source.area, false);
      }
    }
  }

  private copyTexture(
    gpu: Gpu,
    texture: WebGLTexture,
    view: Rect,
    fill: Rect,
    covers: Rect,
    fromLight: boolean,
  ): void {
    const { gl, copy } = gpu;
    gl.useProgram(copy.program);
    gl.bindVertexArray(gpu.emptyVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(copy.uniform("uTexture"), 0);
    gl.uniform1i(copy.uniform("uFromLight"), fromLight ? 1 : 0);
    gl.uniform4f(copy.uniform("uView"), view.x, view.y, view.w, view.h);
    gl.uniform4f(copy.uniform("uRect"), fill.x, fill.y, fill.w, fill.h);
    gl.uniform4f(
      copy.uniform("uCovers"),
      covers.x,
      covers.y,
      covers.w,
      covers.h,
    );
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private dropTiles(touching?: Rect): void {
    this.lastFrameKey = "";
    for (const [key, tile] of this.tiles) {
      if (touching && !rectsTouch(tile.area, touching)) continue;
      this.releaseTile(key, tile);
    }
  }

  private releaseTile(key: string, tile: Tile): void {
    for (const surface of [tile.ink, tile.ripples]) {
      if (!surface) continue;
      if (surface.precise === this.isPrecise) this.spareSurfaces.push(surface);
      else if (this.gpu) deleteSurface(this.gpu, surface);
    }
    this.tiles.delete(key);
  }

  private evictTiles(visibleCount: number): void {
    const limit = Math.min(MAX_TILES, Math.max(MIN_TILES, visibleCount * 3));
    if (this.tiles.size > limit) {
      const idle = [...this.tiles]
        .filter(([, tile]) => tile.usedAt < this.frameNumber)
        .sort(([, a], [, b]) => a.usedAt - b.usedAt);
      for (const [key, tile] of idle.slice(0, this.tiles.size - limit)) {
        this.releaseTile(key, tile);
      }
    }
    const gpu = this.gpu;
    while (gpu && this.spareSurfaces.length > MIN_TILES) {
      deleteSurface(gpu, this.spareSurfaces.pop()!);
    }
  }

  private get isPrecise(): boolean {
    return this.faint && Boolean(this.gpu?.canBePrecise);
  }

  /** Moves the tiles to 16 bits per channel, redrawing them as time allows. */
  private noteFaintInk(opacity: number): void {
    if (this.faint || opacity >= FAINT_OPACITY) return;
    this.faint = true;
    this.epoch++;
    const gpu = this.gpu;
    if (gpu) for (const spare of this.spareSurfaces) deleteSurface(gpu, spare);
    this.spareSurfaces = [];
  }

  private takeSurface(gpu: Gpu): Surface {
    const spare = this.spareSurfaces.pop();
    if (spare) return spare;
    const { gl } = gpu;
    const surface = createSurface(gpu, {
      width: TILE_PX,
      height: TILE_PX,
      smooth: true,
      precise: this.isPrecise,
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, surface.framebuffer);
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.RENDERBUFFER,
      gpu.tileDepth,
    );
    return surface;
  }

  // --- Ripples ---------------------------------------------------------------

  private hasRipples(): boolean {
    return this.restedRippleTotal > 0 || this.liveRipples.length > 0;
  }

  private retireRipples(now: number): void {
    let kept = 0;
    for (const ripple of this.liveRipples) {
      const endsAt = ripple.openAt + (ripple.replay ? 0 : ripple.fadeMs);
      if (now < endsAt) this.liveRipples[kept++] = ripple;
      else if (!ripple.replay) this.addRestedRipple(ripple);
    }
    this.liveRipples.length = kept;
  }

  /** Multiplies every ring in view into one texture, under the trails. */
  private drawLight(
    gpu: Gpu,
    view: Rect,
    visible: TileId[],
    now: number,
  ): void {
    if (!this.hasRipples()) return;
    const { gl } = gpu;
    const { width, height } = this.canvas;
    if (gpu.light?.width !== width || gpu.light.height !== height) {
      if (gpu.light) deleteSurface(gpu, gpu.light);
      gpu.light = {
        ...createSurface(gpu, { width, height, smooth: false }),
        width,
        height,
      };
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.light.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
    this.copyTiles(gpu, view, visible, "ripples");
    this.drawLiveRipples(gpu, view, width, now);
  }

  private drawLiveRipples(
    gpu: Gpu,
    view: Rect,
    widthPx: number,
    now: number,
  ): void {
    const ripples = this.liveRipples;
    this.rippleData = grown(this.rippleData, ripples.length * FLOATS_PER_RIPPLE);
    ripples.forEach((ripple, i) => {
      const faded = Math.min(
        1,
        Math.max(0, (now - ripple.openAt) / ripple.fadeMs),
      );
      writeRipple(
        this.rippleData,
        i,
        ripple,
        now - ripple.startedAt,
        ripple.opacity + (ripple.restingOpacity - ripple.opacity) * faded,
        ripple.replay,
      );
    });
    this.drawRipples(gpu, view, widthPx, ripples.length);
  }

  /** Copies the rested ripples touching `area` into the scratch buffer. */
  private collectRipples(area: Rect, from: number, to: number): number {
    const source = this.restedRipples;
    const stroke = this.rippleStyle.strokeWidth;
    let count = 0;
    for (let i = from; i < to; i++) {
      const at = i * FLOATS_PER_RIPPLE;
      const reach = source[at + 2] + stroke;
      if (
        source[at] + reach < area.x ||
        source[at + 1] + reach < area.y ||
        source[at] - reach > area.x + area.w ||
        source[at + 1] - reach > area.y + area.h
      ) {
        continue;
      }
      this.rippleData = grown(this.rippleData, (count + 1) * FLOATS_PER_RIPPLE);
      this.rippleData.set(
        source.subarray(at, at + FLOATS_PER_RIPPLE),
        count++ * FLOATS_PER_RIPPLE,
      );
    }
    return count;
  }

  private drawRestedRipples(
    gpu: Gpu,
    area: Rect,
    widthPx: number,
    from: number,
    to: number,
  ): void {
    this.drawRipples(gpu, area, widthPx, this.collectRipples(area, from, to));
  }

  private drawRipples(
    gpu: Gpu,
    view: Rect,
    widthPx: number,
    count: number,
  ): void {
    if (count === 0) return;
    const { gl, ripple } = gpu;
    gl.useProgram(ripple.program);
    gl.bindVertexArray(gpu.rippleVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gpu.rippleBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      this.rippleData.subarray(0, count * FLOATS_PER_RIPPLE),
      gl.STREAM_DRAW,
    );
    gl.uniform4f(ripple.uniform("uView"), view.x, view.y, view.w, view.h);
    gl.uniform1f(ripple.uniform("uPx"), view.w / widthPx);
    gl.uniform1f(ripple.uniform("uStroke"), this.rippleStyle.strokeWidth);
    gl.uniform1i(ripple.uniform("uRings"), Math.max(1, this.rippleStyle.rings));
    gl.uniform1f(ripple.uniform("uRingDelay"), this.rippleStyle.ringDelayMs);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  // --- Cursors ---------------------------------------------------------------

  private drawCursors(
    gpu: Gpu,
    view: Rect,
    scale: number,
    cursors: readonly InkCursor[],
  ): void {
    if (cursors.length === 0) return;
    const { gl, sprite } = gpu;
    this.sprites.setScale(scale);
    this.spriteData = grown(this.spriteData, cursors.length * 8);
    cursors.forEach((cursor, i) => {
      const cell = this.sprites.get(cursor.type, cursor.color);
      this.spriteData.set(
        [
          cursor.x + cell.offsetX,
          cursor.y + cell.offsetY,
          SPRITE_PX,
          cursor.opacity,
          cell.u,
          cell.v,
          cell.size,
          cell.size,
        ],
        i * 8,
      );
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gpu.spriteTexture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    for (const { x, y, source } of this.sprites.takeUploads()) {
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        x,
        y,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        source,
      );
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.useProgram(sprite.program);
    gl.bindVertexArray(gpu.spriteVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gpu.spriteBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      this.spriteData.subarray(0, cursors.length * 8),
      gl.STREAM_DRAW,
    );
    gl.uniform1i(sprite.uniform("uTexture"), 0);
    gl.uniform4f(sprite.uniform("uView"), view.x, view.y, view.w, view.h);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cursors.length);
  }

  // --- GPU lifetime ----------------------------------------------------------

  /** At an exact zoom, lands tile texels on screen pixels so ink isn't blurred
   * by a fraction of a pixel of scroll. */
  private alignedView(view: Rect, scale: number, level: number): Rect {
    const exact = this.pixelRatio * 2 ** level;
    if (Math.abs(scale / exact - 1) > 1e-4) return view;
    return {
      x: Math.round(view.x * exact) / exact,
      y: Math.round(view.y * exact) / exact,
      w: this.canvas.width / exact,
      h: this.canvas.height / exact,
    };
  }

  private adjustBudget(now: number): void {
    const elapsed = now - this.lastRenderAt;
    this.lastRenderAt = now;
    if (!this.bakedLastFrame) return;
    this.budget =
      elapsed > SLOW_FRAME_MS
        ? Math.max(MIN_BUDGET, this.budget * 0.6)
        : Math.min(MAX_BUDGET, this.budget * 1.1);
  }

  private handleLost = (event: Event) => {
    // Without this the browser never offers the context back.
    event.preventDefault();
    this.gpu = null;
    this.tiles.clear();
    this.spareSurfaces = [];
    this.sprites.clear();
    this.lastFrameKey = "";
  };

  private handleRestored = () => {
    const gl = this.canvas.getContext("webgl2");
    try {
      if (!gl) throw new Error("no context");
      this.gpu = createGpu(gl);
    } catch (error) {
      console.warn("[InkCanvas] could not restore the GPU context:", error);
      this.failed = true;
      this.options.onFailure?.();
      return;
    }
    this.dirtyPoints = { from: 0, to: this.allocator.extent };
    const rows = this.table.length / (TABLE_WIDTH * 4);
    for (let row = 0; row < rows; row++) this.dirtyRows.add(row);
  };
}

function writeRipple(
  target: Float32Array,
  index: number,
  ripple: InkRipple,
  sinceMs: number,
  opacity: number,
  replay: boolean,
): void {
  const at = index * FLOATS_PER_RIPPLE;
  target[at] = ripple.x;
  target[at + 1] = ripple.y;
  target[at + 2] = ripple.outerRadius;
  target[at + 3] = ripple.coreRadius;
  target[at + 4] = ripple.color[0];
  target[at + 5] = ripple.color[1];
  target[at + 6] = ripple.color[2];
  target[at + 7] = opacity;
  target[at + 8] = sinceMs;
  target[at + 9] = ripple.velocity;
  target[at + 10] = replay ? 1 : 0;
  target[at + 11] = 0;
}

/** How far a stroke's ink can land from its points. */
function reachOf(style: InkStyle): number {
  return style.width / 2 + (style.plate?.growth ?? 0) + REACH_PAD_PX;
}

function boundsOf(chunkBounds: Float32Array, reach: number): Rect {
  if (chunkBounds.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < chunkBounds.length; i += 4) {
    minX = Math.min(minX, chunkBounds[i]);
    minY = Math.min(minY, chunkBounds[i + 1]);
    maxX = Math.max(maxX, chunkBounds[i + 2]);
    maxY = Math.max(maxY, chunkBounds[i + 3]);
  }
  return {
    x: minX - reach,
    y: minY - reach,
    w: maxX - minX + reach * 2,
    h: maxY - minY + reach * 2,
  };
}

function union(a: Rect | null, b: Rect): Rect {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** Flips GPU rows top to bottom and undoes the premultiplied alpha. */
function toImageData(pixels: Uint8Array, size: number): ImageData {
  const image = new ImageData(size, size);
  for (let row = 0; row < size; row++) {
    let from = (size - 1 - row) * size * 4;
    let to = row * size * 4;
    for (let col = 0; col < size; col++, from += 4, to += 4) {
      const alpha = pixels[from + 3];
      if (alpha === 0) continue;
      image.data[to] = Math.min(255, (pixels[from] * 255) / alpha);
      image.data[to + 1] = Math.min(255, (pixels[from + 1] * 255) / alpha);
      image.data[to + 2] = Math.min(255, (pixels[from + 2] * 255) / alpha);
      image.data[to + 3] = alpha;
    }
  }
  return image;
}
