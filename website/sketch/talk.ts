// ABOUTME: The back and forth with one thing: what is being said about it now, and what a model is still working out.
// ABOUTME: Anything readable happens on the keystroke. The old version keeps playing until a model's new one is ready.

import type { WordSpec } from "./builtinWords";
import { aim, dialsOf, followUp, reword, sayHow } from "./followUp";
import type { Around, Doing } from "./followUp";
import { readSentence, type Phrase } from "./sentence";

export interface Rewritten {
  /** The phrase's new words. */
  line: string;
  word: WordSpec;
}

export interface TalkHost {
  get(): Doing;
  put(next: Doing, label: string, tag: string): void;
  around(): Around;
  hasModel(): boolean;
  ask(
    phrase: Phrase,
    doing: Doing,
    want: string,
    signal: AbortSignal,
  ): Promise<Rewritten>;
  /** Something to tell the person changed. */
  told(): void;
}

const PAUSE_MS = 650;

interface Asking {
  want: string;
  ctl: AbortController;
  kept: boolean;
}

export class Talk {
  /** What it did before the words now in the field. */
  private base: Doing | null = null;
  private said = "";
  private timer = 0;
  private asking: Asking[] = [];
  private turn = 0;
  private putting = false;
  last = "";
  problem = "";

  constructor(private host: TalkHost) {}

  get waiting(): string[] {
    return this.asking.map((a) => a.want);
  }

  /** Every keystroke, starting over from how it was before this reaction began. */
  type(said: string): void {
    this.base ??= this.host.get();
    this.said = said;
    this.problem = "";
    clearTimeout(this.timer);
    this.dropDraft();
    const next = followUp(said, this.base, this.host.around());
    if (next) this.put(next, said);
    // Half a word reads as nothing. Wait for a pause before deciding it needs a model.
    else this.timer = window.setTimeout(() => this.ask(false), PAUSE_MS);
    this.host.told();
  }

  /** Enter: keep it, and be ready for the next thing said. Enter again repeats it. */
  keep(): void {
    clearTimeout(this.timer);
    const said = this.said.trim();
    if (!said) {
      if (!this.last) return;
      this.type(this.last);
      return this.keep();
    }
    const base = this.base ?? this.host.get();
    const draft = this.asking.find((a) => !a.kept);
    if (draft) draft.kept = true;
    else if (!followUp(said, base, this.host.around())) this.ask(true);
    this.last = said;
    this.base = null;
    this.said = "";
    this.turn++;
    this.host.told();
  }

  /** Escape: back to how it was. */
  drop(): void {
    clearTimeout(this.timer);
    this.dropDraft();
    if (this.base) this.put(this.base, "");
    this.base = null;
    this.said = "";
    this.host.told();
  }

  /** Something else changed the thing, so what was said so far stands. */
  settle(): void {
    if (this.putting || !this.base) return;
    clearTimeout(this.timer);
    this.base = null;
    this.turn++;
  }

  stop(): void {
    clearTimeout(this.timer);
    for (const a of this.asking) a.ctl.abort();
    this.asking = [];
    this.base = null;
    this.said = "";
  }

  private put(next: Doing, label: string): void {
    this.putting = true;
    this.host.put(next, label.trim(), `talk${this.turn}`);
    this.putting = false;
  }

  private dropDraft(): void {
    for (const a of this.asking) if (!a.kept) a.ctl.abort();
    this.asking = this.asking.filter((a) => a.kept);
  }

  private ask(kept: boolean): void {
    const want = this.said.trim();
    if (!want) return;
    const { host } = this;
    if (this.base && JSON.stringify(host.get()) !== JSON.stringify(this.base))
      this.put(this.base, "");
    if (!host.hasModel()) {
      this.problem = `"${want}" needs a model`;
      return host.told();
    }
    const one: Asking = { want, ctl: new AbortController(), kept };
    this.asking.push(one);
    host.told();
    void this.wait(one);
  }

  private async wait(one: Asking): Promise<void> {
    const { host } = this;
    try {
      // One at a time, each starting from what the one before it made.
      while (this.asking[0] !== one) {
        if (one.ctl.signal.aborted) return;
        await new Promise((r) => setTimeout(r, 60));
      }
      const doing = host.get();
      const phrase = aim(one.want, doing, host.around());
      if (!phrase) throw new Error("there is nothing to change yet");
      const at = readIndex(phrase, doing, host.around());
      const made = await host.ask(phrase, doing, one.want, one.ctl.signal);
      if (one.ctl.signal.aborted) return;
      const swap = (d: Doing): Doing => {
        const now = readAt(at, d, host.around());
        if (!now) return d;
        const dials = dialsOf(d, now);
        return reword(d, now, sayHow(made.line, dials), dials, made.word.id);
      };
      if (one.kept && this.base) {
        // More was said while this was being worked out: it goes underneath, and that goes on again.
        this.base = swap(this.base);
        const again = followUp(this.said, this.base, host.around());
        this.put(again ?? this.base, one.want);
      } else {
        this.put(swap(host.get()), one.want);
      }
    } catch (e) {
      if (!one.ctl.signal.aborted)
        this.problem = `couldn't make it "${one.want}": ${(e as Error).message}`;
    } finally {
      this.asking = this.asking.filter((a) => a !== one);
      host.told();
    }
  }
}

const readAll = (d: Doing, { words, things }: Around) =>
  readSentence(d.text, words, things).phrases;
const readIndex = (p: Phrase, d: Doing, around: Around) =>
  readAll(d, around).findIndex((q) => q.key === p.key);
const readAt = (i: number, d: Doing, around: Around) => {
  const all = readAll(d, around);
  return all[Math.min(i, all.length - 1)];
};
