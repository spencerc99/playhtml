// ABOUTME: Keeps every piece of every stroke in the order it was drawn, like ink on real paper.
// ABOUTME: Fresh pieces are wet and drawn each frame; dry ones turn into ink the tiles can hold.

import type { InkPieces } from "./inkGeometry";

/** Wet ink eases to its lasting opacity over this long. */
export const DRY_MS = 6000;
/** Ink brought onto a page that is already playing fades in over this long. */
export const ARRIVE_MS = 2000;
/** The end of a finished stroke narrows to its taper over this long. */
export const TAPER_MS = 400;
/** A piece still waiting for the rest of its stroke this long after it dried
 * lets others dry first, sooner in a crowd. Someone holding still would hold up
 * the whole page. */
const OVERDUE_MS = 5000;
/** With more wet pieces than this, ink dries faster, so a crowd never leaves
 * too many to redraw every frame. */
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
  /** When it was drawn, on the drying clock. */
  from: number;
  to: number;
  start: Touch;
  end: Touch;
  /** Fades in to its lasting opacity rather than drying down to it. */
  arriving: boolean;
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
  /** Where each piece lies in the ink, or -1. */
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

export class InkTimeline {
  /** In the order they were drawn, all of them after the dry ink. */
  readonly wet: WetPiece[] = [];
  /** How many pieces of ink there are, counting ones since drawn again. */
  inkCount = 0;
  /** Slot of each piece of ink; -1 once it has been drawn again on top. */
  slots: Int32Array = new Int32Array(1024);
  pieces: Int32Array = new Int32Array(1024);
  /** Centerline bounds, four numbers per piece. */
  bounds: Float32Array = new Float32Array(4096);
  /** TRAITS numbers per piece. */
  traits: Uint16Array = new Uint16Array(1024 * TRAITS);
  private strokes = new Map<number, TimedStroke>();
  private fresh: WetPiece[] = [];
  private lasting = 1;
  private now = 0;
  /** Runs faster than `now` when a lot of ink is wet. */
  private dryNow = 0;
  /** Older ink is still being laid, and has to go underneath. */
  holding = false;

  constructor(
    /** Ink at this place was drawn again and should go. */
    private readonly onReplaced: (index: number) => void = () => {},
  ) {}

  /** Opacity ink keeps for good, as a share of what it has when fresh. */
  setLasting(lasting: number): void {
    this.lasting = lasting;
  }

  /** Registers a stroke, or gives one that grew its new pieces. */
  setStroke(slot: number, pieces: InkPieces): void {
    const stroke = this.strokes.get(slot);
    const inked = new Int32Array(pieces.count).fill(-1);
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
    for (const index of stroke.inked) if (index >= 0) this.slots[index] = -1;
    this.strokes.delete(slot);
    this.dropWet((piece) => piece.slot === slot);
  }

  /** Takes everything off the page, keeping the strokes. */
  clear(): void {
    this.strokes.clear();
    this.wet.length = 0;
    this.fresh = [];
    this.inkCount = 0;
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
    arriving = false,
  ): void {
    const stroke = this.strokes.get(slot);
    if (!stroke) return;
    const { starts, count } = stroke.pieces;
    stroke.tip = progress;
    if (stroke.latest) stroke.latest.end = touch;
    // Fresh pieces get their place on the drying clock in `advance`.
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
        arriving,
      };
      this.fresh.push(stroke.latest);
    }
  }

  /** The stroke ends where its tip is. */
  finish(slot: number, now: number): void {
    const stroke = this.strokes.get(slot);
    if (stroke) stroke.finishedAt ??= now;
  }

  /** Puts a piece straight into the ink, on top of what is there. */
  lay(slot: number, piece: number): void {
    if (this.strokes.has(slot)) this.addInk(slot, piece, EVEN, EVEN);
  }

  /** Pieces of a stroke, for laying them. */
  piecesOf(slot: number): InkPieces | null {
    return this.strokes.get(slot)?.pieces ?? null;
  }

  /** Lines up what was drawn since the last frame and dries what is due. */
  advance(now: number, canInk = true): void {
    const elapsed = Math.max(0, now - this.now);
    this.now = now;
    const hurry = Math.min(MAX_HURRY, Math.max(1, this.wet.length / EASY_WET));
    this.dryNow += elapsed * hurry;
    if (this.fresh.length > 0) {
      const shift = this.dryNow - now;
      for (const piece of this.fresh) {
        piece.from += shift;
        piece.to += shift;
      }
      this.fresh.sort((a, b) => a.from - b.from);
      this.wet.push(...this.fresh);
      this.fresh = [];
    }
    if (!canInk || this.holding) return;
    const overdue = OVERDUE_MS / hurry ** 2;
    let waiting = 0;
    let at = 0;
    for (; at < this.wet.length; at++) {
      const piece = this.wet[at];
      const age = this.dryNow - Math.max(piece.from, piece.to);
      const dries = piece.arriving ? ARRIVE_MS : this.dryMs;
      if (age >= dries && this.isSettled(piece)) {
        this.addInk(piece.slot, piece.piece, piece.start, piece.end);
        continue;
      }
      if (age < dries + overdue) break;
      this.wet[waiting++] = piece;
    }
    if (at > waiting) this.wet.splice(waiting, at - waiting);
  }

  /** How visible a wet piece is at its two ends, against fresh ink. */
  opacityOf(piece: WetPiece): [start: number, end: number] {
    return [
      this.opacityAt(this.dryNow - piece.from, piece.arriving) *
        piece.start.strength,
      this.opacityAt(this.dryNow - piece.to, piece.arriving) *
        piece.end.strength,
    ];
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

  isLatestPass(piece: WetPiece): boolean {
    return this.strokes.get(piece.slot)?.pass === piece.pass;
  }

  /**
   * Closes the gaps left by ink that was drawn again. Returns, for a count of
   * pieces before, how many of them are left; null if it wasn't worth it.
   */
  compact(): ((count: number) => number) | null {
    let gaps = 0;
    for (let i = 0; i < this.inkCount; i++) if (this.slots[i] < 0) gaps++;
    if (gaps < 4096 || gaps < this.inkCount / 2) return null;
    const left = new Int32Array(this.inkCount + 1);
    let kept = 0;
    for (let i = 0; i < this.inkCount; i++) {
      left[i] = kept;
      const slot = this.slots[i];
      if (slot < 0) continue;
      this.slots[kept] = slot;
      this.pieces[kept] = this.pieces[i];
      this.bounds.copyWithin(kept * 4, i * 4, i * 4 + 4);
      this.traits.copyWithin(kept * TRAITS, i * TRAITS, (i + 1) * TRAITS);
      this.strokes.get(slot)!.inked[this.pieces[kept]] = kept;
      kept++;
    }
    left[this.inkCount] = kept;
    this.inkCount = kept;
    return (count) => left[count];
  }

  /** Takes the bounds of the ink again, after its strokes moved. */
  refreshBounds(): void {
    for (let i = 0; i < this.inkCount; i++) {
      if (this.slots[i] >= 0) this.copyBounds(i, this.slots[i], this.pieces[i]);
    }
  }

  // --- Internals -------------------------------------------------------------

  private get dryMs(): number {
    return this.lasting < 1 ? DRY_MS : 0;
  }

  private opacityAt(age: number, arriving: boolean): number {
    if (arriving) {
      return this.lasting * Math.min(1, Math.max(0, age / ARRIVE_MS));
    }
    const dried = Math.min(1, Math.max(0, age / DRY_MS));
    return 1 + (this.lasting - 1) * dried;
  }

  /** Whether nothing its stroke does next will change this piece. */
  private isSettled({ slot, piece, pass }: WetPiece): boolean {
    const stroke = this.strokes.get(slot);
    if (!stroke || stroke.pass !== pass) return true;
    if (stroke.finishedAt !== null) {
      return this.now - stroke.finishedAt >= TAPER_MS;
    }
    return stroke.tip >= stroke.pieces.settled[piece];
  }

  private addInk(slot: number, piece: number, start: Touch, end: Touch): void {
    const index = this.inkCount++;
    this.slots = grow(this.slots, this.inkCount);
    this.pieces = grow(this.pieces, this.inkCount);
    this.bounds = grow(this.bounds, this.inkCount * 4);
    this.traits = grow(this.traits, this.inkCount * TRAITS);
    this.slots[index] = slot;
    this.pieces[index] = piece;
    this.copyBounds(index, slot, piece);
    [start.strength, start.width, end.strength, end.width].forEach(
      (value, offset) => {
        const share = Math.min(1, Math.max(0, value / MAX_TRAIT));
        this.traits[index * TRAITS + offset] = Math.round(share * 0xffff);
      },
    );
    const { inked } = this.strokes.get(slot)!;
    const before = inked[piece];
    inked[piece] = index;
    if (before >= 0) {
      this.onReplaced(before);
      this.slots[before] = -1;
    }
  }

  private copyBounds(index: number, slot: number, piece: number): void {
    const { bounds } = this.strokes.get(slot)!.pieces;
    this.bounds.set(bounds.subarray(piece * 4, piece * 4 + 4), index * 4);
  }

  private dropWet(goes: (piece: WetPiece) => boolean): void {
    const kept = this.wet.filter((piece) => !goes(piece));
    this.wet.length = 0;
    this.wet.push(...kept);
    this.fresh = this.fresh.filter((piece) => !goes(piece));
  }
}
