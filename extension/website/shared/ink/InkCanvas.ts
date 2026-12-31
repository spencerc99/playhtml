// ABOUTME: WebGL2 renderer that keeps every trail on the page at a flat cost per frame.
// ABOUTME: Ink is drawn once into map-style tiles that remember its age; only moving tips are drawn each frame.

import {
  MAX_NEARBY_PX,
  WORDS_PER_POINT,
  buildInkGeometry,
  type InkGeometryOptions,
  type InkPieces,
  type Point,
} from "./inkGeometry";
import {
  INK_FADE,
  SLOW,
  fadeAt,
  type FadeStage,
  type InkFade,
} from "./inkFade";
import {
  InkTimeline,
  MAX_TRAIT,
  TRAITS,
  type InkList,
  type Touch,
} from "./inkTimeline";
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
  POINTS_WIDTH,
  SEGMENT_AT_TIP,
  SLOTS_PER_ROW,
  TABLE_WIDTH,
  TEXELS_PER_SLOT,
  WORDS_PER_SEGMENT,
} from "./inkShaders";
import {
  INK_PIXEL_BYTES,
  canKeepAge,
  createGpu,
  createInkSurface,
  createSurface,
  deleteInkSurface,
  deleteSurface,
  growPoints,
  type Gpu,
  type InkSurface,
  type Program,
} from "./inkGpu";
import { CursorSprites, SPRITE_PX } from "./cursorSprites";
import {
  inkAt,
  surveyTrails,
  type InkSpot,
  type LineOf,
  type TrailAge,
} from "./inkInspect";

/** Each from 0 to 1. */
export type Rgb = readonly [number, number, number];

export type StageColors = Readonly<Record<FadeStage, Rgb>>;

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
  /** Opening the same rings again puts them over their old ones. */
  key: string;
  x: number;
  y: number;
  outerRadius: number;
  coreRadius: number;
  /** Ring growth in page px per ms. */
  velocity: number;
  color: Rgb;
}

export interface RippleStyle {
  rings: number;
  ringDelayMs: number;
  strokeWidth: number;
  opacity: number;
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
  /** Strokes with a tip still drawn every frame. */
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

interface Tile {
  id: TileId;
  area: Rect;
  ink: InkSurface | null;
  /** How much of the ink is in here already, on top and underneath. */
  inkCount: number;
  underCount: number;
  rings: InkSurface | null;
  ringCount: number;
  /** Time in seconds its surfaces keep ages against, and the rates they were
   * kept at. See inkShaders. */
  base: number;
  rates: Rates;
  usedAt: number;
  /** Drawn before the last change to how all ink looks; shown until redrawn. */
  epoch: number;
}

/** Halvings per second, of ink that fades and ink that lingers. */
type Rates = readonly [number, number];

/** What is being drawn into: which part of the page, how big, and the time in
 * seconds it keeps ages against. */
interface Target {
  area: Rect;
  width: number;
  height: number;
  base: number;
  rates: Rates;
}

interface LiveRipple extends InkRipple {
  startedAt: number;
  openAt: number;
  /** When it was made, on the clock ink ages by. */
  madeAt: number;
}

const FLOATS_PER_SLOT = TEXELS_PER_SLOT * 4;
const DEFAULT_MAX_POINTS = 8_000_000;

const OVERVIEW_TILES = 12;
/** Tiles kept for moving back to, visible ones included: twice what's visible,
 * within these limits. Each can take 4 MB. */
const MIN_TILES = 32;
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
/** Extra reach around a stroke's points: ink wobble and antialiasing. */
const REACH_PAD_PX = 2.5;
/** Rings opening at once. Each covers a lot of pixels, so past this the oldest
 * go straight to where they end up. */
const MAX_OPENING_RIPPLES = 400;
/** Once open, a click's rings ease to this share of their strength over
 * RING_EASE_MS, and fade from there like all ink. They are large. */
const RING_STRENGTH = 0.4;
const RING_EASE_MS = 3000;
/** Rings let go of their place in the list once this many were made again. */
const MANY_GONE_RINGS = 1024;
/** Radius of rings that were made again. */
const GONE = -1;
/** A tile brings its ages to the present once the newest ink would be stored
 * as 2 to this power. Half floats end at 16. */
const MAX_HALVINGS = 8;
/** With nothing else going on, a frame is drawn once ink has faded by this much
 * since the last: well below what a screen can show. */
const FADE_STEP = 1 / 1000;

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
  depth: false,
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
    supported = gl !== null && canKeepAge(gl);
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

  private readonly timeline = new InkTimeline();
  private fade: InkFade = INK_FADE;
  private opacity = 1;
  private stageColors: StageColors | null = null;
  /** Milliseconds on the clock ink ages by, which stops when playback does. */
  private inkNow = 0;
  /** When the last ink or ring was put down, on that clock. */
  private newestInk = -Infinity;
  /** How faded that was when last shown. */
  private shownFade = -1;
  private inkedAt = -Infinity;
  /** Everywhere there has been a stroke. */
  private inkArea: Rect | null = null;
  private maxReach = 0;

  private rippleStyle: RippleStyle = {
    rings: 1,
    ringDelayMs: 0,
    strokeWidth: 1,
    opacity: 1,
  };
  private restedRipples: Float32Array = new Float32Array(
    FLOATS_PER_RIPPLE * 64,
  );
  private restedRippleTotal = 0;
  /** Where each click's rings are among them. */
  private ringPlaces = new Map<string, number>();
  private liveRipples: LiveRipple[] = [];

  private tiles = new Map<string, Tile>();
  private spareSurfaces: InkSurface[] = [];
  private epoch = 0;
  private frameNumber = 0;
  private budget = START_BUDGET;
  private bakedLastFrame = false;
  private lastRenderAt = 0;

  private shownCursors: readonly InkCursor[] = [];
  private shownAt = 0;

  /** Segments collected for the next draw. */
  private segments = new Uint32Array(WORDS_PER_SEGMENT * 4096);
  private segmentTimes = new Float32Array(this.segments.buffer);
  private segmentCount = 0;

  private sprites = new CursorSprites();
  private spriteData: Float32Array = new Float32Array(8 * 32);
  /** Rings collected for the next draw. */
  private rippleData: Float32Array = new Float32Array(FLOATS_PER_RIPPLE * 32);
  private rippleCount = 0;

  private cssWidth = 0;
  private cssHeight = 0;
  private pixelRatio = 1;
  /** The widest and tallest the GPU can draw, in device px. */
  private readonly maxSize: number;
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
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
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
  }

  /** Canvas size in CSS px, and device px per CSS px. A canvas too big for the
   * GPU at that ratio is drawn less sharply, as past its limit nothing shows. */
  resize(cssWidth: number, cssHeight: number, deviceRatio: number): void {
    const longest = Math.max(1, cssWidth, cssHeight);
    const pixelRatio = Math.min(deviceRatio, this.maxSize / longest);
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

  /** How visible ink is when fresh. */
  setOpacity(opacity: number): void {
    this.opacity = opacity;
    this.lastFrameKey = "";
  }

  /** How ink fades. A change shows at once, except to the half-life, which each
   * tile takes on as it is redrawn. */
  setFade(fade: InkFade): void {
    if (fade.halfLifeMs !== this.fade.halfLifeMs) this.epoch++;
    this.fade = fade;
    this.lastFrameKey = "";
  }

  /** Paints trails in the color of the stage their fade is at, instead of as
   * they look. */
  setStageColors(colors: StageColors | null): void {
    this.stageColors = colors;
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
    this.setInkEnd(slot, 1);
  }

  /** Moves the tip of a stroke along to `progress`, where it was at `now`. */
  traceStroke(
    slot: number,
    progress: number,
    now: number,
    durationMs: number,
    touch?: Touch,
  ): void {
    this.timeline.trace(slot, progress, now, durationMs, touch);
  }

  /** The stroke ends where its tip is. */
  finishStroke(slot: number, now: number): void {
    this.timeline.finish(slot, now);
    this.setInkEnd(slot, this.timeline.tipOf(slot).progress);
  }

  piecesOf(slot: number): InkPieces | null {
    return this.slots[slot]?.pieces ?? null;
  }

  /** Puts a piece drawn long ago on the page, under everything there. */
  layUnder(slot: number, piece: number, from: number, to: number): void {
    this.timeline.layUnder(slot, piece, from, to);
    this.newestInk = Math.max(this.newestInk, to);
  }

  /** Takes in what was traced since the last frame. `now` is on the same clock
   * as the tracing, and is what ink ages by. */
  advanceInk(now: number): void {
    const due = now - this.inkedAt >= INK_EVERY_MS || now < this.inkedAt;
    if (due) this.inkedAt = now;
    this.inkNow = now;
    this.timeline.advance(now, due);
    if (this.timeline.wet.length > 0) this.newestInk = now;
    const left = due ? this.timeline.compact() : null;
    if (!left) return;
    for (const tile of this.tiles.values()) {
      tile.inkCount = left.ink(tile.inkCount);
      tile.underCount = left.under(tile.underCount);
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
      now.strokeWidth === style.strokeWidth &&
      now.opacity === style.opacity
    ) {
      return;
    }
    this.rippleStyle = style;
    if (this.restedRippleTotal > 0) this.epoch++;
    this.lastFrameKey = "";
  }

  /** Opens a click's rings, made at `madeAt` on the clock ink ages by. */
  addRipple(ripple: InkRipple, now: number, madeAt: number): void {
    const opening = Math.max(1, ripple.outerRadius / ripple.velocity);
    const { rings, ringDelayMs } = this.rippleStyle;
    this.liveRipples.push({
      ...ripple,
      startedAt: now,
      openAt: now + Math.max(0, rings - 1) * ringDelayMs + opening,
      madeAt,
    });
    if (this.liveRipples.length > MAX_OPENING_RIPPLES) {
      const oldest = this.liveRipples.shift()!;
      this.addRestedRipple(oldest, oldest.madeAt);
    }
  }

  /** Puts a click's rings on the page fully open. */
  addRestedRipple(ripple: InkRipple, madeAt: number): void {
    this.newestInk = Math.max(this.newestInk, madeAt);
    const before = this.ringPlaces.get(ripple.key);
    if (before !== undefined) {
      this.restedRipples[before * FLOATS_PER_RIPPLE + 2] = GONE;
    }
    if (
      this.restedRippleTotal > this.ringPlaces.size * 2 &&
      this.restedRippleTotal - this.ringPlaces.size > MANY_GONE_RINGS
    ) {
      this.closeRingGaps();
    }
    const index = this.restedRippleTotal++;
    this.ringPlaces.set(ripple.key, index);
    this.restedRipples = grown(
      this.restedRipples,
      this.restedRippleTotal * FLOATS_PER_RIPPLE,
    );
    writeRipple(
      this.restedRipples,
      index,
      ripple,
      1e9,
      RING_STRENGTH,
      madeAt / 1000,
    );
  }

  clearRipples(): void {
    this.liveRipples = [];
    this.ringPlaces.clear();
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

    // Nothing moved, and nothing has faded enough to see: the last frame still
    // stands.
    const { wet, ink, under } = this.timeline;
    const idle =
      wet.length === 0 && this.liveRipples.length === 0 && cursors.length === 0;
    const frameKey = idle
      ? `${view.x},${view.y},${view.w},${view.h}|${ink.count}|${under.count}|${this.restedRippleTotal}|${this.tiles.size}`
      : "";
    const fade = fadeAt(this.inkNow - this.newestInk, this.fade);
    if (
      idle &&
      frameKey === this.lastFrameKey &&
      Math.abs(fade - this.shownFade) < FADE_STEP
    ) {
      return;
    }

    this.writeTips();
    this.uploadPoints(gpu);
    this.uploadTable(gpu);

    const visible = tilesCovering(view, level, this.pixelRatio);
    const spent = this.bakeTiles(gpu, view, visible, level);

    const { gl } = gpu;
    const { width, height } = this.canvas;
    if (gpu.screen?.width !== width || gpu.screen.height !== height) {
      if (gpu.screen) deleteInkSurface(gpu, gpu.screen);
      gpu.screen = createInkSurface(gpu, width, height);
    }
    gl.disable(gl.SCISSOR_TEST);
    clearSurface(gl, null, width, height);
    this.drawPage(gpu, gpu.screen, null, view, now, {
      rings: (target) => this.copyTiles(gpu, target, visible, "rings"),
      ink: (target) => this.copyTiles(gpu, target, visible, "ink"),
    });
    this.drawCursors(gpu, view, scale, cursors);

    this.shownCursors = cursors;
    this.shownAt = now;
    this.shownFade = fade;
    this.bakedLastFrame = spent > 0;
    this.lastFrameKey = spent > 0 ? "" : frameKey;
    this.evictTiles(visible.length);
  }

  get stats(): InkStats {
    const tiles = [...this.tiles.values()];
    const surfaces = [
      ...this.spareSurfaces,
      ...tiles.flatMap(({ ink, rings }) => [ink, rings]),
      this.gpu?.screen,
      this.gpu?.scratch,
    ];
    const inkBytes = surfaces.reduce(
      (sum, surface) =>
        surface ? sum + surface.width * surface.height * INK_PIXEL_BYTES : sum,
      0,
    );
    const geometryBytes = (this.gpu?.pointRows ?? 0) * POINTS_WIDTH * 16;
    return {
      strokes: this.slots.length - this.freeSlots.length,
      moving: new Set(this.timeline.wet.map(({ slot }) => slot)).size,
      points: this.allocator.extent,
      tiles: this.tiles.size,
      tilesDrawn: this.tilesDrawnTotal,
      megabytes: (inkBytes + geometryBytes) / 1e6,
    };
  }
  private tilesDrawnTotal = 0;

  /** The clock ink ages by, in milliseconds. */
  get inkTime(): number {
    return this.inkNow;
  }

  /** Every trail on the page, and when it was drawn. */
  survey(): TrailAge[] {
    return surveyTrails(this.timeline, this.lines());
  }

  /** The topmost ink within `slack` of a point on the page. */
  inkAt(at: Point, slack: number): InkSpot | null {
    return inkAt(this.timeline, this.lines(), at, slack, this.maxReach);
  }

  private lines(): LineOf {
    const words = this.pointWords;
    const floats = new Float32Array(words.buffer);
    return (slot) => {
      const stroke = this.slots[slot];
      if (!stroke) return null;
      const { first, pieces, style } = stroke;
      return { floats, words, first, pieces, reach: style.width / 2 };
    };
  }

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

    const surface = createInkSurface(gpu, SNAPSHOT_PX, SNAPSHOT_PX);
    const shown = createSurface(gpu, SNAPSHOT_PX, SNAPSHOT_PX);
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
        clearSurface(gl, shown.framebuffer, SNAPSHOT_PX, SNAPSHOT_PX);
        this.drawPage(gpu, surface, shown.framebuffer, area, this.shownAt, {
          rings: (target) => {
            this.collectRipples(area, 0, this.restedRippleTotal);
            this.drawRipples(gpu, target);
          },
          ink: (target) => {
            this.collectAllInk(area);
            this.drawSegments(gpu, target);
          },
        });
        this.drawCursors(gpu, area, 1 / pagePerPx, this.shownCursors);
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
    deleteInkSurface(gpu, surface);
    deleteSurface(gpu, shown);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.lastFrameKey = "";
    return picture;
  }

  /** Draws the rings, then the trails over them, each as faded as it is by now.
   * `paint` puts what has come to rest onto `surface`. */
  private drawPage(
    gpu: Gpu,
    surface: InkSurface,
    onto: WebGLFramebuffer | null,
    view: Rect,
    now: number,
    paint: Record<"rings" | "ink", (target: Target) => void>,
  ): void {
    const { gl } = gpu;
    const { width, height, framebuffer } = surface;
    const base = this.inkNow / 1000;
    const target = { area: view, width, height, base, rates: this.rates };
    if (this.restedRippleTotal > 0 || this.liveRipples.length > 0) {
      clearSurface(gl, framebuffer, width, height);
      paint.rings(target);
      this.collectLiveRipples(now);
      this.drawRipples(gpu, target);
      this.show(gpu, surface, onto, this.rippleStyle.opacity);
    }
    clearSurface(gl, framebuffer, width, height);
    paint.ink(target);
    this.drawWet(gpu, target);
    this.show(gpu, surface, onto, this.opacity, this.stageColors);
  }

  private show(
    gpu: Gpu,
    surface: InkSurface,
    onto: WebGLFramebuffer | null,
    opacity: number,
    stageColors: StageColors | null = null,
  ): void {
    const { gl, show } = gpu;
    gl.bindFramebuffer(gl.FRAMEBUFFER, onto);
    gl.useProgram(show.program);
    gl.bindVertexArray(gpu.emptyVao);
    bindInk(gl, show, surface);
    gl.uniform1f(show.uniform("uOpacity"), opacity);
    gl.uniform1f(show.uniform("uMinimum"), this.fade.minimum);
    gl.uniform1f(show.uniform("uLinger"), this.fade.linger);
    gl.uniform1i(show.uniform("uShowStages"), stageColors ? 1 : 0);
    if (stageColors) {
      const { fading, lingering, faintest } = stageColors;
      gl.uniform3fv(
        show.uniform("uStageColors"),
        [fading, lingering, faintest].flat(),
      );
    }
    drawOver(gl);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private get rates(): Rates {
    const rate = 1000 / this.fade.halfLifeMs;
    return [rate, rate / SLOW];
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
      this.makeRoom(capacity, slot);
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
    this.setInkEnd(slot, 1);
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

  /** Where ink of this stroke ends, for one that stopped partway. */
  private setInkEnd(slot: number, progress: number): void {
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
   * stays wherever a tile already holds it. `placing` is the stroke the room is
   * for, which has given up its own already. */
  private makeRoom(points: number, placing: number): void {
    const limit = this.options.maxPoints ?? DEFAULT_MAX_POINTS;
    const { timeline, allocator } = this;
    const fits = () =>
      allocator.extent + points <= limit || allocator.hasGap(points);
    if (fits()) return;
    const { ink, under } = timeline;
    const kept = new Set(timeline.wet.map(({ slot }) => slot)).add(placing);
    let freed = 0;
    for (let i = 0; i < under.count + ink.count; i++) {
      // More than this stroke needs, so the next ones find room too.
      if (freed >= limit / 20 && fits()) break;
      const slot =
        i < under.count
          ? under.slots[under.count - 1 - i]
          : ink.slots[i - under.count];
      const stroke = slot >= 0 && !kept.has(slot) ? this.slots[slot] : null;
      if (!stroke) continue;
      freed += stroke.capacity;
      timeline.removeStroke(slot);
      allocator.release(stroke.first, stroke.capacity);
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
    from: number,
    to: number,
    strengthStart: number,
    strengthEnd: number,
    widthStart: number,
    widthEnd: number,
    flags: number,
  ): void {
    const { firsts } = stroke.pieces;
    const firstSegment = firsts[piece];
    const count = firsts[piece + 1] - firstSegment;
    const needed = (this.segmentCount + count) * WORDS_PER_SEGMENT;
    if (this.segments.length < needed) {
      const next = new Uint32Array(Math.max(needed, this.segments.length * 2));
      next.set(this.segments);
      this.segments = next;
      this.segmentTimes = new Float32Array(next.buffer);
    }
    // Runs for every wet segment on every frame.
    const { segments, segmentTimes } = this;
    const first = stroke.first + firstSegment;
    let strength = toWord(strengthStart / MAX_TRAIT);
    let width = toWord(widthStart / MAX_TRAIT);
    let time = from;
    let word = this.segmentCount * WORDS_PER_SEGMENT;
    for (let i = 0; i < count; i++) {
      const share = (i + 1) / count;
      const nextStrength = toWord(
        (strengthStart + (strengthEnd - strengthStart) * share) / MAX_TRAIT,
      );
      const nextWidth = toWord(
        (widthStart + (widthEnd - widthStart) * share) / MAX_TRAIT,
      );
      const nextTime = from + (to - from) * share;
      segments[word] = (first + i) | flags;
      segments[word + 1] = strength | (nextStrength << 16);
      segments[word + 2] = width | (nextWidth << 16);
      segmentTimes[word + 3] = time;
      segmentTimes[word + 4] = nextTime;
      word += WORDS_PER_SEGMENT;
      strength = nextStrength;
      width = nextWidth;
      time = nextTime;
    }
    this.segmentCount += count;
  }

  /** Collects ink touching `area`, up from the bottom: pieces `from` up to `to`
   * of the list, or the other way around where each lies under the last. */
  private collectInk(
    list: InkList,
    area: Rect,
    from: number,
    to: number,
    topFirst: boolean,
  ): void {
    const { bounds, slots, pieces, times, traits } = list;
    const reach = this.maxReach;
    const left = area.x - reach;
    const top = area.y - reach;
    const right = area.x + area.w + reach;
    const bottom = area.y + area.h + reach;
    const unit = MAX_TRAIT / 0xffff;
    for (let step = from; step < to; step++) {
      const i = topFirst ? to - 1 - (step - from) : step;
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
        times[i * 2],
        times[i * 2 + 1],
        traits[trait] * unit,
        traits[trait + 2] * unit,
        traits[trait + 1] * unit,
        traits[trait + 3] * unit,
        0,
      );
    }
  }

  private collectAllInk(area: Rect): void {
    const { ink, under } = this.timeline;
    this.segmentCount = 0;
    this.collectInk(under, area, 0, under.count, true);
    this.collectInk(ink, area, 0, ink.count, false);
  }

  /** Draws the collected segments over what is in the bound framebuffer. */
  private drawSegments(gpu: Gpu, target: Target): void {
    if (this.segmentCount === 0) return;
    const { gl, stroke } = gpu;
    gl.useProgram(stroke.program);
    gl.bindVertexArray(gpu.segmentVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gpu.segmentBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      this.segments,
      gl.STREAM_DRAW,
      0,
      this.segmentCount * WORDS_PER_SEGMENT,
    );
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gpu.points);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gpu.table);
    gl.uniform1i(stroke.uniform("uPoints"), 0);
    gl.uniform1i(stroke.uniform("uTable"), 1);
    aimAt(gl, stroke, target);
    gl.uniform1f(stroke.uniform("uHeight"), target.height);
    drawOver(gl);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.segmentCount);
  }

  private drawWet(gpu: Gpu, target: Target): void {
    this.segmentCount = 0;
    const { timeline } = this;
    for (const wet of timeline.wet) {
      const stroke = this.slots[wet.slot];
      if (!stroke) continue;
      this.addPiece(
        stroke,
        wet.piece,
        wet.from / 1000,
        wet.to / 1000,
        wet.start.strength,
        wet.end.strength,
        wet.start.width,
        wet.end.width,
        timeline.isLatestPass(wet) ? SEGMENT_AT_TIP : 0,
      );
    }
    this.drawSegments(gpu, target);
  }

  // --- Tiles -----------------------------------------------------------------

  /** Brings the tiles this view needs up to date, spending at most the frame's
   * budget on new ones. Returns what it spent. */
  private bakeTiles(
    gpu: Gpu,
    view: Rect,
    visible: TileId[],
    level: number,
  ): number {
    let spent = 0;
    const { ink, under } = this.timeline;
    if (ink.count + under.count + this.restedRippleTotal === 0) return spent;

    const missing: TileId[] = [];
    for (const id of visible) {
      const tile = this.tiles.get(tileKey(id));
      if (tile?.epoch === this.epoch) spent += this.updateTile(gpu, tile);
      else missing.push(id);
    }
    let baked = 0;
    for (const id of missing) {
      if (baked > 0 && spent >= this.budget) break;
      const tile = this.addTile(id);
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
    const { ink, under } = this.timeline;
    return (
      tile.epoch === this.epoch &&
      tile.inkCount >= ink.count &&
      tile.underCount >= under.count &&
      tile.ringCount >= this.restedRippleTotal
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
      inkCount: 0,
      underCount: 0,
      rings: null,
      ringCount: 0,
      base: this.inkNow / 1000,
      rates: this.rates,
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
    const { area } = tile;
    const { ink, under } = this.timeline;
    this.bringUpToDate(gpu, tile);
    const target = { ...tile, width: TILE_PX, height: TILE_PX };
    let cost = 0;
    /** Draws into one of the tile's surfaces. */
    const draw = (kind: "ink" | "rings", count: number, paint: () => void) => {
      if (count === 0) return;
      const isNew = !tile[kind];
      const surface = (tile[kind] ??= this.takeSurface(gpu));
      if (isNew) clearSurface(gl, surface.framebuffer, TILE_PX, TILE_PX);
      gl.bindFramebuffer(gl.FRAMEBUFFER, surface.framebuffer);
      gl.viewport(0, 0, TILE_PX, TILE_PX);
      paint();
      cost += TILE_COST + count;
      this.tilesDrawnTotal++;
    };
    const drawInk = () => this.drawSegments(gpu, target);

    if (!tile.ink) {
      this.collectAllInk(area);
      draw("ink", this.segmentCount, drawInk);
    } else {
      this.segmentCount = 0;
      this.collectInk(under, area, tile.underCount, under.count, true);
      if (this.segmentCount > 0) {
        gpu.scratch ??= createInkSurface(gpu, TILE_PX, TILE_PX);
        clearSurface(gl, gpu.scratch.framebuffer, TILE_PX, TILE_PX);
        drawInk();
        putBeneath(gpu, gpu.scratch, tile.ink);
        cost += TILE_COST + this.segmentCount;
      }
      this.segmentCount = 0;
      this.collectInk(ink, area, tile.inkCount, ink.count, false);
      draw("ink", this.segmentCount, drawInk);
    }
    tile.inkCount = ink.count;
    tile.underCount = under.count;

    this.collectRipples(area, tile.ringCount, this.restedRippleTotal);
    draw("rings", this.rippleCount, () => this.drawRipples(gpu, target));
    tile.ringCount = this.restedRippleTotal;
    return cost;
  }

  /** Keeps the ages in a tile in the range its textures can hold. */
  private bringUpToDate(gpu: Gpu, tile: Tile): void {
    const now = this.inkNow / 1000;
    if ((now - tile.base) * tile.rates[0] < MAX_HALVINGS) return;
    const { gl, beneath } = gpu;
    const [fading, lingering] = agingOf(tile, now);
    for (const surface of [tile.ink, tile.rings]) {
      if (!surface) continue;
      gl.bindFramebuffer(gl.FRAMEBUFFER, surface.fresh.framebuffer);
      gl.viewport(0, 0, TILE_PX, TILE_PX);
      gl.useProgram(beneath.program);
      gl.bindVertexArray(gpu.emptyVao);
      gl.enable(gl.BLEND);
      gl.blendColor(fading, lingering, 1, 1);
      gl.blendFunc(gl.ZERO, gl.CONSTANT_COLOR);
      bindTexture(gl, beneath, "uSource", 0, surface.color.texture);
      bindTexture(gl, beneath, "uAbove", 1, surface.color.texture);
      gl.uniform1i(beneath.uniform("uHasAbove"), 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    tile.base = now;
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

  /** Puts what the visible tiles hold into the bound framebuffer. */
  private copyTiles(
    gpu: Gpu,
    { area, base }: Target,
    visible: TileId[],
    kind: "ink" | "rings",
  ): void {
    const { gl, copy } = gpu;
    gl.useProgram(copy.program);
    gl.bindVertexArray(gpu.emptyVao);
    gl.disable(gl.BLEND);
    for (const { tile, fill } of this.tilesFor(visible)) {
      const surface = tile[kind];
      if (!surface) continue;
      bindInk(gl, copy, surface);
      gl.uniform2f(copy.uniform("uAging"), ...agingOf(tile, base));
      for (const [name, { x, y, w, h }] of [
        ["uView", area],
        ["uRect", fill],
        ["uCovers", tile.area],
      ] as const) {
        gl.uniform4f(copy.uniform(name), x, y, w, h);
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  private dropTiles(touching?: Rect): void {
    this.lastFrameKey = "";
    for (const [key, tile] of this.tiles) {
      if (touching && !rectsTouch(tile.area, touching)) continue;
      this.releaseTile(key, tile);
    }
  }

  private releaseTile(key: string, tile: Tile): void {
    for (const surface of [tile.ink, tile.rings]) {
      if (surface) this.spareSurfaces.push(surface);
    }
    this.tiles.delete(key);
  }

  private evictTiles(visibleCount: number): void {
    const limit = Math.min(MAX_TILES, Math.max(MIN_TILES, visibleCount * 2));
    if (this.tiles.size > limit) {
      const idle = [...this.tiles]
        .filter(([, tile]) => tile.usedAt < this.frameNumber)
        .sort(([, a], [, b]) => a.usedAt - b.usedAt);
      for (const [key, tile] of idle.slice(0, this.tiles.size - limit)) {
        this.releaseTile(key, tile);
      }
    }
    const gpu = this.gpu;
    while (gpu && this.spareSurfaces.length > MIN_TILES / 4) {
      deleteInkSurface(gpu, this.spareSurfaces.pop()!);
    }
  }

  private takeSurface(gpu: Gpu): InkSurface {
    return this.spareSurfaces.pop() ?? createInkSurface(gpu, TILE_PX, TILE_PX);
  }

  // --- Ripples ---------------------------------------------------------------

  private retireRipples(now: number): void {
    let kept = 0;
    for (const ripple of this.liveRipples) {
      if (now < ripple.openAt + RING_EASE_MS) {
        this.liveRipples[kept++] = ripple;
      } else {
        this.addRestedRipple(ripple, ripple.madeAt);
      }
    }
    this.liveRipples.length = kept;
  }

  private collectLiveRipples(now: number): void {
    const ripples = this.liveRipples;
    this.rippleCount = ripples.length;
    this.rippleData = grown(
      this.rippleData,
      ripples.length * FLOATS_PER_RIPPLE,
    );
    ripples.forEach((ripple, i) => {
      const eased = Math.min(
        1,
        Math.max(0, (now - ripple.openAt) / RING_EASE_MS),
      );
      writeRipple(
        this.rippleData,
        i,
        ripple,
        now - ripple.startedAt,
        1 + (RING_STRENGTH - 1) * eased,
        ripple.madeAt / 1000,
      );
    });
  }

  /** Collects the rested ripples touching `area`. */
  private collectRipples(area: Rect, from: number, to: number): void {
    const source = this.restedRipples;
    const stroke = this.rippleStyle.strokeWidth;
    this.rippleCount = 0;
    for (let i = from; i < to; i++) {
      const at = i * FLOATS_PER_RIPPLE;
      if (source[at + 2] === GONE) continue;
      const reach = source[at + 2] + stroke;
      if (
        source[at] + reach < area.x ||
        source[at + 1] + reach < area.y ||
        source[at] - reach > area.x + area.w ||
        source[at + 1] - reach > area.y + area.h
      ) {
        continue;
      }
      const place = this.rippleCount++ * FLOATS_PER_RIPPLE;
      this.rippleData = grown(this.rippleData, place + FLOATS_PER_RIPPLE);
      this.rippleData.set(source.subarray(at, at + FLOATS_PER_RIPPLE), place);
    }
  }

  /** Lets go of rings that were made again. */
  private closeRingGaps(): void {
    const left = new Int32Array(this.restedRippleTotal + 1);
    const places = new Map<number, number>();
    let kept = 0;
    for (let i = 0; i < this.restedRippleTotal; i++) {
      left[i] = kept;
      const at = i * FLOATS_PER_RIPPLE;
      if (this.restedRipples[at + 2] === GONE) continue;
      this.restedRipples.copyWithin(
        kept * FLOATS_PER_RIPPLE,
        at,
        at + FLOATS_PER_RIPPLE,
      );
      places.set(i, kept++);
    }
    left[this.restedRippleTotal] = kept;
    this.restedRippleTotal = kept;
    for (const [key, place] of this.ringPlaces) {
      const next = places.get(place);
      if (next === undefined) this.ringPlaces.delete(key);
      else this.ringPlaces.set(key, next);
    }
    for (const tile of this.tiles.values()) {
      tile.ringCount = left[tile.ringCount];
    }
  }

  /** Draws the collected rings over what is in the bound framebuffer. */
  private drawRipples(gpu: Gpu, target: Target): void {
    if (this.rippleCount === 0) return;
    const { gl, ripple } = gpu;
    gl.useProgram(ripple.program);
    gl.bindVertexArray(gpu.rippleVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gpu.rippleBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      this.rippleData.subarray(0, this.rippleCount * FLOATS_PER_RIPPLE),
      gl.STREAM_DRAW,
    );
    aimAt(gl, ripple, target);
    gl.uniform1f(ripple.uniform("uStroke"), this.rippleStyle.strokeWidth);
    gl.uniform1i(ripple.uniform("uRings"), Math.max(1, this.rippleStyle.rings));
    gl.uniform1f(ripple.uniform("uRingDelay"), this.rippleStyle.ringDelayMs);
    drawOver(gl);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.rippleCount);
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
    drawOver(gl);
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
  strength: number,
  madeAt: number,
): void {
  const at = index * FLOATS_PER_RIPPLE;
  target[at] = ripple.x;
  target[at + 1] = ripple.y;
  target[at + 2] = ripple.outerRadius;
  target[at + 3] = ripple.coreRadius;
  target[at + 4] = ripple.color[0];
  target[at + 5] = ripple.color[1];
  target[at + 6] = ripple.color[2];
  target[at + 7] = strength;
  target[at + 8] = sinceMs;
  target[at + 9] = ripple.velocity;
  target[at + 10] = madeAt;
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

/** What the freshness kept in a tile has come down to by `now`, in seconds. */
function agingOf({ base, rates }: Tile, now: number): [number, number] {
  return [2 ** ((base - now) * rates[0]), 2 ** ((base - now) * rates[1])];
}

function aimAt(
  gl: WebGL2RenderingContext,
  program: Program,
  { area, width, base, rates }: Target,
): void {
  gl.uniform4f(program.uniform("uView"), area.x, area.y, area.w, area.h);
  gl.uniform1f(program.uniform("uPx"), area.w / width);
  gl.uniform1f(program.uniform("uBase"), base);
  gl.uniform2f(program.uniform("uRates"), ...rates);
}

function clearSurface(
  gl: WebGL2RenderingContext,
  framebuffer: WebGLFramebuffer | null,
  width: number,
  height: number,
): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.viewport(0, 0, width, height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
}

/** New ink covers old, by as much of each pixel as it fills. */
function drawOver(gl: WebGL2RenderingContext): void {
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
}

function bindTexture(
  gl: WebGL2RenderingContext,
  program: Program,
  name: string,
  unit: number,
  texture: WebGLTexture,
): void {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.uniform1i(program.uniform(name), unit);
}

function bindInk(
  gl: WebGL2RenderingContext,
  program: Program,
  { color, fresh }: InkSurface,
): void {
  bindTexture(gl, program, "uColor", 0, color.texture);
  bindTexture(gl, program, "uFresh", 1, fresh.texture);
}

/** Adds ink to a tile where it has none yet. */
function putBeneath(gpu: Gpu, ink: InkSurface, tile: InkSurface): void {
  const { gl, beneath } = gpu;
  gl.useProgram(beneath.program);
  gl.bindVertexArray(gpu.emptyVao);
  gl.viewport(0, 0, tile.width, tile.height);
  gl.enable(gl.BLEND);
  // How much of a pixel is taken is kept with the color, so that comes last.
  gl.bindFramebuffer(gl.FRAMEBUFFER, tile.fresh.framebuffer);
  gl.blendFunc(gl.ONE, gl.ONE);
  bindTexture(gl, beneath, "uSource", 0, ink.fresh.texture);
  bindTexture(gl, beneath, "uAbove", 1, tile.color.texture);
  gl.uniform1i(beneath.uniform("uHasAbove"), 1);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindFramebuffer(gl.FRAMEBUFFER, tile.color.framebuffer);
  gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
  bindTexture(gl, beneath, "uSource", 0, ink.color.texture);
  bindTexture(gl, beneath, "uAbove", 1, ink.color.texture);
  gl.uniform1i(beneath.uniform("uHasAbove"), 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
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
