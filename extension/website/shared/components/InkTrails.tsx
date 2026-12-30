// ABOUTME: Looping trail playback on the GPU, where every trail stays on the page.
// ABOUTME: Same props as AnimatedTrails, which it hands over to when WebGL2 isn't available.

import React, {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { InkPlayback } from "../ink/inkPlayback";
import { useCinematicCamera } from "../hooks/useCinematicCamera";
import { useInkCanvas, type InkProps } from "../hooks/useInkCanvas";
import { articulationBreath } from "../sound/tuning";
import type { TrailSoundFrame } from "../sound/types";
import { getTrailRenderer } from "../styles/trailRenderers";
import { startPlaybackLoop, type PlaybackFrame } from "../utils/playbackLoop";
import { AnimatedTrails, type AnimatedTrailsProps } from "./AnimatedTrails";

export interface InkTrailsProps extends AnimatedTrailsProps, InkProps {
  /** Share of the trails on the page from the start, as if the loop had already
   * played: 1 for every trail. The loop plays over them. */
  startDrawn?: number;
  /** Size of the page the trails were laid out on, if they stretch with it. The
   * ink already there then stretches along when it changes. */
  pageSize?: { width: number; height: number };
}

export const InkTrails: React.FC<InkTrailsProps> = memo((props) => {
  const [unavailable, setUnavailable] = useState(false);
  if (unavailable) {
    const {
      handleRef: _handle,
      getView: _view,
      allowSoftware: _allow,
      startDrawn: _drawn,
      pageSize: _page,
      fade: _fade,
      stageColors: _stages,
      ...rest
    } = props;
    return <AnimatedTrails {...rest} />;
  }
  return <GpuTrails {...props} onUnavailable={() => setUnavailable(true)} />;
});

function GpuTrails(props: InkTrailsProps & { onUnavailable: () => void }) {
  const {
    trailStates,
    timeRange,
    cinematic = null,
    cinematicNextSignal = 0,
    allowSoftware = false,
    settings,
  } = props;
  // The frame loop reads everything through this, so a changed prop never
  // restarts playback.
  const latest = useRef(props);
  latest.current = props;

  const hostRef = useRef<HTMLDivElement>(null);
  const playbackRef = useRef<InkPlayback | null>(null);
  const { inkRef, viewRef } = useInkCanvas({
    hostRef,
    allowSoftware,
    handleRef: props.handleRef,
    fade: props.fade,
    stageColors: props.stageColors,
    onReady: (ink) => {
      const { settings } = latest.current;
      playbackRef.current = new InkPlayback(
        ink,
        getTrailRenderer(settings.trailVisualStyle ?? "color"),
        settings,
      );
    },
    onUnavailable: props.onUnavailable,
  });

  useLayoutEffect(() => {
    playbackRef.current?.setStyle(
      getTrailRenderer(settings.trailVisualStyle ?? "color"),
      settings,
    );
  }, [settings]);

  const cameraRef = useCinematicCamera(cinematic, cinematicNextSignal);

  useEffect(() => {
    const playback = playbackRef.current;
    if (!playback || !inkRef.current) return;
    const startAtMs = playback.position;
    const carriesOn = playback.setTrails(trailStates, {
      loopMs: timeRange.duration,
      page: latest.current.pageSize,
    });
    if (trailStates.length === 0) {
      inkRef.current.render({ view: viewRef.current }, performance.now());
      return;
    }
    if (!carriesOn) {
      latest.current.soundEngine?.reset();
      latest.current.trailPositions?.clear();
    }

    const { startDrawn = 0 } = latest.current;
    if (startDrawn > 0) playback.showAll(carriesOn, startDrawn);
    let played = carriesOn;
    let frozenAt = 0;
    const soundFrames: TrailSoundFrame[] = [];

    const draw = ({ timestamp, loopedMs, wrapped }: PlaybackFrame) => {
      const ink = inkRef.current;
      if (!ink) return;
      const {
        documentSpace,
        frozen,
        getView,
        playbackClock,
        settings,
        showClickRipples = true,
        soundEngine,
        trailPositions,
      } = latest.current;
      if (playbackClock) playbackClock.loopedMs = loopedMs;
      if (!frozen) played = true;
      else if (!played) playback.showAll();
      if (wrapped) {
        soundEngine?.reset();
        cameraRef.current?.reset();
        trailPositions?.clear();
      }
      const soundOn = soundEngine?.isEnabled() ?? false;

      playback.frame({
        loopedMs,
        wrapped,
        now: timestamp,
        showClicks: showClickRipples,
        // The drawing swells and relaxes with its sound; see AnimatedTrails.
        breathOf: soundOn
          ? (index) => articulationBreath(soundEngine!.getArticulation(index))
          : undefined,
        onClick: (click) => soundEngine?.triggerClick(click),
      });

      soundFrames.length = 0;
      for (const head of playback.heads) {
        const { index, trail, x, y } = head;
        const { color, id, pid } = trail.trail;
        trailPositions?.set(
          { trailIndex: index, x, y, color, strokeWidth: settings.strokeWidth },
          pid,
        );
        if (!soundOn) continue;
        soundFrames.push({
          trailIndex: index,
          x,
          y,
          prevX: x,
          prevY: y,
          cursorType: head.cursorType,
          progress: head.progress,
          color: getTrailRenderer(
            settings.trailVisualStyle ?? "color",
          ).getClickColor(color),
          isNewlyActive: false,
          identityKey: id,
        });
      }
      soundEngine?.tick(loopedMs, soundFrames);

      const host = hostRef.current!;
      const width = host.clientWidth;
      const height = host.clientHeight;
      viewRef.current =
        getView?.() ??
        cameraRef.current?.tick({
          screenW: window.innerWidth,
          screenH: window.innerHeight,
          nowMs: timestamp,
          activeTrails: playback.heads.filter((head) => head.progress > 0),
        }) ??
        (documentSpace
          ? { x: window.scrollX, y: window.scrollY, w: width, h: height }
          : { x: 0, y: 0, w: width, h: height });
      ink.render(
        { view: viewRef.current, cursors: playback.cursors },
        timestamp,
      );
    };

    return startPlaybackLoop({
      loopMs: timeRange.duration,
      startAtMs: carriesOn ? startAtMs : 0,
      // Frozen holds the page exactly as it stands, still following scroll.
      getSpeed: () =>
        latest.current.frozen ? 0 : latest.current.settings.animationSpeed,
      getSharedElapsedMs: (speed) => {
        const shared =
          latest.current.getInstallationElapsedMs?.(
            latest.current.settings.animationSpeed,
          ) ?? null;
        if (shared === null) return null;
        if (speed !== 0) frozenAt = shared;
        return frozenAt;
      },
      onFrame: draw,
    });
  }, [trailStates, timeRange.duration]);

  return (
    <div
      ref={hostRef}
      style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
    />
  );
}
