// ABOUTME: Plays a loop of recorded trails on an InkCanvas, keeping every trail on the page.
// ABOUTME: Holds the GPU strokes and click rings across loop restarts and data refreshes.

import type { TrailState } from "../types";
import type { TrailRenderer } from "../styles/trailRenderers";
import { parseColor } from "../styles/trailRenderers";
import type { RippleSettings } from "../components/ClickRipple";
import { getRippleGeometry } from "../components/ClickRipple";
import {
  COMPLETED_OPACITY,
  COMPLETION_FADE_MS,
  RESTING_OPACITY,
  strokeVariant,
} from "../components/trailPrimitives";
import {
  InkCanvas,
  type InkCursor,
  type InkRipple,
  type StrokeState,
} from "./InkCanvas";
import { curvePointAt, opacityOver, type Point } from "./inkGeometry";
import {
  TrailLedger,
  settlingMs,
  settlingOpacity,
  type DrawingTrail,
  type SettlingPace,
  type SettlingTrail,
} from "./trailLedger";

/** Milliseconds of each frame that may go to building strokes for trails that
 * finished before this window opened, so joining a long loop doesn't stall. */
const CATCH_UP_MS = 6;
/** A click further behind the playhead than this gets its ring already open,
 * and no sound. */
const LATE_CLICK_MS = 1000;
/** Trails brought onto a page already playing come in one by one over this long,
 * each fading in. */
const ARRIVE_OVER_MS = 6000;
const ARRIVE_FADE_MS = 2000;
/** The end of a finished stroke narrows to its taper over this long. */
const TAPER_MS = 400;
/** About how many points smoothing turns each of a trail's points into. */
const SMOOTHED_POINTS_PER_POINT = 2.5;
/** The latest trails ease down to their lasting opacity after at most this. */
const MAX_RECENT_MS = 30_000;

export interface InkPlaybackSettings extends RippleSettings {
  strokeWidth: number;
  trailOpacity: number;
}

export interface InkPlaylist {
  loopMs: number;
  /** Opacity finished trails keep for good. */
  finishedOpacity?: number;
  /** When finished trails end up fainter than COMPLETED_OPACITY, about how many
   * of the latest stay at that before easing down. */
  windowSize?: number;
}

/** A trail drawing right now. */
export interface TrailHead {
  index: number;
  trail: TrailState;
  x: number;
  y: number;
  progress: number;
  cursorType: string | undefined;
}

export interface Breath {
  opacityScale: number;
  widthScale: number;
}

interface FrameOptions {
  loopedMs: number;
  wrapped: boolean;
  /** Real time, for click rings. */
  now: number;
  showClicks: boolean;
  breathOf?: (index: number) => Breath;
  onClick?: (click: {
    x: number;
    y: number;
    holdDuration: number | undefined;
  }) => void;
}

/** Split of a stroke between a copy on top of the page and one among the
 * finished lines. Together they read as `opacity`. Moving the share from one to
 * the other lets a stroke change depth without a jump. */
export function splitStroke(
  opacity: number,
  sunk: number,
): { over: number; under: number } {
  const over = opacity * (1 - Math.min(1, Math.max(0, sunk)));
  return { over, under: opacityOver(opacity, over) };
}

/** How long a finished trail stays among the `windowSize` latest, on average. */
function recentTime(trails: readonly TrailState[], windowSize: number): number {
  if (trails.length === 0) return COMPLETION_FADE_MS;
  const lastStart = trails.reduce(
    (last, { startOffsetMs }) => Math.max(last, startOffsetMs),
    0,
  );
  return Math.min(
    MAX_RECENT_MS,
    Math.max(COMPLETION_FADE_MS, (lastStart / trails.length) * windowSize),
  );
}

/** Tiny deterministic hash to 0..1, so a click's ring is the same size every
 * time it plays. */
function hashUnit(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  }
  hash = Math.imul(hash ^ (hash >>> 15), 2246822519);
  return ((hash ^ (hash >>> 13)) >>> 0) / 4294967296;
}

/** One click's rings, sized as RippleEffect would draw them. */
export function inkRipple(
  click: {
    key: string;
    x: number;
    y: number;
    color: string;
    holdDuration?: number;
  },
  settings: RippleSettings,
): InkRipple {
  const { rings } = getRippleGeometry(
    {
      id: click.key,
      x: click.x,
      y: click.y,
      color: click.color,
      radiusFactor: hashUnit(click.key),
      durationFactor: 0,
      startTime: 0,
      trailIndex: 0,
      holdDuration: click.holdDuration,
    },
    settings,
  );
  const outer = rings[rings.length - 1];
  return {
    x: click.x,
    y: click.y,
    outerRadius: outer.ringTargetRadius,
    coreRadius: rings[0].ringTargetRadius,
    velocity: outer.ringTargetRadius / outer.ringDuration,
    color: parseColor(click.color) ?? [0, 0, 0],
    opacity: settings.clickOpacity,
    restingOpacity: settings.clickOpacity * RESTING_OPACITY,
    fadeMs: COMPLETION_FADE_MS,
  };
}

function samePoints(a: readonly Point[], b: readonly Point[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  // Rebuilt trails differ everywhere or nowhere, so a few points settle it.
  const step = Math.max(1, Math.floor(a.length / 8));
  for (let i = 0; i < a.length; i += step) {
    if (a[i].x !== b[i].x || a[i].y !== b[i].y) return false;
  }
  const last = a.length - 1;
  return last < 0 || (a[last].x === b[last].x && a[last].y === b[last].y);
}

/** The unfinished stroke of a trail that new data cut off, fading out. */
interface CutStroke {
  slot: number;
  /** Nothing else needs its geometry. */
  disposable: boolean;
  progress: number;
  startedAt: number;
  cutAt: number;
}

/** A finished trail fading in on a page that is already playing. */
interface ArrivingTrail {
  index: number;
  arrivesAt: number;
}

/** A finished line that isn't ink yet. They lie in the order they will turn
 * into it. */
interface LineStroke {
  slot: number;
  restsAt: number;
  state: StrokeState;
}

interface FrontStroke {
  slot: number;
  startedAt: number;
  state: StrokeState;
}

/**
 * Trails draw on top of the page, the latest started highest, and finished ones
 * lie under them in the order they finished. A trail that finishes dissolves
 * from the first place into the second, so nothing on the page changes in one
 * step: not when a trail finishes, the loop restarts, or more data arrives.
 */
export class InkPlayback {
  readonly heads: TrailHead[] = [];
  readonly cursors: InkCursor[] = [];
  private trails: readonly TrailState[] = [];
  private pace: SettlingPace = {
    finishedOpacity: COMPLETED_OPACITY,
    recentMs: COMPLETION_FADE_MS,
  };
  private ledger = new TrailLedger([], 1, this.pace);
  /** GPU stroke per trail; -1 until it is first drawn. */
  private slots = new Int32Array(0);
  private nextClick = new Int32Array(0);
  /** Clicks of each trail whose ring is already on the page for good. */
  private inkedClicks = new Int32Array(0);
  /** Trails at rest whose stroke hasn't been handed to the tiles yet. */
  private toRest: number[] = [];
  private arriving: ArrivingTrail[] = [];
  private cuts: CutStroke[] = [];
  private readonly lines: LineStroke[] = [];
  private readonly front: FrontStroke[] = [];
  private loopedMs = 0;
  private showClicks = true;

  constructor(
    private readonly ink: InkCanvas,
    private renderer: TrailRenderer,
    private settings: InkPlaybackSettings,
  ) {
    this.applyRippleStyle();
    this.applyStrokeStyle();
  }

  /**
   * Takes a new set of trails. Ones already on the page stay there. Returns
   * whether the loop plays on from where it is, which it does when nothing
   * changed but trails added further along; otherwise it starts from the top.
   */
  setTrails(
    trails: readonly TrailState[],
    {
      loopMs,
      finishedOpacity = COMPLETED_OPACITY,
      windowSize = 0,
    }: InkPlaylist,
  ): boolean {
    const previous = this.trails;
    // A batch can bring back a trail the last one left finished on the page.
    // The finished one comes first in the list, and it is the one that matches.
    const nextIndex = new Map<string, number>();
    trails.forEach(({ trail }, index) => {
      if (!nextIndex.has(trail.id)) nextIndex.set(trail.id, index);
    });
    const known = new Set<number>();
    const moves = previous.map(({ trail }) => {
      const index = nextIndex.get(trail.id);
      if (index === undefined || known.has(index)) return -1;
      known.add(index);
      return index;
    });
    let surviving = 0;
    let moved = 0;
    let rescheduled = 0;
    /** Whether each previous trail is still here, just as it was. */
    const same = previous.map((before, index) => {
      const next = moves[index] < 0 ? null : trails[moves[index]];
      if (!next) return false;
      const isSame =
        before.trail.color === next.trail.color &&
        samePoints(before.variedPoints, next.variedPoints);
      if (isSame) surviving++;
      else moved++;
      if (
        before.startOffsetMs !== next.startOffsetMs ||
        before.durationMs !== next.durationMs
      ) {
        rescheduled++;
      }
      return isSame;
    });
    const carryOn =
      previous.length > 0 &&
      surviving === previous.length &&
      rescheduled === 0 &&
      loopMs > this.loopedMs &&
      trails.every(
        ({ startOffsetMs }, index) =>
          known.has(index) || startOffsetMs > this.loopedMs,
      );
    // A resize moves every trail, and a different dataset shares none: start
    // the page over, bringing back at once whatever was already drawn. When
    // some carry over, the loop moved on to its next trails and the ink of the
    // ones that left stays.
    const startOver = moved >= surviving;

    const pace: SettlingPace = {
      finishedOpacity,
      recentMs: recentTime(trails, windowSize),
    };
    const ledger = new TrailLedger(trails, loopMs, pace);
    const slots = new Int32Array(trails.length).fill(-1);
    const inkedClicks = new Int32Array(trails.length);
    const nextClick = new Int32Array(trails.length);
    const waiting = new Set(this.toRest);
    const toRest: number[] = [];

    if (startOver) {
      this.ink.removeAllStrokes();
      this.ink.clearRipples();
      this.cuts = [];
      this.toRest = [];
      for (const trail of this.ledger.stillSettling) trail.slot = -1;
    } else {
      if (!carryOn) this.cutOff(this.ledger.inProgress);
      for (const trail of this.ledger.stillSettling) {
        const { index } = trail;
        if (index < 0 || moves[index] >= 0) continue;
        trail.slot = this.slotFor(index);
        this.restClicks(index);
      }
      for (const index of waiting) {
        if (moves[index] < 0) this.restStroke(index, false);
      }
      for (const { index } of this.arriving) {
        if (moves[index] < 0) this.restStroke(index, false);
      }
    }
    /** Trails whose line has to be built again. They come back at rest. */
    const redone = new Set<number>();
    previous.forEach((_, before) => {
      const index = moves[before];
      if (index < 0) return;
      const kept = !startOver && same[before];
      if (kept) {
        slots[index] = this.slots[before];
        inkedClicks[index] = this.inkedClicks[before];
        if (carryOn) nextClick[index] = this.nextClick[before];
        if (waiting.has(before)) toRest.push(index);
        return;
      }
      if (!startOver && this.slots[before] >= 0) {
        const slot = this.slots[before];
        this.ink.removeStroke(slot);
        this.cuts = this.cuts.filter((cut) => cut.slot !== slot);
      }
      if (this.ledger.isLaid(before)) {
        toRest.push(index);
        redone.add(index);
      }
    });
    this.arriving = this.arriving
      .map((trail) => ({ ...trail, index: moves[trail.index] }))
      .filter(({ index }) => index >= 0 && !redone.has(index));
    ledger.takeOver(this.ledger, (index) => moves[index], carryOn);
    ledger.skipSettling(redone);
    trails.forEach(({ startOffsetMs, durationMs }, index) => {
      if (startOffsetMs + durationMs > 0 || known.has(index)) return;
      ledger.lay(index);
      toRest.push(index);
    });

    const points = trails.reduce(
      (sum, state) => sum + state.variedPoints.length,
      0,
    );
    this.ink.reserve(points * SMOOTHED_POINTS_PER_POINT);
    if (finishedOpacity !== this.pace.finishedOpacity) {
      this.ink.scaleRested(finishedOpacity / this.pace.finishedOpacity);
    }
    this.trails = trails;
    this.pace = pace;
    this.ledger = ledger;
    this.slots = slots;
    this.inkedClicks = inkedClicks;
    this.nextClick = nextClick;
    this.toRest = toRest;
    if (!carryOn) this.loopedMs = 0;
    return carryOn;
  }

  /** Where the loop is now. */
  get position(): number {
    return this.loopedMs;
  }

  /** Changes how trails look, redrawing the page in place. */
  setStyle(renderer: TrailRenderer, settings: InkPlaybackSettings): void {
    const before = this.settings;
    const recolored = renderer !== this.renderer;
    const resized = settings.strokeWidth !== before.strokeWidth;
    this.renderer = renderer;
    this.settings = settings;
    this.applyRippleStyle();
    if (recolored || resized) this.applyStrokeStyle();
    if (settings.trailOpacity !== before.trailOpacity) {
      this.ink.scaleRested(settings.trailOpacity / before.trailOpacity);
    }
    if (recolored) {
      this.ink.clearRipples();
      this.trails.forEach((_, index) => {
        this.inkedClicks[index] = 0;
        if (this.ledger.isLaid(index)) this.restClicks(index);
      });
    }
  }

  /** Puts every trail on the page, as if the loop had already played: at once,
   * or `gently`, fading in a few at a time. */
  showAll(gently = false): void {
    const missing = this.trails.flatMap((_, index) =>
      this.ledger.isLaid(index) ? [] : [index],
    );
    missing.forEach((index, i) => {
      this.ledger.lay(index);
      if (!gently) {
        this.toRest.push(index);
        return;
      }
      const arrivesAt =
        this.ledger.now + (i / missing.length) * ARRIVE_OVER_MS;
      this.arriving.push({ index, arrivesAt });
    });
  }

  /** Works out this frame and hands its strokes, rings and cursors to the canvas. */
  frame({
    loopedMs,
    wrapped,
    now,
    showClicks,
    breathOf,
    onClick,
  }: FrameOptions): void {
    this.showClicks = showClicks;
    const { drawing, settling, rested, cut } = this.ledger.advance(
      loopedMs,
      wrapped,
    );
    if (wrapped) this.nextClick.fill(0);
    this.loopedMs = loopedMs;
    this.cutOff(cut);
    this.settle(rested);
    this.catchUp();

    this.heads.length = 0;
    this.cursors.length = 0;
    this.front.length = 0;
    this.lines.length = 0;
    const { trailOpacity } = this.settings;
    const lineOpacity = this.lineOpacity();
    const clockMs = this.ledger.now;

    /** Strokes whose fresh copy is being drawn on top this frame. */
    const redrawn = new Set<number>();
    for (const { index, startedAt, progress } of drawing) {
      const slot = this.slotFor(index);
      redrawn.add(slot);
      const breath = breathOf?.(index);
      this.front.push({
        slot,
        startedAt,
        state: {
          to: progress,
          opacity: trailOpacity * (breath?.opacityScale ?? 1),
          widthScale: breath?.widthScale ?? 1,
        },
      });
      this.addHead(index, this.trails[index], progress);
      if (showClicks) this.openClicks(index, loopedMs, now, onClick);
    }

    for (const trail of settling) {
      const { index, startedAt, finishedAt, redraw } = trail;
      const slot = index < 0 ? trail.slot : this.slotFor(index);
      const age = clockMs - finishedAt;
      const sunk = age / COMPLETION_FADE_MS;
      const breath = index < 0 ? undefined : breathOf?.(index);
      const opacity =
        settlingOpacity(age, this.pace) *
        trailOpacity *
        (breath?.opacityScale ?? 1);
      const shape = {
        to: 1,
        widthScale: breath?.widthScale ?? 1,
        endTaper: Math.min(1, age / TAPER_MS),
      };
      const share = splitStroke(opacity, redrawn.has(slot) ? 1 : sunk);
      if (!redraw) {
        this.lines.push({
          slot,
          restsAt: finishedAt + settlingMs(this.pace),
          state: { ...shape, opacity: share.under },
        });
      }
      // A redrawn line only has to add what its own ink doesn't already show.
      const over = redraw
        ? Math.max(share.over, opacityOver(opacity, lineOpacity))
        : share.over;
      if (over > 0) {
        this.front.push({ slot, startedAt, state: { ...shape, opacity: over } });
      }
      if (index >= 0 && showClicks) {
        this.openClicks(index, loopedMs, now, onClick);
      }
    }

    this.arriving = this.arriving.filter(({ index, arrivesAt }) => {
      if (arrivesAt > clockMs) return true;
      const arrived = (clockMs - arrivesAt) / ARRIVE_FADE_MS;
      if (arrived >= 1) {
        this.restStroke(index, true);
        return false;
      }
      this.lines.push({
        slot: this.slotFor(index),
        restsAt: arrivesAt + ARRIVE_FADE_MS,
        state: { to: 1, opacity: lineOpacity * arrived, endTaper: 1 },
      });
      return true;
    });

    this.cuts = this.cuts.filter(
      ({ slot, disposable, progress, startedAt, cutAt }) => {
        const left = 1 - (clockMs - cutAt) / COMPLETION_FADE_MS;
        if (left <= 0 || redrawn.has(slot)) {
          if (disposable) this.ink.removeStroke(slot);
          return false;
        }
        const state = { to: progress, opacity: trailOpacity * left };
        this.front.push({ slot, startedAt, state });
        return true;
      },
    );

    this.lines.sort((a, b) => a.restsAt - b.restsAt);
    for (const { slot, state } of this.lines) this.ink.drawStroke(slot, state);
    this.front.sort((a, b) => a.startedAt - b.startedAt);
    for (const { slot, state } of this.front) {
      this.ink.drawActiveStroke(slot, state);
    }
  }

  // --- Internals -------------------------------------------------------------

  private slotFor(index: number): number {
    if (this.slots[index] >= 0) return this.slots[index];
    const { trail, variedPoints } = this.trails[index];
    return (this.slots[index] = this.ink.addStroke(variedPoints, {
      color: trail.color,
      variant: strokeVariant(trail.id),
    }));
  }

  /** Moves trails that finished settling off the per-frame list. */
  private settle(rested: readonly SettlingTrail[]): void {
    for (const { index, slot, redraw } of rested) {
      if (redraw) continue;
      if (index < 0) this.ink.rest(slot, this.lineOpacity(), true);
      else if (this.slots[index] >= 0) this.restStroke(index, true);
      else this.toRest.push(index);
    }
  }

  /** Lets go of trails partway through their stroke. */
  private cutOff(trails: readonly DrawingTrail[]): void {
    for (const { index, startedAt, progress } of trails) {
      const slot = this.slots[index];
      if (slot < 0) continue;
      const disposable = !this.ledger.isLaid(index);
      // Its next pass draws a stroke of its own.
      if (disposable) this.slots[index] = -1;
      this.cuts.push({
        slot,
        disposable,
        progress,
        startedAt,
        cutAt: this.ledger.now,
      });
    }
  }

  private lineOpacity(): number {
    return this.pace.finishedOpacity * this.settings.trailOpacity;
  }

  private catchUp(): void {
    if (this.toRest.length === 0) return;
    const startedAt = performance.now();
    let done = 0;
    while (
      done < this.toRest.length &&
      performance.now() - startedAt < CATCH_UP_MS
    ) {
      this.restStroke(this.toRest[done++], false);
    }
    this.toRest.splice(0, done);
  }

  private restStroke(index: number, shown: boolean): void {
    this.ink.rest(this.slotFor(index), this.lineOpacity(), shown);
    this.restClicks(index);
  }

  private restClicks(index: number): void {
    if (!this.showClicks) return;
    const { trail, clicksWithProgress } = this.trails[index];
    for (let i = this.inkedClicks[index]; i < clicksWithProgress.length; i++) {
      this.ink.addRestedRipple(this.rippleFor(trail, i, index));
    }
    this.inkedClicks[index] = clicksWithProgress.length;
  }

  private addHead(index: number, trail: TrailState, progress: number): void {
    const { points } = trail.trail;
    const at = Math.min(
      Math.floor((points.length - 1) * progress),
      points.length - 1,
    );
    const cursorType = points[at]?.cursor;
    const { x, y } = curvePointAt(trail.variedPoints, progress);
    this.heads.push({ index, trail, x, y, progress, cursorType });
    if (progress <= 0) return;
    this.cursors.push({
      x,
      y,
      type: cursorType,
      color: this.renderer.getCursorColor(trail.trail.color, cursorType),
      opacity: 1,
    });
  }

  private openClicks(
    index: number,
    loopedMs: number,
    now: number,
    onClick?: FrameOptions["onClick"],
  ): void {
    const { trail, startOffsetMs, durationMs, clicksWithProgress } =
      this.trails[index];
    while (this.nextClick[index] < clicksWithProgress.length) {
      const clickIndex = this.nextClick[index];
      const click = clicksWithProgress[clickIndex];
      const clickedAt = startOffsetMs + click.progress * durationMs;
      if (clickedAt > loopedMs) return;
      this.nextClick[index]++;
      const ripple = this.rippleFor(trail, clickIndex, index);
      const replay = clickIndex < this.inkedClicks[index];
      if (!replay) this.inkedClicks[index] = clickIndex + 1;
      if (loopedMs - clickedAt > LATE_CLICK_MS) {
        if (!replay) this.ink.addRestedRipple(ripple);
        continue;
      }
      this.ink.addRipple(ripple, now, replay);
      onClick?.({ x: ripple.x, y: ripple.y, holdDuration: click.duration });
    }
  }

  private rippleFor(
    trail: TrailState["trail"],
    clickIndex: number,
    index: number,
  ): InkRipple {
    const { variedPoints, clicksWithProgress } = this.trails[index];
    const click = clicksWithProgress[clickIndex];
    const { x, y } = curvePointAt(variedPoints, click.progress);
    return inkRipple(
      {
        key: `${trail.id}|${clickIndex}`,
        x,
        y,
        color: this.renderer.getClickColor(trail.color),
        holdDuration: click.duration,
      },
      this.settings,
    );
  }

  private applyStrokeStyle(): void {
    const { renderer } = this;
    const { strokeWidth } = this.settings;
    this.ink.setStyle(({ color, variant }) =>
      renderer.getInkStyle(color, strokeWidth, variant),
    );
  }

  private applyRippleStyle(): void {
    this.ink.setRippleStyle({
      rings: Math.max(1, this.settings.clickNumRings),
      ringDelayMs: this.settings.clickRingDelayMs,
      strokeWidth: this.settings.clickStrokeWidth,
    });
  }
}
