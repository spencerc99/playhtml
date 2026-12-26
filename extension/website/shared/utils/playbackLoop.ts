// ABOUTME: Runs looping playback: turns animation frames into a position within the loop.
// ABOUTME: Shared by the SVG and GPU trail animators so both keep the same time.

import { didPlaybackCycleWrap } from "./trailAnimation";

// Hidden tabs heavily throttle rAF; 100ms (~10fps) keeps audio/time progression
// alive without spending too much background CPU.
const HIDDEN_TAB_TICK_MS = 100;

// A longer gap than this (a hidden tab, a debugger pause) doesn't make playback
// jump when frames resume.
const MAX_FRAME_DELTA_MS = 250;

export interface PlaybackFrame {
  timestamp: number;
  /** Position within the loop. */
  loopedMs: number;
  /** The loop restarted since the last frame. */
  wrapped: boolean;
}

export interface PlaybackLoopOptions {
  loopMs: number;
  /** Where in the loop to start. */
  startAtMs?: number;
  /** Read every frame, so speed can change mid-playback without a jump. */
  getSpeed: () => number;
  /**
   * Multi-screen installation clock. Each window computes its own position from
   * a shared wall-clock epoch, so a throttled window draws fewer frames rather
   * than falling behind. Null: count time locally.
   */
  getSharedElapsedMs?: (speed: number) => number | null;
  onFrame: (frame: PlaybackFrame) => void;
}

/** Starts playback. Returns a function that stops it. */
export function startPlaybackLoop({
  loopMs,
  startAtMs = 0,
  getSpeed,
  getSharedElapsedMs,
  onFrame,
}: PlaybackLoopOptions): () => void {
  let frame: number | undefined;
  let timer: number | undefined;
  let lastTimestamp: number | null = null;
  let localElapsedMs = startAtMs;
  let previousLoopedMs = startAtMs;

  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (timer !== undefined) window.clearTimeout(timer);
    frame = undefined;
    timer = undefined;
  };

  const schedule = () => {
    cancel();
    if (document.visibilityState === "hidden") {
      timer = window.setTimeout(
        () => tick(performance.now()),
        HIDDEN_TAB_TICK_MS,
      );
      return;
    }
    frame = requestAnimationFrame(tick);
  };

  const tick = (timestamp: number) => {
    const delta = Math.min(
      MAX_FRAME_DELTA_MS,
      timestamp - (lastTimestamp ?? timestamp),
    );
    lastTimestamp = timestamp;
    const speed = getSpeed();
    const shared = getSharedElapsedMs?.(speed) ?? null;
    if (shared === null) localElapsedMs += delta * speed;
    const loopedMs = (shared ?? localElapsedMs) % loopMs;
    const wrapped = didPlaybackCycleWrap(previousLoopedMs, loopedMs);
    previousLoopedMs = loopedMs;
    onFrame({ timestamp, loopedMs, wrapped });
    schedule();
  };

  // Switch between frames and timers as soon as visibility changes, so audio
  // progression does not get stuck.
  const handleVisibilityChange = () => {
    if (lastTimestamp !== null) schedule();
  };
  document.addEventListener("visibilitychange", handleVisibilityChange);
  schedule();

  return () => {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    cancel();
  };
}
