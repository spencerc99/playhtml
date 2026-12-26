// ABOUTME: Turns focus and blur events into screen time sessions for history and portraits.
// ABOUTME: Handles pages in two windows that are on screen at once, without counting any moment twice.

import type { CollectionEvent, NavigationEventData } from "../collectors/types";

export interface ScreenTimeSession {
  url: string;
  focusTs: number;
  blurTs: number;
  durationMs: number;
}

/** Shorter sessions are noise; longer ones are a tab that was never closed. */
const MIN_SESSION_MS = 1_000;
export const MAX_SESSION_MS = 8 * 60 * 60 * 1_000;

/** On a tab switch the new page's focus can come before the old page's blur: 1ms in Chrome, up to 50ms in Firefox. */
const LATE_BLUR_MS = 1_000;

/** Pages whose blur was never recorded stay behind; keep only this many. */
const MAX_VISIBLE_PAGES = 50;

/** A page on screen: the stretches it was in front, and when the open one began. */
interface VisiblePage {
  url: string;
  origin: string;
  focusTs: number;
  /** The page with the same address that was on screen when this one came up. */
  sameAddress?: VisiblePage;
  inFrontSince: number | null;
  stretches: Array<{ from: number; to: number }>;
}

/** A page can change its path before it blurs, but never its origin. */
function pageOrigin(url: string): string {
  try {
    const { protocol, host } = new URL(url);
    return `${protocol}//${host}`;
  } catch {
    return url;
  }
}

/**
 * Feed it navigation events oldest first. Time goes to the page focused most
 * recently. A page another one covered only counts once its own blur arrives,
 * so a page whose closing was never recorded adds nothing.
 */
export class ScreenTimeSessions {
  private sessions: ScreenTimeSession[] = [];
  /** Pages on screen, the one in front last. */
  private visible: VisiblePage[] = [];
  /** Addresses that blurred. Closing such a tab later must not end another one. */
  private hidden = new Set<string>();

  add(event: Pick<CollectionEvent, "ts" | "data" | "meta">): void {
    const { event: kind } = event.data as NavigationEventData;
    if (kind === "focus") this.focus(event.meta.url, event.ts);
    else if (kind === "blur" || kind === "beforeunload") {
      this.blur(event.meta.url, event.ts, kind);
    }
  }

  /** Sessions that began within the bounds, in the order they began. */
  between(startTs = -Infinity, endTs = Infinity): ScreenTimeSession[] {
    return this.sessions
      .filter(({ focusTs }) => focusTs >= startTs && focusTs <= endTs)
      .sort((a, b) => a.focusTs - b.focusTs);
  }

  /** The page an ending event is about: its exact address, else its site. */
  private ending(url: string, ts: number): VisiblePage | undefined {
    const justFocused = (page: VisiblePage) => ts - page.focusTs < LATE_BLUR_MS;
    const page = this.visible.findLast((candidate) => candidate.url === url);
    if (page) {
      return (justFocused(page) && page.sameAddress) || page;
    }
    const origin = pageOrigin(url);
    const [newest, covered] = this.visible
      .filter((candidate) => candidate.origin === origin)
      .reverse();
    return newest && covered && justFocused(newest) ? covered : newest;
  }

  private focus(url: string, ts: number): void {
    this.hidden.delete(url);
    const covered = this.visible.at(-1);
    if (covered && covered.inFrontSince !== null) {
      covered.stretches.push({ from: covered.inFrontSince, to: ts });
      covered.inFrontSince = null;
    }
    // Unless its blur is just late, the page's earlier focus never got one, so
    // that time is unknown.
    const sameAddress = this.visible.findLast((page) => page.url === url);
    if (sameAddress) {
      sameAddress.sameAddress = undefined;
      this.visible.splice(this.visible.indexOf(sameAddress), 1);
    }
    this.visible.push({
      url,
      origin: pageOrigin(url),
      focusTs: ts,
      sameAddress,
      inFrontSince: ts,
      stretches: [],
    });
    if (this.visible.length > MAX_VISIBLE_PAGES) this.visible.shift();
  }

  private blur(url: string, ts: number, kind: "blur" | "beforeunload"): void {
    if (
      kind === "beforeunload" &&
      this.hidden.delete(url) &&
      !this.visible.some((page) => page.url === url)
    ) {
      return;
    }
    const page = this.ending(url, ts);
    if (kind === "blur") this.hidden.add(url);
    if (!page) return;

    const index = this.visible.indexOf(page);
    if (index >= 0) this.visible.splice(index, 1);
    else
      for (const other of this.visible) {
        if (other.sameAddress === page) other.sameAddress = undefined;
      }
    if (page.inFrontSince !== null) {
      page.stretches.push({ from: page.inFrontSince, to: ts });
      const next = this.visible.at(-1);
      if (next) next.inFrontSince = ts;
    }
    for (const { from, to } of page.stretches) {
      const durationMs = to - from;
      if (durationMs < MIN_SESSION_MS || durationMs > MAX_SESSION_MS) continue;
      this.sessions.push({
        url: page.url,
        focusTs: from,
        blurTs: to,
        durationMs,
      });
    }
  }
}

/** The open visit a running total keeps between batches of events. */
interface OpenVisit {
  pendingFocusTs: number | null;
  /** The visit a newer focus replaced, until its own blur arrives. */
  coveredFocusTs?: number;
}

export function beginVisit(open: OpenVisit, ts: number): void {
  open.coveredFocusTs = open.pendingFocusTs ?? undefined;
  open.pendingFocusTs = ts;
}

/** Ends the visit a blur belongs to: the replaced one when the newest just began. */
export function endVisit(
  open: OpenVisit,
  ts: number,
): Pick<ScreenTimeSession, "focusTs" | "durationMs"> | null {
  const { pendingFocusTs, coveredFocusTs } = open;
  open.coveredFocusTs = undefined;
  if (pendingFocusTs === null) return null;
  if (coveredFocusTs !== undefined && ts - pendingFocusTs < LATE_BLUR_MS) {
    return {
      focusTs: coveredFocusTs,
      durationMs: pendingFocusTs - coveredFocusTs,
    };
  }
  open.pendingFocusTs = null;
  return { focusTs: pendingFocusTs, durationMs: ts - pendingFocusTs };
}

/** Total ms per local hour of the day, counted where each session began. */
export function hourBucketsForSessions(
  sessions: ScreenTimeSession[],
): number[] {
  const buckets = new Array<number>(24).fill(0);
  for (const { focusTs, durationMs } of sessions) {
    buckets[new Date(focusTs).getHours()] += durationMs;
  }
  return buckets;
}
