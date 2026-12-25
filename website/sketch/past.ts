// ABOUTME: Everything tried so far, in order, with a pointer that can sit at any moment of it.
// ABOUTME: Changing something from an earlier moment adds to the end, so later tries are never lost.

import type { SavedTable } from "./table";

export interface PastMoment {
  saved: string;
  label: string;
  /** Changes with the same tag, made quickly one after another, count as one. */
  tag?: string;
  time: number;
}

const TOGETHER_MS = 1500;
const MOST = 160;

export class Past {
  moments: PastMoment[] = [];
  at = -1;

  get now(): PastMoment | undefined {
    return this.moments[this.at];
  }

  /** Returns whether anything was different. */
  add(saved: string, label = "", tag?: string, time = Date.now()): boolean {
    const now = this.now;
    if (now?.saved === saved) return false;
    label ||= now ? whatChanged(now.saved, saved) : "the start";
    const next = { saved, label, tag, time };
    const last = this.moments.length - 1;
    if (now && this.at < last) {
      // Picked up from earlier: that moment comes to the end first, so undo leads back to it.
      this.moments.push({ ...now, tag: undefined, time });
    } else if (
      now &&
      tag &&
      now.tag === tag &&
      time - now.time < TOGETHER_MS &&
      last > 0
    ) {
      this.moments.pop();
    }
    this.moments.push(next);
    if (this.moments.length > MOST)
      this.moments.splice(0, this.moments.length - MOST);
    this.at = this.moments.length - 1;
    return true;
  }

  /** Names the current moment by the whole of what was said, once it has all been said. */
  call(label: string, tag: string): void {
    if (this.now?.tag === tag) this.now.label = label;
  }

  go(at: number): PastMoment | null {
    const to = Math.max(0, Math.min(this.moments.length - 1, at));
    if (to === this.at || !this.moments[to]) return null;
    this.at = to;
    return this.moments[to];
  }
}

/** A few words for the difference between two saved tables. */
export function whatChanged(before: string, after: string): string {
  const a = JSON.parse(before) as SavedTable;
  const b = JSON.parse(after) as SavedTable;
  if (a.things.length && !b.things.length) return "cleared the table";
  for (const t of b.things) {
    const was = a.things.find((q) => q.id === t.id);
    if (!was) return `added the ${t.name}`;
    if (was.name !== t.name) return `called it the ${t.name}`;
    if (was.text !== t.text) return `the ${t.name}: ${t.text || "nothing"}`;
    if (
      JSON.stringify([was.amounts, was.made]) !==
      JSON.stringify([t.amounts, t.made])
    )
      return `the ${t.name}: ${t.text}, adjusted`;
    if (was.color !== t.color) return `colored the ${t.name}`;
    if (was.w !== t.w || was.turn !== t.turn) return `resized the ${t.name}`;
    if (was.x !== t.x || was.y !== t.y) return `moved the ${t.name}`;
  }
  const gone = a.things.find((t) => !b.things.some((q) => q.id === t.id));
  return gone ? `threw away the ${gone.name}` : "changed a word";
}
