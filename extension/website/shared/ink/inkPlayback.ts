// ABOUTME: Plays a loop of recorded trails on an InkCanvas, keeping every trail on the page.
// ABOUTME: Holds the GPU strokes and click rings across loop restarts and data refreshes.

import type { TrailState } from "../types";
import type { TrailRenderer } from "../styles/trailRenderers";
import { parseColor } from "../styles/trailRenderers";
import type { RippleSettings } from "../components/ClickRipple";
import { getRippleGeometry } from "../components/ClickRipple";
import {
  COMPLETION_FADE_MS,
  RESTING_OPACITY,
} from "../components/trailPrimitives";
import { InkCanvas, type InkCursor, type InkRipple } from "./InkCanvas";
import { curvePointAt, opacityOver, type Point } from "./inkGeometry";
import { TrailLedger } from "./trailLedger";

/** Milliseconds of each frame that may go to building strokes for trails that
 * finished before this window opened, so joining a long loop doesn't stall. */
const CATCH_UP_MS = 6;
/** A click further behind the playhead than this gets its ring already open,
 * and no sound. */
const LATE_CLICK_MS = 1000;
/** The end of a finished stroke narrows to its taper over this long. */
const TAPER_MS = 400;
/** About how many points smoothing turns each of a trail's points into. */
const SMOOTHED_POINTS_PER_POINT = 2.5;
/** Share of the page's paper that all the resting ink together may hide. */
const MAX_RESTING_COVER = 0.72;

export interface InkPlaybackSettings extends RippleSettings {
  strokeWidth: number;
  trailOpacity: number;
}

/** A trail drawing right now. */
export interface TrailHead {
  index: number;
  trail: TrailState;
  x: number;
  y: number;
  progress: number;
  fade: number;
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

/**
 * How faint resting trails have to be for the page to stay readable under all
 * of them. A few hundred trails rest at RESTING_OPACITY; many thousands rest
 * fainter, so the page doesn't fill in to one solid color. `layers` is how many
 * times over their ink would cover the page.
 */
export function restingOpacityFor(layers: number, trailOpacity: number): number {
  if (!(layers > 0) || !(trailOpacity > 0)) return RESTING_OPACITY;
  const perTrail = 1 - (1 - MAX_RESTING_COVER) ** (1 / layers);
  return Math.min(RESTING_OPACITY, perTrail / trailOpacity);
}

/** Small changes in resting opacity aren't worth redrawing the page for. */
export function isNoticeableChange(before: number, after: number): boolean {
  const ratio = after / before;
  return ratio < 0.8 || ratio > 1.25;
}

/** The px these trails cover with ink, and the area they are spread over. */
function measureInk(
  trails: readonly TrailState[],
  strokeWidth: number,
): { inked: number; area: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let length = 0;
  for (const { variedPoints } of trails) {
    for (let i = 0; i < variedPoints.length; i++) {
      const { x, y } = variedPoints[i];
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      if (i > 0) {
        length += Math.hypot(
          x - variedPoints[i - 1].x,
          y - variedPoints[i - 1].y,
        );
      }
    }
  }
  return {
    inked: length * strokeWidth,
    area: Math.max(0, maxX - minX) * Math.max(0, maxY - minY),
  };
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
  restingOpacity: number,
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
    restingOpacity: settings.clickOpacity * restingOpacity,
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

export class InkPlayback {
  readonly heads: TrailHead[] = [];
  readonly cursors: InkCursor[] = [];
  private trails: readonly TrailState[] = [];
  private ledger = new TrailLedger([], 0, 1);
  /** GPU stroke per trail; -1 until it is first drawn. */
  private slots = new Int32Array(0);
  private nextClick = new Int32Array(0);
  /** Clicks of each trail whose ring is already on the page for good. */
  private inkedClicks = new Int32Array(0);
  /** Trails at rest whose stroke hasn't been handed to the tiles yet. */
  private toRest: number[] = [];
  private restingOpacity = RESTING_OPACITY;
  /** Ink on the page from trails no longer in the loop. */
  private leftoverInk = 0;
  private lastLoopedMs = 0;
  private showClicks = true;

  constructor(
    private readonly ink: InkCanvas,
    private renderer: TrailRenderer,
    private settings: InkPlaybackSettings,
  ) {
    this.applyRippleStyle();
    this.applyStrokeStyle();
  }

  /** Takes a new set of trails. Ones already on the page stay there. */
  setTrails(
    trails: readonly TrailState[],
    windowSize: number,
    loopMs: number,
  ): void {
    const previous = this.trails;
    const previousIndex = new Map(
      previous.map((state, index) => [state.trail.id, index]),
    );
    let surviving = 0;
    let moved = 0;
    /** Whether each trail was here before, just as it is now. */
    const same = trails.map((state) => {
      const before = previousIndex.get(state.trail.id);
      if (before === undefined) return false;
      const isSame =
        previous[before].trail.color === state.trail.color &&
        samePoints(previous[before].variedPoints, state.variedPoints);
      if (isSame) surviving++;
      else moved++;
      return isSame;
    });
    const ledger = new TrailLedger(trails, windowSize, loopMs);
    const slots = new Int32Array(trails.length).fill(-1);
    const inkedClicks = new Int32Array(trails.length);
    const waiting = new Set(this.toRest);
    const toRest: number[] = [];

    // A resize moves every trail, and a different dataset shares none: start
    // the page over, bringing back at once whatever was already drawn. When
    // some carry over, the loop moved on to its next trails and the ink of the
    // ones that left stays.
    const startOver = moved >= surviving;
    if (startOver) {
      this.ink.removeAllStrokes();
      this.ink.clearRipples();
      this.leftoverInk = 0;
    } else {
      const staying = new Set(trails.map((state) => state.trail.id));
      previous.forEach((state, index) => {
        if (!staying.has(state.trail.id)) this.leaveBehind(index);
      });
    }
    trails.forEach((state, index) => {
      const before = previousIndex.get(state.trail.id);
      if (before === undefined) return;
      const atRest = this.ledger.isAtRest(before);
      const standing = this.ledger.standingFade(before, this.lastLoopedMs);
      if (!atRest && standing <= 0) return;
      ledger.restore(index, atRest, standing);
      const kept = !startOver && same[index];
      if (kept) {
        slots[index] = this.slots[before];
        inkedClicks[index] = this.inkedClicks[before];
        if (atRest && waiting.has(before)) toRest.push(index);
        return;
      }
      if (!startOver && this.slots[before] >= 0) {
        this.ink.removeStroke(this.slots[before]);
      }
      if (atRest) toRest.push(index);
    });

    const points = trails.reduce(
      (sum, state) => sum + state.variedPoints.length,
      0,
    );
    this.ink.reserve(points * SMOOTHED_POINTS_PER_POINT);
    this.trails = trails;
    this.ledger = ledger;
    this.slots = slots;
    this.inkedClicks = inkedClicks;
    this.nextClick = new Int32Array(trails.length);
    this.toRest = toRest;
    this.lastLoopedMs = 0;
    this.updateRestingOpacity();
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
        if (this.ledger.isAtRest(index)) this.restClicks(index);
      });
    }
    if (resized || settings.trailOpacity !== before.trailOpacity) {
      this.updateRestingOpacity();
    }
  }

  /** Puts every trail on the page at rest, as if the loop had already played. */
  showAll(): void {
    this.trails.forEach((_, index) => {
      if (this.ledger.isAtRest(index)) return;
      this.ledger.restore(index, true, 0);
      this.toRest.push(index);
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
    if (wrapped) {
      this.settle(this.ledger.wrap());
      this.nextClick.fill(0);
    }
    this.lastLoopedMs = loopedMs;
    const { moving, rested } = this.ledger.advance(loopedMs);
    this.settle(rested);
    this.catchUp();

    this.heads.length = 0;
    this.cursors.length = 0;
    const { trailOpacity } = this.settings;
    for (const { index, progress, fade, heldFade } of moving) {
      const state = this.trails[index];
      const slot = this.slotFor(index);
      const base = this.ledger.isAtRest(index)
        ? this.restingOpacity * trailOpacity
        : 0;
      // A line from an earlier pass never outshines the stroke replacing it.
      const held =
        (progress === null || progress < 1
          ? heldFade
          : Math.min(heldFade, fade)) * trailOpacity;
      if (held > base) {
        this.ink.drawStroke(slot, {
          to: 1,
          opacity: opacityOver(held, base),
          endTaper: 1,
        });
      }
      if (progress === null) continue;

      const breath = breathOf?.(index);
      const target = fade * trailOpacity * (breath?.opacityScale ?? 1);
      const sinceFinished =
        loopedMs - state.startOffsetMs - state.durationMs;
      const stroke = {
        to: progress,
        opacity: opacityOver(target, Math.max(base, held)),
        widthScale: breath?.widthScale ?? 1,
        endTaper: Math.min(1, Math.max(0, sinceFinished / TAPER_MS)),
      };
      // Moving heads paint over everything; finished strokes go under them.
      if (progress < 1 || held > base || base > 0) {
        this.ink.drawActiveStroke(slot, stroke);
      } else {
        this.ink.drawStroke(slot, stroke);
      }

      if (progress < 1) this.addHead(index, state, progress, fade);
      if (showClicks) this.openClicks(index, loopedMs, now, onClick);
    }
  }

  // --- Internals -------------------------------------------------------------

  private slotFor(index: number): number {
    if (this.slots[index] >= 0) return this.slots[index];
    const { trail, variedPoints } = this.trails[index];
    return (this.slots[index] = this.ink.addStroke(variedPoints, {
      color: trail.color,
      variant: 1 + ((index * 7 + 3) % 5),
    }));
  }

  /** Moves trails that came to rest off the per-frame list. */
  private settle(rested: readonly number[]): void {
    for (const index of rested) {
      if (this.slots[index] >= 0) this.restStroke(index, true);
      else this.toRest.push(index);
    }
  }

  /** Keeps the ink of a trail that is leaving the loop, if it was drawn. */
  private leaveBehind(index: number): void {
    const slot = this.slots[index];
    if (this.ledger.isAtRest(index)) {
      if (slot < 0 || this.toRest.includes(index)) this.restStroke(index, false);
    } else if (slot >= 0) {
      // Cut off partway through its first pass: there is no whole line to keep.
      if (this.ledger.standingFade(index, this.lastLoopedMs) <= 0) {
        this.ink.removeStroke(slot);
        return;
      }
      this.restStroke(index, true);
    } else {
      return;
    }
    this.leftoverInk += this.ink.strokeArea(this.slots[index]);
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
    this.ink.rest(
      this.slotFor(index),
      this.restingOpacity * this.settings.trailOpacity,
      shown,
    );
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

  private addHead(
    index: number,
    trail: TrailState,
    progress: number,
    fade: number,
  ): void {
    const { points } = trail.trail;
    const at = Math.min(
      Math.floor((points.length - 1) * progress),
      points.length - 1,
    );
    const cursorType = points[at]?.cursor;
    const { x, y } = curvePointAt(trail.variedPoints, progress);
    this.heads.push({ index, trail, x, y, progress, fade, cursorType });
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
      this.restingOpacity,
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

  private updateRestingOpacity(): void {
    const { strokeWidth, trailOpacity } = this.settings;
    const { inked, area } = measureInk(this.trails, strokeWidth);
    const next = restingOpacityFor(
      area > 0 ? (inked + this.leftoverInk) / area : 0,
      trailOpacity,
    );
    if (!isNoticeableChange(this.restingOpacity, next)) return;
    this.ink.scaleRested(next / this.restingOpacity);
    this.restingOpacity = next;
  }
}
