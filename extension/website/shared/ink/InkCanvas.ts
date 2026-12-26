// ABOUTME: WebGL2 renderer that keeps every trail on the page at a flat cost per frame.
// ABOUTME: Ink that has dried is drawn once into map-style tiles; only fresh ink is drawn each frame.

import {
  MAX_NEARBY_PX,
  WORDS_PER_POINT,
  buildInkGeometry,
  type InkGeometryOptions,
  type InkPieces,
  type Point,
} from "./inkGeometry";
import { InkTimeline, MAX_TRAIT, TRAITS, type Touch } from "./inkTimeline";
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
  MAX_WIDTH_SCALE,
  POINTS_WIDTH,
  SEGMENT_AT_TIP,
  SLOTS_PER_ROW,
  TABLE_WIDTH,
  TEXELS_PER_SLOT,
  WORDS_PER_SEGMENT,
} from "./inkShaders";
import {
  createDepth,
  createGpu,
  createSurface,
  deleteSurface,
  growPoints,
  type Gpu,
  type Program,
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
  /** Strokes with ink still wet, drawn every frame. */
  moving: number;
  points: number;
  tiles: number;
  tilesDrawn: number;
  /** Megabytes of GPU memory held by tiles and geometry. */
  megabytes: number;
}

export interface InkCanvasOptions {
  /** Use WebGL even when the browser says it would run in software. */
  allowSoftware?: boolean;
  /** The GPU context was lost and the browser could not bring it back. */
  onFailure?: () => void;
  /** Points kept for redrawing at other zooms. Past this, the oldest trails stay
   * only as the pixels already drawn. */
  maxPoints?: number;
}

interface Slot {
  first: number;
  count: number;
  capacity: number;
  pieces: InkPieces;
  options: InkGeometryOptions;
  tone: InkTone;
  style: InkStyle;
}

/** One drawing of a tile's ink. */
interface InkLayer {
  surface: Surface | null;
  /** Which stroke is on top of each pixel. Only kept while on screen. */
  depth: WebGLTexture | null;
  /** How much of the ink is in here already. */
  count: number;
  /** Pieces drawn, and how many of them have been drawn again since. */
  drawn: number;
  stale: number;
}

interface Tile {
  id: TileId;
  area: Rect;
  ink: InkLayer;
  /** The drawing `ink` took over from, fading out. */
  before: { layer: InkLayer; since: number } | null;
  /** A clean drawing being made, to take over from `ink`. */
  next: InkLayer | null;
  ripples: Surface | null;
  rippleCount: number;
  usedAt: number;
  /** Last frame it was on screen. */
  seenAt: number;
  /** Drawn before the last change to all dry ink; shown until redrawn. */
  epoch: number;
}

interface LiveRipple extends InkRipple {
  startedAt: number;
  openAt: number;
  /** Replays over a ring already on the page, fading as it reaches it. */
  replay: boolean;
}

const FLOATS_PER_SLOT = TEXELS_PER_SLOT * 4;
const DEFAULT_MAX_POINTS = 8_000_000;

const OVERVIEW_TILES = 12;
const MIN_TILES = 64;
const MAX_TILES = 480;
/** Fixed cost of touching a tile, in segments, for budgeting. */
const TILE_COST = 1_000;
const MIN_BUDGET = 15_000;
const START_BUDGET = 100_000;
const MAX_BUDGET = 400_000;
const SLOW_FRAME_MS = 24;
const SNAPSHOT_PX = 1024;
/** Fresh ink joins the tiles this often. Each time redraws a bit of every tile
 * it crosses. */
const INK_EVERY_MS = 120;
/** A stroke drawn again goes on top, and its old ink below it is taken out by
 * drawing the tile afresh. It happens once this share of a tile is old, and
 * eases in, so neither shows. */
const STALE_SHARE = 0.04;
const MIN_STALE = 4;
const REFRESH_FADE_MS = 1000;
/** Extra reach around a stroke's points: ink wobble and antialiasing. */
const REACH_PAD_PX = 2.5;
/** Rings opening at once. Each covers a lot of pixels, so past this the oldest
 * go straight to where they end up. */
const MAX_OPENING_RIPPLES = 400;
/** Ink fainter than this is kept at 16 bits per channel. In 8 bits, thousands
 * of very faint strokes over each other round off to flat, wrong colors. */
const FAINT_OPACITY = 0.12;

const emptyLayer = (): InkLayer => ({
  surface: null,
  depth: null,
  count: 0,
  drawn: 0,
  stale: 0,
});

const layersOf = ({ ink, before, next }: Tile): InkLayer[] =>
  [ink, before?.layer, next].filter((layer) => layer != null);

function grown(array: Float32Array, length: number): Float32Array {
  if (array.length >= length) return array;
  const next = new Float32Array(Math.max(length, array.length * 2));
  next.set(array);
  return next;
}

/** 0 to 1 in 16 bits. */
const toWord = (share: number): number =>
  ((share <= 0 ? 0 : share >= 1 ? 1 : share) * 0xffff + 0.5) | 0;

const contextOptions = (allowSoftware: boolean): WebGLContextAttributes => ({
  alpha: true,
  antialias: false,
  depth: true,
  stencil: true,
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

  private readonly timeline = new InkTimeline((index) =>
    this.noteReplaced(index),
  );
  /** Opacity of wet ink, and what it keeps for good once dry. */
  private freshOpacity = 1;
  private lastingOpacity = 1;
  private inkedAt = -Infinity;
  /** Everywhere there has been a stroke. */
  private inkArea: Rect | null = null;
  private maxReach = 0;

  private rippleStyle: RippleStyle = {
    rings: 1,
    ringDelayMs: 0,
    strokeWidth: 1,
  };
  private restedRipples: Float32Array = new Float32Array(
    FLOATS_PER_RIPPLE * 64,
  );
  private restedRippleTotal = 0;
  private liveRipples: LiveRipple[] = [];

  private tiles = new Map<string, Tile>();
  private spareSurfaces: Surface[] = [];
  private spareDepths: WebGLTexture[] = [];
  /** A tile is easing from one drawing to the next, or waiting for one. */
  private refreshing = false;
  private epoch = 0;
  /** Some finished ink is too faint for 8-bit tiles. */
  private faint = false;
  private frameNumber = 0;
  private budget = START_BUDGET;
  private bakedLastFrame = false;
  private lastRenderAt = 0;

  private shownCursors: readonly InkCursor[] = [];
  private shownAt = 0;

  /** Segments collected for the next draw. */
  private segments = new Uint32Array(WORDS_PER_SEGMENT * 4096);
  private segmentCount = 0;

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
    this.canvas.removeEventListener(
      "webglcontextrestored",
      this.handleRestored,
    );
    // Browsers allow about 16 live contexts, and a removed canvas keeps its own
    // until it is collected, so give it back now.
    this.gpu?.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.gpu = null;
    this.tiles.clear();
    this.spareSurfaces = [];
    this.spareDepths = [];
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
    this.maxReach = 0;
    this.slots.forEach((stroke, slot) => {
      if (!stroke) return;
      stroke.style = styleOf(stroke.tone);
      this.maxReach = Math.max(this.maxReach, reachOf(stroke.style));
      this.writeStyle(slot, stroke.style);
    });
    this.epoch++;
    this.lastFrameKey = "";
  }

  /** How visible ink is when fresh, and what it keeps once dry. The page keeps
   * its old look until each tile is redrawn. */
  setOpacity(fresh: number, lasting: number): void {
    if (fresh === this.freshOpacity && lasting === this.lastingOpacity) return;
    if (lasting !== this.lastingOpacity) this.epoch++;
    this.freshOpacity = fresh;
    this.lastingOpacity = lasting;
    this.timeline.setLasting(fresh > 0 ? Math.min(1, lasting / fresh) : 1);
    this.noteFaintInk(lasting);
    this.lastFrameKey = "";
  }

  /** Makes room for this many points up front, so memory doesn't have to grow
   * while trails are playing. */
  reserve(points: number): void {
    const { maxPoints = DEFAULT_MAX_POINTS } = this.options;
    this.ensurePoints(Math.min(points, maxPoints));
  }

  /** Adds a stroke. Nothing shows until it is traced or laid. */
  addStroke(
    points: readonly Point[],
    tone: InkTone,
    options: InkGeometryOptions = {},
  ): number {
    const slot = this.freeSlots.pop() ?? this.slots.length;
    this.slots[slot] = null;
    this.ensureTable(slot);
    this.placeStroke(slot, points, tone, options);
    return slot;
  }

  /** Gives a stroke more points on its end. */
  growStroke(
    slot: number,
    points: readonly Point[],
    options: InkGeometryOptions,
  ): void {
    const existing = this.slots[slot];
    if (existing) this.placeStroke(slot, points, existing.tone, options);
  }

  /** False once a stroke gave up its geometry to make room. Its ink stays. */
  hasStroke(slot: number): boolean {
    return Boolean(this.slots[slot]);
  }

  removeStroke(slot: number): void {
    const existing = this.slots[slot];
    if (!existing) return;
    const bounds = strokeBounds(existing.pieces, reachOf(existing.style));
    this.timeline.removeStroke(slot);
    this.allocator.release(existing.first, existing.capacity);
    this.slots[slot] = null;
    this.freeSlots.push(slot);
    this.dropTiles(bounds);
  }

  removeAllStrokes(): void {
    this.slots = [];
    this.freeSlots = [];
    this.allocator.reset();
    this.dirtyPoints = { from: Infinity, to: 0 };
    this.timeline.clear();
    this.inkArea = null;
    this.dropTiles();
  }

  /** Draws a stroke again from its beginning, over whatever is there. */
  beginStroke(slot: number): void {
    this.timeline.begin(slot);
    this.setDryEnd(slot, 1);
  }

  /** Moves the tip of a stroke along to `progress`, where it was at `now`. */
  traceStroke(
    slot: number,
    progress: number,
    now: number,
    durationMs: number,
    touch?: Touch,
    arriving?: boolean,
  ): void {
    this.timeline.trace(slot, progress, now, durationMs, touch, arriving);
  }

  /** The stroke ends where its tip is. */
  finishStroke(slot: number, now: number): void {
    this.timeline.finish(slot, now);
    this.setDryEnd(slot, this.timeline.tipOf(slot).progress);
  }

  piecesOf(slot: number): InkPieces | null {
    return this.slots[slot]?.pieces ?? null;
  }

  /** Puts a piece of a stroke on the page, dry, over the ink already there. */
  layPiece(slot: number, piece: number): void {
    this.timeline.lay(slot, piece);
  }

  /** While older ink is still being laid, keeps newer ink waiting on top. */
  holdInk(holding: boolean): void {
    this.timeline.holding = holding;
  }

  /** Takes in what was traced since the last frame, and dries what is due.
   * `now` is on the same clock as the tracing. */
  advanceInk(now: number): void {
    const due = now - this.inkedAt >= INK_EVERY_MS || now < this.inkedAt;
    if (due) this.inkedAt = now;
    this.timeline.advance(now, due);
    const left = due ? this.timeline.compact() : null;
    if (!left) return;
    for (const tile of this.tiles.values()) {
      for (const layer of layersOf(tile)) layer.count = left(layer.count);
    }
  }

  /**
   * Stretches everything on the page from its top left corner, for ink that
   * outlives the data it was drawn from when the window changes size.
   */
  stretch(scaleX: number, scaleY: number): void {
    const floats = new Float32Array(this.pointWords.buffer);
    this.inkArea = null;
    for (const stroke of this.slots) {
      if (!stroke) continue;
      const end = stroke.first + stroke.count;
      for (let point = stroke.first; point < end; point++) {
        floats[point * WORDS_PER_POINT] *= scaleX;
        floats[point * WORDS_PER_POINT + 1] *= scaleY;
      }
      const { bounds } = stroke.pieces;
      for (let i = 0; i < bounds.length; i += 2) {
        bounds[i] *= scaleX;
        bounds[i + 1] *= scaleY;
      }
      this.inkArea = union(this.inkArea, strokeBounds(stroke.pieces, 0));
    }
    this.dirtyPoints = { from: 0, to: this.allocator.extent };
    this.timeline.refreshBounds();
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

  render(frame: InkFrame, now: number): void {
    const gpu = this.gpu;
    if (!gpu || this.failed || this.cssWidth === 0) return;
    this.frameNumber++;
    this.retireRipples(now);
    this.adjustBudget(now);

    const scale = this.canvas.width / frame.view.w;
    const level = levelForScale(scale, this.pixelRatio);
    const view = this.alignedView(frame.view, scale, level);
    const cursors = frame.cursors ?? [];

    // Nothing moved and nothing is waiting: the last frame still stands.
    const { wet, inkCount } = this.timeline;
    const idle =
      wet.length === 0 &&
      !this.refreshing &&
      this.liveRipples.length === 0 &&
      cursors.length === 0;
    const frameKey = idle
      ? `${view.x},${view.y},${view.w},${view.h}|${inkCount}|${this.restedRippleTotal}|${this.tiles.size}`
      : "";
    if (idle && frameKey === this.lastFrameKey) return;

    this.writeTips();
    this.uploadPoints(gpu);
    this.uploadTable(gpu);

    const visible = tilesCovering(view, level, this.pixelRatio);
    const spent = this.bakeTiles(gpu, view, visible, level, now);

    this.drawLight(gpu, view, visible, now);
    const { gl } = gpu;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (gpu.light && this.hasRipples()) {
      this.copyTexture(gpu, gpu.light.texture, view, view, view, true);
    }
    this.copyInkTiles(gpu, view, visible, now);
    this.drawWet(gpu, view, this.canvas.width, this.canvas.height);
    this.drawCursors(gpu, view, scale, cursors);

    this.shownCursors = cursors;
    this.shownAt = now;
    this.bakedLastFrame = spent > 0;
    this.lastFrameKey = spent > 0 ? "" : frameKey;
    this.evictTiles(visible.length);
  }

  /** Whether another frame would change anything on its own. */
  get isSettled(): boolean {
    return (
      this.timeline.wet.length === 0 &&
      this.liveRipples.length === 0 &&
      this.lastFrameKey !== ""
    );
  }

  get stats(): InkStats {
    const tiles = [...this.tiles.values()];
    const surfaces = [
      ...this.spareSurfaces,
      ...tiles.flatMap((tile) => [
        tile.ripples,
        ...layersOf(tile).map(({ surface }) => surface),
      ]),
    ];
    const depths = tiles.flatMap(layersOf).filter(({ depth }) => depth).length;
    const tileBytes = surfaces.reduce(
      (sum, surface) =>
        surface ? sum + TILE_PX * TILE_PX * (surface.precise ? 8 : 4) : sum,
      0,
    );
    const geometryBytes = (this.gpu?.pointRows ?? 0) * POINTS_WIDTH * 16;
    return {
      strokes: this.slots.length - this.freeSlots.length,
      moving: new Set(this.timeline.wet.map(({ slot }) => slot)).size,
      points: this.allocator.extent,
      tiles: this.tiles.size,
      tilesDrawn: this.tilesDrawnTotal,
      megabytes:
        (tileBytes +
          (depths + this.spareDepths.length) * TILE_PX * TILE_PX * 4 +
          geometryBytes) /
        1e6,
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
    this.writeTips();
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
      gl.DEPTH24_STENCIL8,
      SNAPSHOT_PX,
      SNAPSHOT_PX,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, color.framebuffer);
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      gl.DEPTH_STENCIL_ATTACHMENT,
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
        this.drawRestedRipples(
          gpu,
          area,
          SNAPSHOT_PX,
          0,
          this.restedRippleTotal,
        );
        this.drawLiveRipples(gpu, area, SNAPSHOT_PX, this.shownAt);
        gl.bindFramebuffer(gl.FRAMEBUFFER, color.framebuffer);
        gl.clearColor(0, 0, 0, 0);
        gl.depthMask(true);
        gl.clear(
          gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT,
        );
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        this.copyTexture(gpu, light.texture, area, area, area, true);
        this.collectInk(area, 0);
        this.drawSegments(gpu, area, SNAPSHOT_PX, SNAPSHOT_PX);
        this.drawWet(gpu, area, SNAPSHOT_PX, SNAPSHOT_PX);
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

  private placeStroke(
    slot: number,
    points: readonly Point[],
    tone: InkTone,
    options: InkGeometryOptions,
  ): void {
    const style = this.styleOf(tone);
    const geometry = buildInkGeometry(points, {
      ...options,
      nearPx: Math.min(MAX_NEARBY_PX, reachOf(style) * 2),
    });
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

    const { pieces } = geometry;
    this.slots[slot] = {
      first,
      count: geometry.count,
      capacity,
      pieces,
      options,
      tone,
      style,
    };
    this.timeline.setStroke(slot, pieces);
    this.inkArea = union(this.inkArea, strokeBounds(pieces, 0));
    this.maxReach = Math.max(this.maxReach, reachOf(style));
    this.table.set([first, geometry.count], slot * FLOATS_PER_SLOT);
    this.setDryEnd(slot, 1);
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
    this.table.set([style.alpha, plate?.opacity ?? 0], base + 14);
    this.markSlotDirty(slot);
  }

  /** Where dry ink of this stroke ends, for one that stopped partway. */
  private setDryEnd(slot: number, progress: number): void {
    const at = slot * FLOATS_PER_SLOT + 13;
    if (this.table[at] === progress) return;
    this.table[at] = progress;
    this.markSlotDirty(slot);
  }

  /** Tells the GPU how far each stroke with wet ink has come. */
  private writeTips(): void {
    const slots = new Set<number>();
    for (const { slot } of this.timeline.wet) slots.add(slot);
    for (const slot of slots) {
      const base = slot * FLOATS_PER_SLOT;
      const { progress, taper } = this.timeline.tipOf(slot);
      this.table[base + 3] = progress;
      this.table[base + 12] = taper;
      this.markSlotDirty(slot);
    }
  }

  /** Past the memory limit the oldest strokes give up their geometry. Their ink
   * stays wherever a tile already holds it. */
  private makeRoom(points: number): void {
    const limit = this.options.maxPoints ?? DEFAULT_MAX_POINTS;
    if (this.allocator.extent + points <= limit) return;
    const { timeline } = this;
    const wet = new Set(timeline.wet.map(({ slot }) => slot));
    let freed = 0;
    for (let i = 0; i < timeline.inkCount && freed < limit / 20; i++) {
      const slot = timeline.slots[i];
      const stroke = slot >= 0 && !wet.has(slot) ? this.slots[slot] : null;
      if (!stroke) continue;
      freed += stroke.capacity;
      timeline.removeStroke(slot);
      this.allocator.release(stroke.first, stroke.capacity);
      // Its slot isn't used again: whoever added it may still ask for it.
      this.slots[slot] = null;
    }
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

  // --- Segments --------------------------------------------------------------

  private addPiece(
    stroke: Slot,
    piece: number,
    opacityStart: number,
    opacityEnd: number,
    widthStart: number,
    widthEnd: number,
    flags: number,
  ): void {
    const { firsts } = stroke.pieces;
    const from = firsts[piece];
    const count = firsts[piece + 1] - from;
    const needed = (this.segmentCount + count) * WORDS_PER_SEGMENT;
    if (this.segments.length < needed) {
      const next = new Uint32Array(Math.max(needed, this.segments.length * 2));
      next.set(this.segments);
      this.segments = next;
    }
    // Runs for every wet segment on every frame.
    const { segments } = this;
    const first = stroke.first + from;
    let opacity = toWord(opacityStart);
    let width = toWord(widthStart / MAX_WIDTH_SCALE);
    let word = this.segmentCount * WORDS_PER_SEGMENT;
    for (let i = 0; i < count; i++) {
      const share = (i + 1) / count;
      const nextOpacity = toWord(
        opacityStart + (opacityEnd - opacityStart) * share,
      );
      const nextWidth = toWord(
        (widthStart + (widthEnd - widthStart) * share) / MAX_WIDTH_SCALE,
      );
      segments[word] = (first + i) | flags;
      segments[word + 1] = opacity | (nextOpacity << 16);
      segments[word + 2] = width | (nextWidth << 16);
      word += WORDS_PER_SEGMENT;
      opacity = nextOpacity;
      width = nextWidth;
    }
    this.segmentCount += count;
  }

  /** Collects the dry ink touching `area`, in the order it was drawn, until
   * there are `most` segments. Returns the place it got to and how many pieces
   * it took. */
  private collectInk(
    area: Rect,
    from: number,
    most = Infinity,
  ): { to: number; pieces: number } {
    this.segmentCount = 0;
    const { bounds, slots, pieces, traits, inkCount } = this.timeline;
    const reach = this.maxReach;
    const left = area.x - reach;
    const top = area.y - reach;
    const right = area.x + area.w + reach;
    const bottom = area.y + area.h + reach;
    const strength = (MAX_TRAIT / 0xffff) * this.lastingOpacity;
    const width = MAX_TRAIT / 0xffff;
    let taken = 0;
    let i = from;
    for (; i < inkCount && this.segmentCount < most; i++) {
      const at = i * 4;
      if (
        bounds[at] > right ||
        bounds[at + 1] > bottom ||
        bounds[at + 2] < left ||
        bounds[at + 3] < top
      ) {
        continue;
      }
      const slot = slots[i];
      const stroke = slot >= 0 ? this.slots[slot] : null;
      if (!stroke) continue;
      const trait = i * TRAITS;
      this.addPiece(
        stroke,
        pieces[i],
        traits[trait] * strength,
        traits[trait + 2] * strength,
        traits[trait + 1] * width,
        traits[trait + 3] * width,
        0,
      );
      taken++;
    }
    return { to: i, pieces: taken };
  }

  /**
   * Draws the collected segments into the bound framebuffer. Over a stroke's
   * own ink they add nothing; `overOwn` draws only there, and only what the
   * ink doesn't already show, using the segments drawn just before.
   */
  private drawSegments(
    gpu: Gpu,
    view: Rect,
    widthPx: number,
    heightPx: number,
    { overOwn = false } = {},
  ): void {
    if (this.segmentCount === 0) return;
    const { gl, stroke } = gpu;
    gl.useProgram(stroke.program);
    gl.bindVertexArray(gpu.segmentVao);
    if (!overOwn) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.segmentBuffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        this.segments,
        gl.STREAM_DRAW,
        0,
        this.segmentCount * WORDS_PER_SEGMENT,
      );
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gpu.points);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gpu.table);
    gl.uniform1i(stroke.uniform("uPoints"), 0);
    gl.uniform1i(stroke.uniform("uTable"), 1);
    gl.uniform4f(stroke.uniform("uView"), view.x, view.y, view.w, view.h);
    gl.uniform1f(stroke.uniform("uPx"), view.w / widthPx);
    gl.uniform1f(stroke.uniform("uHeight"), heightPx);
    // Where a stroke covers its own rim, painting again comes out a little too
    // dark and leaving it a little too pale. They are equally far off here.
    gl.uniform1f(stroke.uniform("uWhole"), 1 / (2 - this.lastingOpacity));
    gl.uniform1f(stroke.uniform("uUnder"), overOwn ? this.lastingOpacity : 0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(overOwn ? gl.EQUAL : gl.NOTEQUAL);
    gl.depthMask(!overOwn);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.segmentCount);
    gl.depthMask(true);
    gl.disable(gl.DEPTH_TEST);
  }

  private drawWet(
    gpu: Gpu,
    view: Rect,
    widthPx: number,
    heightPx: number,
  ): void {
    this.segmentCount = 0;
    const { timeline, freshOpacity } = this;
    for (const wet of timeline.wet) {
      const stroke = this.slots[wet.slot];
      if (!stroke) continue;
      const [start, end] = timeline.opacityOf(wet);
      this.addPiece(
        stroke,
        wet.piece,
        start * freshOpacity,
        end * freshOpacity,
        wet.start.width,
        wet.end.width,
        timeline.isLatestPass(wet) ? SEGMENT_AT_TIP : 0,
      );
    }
    const { gl } = gpu;
    gl.enable(gl.STENCIL_TEST);
    gl.stencilFunc(gl.ALWAYS, 1, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    this.drawSegments(gpu, view, widthPx, heightPx);
    if (this.lastingOpacity < freshOpacity) {
      // Only where no other wet ink landed: there, what is on top is what this
      // stroke ran over.
      gl.stencilFunc(gl.EQUAL, 0, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      this.drawSegments(gpu, view, widthPx, heightPx, { overOwn: true });
    }
    gl.disable(gl.STENCIL_TEST);
  }

  // --- Tiles -----------------------------------------------------------------

  /** Brings the tiles this view needs up to date, spending at most the frame's
   * budget on new ones. Returns the vertices spent. */
  private bakeTiles(
    gpu: Gpu,
    view: Rect,
    visible: TileId[],
    level: number,
    now: number,
  ): number {
    let spent = 0;
    this.refreshing = false;
    if (this.timeline.inkCount === 0 && this.restedRippleTotal === 0) {
      return spent;
    }

    const missing: TileId[] = [];
    for (const id of visible) {
      const tile = this.tiles.get(tileKey(id));
      if (tile) tile.seenAt = this.frameNumber;
      if (tile?.epoch === this.epoch) spent += this.updateTile(gpu, tile);
      else missing.push(id);
    }
    let baked = 0;
    for (const id of missing) {
      if (baked > 0 && spent >= this.budget) break;
      const tile = this.addTile(id);
      tile.seenAt = this.frameNumber;
      spent += this.updateTile(gpu, tile);
      baked++;
    }
    // Whatever stands in for a missing tile has to be current too.
    for (const id of missing.slice(baked)) {
      for (const tile of this.standIns(id)) {
        if (tile.epoch === this.epoch) spent += this.updateTile(gpu, tile);
      }
    }
    if (baked < missing.length) return spent;
    spent += this.refreshTiles(gpu, visible, now, this.budget / 4);

    // Time left over goes to what the view may need next: the whole canvas at
    // low detail, then the area just outside the view.
    const area = this.inkArea;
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
      if (around)
        upcoming.push(...tilesCovering(around, level, this.pixelRatio));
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

  private isCurrent(tile: Tile): boolean {
    return (
      tile.epoch === this.epoch &&
      layersOf(tile).every(
        (layer) => layer === tile.next || layer.count >= this.timeline.inkCount,
      ) &&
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
      ink: emptyLayer(),
      before: null,
      next: null,
      ripples: null,
      rippleCount: 0,
      usedAt: this.frameNumber,
      seenAt: 0,
      epoch: this.epoch,
    };
    this.tiles.set(key, tile);
    return tile;
  }

  /** Draws into a tile whatever dried since it was last drawn. */
  private updateTile(gpu: Gpu, tile: Tile): number {
    tile.usedAt = this.frameNumber;
    if (this.isCurrent(tile)) return 0;
    const { gl } = gpu;
    let cost = 0;
    cost += this.updateLayer(gpu, tile.area, tile.ink);
    if (tile.before) {
      cost += this.updateLayer(gpu, tile.area, tile.before.layer);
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

  /** Brings one drawing of a tile up to date, or `most` segments closer. */
  private updateLayer(
    gpu: Gpu,
    area: Rect,
    layer: InkLayer,
    most?: number,
  ): number {
    if (layer.count >= this.timeline.inkCount) return 0;
    const { to, pieces } = this.collectInk(area, layer.count, most);
    layer.count = to;
    layer.drawn += pieces;
    if (pieces === 0) return 0;
    const { gl } = gpu;
    const freshInk = !layer.surface;
    const freshDepth = !layer.depth;
    layer.surface ??= this.takeSurface(gpu);
    layer.depth ??=
      this.spareDepths.pop() ?? createDepth(gpu, TILE_PX, TILE_PX);
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.surface.framebuffer);
    if (freshInk || freshDepth) {
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.DEPTH_ATTACHMENT,
        gl.TEXTURE_2D,
        layer.depth,
        0,
      );
    }
    gl.viewport(0, 0, TILE_PX, TILE_PX);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    const clears =
      (freshInk ? gl.COLOR_BUFFER_BIT : 0) |
      (freshDepth ? gl.DEPTH_BUFFER_BIT : 0);
    if (clears) gl.clear(clears);
    this.drawSegments(gpu, area, TILE_PX, TILE_PX);
    this.tilesDrawnTotal++;
    return TILE_COST + this.segmentCount;
  }

  /** Takes note that a piece of ink was drawn again further up. */
  private noteReplaced(index: number): void {
    const { bounds } = this.timeline;
    const at = index * 4;
    const reach = this.maxReach;
    for (const tile of this.tiles.values()) {
      const { x, y, w, h } = tile.area;
      if (
        bounds[at] - reach > x + w ||
        bounds[at + 1] - reach > y + h ||
        bounds[at + 2] + reach < x ||
        bounds[at + 3] + reach < y
      ) {
        continue;
      }
      for (const layer of layersOf(tile)) {
        if (layer.count > index) layer.stale++;
      }
    }
  }

  private isStale({ stale, drawn }: InkLayer): boolean {
    return stale >= Math.max(MIN_STALE, drawn * STALE_SHARE);
  }

  /** Redraws tiles without the ink that was drawn again since, one at a time. */
  private refreshTiles(
    gpu: Gpu,
    visible: TileId[],
    now: number,
    most: number,
  ): number {
    const tiles = visible.flatMap((id) => this.tiles.get(tileKey(id)) ?? []);
    for (const tile of tiles) {
      if (tile.before && Math.abs(now - tile.before.since) >= REFRESH_FADE_MS) {
        this.releaseLayer(tile.before.layer);
        tile.before = null;
      }
    }
    const due = tiles.filter((tile) => !tile.before && this.isStale(tile.ink));
    this.refreshing =
      due.length > 0 || tiles.some(({ before }) => before !== null);
    const tile = due.find(({ next }) => next) ?? due[0];
    if (!tile) return 0;
    tile.next ??= emptyLayer();
    const cost = this.updateLayer(gpu, tile.area, tile.next, most);
    if (tile.next.count < this.timeline.inkCount) return cost;
    if (tile.ink.surface && tile.next.surface) {
      tile.before = { layer: tile.ink, since: now };
    } else {
      this.releaseLayer(tile.ink);
    }
    tile.ink = tile.next;
    tile.next = null;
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

  /** Every tile standing in for the visible ones, with the area it fills. */
  private *tilesFor(visible: TileId[]): Generator<{ tile: Tile; fill: Rect }> {
    for (const id of visible) {
      const tile = this.tiles.get(tileKey(id));
      const area = tileRect(id, this.pixelRatio);
      for (const source of tile ? [tile] : this.standIns(id)) {
        const own = tileRect(source.id, this.pixelRatio);
        yield { tile: source, fill: own.w < area.w ? own : area };
      }
    }
  }

  private copyRippleTiles(gpu: Gpu, view: Rect, visible: TileId[]): void {
    for (const { tile, fill } of this.tilesFor(visible)) {
      if (!tile.ripples) continue;
      const { texture } = tile.ripples;
      this.copyTexture(gpu, texture, view, fill, tile.area, false);
    }
  }

  private copyInkTiles(
    gpu: Gpu,
    view: Rect,
    visible: TileId[],
    now: number,
  ): void {
    const { gl, tile: program } = gpu;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.ALWAYS);
    gl.depthMask(true);
    for (const { tile, fill } of this.tilesFor(visible)) {
      const { ink, before } = tile;
      if (!ink.surface) continue;
      gl.useProgram(program.program);
      gl.bindVertexArray(gpu.emptyVao);
      const older = before?.layer.surface;
      const fresh = older
        ? Math.min(1, Math.abs(now - before!.since) / REFRESH_FADE_MS)
        : 1;
      const textures: [string, WebGLTexture][] = [
        ["uTexture", ink.surface.texture],
        ["uBefore", older?.texture ?? ink.surface.texture],
        ["uDepth", ink.depth ?? gpu.noDepth],
      ];
      textures.forEach(([name, texture], unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(program.uniform(name), unit);
      });
      gl.uniform1f(program.uniform("uFresh"), fresh);
      gl.uniform1i(program.uniform("uHasDepth"), ink.depth ? 1 : 0);
      placeCopy(gl, program, view, fill, tile.area);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.DEPTH_TEST);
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
    placeCopy(gl, copy, view, fill, covers);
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
    for (const layer of layersOf(tile)) this.releaseLayer(layer);
    if (tile.ripples) this.releaseSurface(tile.ripples);
    this.tiles.delete(key);
  }

  private releaseLayer(layer: InkLayer): void {
    if (layer.surface) this.releaseSurface(layer.surface);
    layer.surface = null;
    this.releaseDepth(layer);
  }

  private releaseDepth(layer: InkLayer): void {
    if (layer.depth) this.spareDepths.push(layer.depth);
    layer.depth = null;
  }

  private releaseSurface(surface: Surface): void {
    if (surface.precise === this.isPrecise) this.spareSurfaces.push(surface);
    else if (this.gpu) deleteSurface(this.gpu, surface);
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
    // Which stroke is on top only matters where wet ink may land on it.
    for (const tile of this.tiles.values()) {
      if (tile.seenAt === this.frameNumber) continue;
      for (const layer of layersOf(tile)) this.releaseDepth(layer);
    }
    const gpu = this.gpu;
    while (gpu && this.spareSurfaces.length > MIN_TILES) {
      deleteSurface(gpu, this.spareSurfaces.pop()!);
    }
    while (gpu && this.spareDepths.length > MIN_TILES / 4) {
      gpu.gl.deleteTexture(this.spareDepths.pop()!);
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
    return createSurface(gpu, {
      width: TILE_PX,
      height: TILE_PX,
      smooth: true,
      precise: this.isPrecise,
    });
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
    this.copyRippleTiles(gpu, view, visible);
    this.drawLiveRipples(gpu, view, width, now);
  }

  private drawLiveRipples(
    gpu: Gpu,
    view: Rect,
    widthPx: number,
    now: number,
  ): void {
    const ripples = this.liveRipples;
    this.rippleData = grown(
      this.rippleData,
      ripples.length * FLOATS_PER_RIPPLE,
    );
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
    this.spareDepths = [];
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

function strokeBounds({ bounds }: InkPieces, reach: number): Rect {
  if (bounds.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < bounds.length; i += 4) {
    minX = Math.min(minX, bounds[i]);
    minY = Math.min(minY, bounds[i + 1]);
    maxX = Math.max(maxX, bounds[i + 2]);
    maxY = Math.max(maxY, bounds[i + 3]);
  }
  return {
    x: minX - reach,
    y: minY - reach,
    w: maxX - minX + reach * 2,
    h: maxY - minY + reach * 2,
  };
}

/** Where a copy of a texture goes. */
function placeCopy(
  gl: WebGL2RenderingContext,
  program: Program,
  view: Rect,
  fill: Rect,
  covers: Rect,
): void {
  for (const [name, { x, y, w, h }] of [
    ["uView", view],
    ["uRect", fill],
    ["uCovers", covers],
  ] as const) {
    gl.uniform4f(program.uniform(name), x, y, w, h);
  }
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
