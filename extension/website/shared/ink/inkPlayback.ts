// ABOUTME: Plays a loop of recorded trails on an InkCanvas, keeping every trail on the page.
// ABOUTME: Ink stacks in the order it was drawn, across loop restarts and data refreshes.

import type { TrailState } from "../types";
import type { TrailRenderer } from "../styles/trailRenderers";
import { parseColor } from "../styles/trailRenderers";
import type { RippleSettings } from "../components/ClickRipple";
import { getRippleGeometry } from "../components/ClickRipple";
import { strokeVariant } from "../components/trailPrimitives";
import { InkBacklog, type PastTrail } from "./inkBacklog";
import type { InkCanvas, InkCursor, InkRipple } from "./InkCanvas";
import { curvePointAt, type Point } from "./inkGeometry";
import { TrailLedger, type FinishedTrail } from "./trailLedger";

/** A click further behind the playhead than this gets its ring already open,
 * and no sound. */
const LATE_CLICK_MS = 1000;
/** On joining a loop partway, trails done for longer than this are simply on the
 * page already. */
const LONG_DONE_MS = 6000;
/** Trails brought onto a page already playing come in one by one over this
 * long. */
const ARRIVE_OVER_MS = 6000;
/** They are this much older than the page, so they come in as faint as ink gets
 * rather than in the middle of what is happening. */
const LONG_AGO_MS = 24 * 60 * 60 * 1000;
/** About how many points smoothing turns each of a trail's points into. */
const SMOOTHED_POINTS_PER_POINT = 2.5;

export interface InkPlaybackSettings extends RippleSettings {
  strokeWidth: number;
  trailOpacity: number;
}

export interface InkPlaylist {
  loopMs: number;
  /** Size of the page the trails were laid out on, if they stretch with it. */
  page?: { width: number; height: number };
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
    key: click.key,
    x: click.x,
    y: click.y,
    outerRadius: outer.ringTargetRadius,
    coreRadius: rings[0].ringTargetRadius,
    velocity: outer.ringTargetRadius / outer.ringDuration,
    color: parseColor(click.color) ?? [0, 0, 0],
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

/**
 * Every bit of a trail lies where it was drawn, over whatever was drawn before
 * it, and nothing later moves it: not the trail finishing, the loop restarting,
 * or more data arriving. A trail drawn again goes on top, as a pen would.
 */
export class InkPlayback {
  readonly heads: TrailHead[] = [];
  readonly cursors: InkCursor[] = [];
  private trails: readonly TrailState[] = [];
  private ledger = new TrailLedger([], 1);
  /** GPU stroke per trail; -1 until it is first drawn. */
  private slots = new Int32Array(0);
  private nextClick = new Int32Array(0);
  /** Clicks of each trail whose ring is already on the page for good. */
  private inkedClicks = new Int32Array(0);
  /** Trails from before the page was playing, which go under everything. */
  private readonly past: InkBacklog;
  /** Trails brought in while it plays. */
  private readonly arriving: InkBacklog;
  private loopedMs = 0;
  private showClicks = true;
  /** Nothing has been drawn since the page was cleared. */
  private bare = true;
  private page: InkPlaylist["page"];
  /** Strokes that were stretched with the page. New points no longer fit them
   * exactly, so their trails get another stroke when next drawn. */
  private readonly stretched = new Set<number>();

  constructor(
    private readonly ink: InkCanvas,
    private renderer: TrailRenderer,
    private settings: InkPlaybackSettings,
  ) {
    const onDone = ({ index, startsAt }: PastTrail) => {
      if (index >= 0) this.restClicks(index, startsAt);
    };
    this.past = new InkBacklog(ink, onDone);
    this.arriving = new InkBacklog(ink, onDone, ARRIVE_OVER_MS);
    this.applyRippleStyle();
    this.applyStrokeStyle();
    this.applyOpacity();
  }

  /**
   * Takes a new set of trails. Ones already on the page stay there. Returns
   * whether the loop plays on from where it is, which it does when nothing
   * changed but trails added further along; otherwise it starts from the top.
   */
  setTrails(
    trails: readonly TrailState[],
    { loopMs, page }: InkPlaylist,
  ): boolean {
    const previous = this.trails;
    const resized = this.stretchTo(page);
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
        (resized || samePoints(before.variedPoints, next.variedPoints));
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
      !resized &&
      previous.length > 0 &&
      surviving === previous.length &&
      rescheduled === 0 &&
      loopMs > this.loopedMs &&
      trails.every(
        ({ startOffsetMs }, index) =>
          known.has(index) || startOffsetMs > this.loopedMs,
      );
    // Other settings can move every trail, and a different dataset shares none:
    // start the page over, bringing back at once whatever was already drawn.
    // When some carry over, the loop moved on to its next trails and the ink of
    // the ones that left stays.
    const startOver = moved >= surviving;

    const { now, passStart } = this.ledger;
    const ledger = new TrailLedger(trails, loopMs);
    const slots = new Int32Array(trails.length).fill(-1);
    const inkedClicks = new Int32Array(trails.length);
    const nextClick = new Int32Array(trails.length);
    /** Trails whose line has to be built and laid again. */
    const redone: number[] = [];

    if (startOver) {
      this.ink.removeAllStrokes();
      this.stretched.clear();
      this.ink.clearRipples();
      this.past.clear();
      this.arriving.clear();
      this.bare = true;
    } else {
      // What a trail had drawn so far stays, as if the pen was lifted there.
      if (!carryOn) {
        for (const { index } of this.ledger.inProgress) {
          if (this.slots[index] >= 0) {
            this.ink.finishStroke(this.slots[index], now);
          }
        }
      }
      previous.forEach((_, before) => {
        if (moves[before] < 0 && this.ledger.isLaid(before)) {
          this.restClicks(before, this.latestStartOf(before));
        }
      });
    }
    previous.forEach((_, before) => {
      const index = moves[before];
      if (index < 0) return;
      if (!startOver && same[before]) {
        slots[index] = this.slots[before];
        inkedClicks[index] = this.inkedClicks[before];
        if (carryOn) nextClick[index] = this.nextClick[before];
        return;
      }
      if (!startOver && this.slots[before] >= 0) {
        this.ink.removeStroke(this.slots[before]);
        this.stretched.delete(this.slots[before]);
      }
      if (this.ledger.isLaid(before)) redone.push(index);
    });
    const again = new Set(redone);
    for (const backlog of [this.past, this.arriving]) {
      backlog.drop(({ index }) => index >= 0 && again.has(moves[index]));
      for (const trail of backlog.pending()) {
        if (trail.index >= 0) trail.index = moves[trail.index];
      }
    }
    ledger.takeOver(this.ledger, (index) => moves[index], carryOn);
    const ended = trails.flatMap(({ startOffsetMs, durationMs }, index) =>
      startOffsetMs + durationMs > 0 || known.has(index) ? [] : [index],
    );
    for (const index of ended) ledger.lay(index);
    // Stacked as they were: this pass had drawn over the one before it.
    const drawnThisPass = this.loopedMs;

    const points = trails.reduce(
      (sum, state) => sum + state.variedPoints.length,
      0,
    );
    this.ink.reserve(points * SMOOTHED_POINTS_PER_POINT);
    this.trails = trails;
    this.ledger = ledger;
    this.slots = slots;
    this.inkedClicks = inkedClicks;
    this.nextClick = nextClick;
    this.past.add([
      ...redone.map((index) => {
        const { startOffsetMs, durationMs } = trails[index];
        const again = startOffsetMs + durationMs <= drawnThisPass;
        return this.pastTrail(
          index,
          passStart + startOffsetMs - (again ? 0 : loopMs),
        );
      }),
      ...ended.map((index) =>
        this.pastTrail(index, ledger.passStart + trails[index].startOffsetMs),
      ),
    ]);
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
    this.applyOpacity();
    if (recolored) {
      this.ink.clearRipples();
      this.trails.forEach((_, index) => {
        this.inkedClicks[index] = 0;
        if (this.ledger.isLaid(index)) {
          this.restClicks(index, this.latestStartOf(index));
        }
      });
    }
  }

  /** Puts every trail on the page, as if the loop had already played: at once,
   * or `gently`, a few at a time and as old ink. With a `share`, only that
   * much of them, the last to start. */
  showAll(gently = false, share = 1): void {
    const missing = this.trails
      .map((_, index) => index)
      .sort((a, b) => this.latestStartOf(a) - this.latestStartOf(b))
      .slice(Math.round(this.trails.length * (1 - share)))
      .filter((index) => !this.ledger.isLaid(index));
    for (const index of missing) this.ledger.lay(index);
    const backlog = gently ? this.arriving : this.past;
    const agoMs = gently ? LONG_AGO_MS : 0;
    backlog.add(
      missing.map((index) =>
        this.pastTrail(index, this.latestStartOf(index) - agoMs),
      ),
    );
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
    const { started, drawing, finished, cut } = this.ledger.advance(
      loopedMs,
      wrapped,
    );
    if (wrapped) this.nextClick.fill(0);
    this.loopedMs = loopedMs;
    const clockMs = this.ledger.now;
    for (const { index } of cut) {
      if (this.slots[index] >= 0) {
        this.ink.finishStroke(this.slots[index], clockMs);
      }
    }

    const isPast = ({ finishedAt }: FinishedTrail) =>
      this.bare && clockMs - finishedAt > LONG_DONE_MS;
    const missed = finished.filter(isPast);
    const isMissed = new Set(missed.map(({ index }) => index));
    for (const index of started) {
      this.arriving.drop((trail) => trail.index === index);
      if (this.stretched.delete(this.slots[index])) this.slots[index] = -1;
      if (!isMissed.has(index)) this.ink.beginStroke(this.slotFor(index));
    }
    this.past.add(
      missed.map(({ index, startedAt }) => this.pastTrail(index, startedAt)),
    );
    for (const { index, startedAt, finishedAt } of finished) {
      if (isMissed.has(index)) continue;
      const slot = this.slotFor(index);
      const { durationMs } = this.trails[index];
      this.ink.traceStroke(slot, 1, finishedAt, durationMs);
      this.ink.finishStroke(slot, finishedAt);
      if (showClicks && !wrapped)
        this.openClicks(index, loopedMs, now, onClick);
      this.restClicks(index, startedAt);
    }

    this.heads.length = 0;
    this.cursors.length = 0;
    for (const { index, progress } of drawing) {
      const breath = breathOf?.(index);
      this.ink.traceStroke(
        this.slotFor(index),
        progress,
        clockMs,
        this.trails[index].durationMs,
        breath && { strength: breath.opacityScale, width: breath.widthScale },
      );
      this.addHead(index, this.trails[index], progress);
      if (showClicks) this.openClicks(index, loopedMs, now, onClick);
    }

    this.past.run(clockMs);
    // Each piece goes under all the ones before it, so the oldest go last.
    if (this.past.isEmpty) this.arriving.run(clockMs);
    this.ink.advanceInk(clockMs);
    this.bare = false;
  }

  // --- Internals -------------------------------------------------------------

  /** Stretches everything on the page to a new page size, also the ink of
   * trails that have left the data. Returns whether the size changed. */
  private stretchTo(page: InkPlaylist["page"]): boolean {
    // A hidden page has no size.
    if (!page || page.width <= 0 || page.height <= 0) return false;
    const before = this.page;
    this.page = page;
    if (!before) return false;
    if (before.width === page.width && before.height === page.height) {
      return false;
    }
    this.ink.stretch(page.width / before.width, page.height / before.height);
    for (const slot of this.slots) if (slot >= 0) this.stretched.add(slot);
    return true;
  }

  private slotFor(index: number): number {
    const slot = this.slots[index];
    if (slot >= 0 && this.ink.hasStroke(slot)) return slot;
    return (this.slots[index] = this.addStroke(this.trails[index]));
  }

  private addStroke({ trail, variedPoints, durationMs }: TrailState): number {
    return this.ink.addStroke(
      variedPoints,
      { color: trail.color, variant: strokeVariant(trail.id) },
      { msPerPoint: durationMs / Math.max(1, variedPoints.length - 1) },
    );
  }

  /** When a trail last began: in this pass of the loop, or else the one before. */
  private latestStartOf(index: number): number {
    const { startOffsetMs, durationMs } = this.trails[index];
    const isDone = startOffsetMs + durationMs <= this.loopedMs;
    return (
      this.ledger.passStart + startOffsetMs - (isDone ? 0 : this.ledger.loopMs)
    );
  }

  /** A trail to put on the page as if it had been drawn from `startsAt`. */
  private pastTrail(index: number, startsAt: number): PastTrail {
    const state = this.trails[index];
    const past: PastTrail = {
      index,
      startsAt,
      durationMs: state.durationMs,
      // It may have left the data by the time its turn comes.
      slot: () =>
        past.index >= 0 ? this.slotFor(past.index) : this.addStroke(state),
    };
    return past;
  }

  private applyOpacity(): void {
    this.ink.setOpacity(this.settings.trailOpacity * this.renderer.inkOpacity);
  }

  /** Leaves the rings of a trail that began at `startsAt` on the page. */
  private restClicks(index: number, startsAt: number): void {
    if (!this.showClicks) return;
    const { trail, clicksWithProgress, durationMs } = this.trails[index];
    for (let i = this.inkedClicks[index]; i < clicksWithProgress.length; i++) {
      this.ink.addRestedRipple(
        this.rippleFor(trail, i, index),
        startsAt + clicksWithProgress[i].progress * durationMs,
      );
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
      const madeAt = this.ledger.passStart + clickedAt;
      this.inkedClicks[index] = Math.max(
        this.inkedClicks[index],
        clickIndex + 1,
      );
      if (loopedMs - clickedAt > LATE_CLICK_MS) {
        this.ink.addRestedRipple(ripple, madeAt);
        continue;
      }
      this.ink.addRipple(ripple, now, madeAt);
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
      opacity: this.settings.clickOpacity,
    });
  }
}
