// ABOUTME: Keeps every piece of every stroke in the order it was drawn, like ink on real paper.
// ABOUTME: The pieces at a moving tip are drawn each frame; the rest are ink the tiles can hold.

import type { InkPieces } from "./inkGeometry";

/** The end of a finished stroke narrows to its taper over this long. */
export const TAPER_MS = 400;
/** A piece still waiting for the rest of its stroke after this long lets later
 * ones go first, sooner in a crowd. Someone holding still would hold up the
 * whole page. */
const OVERDUE_MS = 5000;
/** With more wet pieces than this, they wait less for each other, so a crowd
 * never leaves too many to redraw every frame. */
const EASY_WET = 1500;
const MAX_HURRY = 8;

/** Numbers kept per piece of ink: strength and width at its start and end. */
export const TRAITS = 4;
/** Traits are stored in 16 bits, from 0 to this. */
export const MAX_TRAIT = 4;

/** How a pen stroke varies along the way, against its own style. */
export interface Touch {
  strength: number;
  width: number;
}

const EVEN: Touch = { strength: 1, width: 1 };

export interface WetPiece {
  slot: number;
  piece: number;
  /** Which time through its stroke this belongs to. */
  pass: number;
  /** When it was drawn. */
  from: number;
  to: number;
  start: Touch;
  end: Touch;
}

interface TimedStroke {
  pieces: InkPieces;
  pass: number;
  /** Pieces begun in this pass. */
  begun: number;
  /** How far this pass has come. */
  tip: number;
  finishedAt: number | null;
  /** The piece being drawn. */
  latest: WetPiece | null;
  /** Where each piece lies: 1 and up in the ink, -1 and down in the ink that
   * went underneath, 0 nowhere. */
  inked: Int32Array;
}

function grow<T extends Float32Array | Int32Array | Uint16Array>(
  array: T,
  length: number,
): T {
  if (array.length >= length) return array;
  const Kind = array.constructor as new (length: number) => T;
  const next = new Kind(Math.max(length, array.length * 2));
  next.set(array);
  return next;
}

/** Pieces of ink, each lying on (or, for older ink, under) the one before. */
export class InkList {
  /** Counting ones drawn again since. */
  count = 0;
  /** Stroke of each piece; -1 once it has been drawn again on top. */
  slots: Int32Array = new Int32Array(1024);
  pieces: Int32Array = new Int32Array(1024);
  /** Centerline bounds, four numbers per piece. */
  bounds: Float32Array = new Float32Array(4096);
  /** When each piece was begun and done, in seconds. */
  times: Float32Array = new Float32Array(2048);
  /** TRAITS numbers per piece. */
  traits: Uint16Array = new Uint16Array(1024 * TRAITS);
  private gaps = 0;

  add(
    { slot, piece, from, to, start, end }: Omit<WetPiece, "pass">,
    { bounds }: InkPieces,
  ): number {
    const index = this.count++;
    this.slots = grow(this.slots, this.count);
    this.pieces = grow(this.pieces, this.count);
    this.bounds = grow(this.bounds, this.count * 4);
    this.times = grow(this.times, this.count * 2);
    this.traits = grow(this.traits, this.count * TRAITS);
    this.slots[index] = slot;
    this.pieces[index] = piece;
    this.setBounds(index, bounds);
    this.times[index * 2] = from / 1000;
    this.times[index * 2 + 1] = to / 1000;
    [start.strength, start.width, end.strength, end.width].forEach(
      (value, offset) => {
        const share = Math.min(1, Math.max(0, value / MAX_TRAIT));
        this.traits[index * TRAITS + offset] = Math.round(share * 0xffff);
      },
    );
    return index;
  }

  drop(index: number): void {
    if (this.slots[index] >= 0) this.gaps++;
    this.slots[index] = -1;
  }

  clear(): void {
    this.count = 0;
    this.gaps = 0;
  }

  setBounds(index: number, bounds: Float32Array): void {
    const at = this.pieces[index] * 4;
    this.bounds.set(bounds.subarray(at, at + 4), index * 4);
  }

  /**
   * Closes the gaps left by ink that was drawn again. Returns, for a count of
   * pieces before, how many of them are left; null if it wasn't worth it.
   */
  compact(
    onMoved: (slot: number, piece: number, index: number) => void,
  ): ((count: number) => number) | null {
    if (this.gaps < 4096 || this.gaps < this.count / 2) return null;
    const left = new Int32Array(this.count + 1);
    let kept = 0;
    for (let i = 0; i < this.count; i++) {
      left[i] = kept;
      const slot = this.slots[i];
      if (slot < 0) continue;
      this.slots[kept] = slot;
      this.pieces[kept] = this.pieces[i];
      this.bounds.copyWithin(kept * 4, i * 4, i * 4 + 4);
      this.times.copyWithin(kept * 2, i * 2, i * 2 + 2);
      this.traits.copyWithin(kept * TRAITS, i * TRAITS, (i + 1) * TRAITS);
      onMoved(slot, this.pieces[kept], kept);
      kept++;
    }
    left[this.count] = kept;
    this.count = kept;
    this.gaps = 0;
    return (count) => left[count];
  }
}

export class InkTimeline {
  /** In the order they were drawn, all of them over the ink. */
  readonly wet: WetPiece[] = [];
  /** Ink in the order it was drawn. */
  readonly ink = new InkList();
  /** Older ink, brought in later: each piece lies under everything before it. */
  readonly under = new InkList();
  private strokes = new Map<number, TimedStroke>();
  private fresh: WetPiece[] = [];
  private now = 0;

  /** Registers a stroke, or gives one that grew its new pieces. */
  setStroke(slot: number, pieces: InkPieces): void {
    const stroke = this.strokes.get(slot);
    const inked = new Int32Array(pieces.count);
    if (!stroke) {
      this.strokes.set(slot, {
        pieces,
        pass: 0,
        begun: 0,
        tip: 0,
        finishedAt: null,
        latest: null,
        inked,
      });
      return;
    }
    inked.set(stroke.inked.subarray(0, pieces.count));
    stroke.pieces = pieces;
    stroke.inked = inked;
    stroke.finishedAt = null;
    // The old one was a share of a shorter line.
    stroke.tip = 0;
    stroke.begun = Math.min(stroke.begun, pieces.count);
  }

  removeStroke(slot: number): void {
    const stroke = this.strokes.get(slot);
    if (!stroke) return;
    for (const place of stroke.inked) this.dropInk(place);
    this.strokes.delete(slot);
    this.dropWet((piece) => piece.slot === slot);
  }

  /** Takes everything off the page, keeping the strokes. */
  clear(): void {
    this.strokes.clear();
    this.wet.length = 0;
    this.fresh = [];
    this.ink.clear();
    this.under.clear();
  }

  /** Starts over from the beginning of a stroke, over whatever is there. */
  begin(slot: number): void {
    const stroke = this.strokes.get(slot);
    if (!stroke || (stroke.pass === 0 && stroke.begun === 0)) return;
    stroke.pass++;
    stroke.begun = 0;
    stroke.tip = 0;
    stroke.finishedAt = null;
    stroke.latest = null;
  }

  /** Moves the tip of a stroke along. `now` is when it got there. */
  trace(
    slot: number,
    progress: number,
    now: number,
    durationMs: number,
    touch: Touch = EVEN,
  ): void {
    const stroke = this.strokes.get(slot);
    if (!stroke) return;
    const { starts, count } = stroke.pieces;
    stroke.tip = progress;
    if (stroke.latest) stroke.latest.end = touch;
    const timeOf = (at: number) => now - (progress - at) * durationMs;
    while (stroke.begun < count && starts[stroke.begun] <= progress) {
      const piece = stroke.begun++;
      stroke.latest = {
        slot,
        piece,
        pass: stroke.pass,
        from: timeOf(starts[piece]),
        to: timeOf(starts[piece + 1]),
        start: touch,
        end: touch,
      };
      this.fresh.push(stroke.latest);
    }
  }

  /** The stroke ends where its tip is. */
  finish(slot: number, now: number): void {
    const stroke = this.strokes.get(slot);
    if (stroke) stroke.finishedAt ??= now;
  }

  /** Puts a piece drawn long ago under everything on the page. */
  layUnder(slot: number, piece: number, from: number, to: number): void {
    const stroke = this.strokes.get(slot);
    if (!stroke || stroke.inked[piece] !== 0) return;
    const index = this.under.add(
      { slot, piece, from, to, start: EVEN, end: EVEN },
      stroke.pieces,
    );
    stroke.inked[piece] = -1 - index;
  }

  /** Pieces of a stroke, for laying them. */
  piecesOf(slot: number): InkPieces | null {
    return this.strokes.get(slot)?.pieces ?? null;
  }

  /** Lines up what was drawn since the last frame, and turns what won't change
   * any more into ink. */
  advance(now: number, canInk = true): void {
    this.now = now;
    if (this.fresh.length > 0) {
      this.fresh.sort((a, b) => a.from - b.from);
      this.wet.push(...this.fresh);
      this.fresh = [];
    }
    if (!canInk) return;
    const hurry = Math.min(MAX_HURRY, Math.max(1, this.wet.length / EASY_WET));
    const overdue = OVERDUE_MS / hurry ** 2;
    let waiting = 0;
    let at = 0;
    for (; at < this.wet.length; at++) {
      const piece = this.wet[at];
      if (this.isSettled(piece)) {
        this.addInk(piece);
        continue;
      }
      if (now - piece.to < overdue) break;
      this.wet[waiting++] = piece;
    }
    if (at > waiting) this.wet.splice(waiting, at - waiting);
  }

  /** How far the stroke of a wet piece has come, and how tapered its end is. */
  tipOf(slot: number): { progress: number; taper: number } {
    const stroke = this.strokes.get(slot);
    if (!stroke) return { progress: 1, taper: 1 };
    const { tip, finishedAt } = stroke;
    const taper =
      finishedAt === null
        ? 0
        : Math.min(1, Math.max(0, (this.now - finishedAt) / TAPER_MS));
    return { progress: tip, taper };
  }

  /** Whether the tip of a stroke is on the page and may still move. */
  isDrawing(slot: number): boolean {
    const stroke = this.strokes.get(slot);
    return Boolean(stroke && stroke.begun > 0 && stroke.finishedAt === null);
  }

  isLatestPass(piece: WetPiece): boolean {
    return this.strokes.get(piece.slot)?.pass === piece.pass;
  }

  /** Closes the gaps left by ink that was drawn again. Returns what is left of
   * a count of pieces in each list; null if neither changed. */
  compact(): {
    ink: (count: number) => number;
    under: (count: number) => number;
  } | null {
    const place = (slot: number, piece: number, value: number) => {
      this.strokes.get(slot)!.inked[piece] = value;
    };
    const ink = this.ink.compact((slot, piece, i) => place(slot, piece, i + 1));
    const under = this.under.compact((slot, piece, i) =>
      place(slot, piece, -1 - i),
    );
    if (!ink && !under) return null;
    const same = (count: number) => count;
    return { ink: ink ?? same, under: under ?? same };
  }

  /** Takes the bounds of the ink again, after its strokes moved. */
  refreshBounds(): void {
    for (const list of [this.ink, this.under]) {
      for (let i = 0; i < list.count; i++) {
        const stroke = this.strokes.get(list.slots[i]);
        if (stroke) list.setBounds(i, stroke.pieces.bounds);
      }
    }
  }

  // --- Internals -------------------------------------------------------------

  /** Whether nothing its stroke does next will change this piece. */
  private isSettled({ slot, piece, pass }: WetPiece): boolean {
    const stroke = this.strokes.get(slot);
    if (!stroke || stroke.pass !== pass) return true;
    if (stroke.finishedAt !== null) {
      return this.now - stroke.finishedAt >= TAPER_MS;
    }
    return stroke.tip >= stroke.pieces.settled[piece];
  }

  private addInk(wet: WetPiece): void {
    const stroke = this.strokes.get(wet.slot);
    if (!stroke) return;
    this.dropInk(stroke.inked[wet.piece]);
    stroke.inked[wet.piece] = this.ink.add(wet, stroke.pieces) + 1;
  }

  private dropInk(place: number): void {
    if (place > 0) this.ink.drop(place - 1);
    else if (place < 0) this.under.drop(-1 - place);
  }

  private dropWet(goes: (piece: WetPiece) => boolean): void {
    const kept = this.wet.filter((piece) => !goes(piece));
    this.wet.length = 0;
    this.wet.push(...kept);
    this.fresh = this.fresh.filter((piece) => !goes(piece));
  }
}
