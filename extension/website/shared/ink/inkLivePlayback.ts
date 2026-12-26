// ABOUTME: Draws live trails on an InkCanvas as their points stream in, and keeps every one.
// ABOUTME: Once someone stops moving their events can be freed: the ink stays without them.

import type { TrailState } from "../types";
import type { TrailRenderer } from "../styles/trailRenderers";
import { COMPLETED_OPACITY } from "../components/trailPrimitives";
import { getPacedDrawDuration } from "../utils/trailAnimation";
import type { InkCanvas, InkCursor } from "./InkCanvas";
import { curvePointAt } from "./inkGeometry";
import { inkRipple, type InkPlaybackSettings } from "./inkPlayback";

/** A trail that has drawn up to its tip and gained nothing for this long is
 * finished. */
export const SETTLE_MS = 8000;
/** Someone who stops for this long has lifted the pen. Their line may still
 * grow, but not change. */
const REST_MS = 300;

/** The stroke a trail is drawing. */
interface LiveStroke {
  slot: number;
  /** First point of the trail in this stroke. */
  from: number;
  /** Points of the stroke where the line rested before it grew. */
  rests: number[];
  msPerPoint: number;
}

interface LiveEntry {
  trail: TrailState;
  stroke: LiveStroke;
  /** The page changed size. The ink was stretched to follow, but new points no
   * longer fit it exactly, so they start another stroke. */
  resized: boolean;
  /** How long drawing the whole trail takes. */
  drawMs: number;
  /** When the drawing would have started, for it to be where it is now. */
  seenAt: number;
  progress: number;
  caughtUpAt: number | null;
  rested: boolean;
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

export class InkLivePlayback {
  readonly heads: LiveHead[] = [];
  readonly cursors: InkCursor[] = [];
  private entries = new Map<string, LiveEntry>();
  /** Trails that are ink now but still in the data, and the points they had. */
  private inked = new Map<string, number>();
  private strokesStarted = 0;

  constructor(
    private readonly ink: InkCanvas,
    private renderer: TrailRenderer,
    private settings: InkPlaybackSettings,
    /** Opacity finished trails keep for good. */
    private finishedOpacity = COMPLETED_OPACITY,
  ) {
    this.applyRippleStyle();
    this.applyStrokeStyle();
    this.applyOpacity();
  }

  /** Takes the current data. Trails that left it stay as they are. */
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
    this.applyOpacity();
    // Rings already on the page are in the old style's colors.
    if (recolored) this.ink.clearRipples();
  }

  /** The page changed size, and the ink left on it has to follow. */
  stretch(scaleX: number, scaleY: number): void {
    this.ink.stretch(scaleX, scaleY);
  }

  setFinishedOpacity(opacity: number): void {
    this.finishedOpacity = opacity;
    this.applyOpacity();
  }

  /** Draws one frame. Returns the trails whose data is no longer needed. */
  frame({ clockMs, showClicks, onClick }: LiveFrameOptions): string[] {
    const finished: string[] = [];
    this.heads.length = 0;
    this.cursors.length = 0;
    for (const [id, entry] of this.entries) {
      const tracing = this.advance(entry, clockMs);
      if (tracing) this.addHead(id, entry);
      if (showClicks) this.openClicks(entry, clockMs, onClick);
      if (tracing) continue;
      if (entry.left || clockMs - entry.caughtUpAt! >= SETTLE_MS) {
        this.rest(entry, clockMs);
        this.entries.delete(id);
        this.inked.set(id, entry.trail.variedPoints.length);
        finished.push(id);
      }
    }
    this.ink.advanceInk(clockMs);
    return finished;
  }

  // --- Internals -------------------------------------------------------------

  private startEntry(trail: TrailState, from: number, clockMs: number): void {
    const last = trail.variedPoints.length - 1;
    const progress = from / last;
    const drawMs = getPacedDrawDuration(trail.variedPoints, trail.durationMs);
    const entry: LiveEntry = {
      trail,
      stroke: this.addStroke(trail, drawMs, from),
      resized: false,
      drawMs,
      seenAt: clockMs - progress * drawMs,
      progress,
      caughtUpAt: null,
      rested: false,
      clicksOpened: trail.clicksWithProgress.filter(
        (click) => click.progress < progress,
      ).length,
      left: false,
    };
    this.entries.set(trail.trail.id, entry);
  }

  private addStroke(
    { trail, variedPoints }: TrailState,
    drawMs: number,
    from: number,
  ): LiveStroke {
    const order = this.strokesStarted++;
    const msPerPoint = drawMs / (variedPoints.length - 1);
    return {
      slot: this.ink.addStroke(
        variedPoints.slice(from),
        { color: trail.color, variant: 1 + ((order * 7 + 3) % 5) },
        { bluntStart: from > 0, bluntEnd: true, msPerPoint },
      ),
      from,
      rests: [],
      msPerPoint,
    };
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
    if (moved) entry.resized = true;
    const startsAnew = entry.resized || !this.ink.hasStroke(entry.stroke.slot);
    if (grown && startsAnew) {
      this.trace(entry, 1, clockMs);
      this.ink.finishStroke(entry.stroke.slot, clockMs);
    }
    entry.trail = trail;
    entry.left = false;
    if (!grown) return;

    // Carry on from the same place on the page, at the new trail's pace.
    const priorLast = before.length - 1;
    const last = points.length - 1;
    entry.progress = (entry.progress * priorLast) / last;
    entry.drawMs = getPacedDrawDuration(points, trail.durationMs);
    entry.seenAt = clockMs - entry.progress * entry.drawMs;
    entry.caughtUpAt = null;
    if (startsAnew) {
      entry.stroke = this.addStroke(entry.trail, entry.drawMs, priorLast);
      entry.resized = false;
    } else {
      const { slot, from, rests, msPerPoint } = entry.stroke;
      if (entry.rested) rests.push(priorLast - from);
      this.ink.growStroke(slot, points.slice(from), {
        bluntStart: from > 0,
        bluntEnd: true,
        msPerPoint,
        rests,
      });
    }
    entry.rested = false;
  }

  /** Moves the drawing along. True while the head is still tracing. */
  private advance(entry: LiveEntry, clockMs: number): boolean {
    entry.progress = Math.min(1, (clockMs - entry.seenAt) / entry.drawMs);
    if (entry.progress < 1) {
      this.trace(entry, entry.progress, clockMs);
      return true;
    }
    if (entry.caughtUpAt === null) {
      entry.caughtUpAt = clockMs;
      this.trace(entry, 1, entry.seenAt + entry.drawMs);
    }
    if (clockMs - entry.caughtUpAt >= REST_MS) this.rest(entry, clockMs);
    return false;
  }

  /** Draws up to `progress` of the whole trail, reached at `at`. */
  private trace(entry: LiveEntry, progress: number, at: number): void {
    const { stroke, drawMs } = entry;
    const last = entry.trail.variedPoints.length - 1;
    const length = last - stroke.from;
    this.ink.traceStroke(
      stroke.slot,
      Math.min(1, (progress * last - stroke.from) / length),
      at,
      (drawMs * length) / last,
    );
  }

  private rest(entry: LiveEntry, clockMs: number): void {
    if (entry.rested) return;
    entry.rested = true;
    this.ink.finishStroke(entry.stroke.slot, clockMs);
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

  private applyOpacity(): void {
    const { trailOpacity } = this.settings;
    this.ink.setOpacity(trailOpacity, trailOpacity * this.finishedOpacity);
  }

  private applyRippleStyle(): void {
    this.ink.setRippleStyle({
      rings: Math.max(1, this.settings.clickNumRings),
      ringDelayMs: this.settings.clickRingDelayMs,
      strokeWidth: this.settings.clickStrokeWidth,
    });
  }
}
