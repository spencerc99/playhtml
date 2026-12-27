// ABOUTME: Puts trails on the page that were drawn before anyone was looking, under what is there.
// ABOUTME: Works back in time from the newest, so they stack just as if they had been drawn in their time.

import type { InkCanvas } from "./InkCanvas";

/** Milliseconds of each frame that may go to it, so a long history doesn't
 * stall the page. */
const FRAME_MS = 6;
/** How much history goes down at a time. Pieces drawn within it are sorted. */
const STEP_MS = 400;

export interface PastTrail {
  /** The trail's place in the data; -1 once it has left. */
  index: number;
  startsAt: number;
  durationMs: number;
  /** Adds its stroke, when its turn comes. */
  slot: () => number;
}

interface OpenTrail {
  past: PastTrail;
  slot: number;
  /** The piece to lay next, from the last to the first. */
  next: number;
}

const endOf = ({ startsAt, durationMs }: PastTrail) => startsAt + durationMs;

export class InkBacklog {
  /** Latest to end first. */
  private waiting: PastTrail[] = [];
  private at = 0;
  private open: OpenTrail[] = [];
  /** How far back it has got. */
  private playedTo = Infinity;
  private began: number | null = null;
  private from = 0;
  private to = 0;

  constructor(
    private readonly ink: InkCanvas,
    private readonly onDone: (past: PastTrail) => void,
    /** Spreads the trails out over this long. */
    private readonly overMs = 0,
  ) {}

  get isEmpty(): boolean {
    return this.open.length === 0 && this.at >= this.waiting.length;
  }

  add(trails: readonly PastTrail[]): void {
    if (trails.length === 0) return;
    this.waiting = [...this.waiting.slice(this.at), ...trails].sort(
      (a, b) => endOf(b) - endOf(a),
    );
    this.at = 0;
    this.from = endOf(this.waiting[0]);
    this.to = this.waiting.reduce(
      (start, { startsAt }) => Math.min(start, startsAt),
      Infinity,
    );
    this.playedTo = Math.max(this.playedTo, this.from);
    this.began = null;
  }

  clear(): void {
    this.waiting = [];
    this.at = 0;
    this.open = [];
  }

  /** Gives up on trails, leaving what is on the page of them already. */
  drop(goes: (past: PastTrail) => boolean): void {
    if (this.isEmpty) return;
    this.open = this.open.filter(({ past }) => !goes(past));
    this.waiting = this.waiting.slice(this.at).filter((past) => !goes(past));
    this.at = 0;
  }

  /** Every trail not yet whole on the page. */
  *pending(): Generator<PastTrail> {
    for (const { past } of this.open) yield past;
    for (let i = this.at; i < this.waiting.length; i++) yield this.waiting[i];
  }

  run(now: number): void {
    if (this.isEmpty) return;
    this.began ??= now;
    const target =
      this.overMs > 0
        ? this.from -
          (this.from - this.to) * Math.min(1, (now - this.began) / this.overMs)
        : -Infinity;
    const startedAt = performance.now();
    while (!this.isEmpty && performance.now() - startedAt < FRAME_MS) {
      if (this.open.length === 0) {
        this.playedTo = Math.min(this.playedTo, endOf(this.waiting[this.at]));
      }
      if (this.playedTo < target) break;
      this.playedTo -= STEP_MS;
      this.step();
      if (this.playedTo <= target) break;
    }
  }

  private step(): void {
    const { ink, playedTo } = this;
    while (
      this.at < this.waiting.length &&
      endOf(this.waiting[this.at]) >= playedTo
    ) {
      const past = this.waiting[this.at++];
      const slot = past.slot();
      const next = (ink.piecesOf(slot)?.count ?? 0) - 1;
      this.open.push({ past, slot, next });
    }
    const due: { slot: number; piece: number; from: number; to: number }[] = [];
    this.open = this.open.filter((trail) => {
      const { past, slot } = trail;
      const { startsAt, durationMs } = past;
      const starts = ink.piecesOf(slot)?.starts;
      if (starts) {
        for (; trail.next >= 0; trail.next--) {
          const piece = trail.next;
          const from = startsAt + starts[piece] * durationMs;
          if (from < playedTo) return true;
          const to = startsAt + starts[piece + 1] * durationMs;
          due.push({ slot, piece, from, to });
        }
      }
      this.onDone(past);
      return false;
    });
    due.sort((a, b) => b.from - a.from);
    for (const { slot, piece, from, to } of due) {
      ink.layUnder(slot, piece, from, to);
    }
  }
}
