// ABOUTME: Live cursor trails on the GPU: people draw as they move, and every trail stays.
// ABOUTME: Same props as LiveTrails, which it hands over to when WebGL2 isn't available.

import React, { memo, useEffect, useRef, useState } from "react";
import { canDrawInk } from "../ink/InkCanvas";
import { InkLivePlayback, type LiveHead } from "../ink/inkLivePlayback";
import { useCinematicCamera } from "../hooks/useCinematicCamera";
import { useInkCanvas, type InkProps } from "../hooks/useInkCanvas";
import type { TrailSoundFrame } from "../sound/types";
import { getTrailRenderer } from "../styles/trailRenderers";
import { COMPLETED_OPACITY } from "./trailPrimitives";
import {
  LiveTrails,
  createLiveSoundFrame,
  getDrawClockTime,
  type LiveTrailsProps,
} from "./LiveTrails";

/** `keepSettled` and `startDrawn` are for showing a finished record, which
 * stays with LiveTrails. */
export type InkLiveTrailsProps = Omit<
  LiveTrailsProps,
  "keepSettled" | "startDrawn"
> &
  InkProps & {
    /** Opacity ink dries to and keeps for good. COMPLETED_OPACITY by default. */
    finishedOpacity?: number;
  };

/** How many people's trails to keep growing at once. On the GPU, one past the
 * cap stays on the page as ink; as SVG it goes, because each one that stays
 * slows every frame. */
export function maxGrowingTrails(): number {
  return canDrawInk() ? 300 : 60;
}

export const InkLiveTrails: React.FC<InkLiveTrailsProps> = memo((props) => {
  const [unavailable, setUnavailable] = useState(false);
  if (unavailable) {
    const {
      handleRef: _handle,
      getView: _view,
      allowSoftware: _allow,
      finishedOpacity: _finished,
      ...rest
    } = props;
    return <LiveTrails {...rest} />;
  }
  return (
    <GpuLiveTrails {...props} onUnavailable={() => setUnavailable(true)} />
  );
});

/** Gives each tracing trail a number the camera and sound can follow. */
class HeadNumbers {
  private numbers = new Map<string, number>();
  private next = 0;

  of(id: string): number {
    let number = this.numbers.get(id);
    if (number === undefined) this.numbers.set(id, (number = this.next++));
    return number;
  }

  /** Forgets trails that are done, returning the numbers they had. */
  retire(ids: readonly string[]): number[] {
    return ids.flatMap((id) => {
      const number = this.numbers.get(id);
      this.numbers.delete(id);
      return number === undefined ? [] : [number];
    });
  }

  all(): Iterable<number> {
    return this.numbers.values();
  }
}

function GpuLiveTrails(
  props: InkLiveTrailsProps & { onUnavailable: () => void },
) {
  const {
    trailStates,
    visible = true,
    cinematic = null,
    cinematicNextSignal = 0,
    allowSoftware = false,
    finishedOpacity = COMPLETED_OPACITY,
    settings,
  } = props;
  // The frame loop reads everything through this, so a changed prop never
  // restarts it.
  const latest = useRef(props);
  latest.current = props;

  const hostRef = useRef<HTMLDivElement>(null);
  const playbackRef = useRef<InkLivePlayback | null>(null);
  const { inkRef, viewRef } = useInkCanvas({
    hostRef,
    allowSoftware,
    handleRef: props.handleRef,
    onReady: (ink) => {
      const { settings } = latest.current;
      playbackRef.current = new InkLivePlayback(
        ink,
        getTrailRenderer(settings.trailVisualStyle ?? "color"),
        settings,
        latest.current.finishedOpacity,
      );
    },
    onResize: (_ink, scaleX, scaleY) =>
      playbackRef.current?.stretch(scaleX, scaleY),
    onUnavailable: props.onUnavailable,
  });
  const cameraRef = useCinematicCamera(cinematic, cinematicNextSignal);

  // Wall-clock time minus time spent paused or hidden, so trails don't leap.
  const pausedMs = useRef(0);
  const pausedAt = useRef<number | null>(null);
  const clock = (now: number) =>
    getDrawClockTime(now, pausedMs.current, pausedAt.current);

  useEffect(() => {
    playbackRef.current?.setStyle(
      getTrailRenderer(settings.trailVisualStyle ?? "color"),
      settings,
    );
  }, [settings]);

  useEffect(() => {
    playbackRef.current?.setFinishedOpacity(finishedOpacity);
  }, [finishedOpacity]);

  useEffect(() => {
    playbackRef.current?.setTrails(trailStates, clock(performance.now()));
  }, [trailStates]);

  useEffect(() => {
    const numbers = new HeadNumbers();
    const soundFrames: TrailSoundFrame[] = [];
    let request: number | undefined;

    const pause = (now: number) => {
      pausedAt.current ??= now;
    };
    const resume = (now: number) => {
      if (pausedAt.current === null) return;
      pausedMs.current += now - pausedAt.current;
      pausedAt.current = null;
    };

    const finish = (ids: string[]) => {
      if (ids.length === 0) return;
      const { onTrailsRemoved, soundEngine } = latest.current;
      for (const number of numbers.retire(ids))
        soundEngine?.retireTrail(number);
      onTrailsRemoved?.(ids);
    };

    const playSound = (heads: readonly LiveHead[], clockMs: number) => {
      const { soundEngine } = latest.current;
      if (!soundEngine) return;
      soundFrames.length = 0;
      for (const { id, trail, x, y, progress } of heads) {
        soundFrames.push(
          createLiveSoundFrame(numbers.of(id), trail, { x, y }, progress),
        );
      }
      soundEngine.tick(clockMs, soundFrames);
    };

    const tick = (now: number) => {
      schedule();
      const playback = playbackRef.current;
      const ink = inkRef.current;
      const host = hostRef.current;
      if (!playback || !ink || !host) return;
      const {
        frozen,
        getView,
        showClickRipples = false,
        soundEngine,
      } = latest.current;
      // Paused, the clock stands still and the same picture is drawn again, so
      // it survives the page changing size.
      if (frozen) pause(now);
      else resume(now);
      const clockMs = clock(now);
      finish(
        playback.frame({
          clockMs,
          showClicks: showClickRipples,
          onClick: (click) => soundEngine?.triggerClick(click),
        }),
      );
      playSound(frozen ? [] : playback.heads, clockMs);

      viewRef.current = getView?.() ??
        cameraRef.current?.tick({
          screenW: window.innerWidth,
          screenH: window.innerHeight,
          nowMs: clockMs,
          activeTrails: playback.heads.map(({ id, x, y, progress }) => ({
            index: numbers.of(id),
            x,
            y,
            progress,
          })),
        }) ?? { x: 0, y: 0, w: host.clientWidth, h: host.clientHeight };
      ink.render({ view: viewRef.current, cursors: playback.cursors }, clockMs);
    };

    const schedule = () => {
      if (request !== undefined) cancelAnimationFrame(request);
      request = undefined;
      if (document.visibilityState === "hidden") pause(performance.now());
      else request = requestAnimationFrame(tick);
    };

    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      document.removeEventListener("visibilitychange", schedule);
      if (request !== undefined) cancelAnimationFrame(request);
      for (const number of numbers.all()) {
        latest.current.soundEngine?.retireTrail(number);
      }
    };
  }, []);

  return (
    <div
      ref={hostRef}
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        visibility: visible ? "visible" : "hidden",
      }}
    />
  );
}
