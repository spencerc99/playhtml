// ABOUTME: Per-announcement seen-state and view counts in browser.storage.local.
// ABOUTME: Forward-only state machine: undefined → "toast-shown" → "dismissed".

import browser from "webextension-polyfill";
import { ANNOUNCEMENTS, type Announcement } from "./announcements";
import { scrapsAvailable } from "../scraps-availability";

export type AnnouncementState = "toast-shown" | "dismissed";

const KEY_PREFIX = "announcement_seen_";
const VIEWS_KEY_PREFIX = "announcement_views_";
const INSTALL_TS_KEY = "announcement_install_ts";

// A popup postcard or the history page's scraps notice retires itself after
// this many opens that showed it.
export const POSTCARD_VIEW_LIMIT = 3;

function key(id: string): string {
  return `${KEY_PREFIX}${id}`;
}

function viewsKey(id: string): string {
  return `${VIEWS_KEY_PREFIX}${id}`;
}

export async function getState(
  id: string,
): Promise<AnnouncementState | undefined> {
  const stored = (await browser.storage.local.get(key(id))) as Record<
    string,
    unknown
  >;
  const v = stored[key(id)];
  if (v === "toast-shown" || v === "dismissed") return v;
  return undefined;
}

// Forward-only: dismissed locks in; toast-shown only writes if currently undefined.
export async function setState(
  id: string,
  next: AnnouncementState,
): Promise<void> {
  const current = await getState(id);
  if (current === "dismissed") return;
  if (current === "toast-shown" && next === "toast-shown") return;
  await browser.storage.local.set({ [key(id)]: next });
}

// Absent means the postcard has never been shown.
export async function getPostcardViews(id: string): Promise<number> {
  const stored = (await browser.storage.local.get(viewsKey(id))) as Record<
    string,
    unknown
  >;
  const v = stored[viewsKey(id)];
  if (v === undefined) return 0;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
    throw new Error(
      `announcement view count for "${id}" is not a non-negative integer: ${String(v)}`,
    );
  }
  return v;
}

// Counts one open that showed this postcard. Reaching the limit
// dismisses it, so it never comes back in the popup or as a page toast.
// The lock is shared by every extension page, so two tabs showing it at the
// same moment count as two views.
export async function recordPostcardView(id: string): Promise<number> {
  const count = async () => {
    const views = (await getPostcardViews(id)) + 1;
    await browser.storage.local.set({ [viewsKey(id)]: views });
    if (views >= POSTCARD_VIEW_LIMIT) await setState(id, "dismissed");
    return views;
  };
  // Browsers without Web Locks can still miss one of two simultaneous views.
  if (!navigator.locks) return count();
  return navigator.locks.request(viewsKey(id), count);
}

function urlMatches(a: Announcement, url: string): boolean {
  if (!a.relevantUrl) return true;
  return a.relevantUrl.test(url);
}

function byShippedAtDesc(a: Announcement, b: Announcement): number {
  return b.shippedAt - a.shippedAt;
}

export async function recordAnnouncementInstall(
  installedAt = Date.now(),
): Promise<void> {
  await browser.storage.local.set({ [INSTALL_TS_KEY]: installedAt });
}

function isReleaseNoteForThisInstall(
  announcement: Announcement,
  installedAt: unknown,
): boolean {
  return (
    typeof installedAt !== "number" || announcement.shippedAt > installedAt
  );
}

// An announcement tied to a dark feature stays hidden until that feature is
// reachable, so the card never advertises a page the user cannot open.
async function featureIsReachable(a: Announcement): Promise<boolean> {
  if (a.requiresFeature === undefined) return true;
  return scrapsAvailable();
}

async function getAnnouncementInstallTime(): Promise<unknown> {
  const stored = (await browser.storage.local.get(INSTALL_TS_KEY)) as Record<
    string,
    unknown
  >;
  return stored[INSTALL_TS_KEY];
}

export async function getToastCandidates(url: string): Promise<Announcement[]> {
  const out: Announcement[] = [];
  const installedAt = await getAnnouncementInstallTime();
  for (const a of ANNOUNCEMENTS) {
    if (a.popupOnly) continue;
    if (!urlMatches(a, url)) continue;
    if (!isReleaseNoteForThisInstall(a, installedAt)) continue;
    if (!(await featureIsReachable(a))) continue;
    const s = await getState(a.id);
    if (s === undefined) out.push(a);
  }
  return out.sort(byShippedAtDesc);
}

export async function getPostcardCandidates(): Promise<Announcement[]> {
  const out: Announcement[] = [];
  const installedAt = await getAnnouncementInstallTime();
  for (const a of ANNOUNCEMENTS) {
    if (!isReleaseNoteForThisInstall(a, installedAt)) continue;
    if (!(await featureIsReachable(a))) continue;
    const s = await getState(a.id);
    if (s !== "dismissed") out.push(a);
  }
  return out.sort(byShippedAtDesc);
}
