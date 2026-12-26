// ABOUTME: Draws live trails on an InkCanvas as their points stream in, and keeps every one.
// ABOUTME: A trail that stops moving settles into the page as ink, and its events can be freed.

import type { TrailState } from "../types";
import type { TrailRenderer } from "../styles/trailRenderers";
import { COMPLETED_OPACITY } from "../components/trailPrimitives";
import { getPacedDrawDuration } from "../utils/trailAnimation";
import type { InkCanvas, InkCursor, StrokeState } from "./InkCanvas";
import { curvePointAt } from "./inkGeometry";
import {
  inkRipple,
  splitStroke,
  type InkPlaybackSettings,
} from "./inkPlayback";

/** A stroke that has drawn up to its tip and gained nothing for this long is
 * finished. Longer than the gaps between batches, so someone still moving
 * keeps a solid line. */
export const SETTLE_MS = 8000;
const DIM_FADE_MS = 1200;
/** When finished strokes end up fainter than COMPLETED_OPACITY, they stay at that
 * for a while, so the page shows who was here lately, then sink the rest of the
 * way. On a busy page the newest ones push the older ones out sooner. */
const RECENT_MS = 60_000;
const MAX_RECENT = 60;
const SINK_MS = 8000;
/** With more than this many waiting to settle, or sinking, they do it faster,
 * so a crowd never leaves thousands of strokes to redraw every frame. */
const EASY_CROWD = 150;
const MIN_SETTLE_MS = 2500;
const MIN_SINK_MS = 1000;

const hurried = (ms: number, leastMs: number, count: number) =>
  Math.max(leastMs, ms * Math.min(1, EASY_CROWD / Math.max(1, count)));
const TAPER_MS = 400;

/** One stretch of a person's trail. Coming back after a rest starts another. */
interface Segment {
  slot: number;
  /** Place among all strokes, by when each started. */
  order: number;
  /** Varied points of the trail this stretch covers. */
  from: number;
  to: number;
  settledAt: number | null;
  sinksAt: number;
  /** How far it has sunk to its lasting opacity, 0 to 1. */
  sunk: number;
}

interface LiveEntry {
  trail: TrailState;
  segments: Segment[];
  /** How long drawing the whole trail takes. */
  drawMs: number;
  /** When the drawing would have started, for it to be where it is now. */
  seenAt: number;
  progress: number;
  caughtUpAt: number | null;
  clicksOpened: number;
  /** No longer in the data: nothing more is coming. */
  left: boolean;
}

export interface LiveHead {
  id: string;
  trail: TrailState;
  x: number;
  y: number;
  progress: number;
  cursorType: string | undefined;
}

interface LiveFrameOptions {
  /** Time with pauses taken out. */
  clockMs: number;
  showClicks: boolean;
  onClick?: (click: {
    x: number;
    y: number;
    holdDuration: number | undefined;
  }) => void;
}

/** How visible a stretch is, some ms after it finished and part way sunk. */
export function settledOpacity(
  sinceSettled: number,
  sunk: number,
  lasting: number,
): number {
  const dimmed = Math.min(1, Math.max(0, sinceSettled / DIM_FADE_MS));
  const recent = Math.max(COMPLETED_OPACITY, lasting);
  const opacity = 1 - (1 - recent) * dimmed;
  return opacity + (lasting - opacity) * sunk;
}

export class InkLivePlayback {
  readonly heads: LiveHead[] = [];
  readonly cursors: InkCursor[] = [];
  private entries = new Map<string, LiveEntry>();
  /** Trails that are ink now but still in the data, and the points they had. */
  private inked = new Map<string, number>();
  /** Finished stretches that haven't begun to sink, oldest first. */
  private recent: Segment[] = [];
  private readonly under: { slot: number; at: number; state: StrokeState }[] = [];
  private readonly over: { slot: number; at: number; state: StrokeState }[] = [];
  private strokesStarted = 0;
  /** Stretches done sinking, to hand over as ink this frame. */
  private readonly sunk: Segment[] = [];
  /** How many strokes last frame were sinking, or done and waiting for more. */
  private sinking = 0;
  private waiting = 0;
  private settleMs = SETTLE_MS;
  private lastClockMs: number | null = null;

  constructor(
    private readonly ink: InkCanvas,
    private renderer: TrailRenderer,
    private settings: InkPlaybackSettings,
    /** Opacity finished trails keep for good. */
    private finishedOpacity = COMPLETED_OPACITY,
  ) {
    this.applyRippleStyle();
    this.applyStrokeStyle();
  }

  /** Takes the current data. Trails that left it settle where they stand. */
  setTrails(trails: readonly TrailState[], clockMs: number): void {
    const present = new Set<string>();
    for (const trail of trails) {
      const { id } = trail.trail;
      present.add(id);
      const count = trail.variedPoints.length;
      if (count < 2) continue;
      const entry = this.entries.get(id);
      if (entry) {
        this.updateEntry(entry, trail, clockMs);
        continue;
      }
      const inked = this.inked.get(id);
      if (inked !== undefined && count <= inked) continue;
      this.inked.delete(id);
      this.startEntry(trail, inked === undefined ? 0 : inked - 1, clockMs);
    }
    for (const [id, entry] of this.entries) {
      if (!present.has(id)) entry.left = true;
    }
    for (const id of this.inked.keys()) {
      if (!present.has(id)) this.inked.delete(id);
    }
  }

  setStyle(renderer: TrailRenderer, settings: InkPlaybackSettings): void {
    const before = this.settings;
    const recolored = renderer !== this.renderer;
    this.renderer = renderer;
    this.settings = settings;
    this.applyRippleStyle();
    if (recolored || settings.strokeWidth !== before.strokeWidth) {
      this.applyStrokeStyle();
    }
    if (settings.trailOpacity !== before.trailOpacity) {
      this.ink.scaleRested(settings.trailOpacity / before.trailOpacity);
    }
    // Rings already on the page are in the old style's colors.
    if (recolored) this.ink.clearRipples();
  }

  /** The page changed size, and the ink left on it has to follow. */
  stretch(scaleX: number, scaleY: number): void {
    this.ink.stretch(scaleX, scaleY);
  }

  setFinishedOpacity(opacity: number): void {
    if (opacity === this.finishedOpacity) return;
    this.ink.scaleRested(opacity / this.finishedOpacity);
    this.finishedOpacity = opacity;
  }

  /** Draws one frame. Returns the trails whose data is no longer needed. */
  frame({ clockMs, showClicks, onClick }: LiveFrameOptions): string[] {
    const finished: string[] = [];
    this.under.length = 0;
    this.over.length = 0;
    this.sunk.length = 0;
    this.heads.length = 0;
    this.cursors.length = 0;
    const sinkMs = hurried(SINK_MS, MIN_SINK_MS, this.sinking);
    const sinkStep = (clockMs - (this.lastClockMs ?? clockMs)) / sinkMs;
    this.lastClockMs = clockMs;
    this.settleMs = hurried(SETTLE_MS, MIN_SETTLE_MS, this.waiting);
    this.sinking = 0;
    this.waiting = 0;

    for (const [id, entry] of this.entries) {
      const tracing = this.advance(entry, clockMs);
      this.drawSegments(entry, clockMs, sinkStep);
      if (tracing) this.addHead(id, entry);
      if (showClicks) this.openClicks(entry, clockMs, onClick);
      if (entry.segments.length === 0) {
        this.entries.delete(id);
        this.inked.set(id, entry.trail.variedPoints.length);
        finished.push(id);
      }
    }

    // Finished strokes lie in the order they finished, like the ink they turn
    // into, and the ones above them in the order they started.
    const lasting = this.finishedOpacity * this.settings.trailOpacity;
    this.sunk.sort((a, b) => a.settledAt! - b.settledAt!);
    for (const { slot } of this.sunk) this.ink.rest(slot, lasting, true);
    this.under.sort((a, b) => a.at - b.at);
    for (const { slot, state } of this.under) this.ink.drawStroke(slot, state);
    this.over.sort((a, b) => a.at - b.at);
    for (const { slot, state } of this.over) {
      this.ink.drawActiveStroke(slot, state);
    }
    return finished;
  }

  // --- Internals -------------------------------------------------------------

  private startEntry(trail: TrailState, from: number, clockMs: number): void {
    const last = trail.variedPoints.length - 1;
    const progress = from / last;
    const drawMs = getPacedDrawDuration(trail.variedPoints, trail.durationMs);
    const entry: LiveEntry = {
      trail,
      segments: [],
      drawMs,
      seenAt: clockMs - progress * drawMs,
      progress,
      caughtUpAt: null,
      clicksOpened: trail.clicksWithProgress.filter(
        (click) => click.progress < progress,
      ).length,
      left: false,
    };
    this.addSegment(entry, from);
    this.entries.set(trail.trail.id, entry);
  }

  private addSegment(entry: LiveEntry, from: number): void {
    const { trail, variedPoints } = entry.trail;
    const order = this.strokesStarted++;
    const tone = { color: trail.color, variant: 1 + ((order * 7 + 3) % 5) };
    entry.segments.push({
      slot: this.ink.addStroke(variedPoints.slice(from), tone, from > 0),
      order,
      from,
      to: variedPoints.length - 1,
      settledAt: null,
      sinksAt: Infinity,
      sunk: 0,
    });
  }

  private updateEntry(
    entry: LiveEntry,
    trail: TrailState,
    clockMs: number,
  ): void {
    const before = entry.trail.variedPoints;
    const points = trail.variedPoints;
    const first = before[0];
    const middle = Math.floor((before.length - 1) / 2);
    const moved =
      first.x !== points[0].x ||
      first.y !== points[0].y ||
      before[middle].x !== points[middle]?.x;
    const grown = points.length > before.length;
    entry.trail = trail;
    entry.left = false;
    if (!moved && !grown) return;

    const last = points.length - 1;
    if (moved) {
      // The window changed size: the same path, somewhere else.
      for (const segment of entry.segments) {
        if (segment.settledAt === null) segment.to = last;
        this.ink.updateStroke(
          segment.slot,
          points.slice(segment.from, segment.to + 1),
        );
      }
    }
    if (!grown) return;

    // Carry on from the same place on the page, at the new trail's pace.
    const priorLast = before.length - 1;
    entry.progress = (entry.progress * priorLast) / last;
    entry.drawMs = getPacedDrawDuration(points, trail.durationMs);
    entry.seenAt = clockMs - entry.progress * entry.drawMs;
    entry.caughtUpAt = null;
    const current = entry.segments.find(({ settledAt }) => settledAt === null);
    if (!current) {
      this.addSegment(entry, priorLast);
    } else if (!moved) {
      current.to = last;
      this.ink.updateStroke(current.slot, points.slice(current.from));
    }
  }

  /** Moves the drawing along. True while the head is still tracing. */
  private advance(entry: LiveEntry, clockMs: number): boolean {
    entry.progress = Math.min(1, (clockMs - entry.seenAt) / entry.drawMs);
    if (entry.progress < 1) return true;
    entry.caughtUpAt ??= clockMs;
    if (entry.left || clockMs - entry.caughtUpAt >= this.settleMs) {
      for (const segment of entry.segments) {
        if (segment.settledAt === null) this.settle(segment, clockMs);
      }
    }
    return false;
  }

  private settle(segment: Segment, clockMs: number): void {
    segment.settledAt = clockMs;
    segment.sinksAt =
      clockMs +
      (this.finishedOpacity < COMPLETED_OPACITY ? RECENT_MS : DIM_FADE_MS);
    this.recent = this.recent.filter(({ sinksAt }) => sinksAt > clockMs);
    this.recent.push(segment);
    if (this.recent.length > MAX_RECENT) this.recent.shift()!.sinksAt = clockMs;
  }

  private drawSegments(
    entry: LiveEntry,
    clockMs: number,
    sinkStep: number,
  ): void {
    const { trailOpacity } = this.settings;
    const last = entry.trail.variedPoints.length - 1;
    const lasting = this.finishedOpacity;
    entry.segments = entry.segments.filter((segment) => {
      const { slot, from, to, settledAt } = segment;
      if (settledAt === null) {
        if (entry.progress >= 1) this.waiting++;
        this.over.push({
          slot,
          at: segment.order,
          state: {
            to: Math.min(1, (entry.progress * last - from) / (to - from)),
            opacity: trailOpacity,
          },
        });
        return true;
      }
      if (clockMs > segment.sinksAt) {
        segment.sunk += lasting < COMPLETED_OPACITY ? sinkStep : 1;
        this.sinking++;
      }
      if (segment.sunk >= 1) {
        this.sunk.push(segment);
        return false;
      }
      const since = clockMs - settledAt;
      const share = splitStroke(
        settledOpacity(since, segment.sunk, lasting) * trailOpacity,
        since / DIM_FADE_MS,
      );
      const shape = { to: 1, endTaper: Math.min(1, since / TAPER_MS) };
      this.under.push({
        slot,
        at: settledAt,
        state: { ...shape, opacity: share.under },
      });
      if (share.over > 0) {
        this.over.push({
          slot,
          at: segment.order,
          state: { ...shape, opacity: share.over },
        });
      }
      return true;
    });
  }

  private addHead(id: string, entry: LiveEntry): void {
    const { trail, variedPoints } = entry.trail;
    const { progress } = entry;
    const { x, y } = curvePointAt(variedPoints, progress);
    const last = trail.points.length - 1;
    const cursorType =
      trail.points[Math.min(last, Math.floor(last * progress))]?.cursor;
    this.heads.push({ id, trail: entry.trail, x, y, progress, cursorType });
    this.cursors.push({
      x,
      y,
      type: cursorType,
      color: this.renderer.getCursorColor(trail.color, cursorType),
      opacity: 1,
    });
  }

  private openClicks(
    entry: LiveEntry,
    clockMs: number,
    onClick: LiveFrameOptions["onClick"],
  ): void {
    const { trail, variedPoints, clicksWithProgress } = entry.trail;
    while (entry.clicksOpened < clicksWithProgress.length) {
      const click = clicksWithProgress[entry.clicksOpened];
      if (click.progress > entry.progress) return;
      const { x, y } = curvePointAt(variedPoints, click.progress);
      this.ink.addRipple(
        inkRipple(
          {
            key: `${trail.id}|${click.ts}`,
            x,
            y,
            color: this.renderer.getClickColor(trail.color),
            holdDuration: click.duration,
          },
          this.settings,
        ),
        clockMs,
      );
      onClick?.({ x, y, holdDuration: click.duration });
      entry.clicksOpened++;
    }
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
