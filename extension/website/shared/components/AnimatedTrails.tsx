// ABOUTME: Animated trails visualization component with imperative animation loop
// ABOUTME: Handles trail rendering, click effects, and animation timing without per-frame React re-renders
import React, {
  useState,
  useEffect,
  useRef,
  memo,
  useCallback,
  useMemo,
} from "react";
import { TrailState, ClickEffect } from "../types";
import { RippleEffect, type RippleSettings } from "./ClickRipple";
import { createClickEffect } from "./clickEffects";
import { useDebugHover } from "./DebugHover";
import type { SoundEngine } from "../sound/SoundEngine";
import type { TrailSoundFrame } from "../sound/types";
import { articulationBreath } from "../sound/tuning";
import { getTrailRenderer } from "../styles/trailRenderers";
import {
  buildStraightPathSegment,
  didPlaybackCycleWrap,
  getFinishedTrailRenderRange,
} from "../utils/trailAnimation";
import {
  EVICTION_FADE_MS,
  MAX_KEPT_TRAILS,
  RESTING_OPACITY,
  computeTrailFade,
  TrailPath,
  TrailCursor,
  type ImperativeTrailHandle,
  type ImperativeTrailCursorHandle,
} from "./trailPrimitives";
import {
  CinematicCamera,
  type CinematicConfig,
} from "../utils/cinematicCamera";
import { TrailPositions } from "./trailPositions";

// Hidden tabs heavily throttle rAF; 100ms (~10fps) keeps audio/time progression
// alive without spending too much background CPU.
const HIDDEN_TAB_TICK_MS = 100;

interface AnimatedTrailsProps {
  trailStates: TrailState[];
  timeRange: { min: number; max: number; duration: number };
  showClickRipples?: boolean;
  frozen?: boolean;
  windowSize?: number;
  // When true, trail coordinates are in document space. The SVG viewBox is
  // updated each animation frame to track window.scrollX/scrollY so trails
  // appear glued to the page rather than to the fixed viewport. The overlay
  // container must be position: fixed when using this mode.
  documentSpace?: boolean;
  // When true, finished trails stay: past the `windowSize` most recent they
  // ease to RESTING_OPACITY and stay, up to `maxKeptTrails` (oldest beyond
  // that fade out). After a loop wrap, a kept trail holds the opacity it
  // ended that pass with until it draws again, and redraws over its own line,
  // so a wrap never empties the canvas.
  keepFinishedTrails?: boolean;
  maxKeptTrails?: number;
  // When set, a cursor-follow camera drives the SVG viewBox each frame.
  // Mutually exclusive with documentSpace; cinematic wins.
  cinematic?: CinematicConfig | null;
  // Increment to ask the cinematic camera to jump to a new subject now.
  cinematicNextSignal?: number;
  // Multi-screen installation clock. When provided and it returns a non-null
  // number, that value is used as the RAW scaled-elapsed for this frame and the
  // local accumulation is skipped — every window computes the same time from a
  // shared wall-clock epoch, so no window depends on another's rAF. Read each
  // frame through this accessor (never as a raw value) so the clock's internal
  // state changes don't re-run the animation-loop effect.
  getInstallationElapsedMs?: (animationSpeed: number) => number | null;
  soundEngine?: SoundEngine | null;
  /**
   * Where each drawn trail's head is, written every frame. Given by a caller
   * that needs to place something on a trail it does not itself draw — the
   * navigation accent and the gestures a sound notice asks for.
   */
  trailPositions?: TrailPositions | null;
  /**
   * Where playback currently is in its cycle, written every frame. Anything
   * that must stay in step with the drawn trails reads this rather than
   * deriving its own elapsed time: the trail clock clamps long frame gaps and
   * switches to a timer when the tab is hidden, so a second clock built from
   * raw wall time drifts a little further apart on every stall and never
   * re-converges.
   */
  playbackClock?: { loopedMs: number } | null;
  settings: {
    strokeWidth: number;
    trailOpacity: number;
    animationSpeed: number;
    clickMinRadius: number;
    clickMaxRadius: number;
    clickCoreRadius: number;
    clickMinDuration: number;
    clickMaxDuration: number;
    clickExpansionDuration: number;
    clickStrokeWidth: number;
    clickOpacity: number;
    clickNumRings: number;
    clickRingDelayMs: number;
    clickAnimationStopPoint: number;
    trailVisualStyle?: string;
  };
}

type RippleUpdate = ClickEffect[] | ((prev: ClickEffect[]) => ClickEffect[]);

interface RippleLayerHandle {
  set(update: RippleUpdate): void;
}

const RippleLayer = memo(
  React.forwardRef<RippleLayerHandle, { settings: RippleSettings }>(
    ({ settings }, ref) => {
      const [effects, setEffects] = useState<ClickEffect[]>([]);
      React.useImperativeHandle(ref, () => ({ set: setEffects }), []);
      const rippleSettings = useMemo(
        () => ({
          clickMinRadius: settings.clickMinRadius,
          clickMaxRadius: settings.clickMaxRadius,
          clickCoreRadius: settings.clickCoreRadius,
          clickMinDuration: settings.clickMinDuration,
          clickMaxDuration: settings.clickMaxDuration,
          clickExpansionDuration: settings.clickExpansionDuration,
          clickStrokeWidth: settings.clickStrokeWidth,
          clickOpacity: settings.clickOpacity,
          clickNumRings: settings.clickNumRings,
          clickRingDelayMs: settings.clickRingDelayMs,
          clickAnimationStopPoint: settings.clickAnimationStopPoint,
        }),
        [
          settings.clickMinRadius,
          settings.clickMaxRadius,
          settings.clickCoreRadius,
          settings.clickMinDuration,
          settings.clickMaxDuration,
          settings.clickExpansionDuration,
          settings.clickStrokeWidth,
          settings.clickOpacity,
          settings.clickNumRings,
          settings.clickRingDelayMs,
          settings.clickAnimationStopPoint,
        ],
      );
      return (
        <>
          {effects.map((effect) => (
            <RippleEffect
              key={effect.id}
              effect={effect}
              settings={rippleSettings}
            />
          ))}
        </>
      );
    },
  ),
);

export const AnimatedTrails: React.FC<AnimatedTrailsProps> = memo(
  ({
    trailStates,
    timeRange,
    showClickRipples = true,
    frozen = false,
    windowSize = 50,
    documentSpace = false,
    keepFinishedTrails = false,
    maxKeptTrails = MAX_KEPT_TRAILS,
    cinematic = null,
    cinematicNextSignal = 0,
    getInstallationElapsedMs,
    soundEngine = null,
    trailPositions = null,
    playbackClock = null,
    settings,
  }) => {
    // Ripples live in their own layer so a click re-renders only the ripples,
    // not the thousands of trail paths and cursors beside them.
    const rippleLayerRef = useRef<RippleLayerHandle>(null);
    const setActiveClickEffects = useCallback((update: RippleUpdate) => {
      rippleLayerRef.current?.set(update);
    }, []);

    const animationRef = useRef<number | undefined>(undefined);
    const timeoutRef = useRef<number | undefined>(undefined);
    const svgRef = useRef<SVGSVGElement>(null);
    const pathLayerRef = useRef<SVGGElement>(null);

    const renderer = getTrailRenderer(settings.trailVisualStyle ?? "color");
    const rendererRef = useRef(renderer);
    useEffect(() => {
      rendererRef.current = renderer;
    }, [renderer]);

    // Settings refs — updated without re-render
    const animationSpeedRef = useRef(settings.animationSpeed);
    const strokeWidthRef = useRef(settings.strokeWidth);
    const trailOpacityRef = useRef(settings.trailOpacity);

    useEffect(() => {
      animationSpeedRef.current = settings.animationSpeed;
      strokeWidthRef.current = settings.strokeWidth;
      trailOpacityRef.current = settings.trailOpacity;
    }, [settings.animationSpeed, settings.strokeWidth, settings.trailOpacity]);

    // Pre-sort finished trails once per trailStates change
    const sortedFinishOrder = useMemo(() => {
      return trailStates
        .map((ts, i) => ({
          originalIndex: i,
          finishedAtMs: ts.startOffsetMs + ts.durationMs,
        }))
        .sort((a, b) => a.finishedAtMs - b.finishedAtMs);
    }, [trailStates]);

    const finishPositionByTrail = useMemo(() => {
      const positions = new Int32Array(trailStates.length);
      sortedFinishOrder.forEach((entry, position) => {
        positions[entry.originalIndex] = position;
      });
      return positions;
    }, [sortedFinishOrder, trailStates.length]);

    const sortedStartOrder = useMemo(() => {
      return trailStates
        .map((ts, i) => ({
          originalIndex: i,
          startOffsetMs: ts.startOffsetMs,
          finishedAtMs: ts.startOffsetMs + ts.durationMs,
        }))
        .sort((a, b) => a.startOffsetMs - b.startOffsetMs);
    }, [trailStates]);

    // Store one ref handle per trail index for paths and cursors separately.
    const trailHandles = useRef<(ImperativeTrailHandle | null)[]>(
      new Array(trailStates.length).fill(null),
    );
    const cursorHandles = useRef<(ImperativeTrailCursorHandle | null)[]>(
      new Array(trailStates.length).fill(null),
    );

    // Click batching
    const pendingClicks = useRef<ClickEffect[]>([]);
    const flushClicksScheduled = useRef(false);

    const scheduleFlushClicks = useCallback(() => {
      if (flushClicksScheduled.current) return;
      flushClicksScheduled.current = true;
      queueMicrotask(() => {
        flushClicksScheduled.current = false;
        const clicks = pendingClicks.current;
        if (clicks.length === 0) return;
        pendingClicks.current = [];
        setActiveClickEffects((prev) => [...prev, ...clicks]);
      });
    }, [setActiveClickEffects]);

    // Loop wrap detection
    const prevElapsedRef = useRef(0);

    // Refs the rAF loop reads (kept current via effects)
    const trailStatesRef = useRef(trailStates);
    const sortedFinishOrderRef = useRef(sortedFinishOrder);
    const finishPositionByTrailRef = useRef(finishPositionByTrail);
    const sortedStartOrderRef = useRef(sortedStartOrder);
    const windowSizeRef = useRef(windowSize);
    const showClickRipplesRef = useRef(showClickRipples);
    const documentSpaceRef = useRef(documentSpace);
    const keepFinishedTrailsRef = useRef(keepFinishedTrails);
    const maxKeptTrailsRef = useRef(maxKeptTrails);
    const soundEngineRef = useRef(soundEngine);
    const trailPositionsRef = useRef(trailPositions);
    const playbackClockRef = useRef(playbackClock);

    const cinematicRef = useRef(cinematic);
    useEffect(() => {
      cinematicRef.current = cinematic;
    }, [cinematic]);

    // Installation-clock accessors read by the rAF loop. Kept current via a
    // separate effect so the loop reads xxxRef.current and its dep array does
    // NOT include per-frame-changing values (which would restart the clock).
    const getInstallationElapsedMsRef = useRef(getInstallationElapsedMs);
    useEffect(() => {
      getInstallationElapsedMsRef.current = getInstallationElapsedMs;
    }, [getInstallationElapsedMs]);

    const cameraRef = useRef<CinematicCamera | null>(null);
    if (cinematic && cameraRef.current === null) {
      cameraRef.current = new CinematicCamera(cinematic);
    }
    useEffect(() => {
      if (cinematic && cameraRef.current)
        cameraRef.current.setConfig(cinematic);
    }, [cinematic]);

    // When the parent bumps the signal (N key), jump to a new subject now.
    // Skip the initial 0 so we don't fire a spurious jump on mount.
    useEffect(() => {
      if (cinematicNextSignal > 0) cameraRef.current?.requestNext();
    }, [cinematicNextSignal]);

    // Scratch array reused each frame to avoid per-frame allocation.
    const cameraActiveScratchRef = useRef<
      Array<{ index: number; x: number; y: number; progress: number }>
    >([]);

    // Clear the viewBox when cinematic turns off so the view returns to the
    // full-screen default (no viewBox attribute = 0 0 W H).
    useEffect(() => {
      if (!cinematic && svgRef.current) {
        svgRef.current.removeAttribute("viewBox");
        cameraRef.current?.reset();
      }
    }, [cinematic]);

    useEffect(() => {
      soundEngineRef.current = soundEngine;
    }, [soundEngine]);

    useEffect(() => {
      trailPositionsRef.current = trailPositions;
      playbackClockRef.current = playbackClock;
    }, [trailPositions, playbackClock]);
    useEffect(() => {
      trailStatesRef.current = trailStates;
    }, [trailStates]);
    useEffect(() => {
      sortedFinishOrderRef.current = sortedFinishOrder;
    }, [sortedFinishOrder]);
    useEffect(() => {
      finishPositionByTrailRef.current = finishPositionByTrail;
    }, [finishPositionByTrail]);
    useEffect(() => {
      sortedStartOrderRef.current = sortedStartOrder;
    }, [sortedStartOrder]);
    useEffect(() => {
      windowSizeRef.current = windowSize;
    }, [windowSize]);
    useEffect(() => {
      showClickRipplesRef.current = showClickRipples;
    }, [showClickRipples]);
    useEffect(() => {
      documentSpaceRef.current = documentSpace;
    }, [documentSpace]);
    useEffect(() => {
      keepFinishedTrailsRef.current = keepFinishedTrails;
      maxKeptTrailsRef.current = maxKeptTrails;
    }, [keepFinishedTrails, maxKeptTrails]);

    // Track which trail indices are currently visible, for ripple pruning.
    // Updated from rAF loop but only triggers a React re-render for ripple cleanup.
    const visibleSetRef = useRef<Set<number>>(new Set());
    const ripplePruneScheduled = useRef(false);
    const activeTrailIndicesRef = useRef<number[]>([]);
    const nextStartOrderIndexRef = useRef(0);
    const visibleMarksRef = useRef(new Uint32Array(trailStates.length));
    const visibleFrameIdRef = useRef(1);
    const visibleIndicesScratchRef = useRef<number[]>([]);
    const previousVisibleIndicesRef = useRef<number[]>([]);
    const nextClickIndexByTrailRef = useRef(new Int32Array(trailStates.length));
    const soundFramesRef = useRef<TrailSoundFrame[]>([]);
    const activePaintOrderIndicesRef = useRef<number[]>([]);
    const previousActivePaintOrderIndicesRef = useRef<number[]>([]);
    // Kept trails: which have finished drawing (by index), and after a wrap
    // the ones held from the previous pass that have not started drawing
    // again, so each frame keeps them on screen without scanning every trail.
    const drawnBeforeRef = useRef(new Uint8Array(trailStates.length));
    const heldListRef = useRef<number[]>([]);
    // Each kept trail's opacity on the last frame it was drawn normally, held
    // after a wrap until the trail draws again.
    const lastFadeRef = useRef(new Float32Array(trailStates.length));
    // Held trails that were already fading out past the kept cap: they keep
    // fading from the restart instead of holding a faint ghost.
    const fadingOutRef = useRef(new Uint8Array(trailStates.length));
    // The trails the kept state above was indexed by, to carry it over when
    // the trails are rebuilt (a resize, or fresh data replacing cached).
    const keptStatesRef = useRef(trailStates);

    useEffect(() => {
      visibleMarksRef.current = new Uint32Array(trailStates.length);
      nextClickIndexByTrailRef.current = new Int32Array(trailStates.length);
      activeTrailIndicesRef.current = [];
      visibleIndicesScratchRef.current = [];
      previousVisibleIndicesRef.current = [];
      activePaintOrderIndicesRef.current = [];
      previousActivePaintOrderIndicesRef.current = [];
      nextStartOrderIndexRef.current = 0;
      // Rebuilt trails restart playback from the top. Kept lines carry over by
      // id and are held as at a wrap, so a resize or a data refresh doesn't
      // wipe the page.
      const previousStates = keptStatesRef.current;
      const previousDrawn = drawnBeforeRef.current;
      const previousFade = lastFadeRef.current;
      const drawnBefore = new Uint8Array(trailStates.length);
      const lastFade = new Float32Array(trailStates.length);
      const fadingOut = new Uint8Array(trailStates.length);
      const held: number[] = [];
      if (keepFinishedTrailsRef.current && previousStates !== trailStates) {
        const indexById = new Map<string, number>();
        trailStates.forEach((state, index) =>
          indexById.set(state.trail.id, index),
        );
        for (let index = 0; index < previousStates.length; index++) {
          if (previousDrawn[index] !== 1) continue;
          const nextIndex = indexById.get(previousStates[index].trail.id);
          if (nextIndex === undefined) continue;
          const fade = previousFade[index] || RESTING_OPACITY;
          drawnBefore[nextIndex] = 1;
          lastFade[nextIndex] = fade;
          // Kept trails never sit below the resting opacity; one that does was
          // fading out past the cap.
          if (fade < RESTING_OPACITY - 0.005) fadingOut[nextIndex] = 1;
          held.push(nextIndex);
        }
      }
      keptStatesRef.current = trailStates;
      drawnBeforeRef.current = drawnBefore;
      heldListRef.current = held;
      lastFadeRef.current = lastFade;
      fadingOutRef.current = fadingOut;
    }, [trailStates]);

    const scheduleRipplePrune = useCallback(() => {
      if (ripplePruneScheduled.current) return;
      ripplePruneScheduled.current = true;
      queueMicrotask(() => {
        ripplePruneScheduled.current = false;
        const visible = visibleSetRef.current;
        setActiveClickEffects((prev) => {
          const pruned = prev.filter((e) => visible.has(e.trailIndex));
          return pruned.length === prev.length ? prev : pruned;
        });
      });
    }, [setActiveClickEffects]);

    // The animation loop — pure imperative, no per-frame setState
    useEffect(() => {
      if (frozen) {
        // Frozen: update all trails once at full progress
        requestAnimationFrame(() => {
          if (documentSpaceRef.current && svgRef.current) {
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            svgRef.current.setAttribute(
              "viewBox",
              `${window.scrollX} ${window.scrollY} ${vw} ${vh}`,
            );
          }
          const elapsed = timeRange.duration;
          for (let i = 0; i < trailStatesRef.current.length; i++) {
            const handle = trailHandles.current[i];
            handle?.update(
              elapsed,
              trailOpacityRef.current,
              strokeWidthRef.current,
              1,
            );
          }
        });
        return;
      }

      if (trailStates.length === 0) return;

      // Reset per-loop state so stale prevElapsed from a previous loop doesn't
      // look like a wrap and trigger a mass re-spawn of all clicks at once.
      prevElapsedRef.current = 0;
      nextClickIndexByTrailRef.current.fill(0);
      activeTrailIndicesRef.current = [];
      nextStartOrderIndexRef.current = 0;
      setActiveClickEffects([]);
      soundEngineRef.current?.reset();
      // Each pass through the data is a fresh performance, so nothing a
      // previous pass published is still standing when this one starts.
      trailPositionsRef.current?.clear();

      let startTime: number | null = null;
      // Accumulate scaled time per-frame (delta * currentSpeed) instead of
      // realElapsed * currentSpeed, so animationSpeed can change mid-playback
      // (e.g. a slow→fast ramp during a cinematic reveal) without teleporting
      // the replay. At a constant speed this is identical to the old formula.
      let lastTimestamp: number | null = null;
      let accumulatedScaled = 0;

      // At a wrap, the trails the pass finished (the newest maxKeptTrails of
      // them) are held as they stood at its end until they draw again. A trail
      // that ends right at the loop's end may never get a frame that sees it
      // finished, so finishing is read from the schedule, not from frames.
      const holdKeptTrailsAtWrap = () => {
        const states = trailStatesRef.current;
        const finishOrder = sortedFinishOrderRef.current;
        const endMs = timeRange.duration;
        // The 1ms allows for rounding in a loop sized to end with its last
        // trail; a trail cut off by the wrap is not kept.
        const { finishedCount } = getFinishedTrailRenderRange(
          finishOrder,
          endMs + 1,
          windowSizeRef.current,
          EVICTION_FADE_MS,
        );
        const keptLimit = maxKeptTrailsRef.current;
        const previouslyDrawn = drawnBeforeRef.current;
        const drawnBefore = new Uint8Array(states.length);
        const fadingOut = new Uint8Array(states.length);
        const held: number[] = [];
        // Trails pushed past the cap shortly before the wrap are still fading;
        // they finish fading in the new pass instead of vanishing at the wrap.
        for (
          let position = 0;
          position < Math.max(0, finishedCount - keptLimit);
          position++
        ) {
          const index = finishOrder[position].originalIndex;
          if (previouslyDrawn[index] === 1 && lastFadeRef.current[index] > 0) {
            drawnBefore[index] = 1;
            fadingOut[index] = 1;
            held.push(index);
          }
        }
        for (
          let position = Math.max(0, finishedCount - keptLimit);
          position < finishedCount;
          position++
        ) {
          const index = finishOrder[position].originalIndex;
          drawnBefore[index] = 1;
          held.push(index);
          if (previouslyDrawn[index] === 0) {
            lastFadeRef.current[index] = computeTrailFade(
              states[index],
              position,
              finishOrder,
              endMs,
              windowSizeRef.current,
              finishedCount,
              RESTING_OPACITY,
              keptLimit,
            );
          }
        }
        drawnBeforeRef.current = drawnBefore;
        heldListRef.current = held;
        fadingOutRef.current = fadingOut;
      };

      const resetPlaybackTrackers = () => {
        activeTrailIndicesRef.current = [];
        nextStartOrderIndexRef.current = 0;
        nextClickIndexByTrailRef.current.fill(0);
      };

      const clearScheduledFrame = () => {
        if (animationRef.current !== undefined) {
          cancelAnimationFrame(animationRef.current);
          animationRef.current = undefined;
        }
        if (timeoutRef.current !== undefined) {
          window.clearTimeout(timeoutRef.current);
          timeoutRef.current = undefined;
        }
      };

      const scheduleNextFrame = () => {
        clearScheduledFrame();
        if (document.visibilityState === "hidden") {
          timeoutRef.current = window.setTimeout(
            () => animate(performance.now()),
            HIDDEN_TAB_TICK_MS,
          );
          return;
        }
        animationRef.current = requestAnimationFrame(animate);
      };

      const animate = (timestamp: number) => {
        if (startTime === null) startTime = timestamp;
        if (lastTimestamp === null) lastTimestamp = timestamp;

        // In document space mode, shift the SVG viewBox to match the current
        // scroll position so trails appear glued to the page rather than to
        // the fixed viewport. Done imperatively here to avoid re-renders.
        // Cinematic mode owns the viewBox when active (applied after the trail
        // loop, since it needs the per-frame cursor positions computed below).
        if (
          !cinematicRef.current &&
          documentSpaceRef.current &&
          svgRef.current
        ) {
          const scrollX = window.scrollX;
          const scrollY = window.scrollY;
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          svgRef.current.setAttribute(
            "viewBox",
            `${scrollX} ${scrollY} ${vw} ${vh}`,
          );
        }

        if (cinematicRef.current) {
          cameraActiveScratchRef.current.length = 0;
        }

        // Clamp the per-frame delta so a long hidden-tab gap (or a debugger
        // pause) doesn't accumulate a huge jump when the loop resumes.
        const frameDelta = Math.min(250, timestamp - lastTimestamp);
        lastTimestamp = timestamp;

        // Multi-screen installation: every window computes its OWN scaled-
        // elapsed from a shared wall-clock epoch, so a throttled/backgrounded
        // window just renders fewer FRAMES rather than falling behind — it
        // jumps to the correct current time when refocused. Standalone windows
        // (and the brief moment before an epoch is known) accumulate locally.
        const inst =
          getInstallationElapsedMsRef.current?.(animationSpeedRef.current) ??
          null;
        let scaledElapsed: number;
        if (inst !== null) {
          scaledElapsed = inst;
        } else {
          accumulatedScaled += frameDelta * animationSpeedRef.current;
          scaledElapsed = accumulatedScaled;
        }
        const loopedElapsed = scaledElapsed % timeRange.duration;
        // Published before anything else reads it, so a listener driven by this
        // frame sees this frame's time rather than the previous one's.
        if (playbackClockRef.current) {
          playbackClockRef.current.loopedMs = loopedElapsed;
        }

        // Detect loop wrap
        if (didPlaybackCycleWrap(prevElapsedRef.current, loopedElapsed)) {
          if (keepFinishedTrailsRef.current) {
            holdKeptTrailsAtWrap();
          }
          resetPlaybackTrackers();
          setActiveClickEffects([]);
          soundEngineRef.current?.reset();
          cameraRef.current?.reset();
          // The same fresh start the first pass gets. Without this a
          // participant's stale position steers the first gongs of the new
          // pass to where they were rather than where they are.
          trailPositionsRef.current?.clear();
        }
        prevElapsedRef.current = loopedElapsed;

        const currentTrailStates = trailStatesRef.current;
        const trailOpacity = trailOpacityRef.current;
        const strokeWidth = strokeWidthRef.current;

        const frameId = visibleFrameIdRef.current++;
        if (visibleFrameIdRef.current === Number.MAX_SAFE_INTEGER) {
          visibleMarksRef.current.fill(0);
          visibleFrameIdRef.current = 1;
        }

        const visibleMarks = visibleMarksRef.current;
        const visibleIndices = visibleIndicesScratchRef.current;
        visibleIndices.length = 0;

        const markVisible = (trailIndex: number) => {
          if (visibleMarks[trailIndex] === frameId) return;
          visibleMarks[trailIndex] = frameId;
          visibleIndices.push(trailIndex);
        };

        const sortedStartOrder = sortedStartOrderRef.current;
        while (
          nextStartOrderIndexRef.current < sortedStartOrder.length &&
          sortedStartOrder[nextStartOrderIndexRef.current].startOffsetMs <=
            loopedElapsed
        ) {
          const entry = sortedStartOrder[nextStartOrderIndexRef.current];
          if (entry.finishedAtMs > loopedElapsed) {
            activeTrailIndicesRef.current.push(entry.originalIndex);
          }
          nextStartOrderIndexRef.current++;
        }

        const activeTrailIndices = activeTrailIndicesRef.current;
        let activeWriteIndex = 0;
        for (let i = 0; i < activeTrailIndices.length; i++) {
          const trailIndex = activeTrailIndices[i];
          const trailState = currentTrailStates[trailIndex];
          const finishedAtMs = trailState.startOffsetMs + trailState.durationMs;
          if (
            trailState.startOffsetMs <= loopedElapsed &&
            finishedAtMs > loopedElapsed
          ) {
            activeTrailIndices[activeWriteIndex] = trailIndex;
            activeWriteIndex++;
            markVisible(trailIndex);
          }
        }
        activeTrailIndices.length = activeWriteIndex;

        const sortedFinishOrder = sortedFinishOrderRef.current;
        const keepFinished = keepFinishedTrailsRef.current;
        const finishedRange = getFinishedTrailRenderRange(
          sortedFinishOrder,
          loopedElapsed,
          windowSizeRef.current,
          EVICTION_FADE_MS,
        );
        const keptLimit = maxKeptTrailsRef.current;
        const finishedStart = keepFinished
          ? getFinishedTrailRenderRange(
              sortedFinishOrder,
              loopedElapsed,
              keptLimit,
              EVICTION_FADE_MS,
            ).start
          : finishedRange.start;
        for (let i = finishedStart; i < finishedRange.end; i++) {
          markVisible(sortedFinishOrder[i].originalIndex);
        }
        // Kept trails from an earlier pass stay until they draw again.
        const drawnBefore = drawnBeforeRef.current;
        const lastFade = lastFadeRef.current;
        // A kept line holds the opacity it had when the previous pass ended
        // until it draws again, so a wrap changes nothing on screen.
        const fadingOut = fadingOutRef.current;
        const heldOpacity = (trailIndex: number) =>
          fadingOut[trailIndex] === 1
            ? lastFade[trailIndex] *
              Math.max(0, 1 - loopedElapsed / EVICTION_FADE_MS)
            : lastFade[trailIndex] || RESTING_OPACITY;
        if (keepFinished) {
          // Held trails that have started drawing again are covered by the
          // active and finished ranges from here on.
          const held = heldListRef.current;
          let heldWrite = 0;
          for (const trailIndex of held) {
            if (
              currentTrailStates[trailIndex].startOffsetMs <= loopedElapsed ||
              (fadingOut[trailIndex] === 1 && loopedElapsed >= EVICTION_FADE_MS)
            ) {
              continue;
            }
            held[heldWrite++] = trailIndex;
            markVisible(trailIndex);
          }
          held.length = heldWrite;
        }

        let visibilityChanged =
          previousVisibleIndicesRef.current.length !== visibleIndices.length;
        for (const trailIndex of previousVisibleIndicesRef.current) {
          if (visibleMarks[trailIndex] !== frameId) {
            trailHandles.current[trailIndex]?.hide();
            cursorHandles.current[trailIndex]?.hide();
            visibilityChanged = true;
          }
        }

        const soundEngine = soundEngineRef.current;
        const soundEnabled = soundEngine?.isEnabled() ?? false;
        const soundFrames = soundFramesRef.current;
        soundFrames.length = 0;
        const activePaintOrderIndices = activePaintOrderIndicesRef.current;
        activePaintOrderIndices.length = 0;

        // Update visible trail paths and cursors imperatively
        for (const idx of visibleIndices) {
          const handle = trailHandles.current[idx];
          if (!handle) continue;

          const trailState = currentTrailStates[idx];
          const keptFromEarlierPass = keepFinished && drawnBefore[idx] === 1;
          if (keptFromEarlierPass && trailState.startOffsetMs > loopedElapsed) {
            // Drawn in an earlier pass and not yet drawing in this one: hold
            // the whole line at the resting opacity. No cursor, sound or
            // clicks: nothing is happening on it right now.
            handle.update(
              loopedElapsed,
              trailOpacity,
              strokeWidth,
              heldOpacity(idx),
              1,
            );
            cursorHandles.current[idx]?.update(
              { x: 0, y: 0 },
              undefined,
              true,
              1,
              0,
            );
            continue;
          }

          const fade = computeTrailFade(
            trailState,
            finishPositionByTrailRef.current[idx],
            sortedFinishOrder,
            loopedElapsed,
            windowSizeRef.current,
            finishedRange.finishedCount,
            keepFinished ? RESTING_OPACITY : undefined,
            keptLimit,
          );
          if (fade <= 0) continue;

          // The drawing breathes with the sound: a phrased voice swells on
          // every note and then relaxes, and the same value scales this
          // trail's opacity and stroke so a fresh gesture is drawn as brightly
          // as it is heard. Read from the previous frame's tick, which is the
          // only articulation that exists when the paths are drawn — a frame
          // of lag at ~60fps is well under what an eye resolves.
          const articulation = soundEnabled
            ? soundEngine?.getArticulation(idx)
            : null;
          const breath = articulationBreath(articulation);
          const redrawing =
            keptFromEarlierPass &&
            loopedElapsed < trailState.startOffsetMs + trailState.durationMs;
          // The opacity a kept line holds after the next wrap. While a
          // line redraws, the redraw's fade belongs to the new stroke, not to
          // the line underneath, so it is left as it was.
          if (keepFinished && !redrawing) lastFade[idx] = fade;
          const result = redrawing
            ? // Drawing again over its own faded line from an earlier pass:
              // the whole line stays at the resting opacity underneath and
              // the new stroke draws over it at full strength.
              handle.update(
                loopedElapsed,
                trailOpacity * heldOpacity(idx),
                strokeWidth * breath.widthScale,
                1,
                undefined,
                {
                  startProgress: 0,
                  baseProgress: 1,
                  opacity: trailOpacity * breath.opacityScale * fade,
                },
              )
            : handle.update(
                loopedElapsed,
                trailOpacity * breath.opacityScale,
                strokeWidth * breath.widthScale,
                fade,
              );
          if (keepFinished && result && result.trailProgress >= 1) {
            drawnBefore[idx] = 1;
          }

          if (result && fade > 0 && result.trailProgress < 1) {
            activePaintOrderIndices.push(idx);
          }

          if (cinematicRef.current && result && fade > 0) {
            if (result.trailProgress > 0 && result.trailProgress < 1) {
              cameraActiveScratchRef.current.push({
                index: idx,
                x: result.cursorPosition.x,
                y: result.cursorPosition.y,
                progress: result.trailProgress,
              });
            }
          }

          // Update cursor icon in the separate cursor layer
          const ts = currentTrailStates[idx];

          // Publish where this trail's head is, so anything placing a sound or
          // a gesture on it has somewhere to look. A trail that has finished
          // keeps its last position rather than being forgotten: a navigation
          // is scheduled off the data's clock and can land a frame after the
          // trail stops drawing, and it still belongs on that line.
          const positions = trailPositionsRef.current;
          if (positions && result && fade > 0 && result.trailProgress < 1) {
            positions.set(
              {
                trailIndex: idx,
                x: result.cursorPosition.x,
                y: result.cursorPosition.y,
                color: ts.trail.color,
                strokeWidth,
              },
              ts.trail.pid,
            );
          }
          const cursorHandle = cursorHandles.current[idx];
          if (cursorHandle) {
            if (result && fade > 0) {
              const cpIdx = Math.min(
                Math.floor((ts.trail.points.length - 1) * result.trailProgress),
                ts.trail.points.length - 1,
              );
              cursorHandle.update(
                result.cursorPosition,
                ts.trail.points[cpIdx]?.cursor,
                result.trailProgress >= 1,
                result.trailProgress,
                fade,
              );
            } else {
              cursorHandle.update({ x: 0, y: 0 }, undefined, true, 0, 0);
            }
          }

          // Collect frame data for sound engine
          if (result && fade > 0 && soundEnabled) {
            const cpIdx = Math.min(
              Math.floor((ts.trail.points.length - 1) * result.trailProgress),
              ts.trail.points.length - 1,
            );
            soundFrames.push({
              trailIndex: idx,
              x: result.cursorPosition.x,
              y: result.cursorPosition.y,
              prevX: result.cursorPosition.x,
              prevY: result.cursorPosition.y,
              cursorType: ts.trail.points[cpIdx]?.cursor,
              progress: result.trailProgress,
              color: rendererRef.current.getClickColor(ts.trail.color),
              isNewlyActive: false,
              // Participant + url, so a trail's sonic fingerprint survives the
              // array renumbering that comes with every re-derivation.
              identityKey: ts.trail.id,
            });
          }

          // Spawn clicks
          if (result && showClickRipplesRef.current) {
            const ts = currentTrailStates[idx];
            let clickIdx = nextClickIndexByTrailRef.current[idx];
            while (
              clickIdx < ts.clicksWithProgress.length &&
              result.trailProgress >= ts.clicksWithProgress[clickIdx].progress
            ) {
              const click = ts.clicksWithProgress[clickIdx];

              soundEngine?.triggerClick({
                x: result.cursorPosition.x,
                y: result.cursorPosition.y,
                holdDuration: click.duration,
              });

              const clickStartTime = Date.now();
              pendingClicks.current.push(
                createClickEffect({
                  id: `${idx}-${clickIdx}-${clickStartTime}`,
                  x: result.cursorPosition.x,
                  y: result.cursorPosition.y,
                  color: rendererRef.current.getClickColor(ts.trail.color),
                  startTime: clickStartTime,
                  trailIndex: idx,
                  holdDuration: click.duration,
                }),
              );

              clickIdx++;
            }
            nextClickIndexByTrailRef.current[idx] = clickIdx;
          }
        }

        const pathLayer = pathLayerRef.current;
        if (pathLayer && activePaintOrderIndices.length > 0) {
          const previousActivePaintOrder =
            previousActivePaintOrderIndicesRef.current;
          let activePaintOrderChanged =
            previousActivePaintOrder.length !== activePaintOrderIndices.length;

          if (!activePaintOrderChanged) {
            for (let i = 0; i < activePaintOrderIndices.length; i++) {
              if (previousActivePaintOrder[i] !== activePaintOrderIndices[i]) {
                activePaintOrderChanged = true;
                break;
              }
            }
          }

          if (activePaintOrderChanged) {
            // Active heads paint over earlier or finished bodies.
            activePaintOrderIndices.sort(
              (a, b) =>
                currentTrailStates[a].startOffsetMs -
                currentTrailStates[b].startOffsetMs,
            );

            for (const idx of activePaintOrderIndices) {
              const group = trailHandles.current[idx]?.getGroup();
              if (group && group.parentNode === pathLayer) {
                pathLayer.appendChild(group);
              }
            }
            previousActivePaintOrder.length = activePaintOrderIndices.length;
            for (let i = 0; i < activePaintOrderIndices.length; i++) {
              previousActivePaintOrder[i] = activePaintOrderIndices[i];
            }
          }
        } else {
          previousActivePaintOrderIndicesRef.current.length = 0;
        }

        // Feed sound engine with collected trail frames
        if (soundEngine) {
          soundEngine.tick(loopedElapsed, soundFrames);
        }

        if (visibilityChanged) {
          const visibleSet = visibleSetRef.current;
          visibleSet.clear();
          for (const trailIndex of visibleIndices) {
            visibleSet.add(trailIndex);
          }
          previousVisibleIndicesRef.current = [...visibleIndices];
        }

        // Flush pending clicks
        if (pendingClicks.current.length > 0) {
          scheduleFlushClicks();
        }

        // Prune ripples for trails that became invisible
        if (visibilityChanged) {
          scheduleRipplePrune();
        }

        // Cinematic camera: drive the SVG viewBox from the live cursor
        // positions collected above. Done here (after the trail loop) so the
        // camera sees this frame's positions, not the previous frame's.
        if (cinematicRef.current && svgRef.current) {
          const camera = cameraRef.current;
          if (camera) {
            const vb = camera.tick({
              screenW: window.innerWidth,
              screenH: window.innerHeight,
              nowMs: timestamp,
              activeTrails: cameraActiveScratchRef.current,
            });
            if (vb) {
              svgRef.current.setAttribute(
                "viewBox",
                `${vb.x} ${vb.y} ${vb.w} ${vb.h}`,
              );
            }
          }
        }

        scheduleNextFrame();
      };

      // Hidden tabs throttle rAF heavily; switch scheduler mode immediately
      // when visibility changes so audio progression does not get stuck.
      const handleVisibilityChange = () => {
        if (startTime !== null) {
          scheduleNextFrame();
        }
      };

      document.addEventListener("visibilitychange", handleVisibilityChange);
      scheduleNextFrame();

      return () => {
        document.removeEventListener(
          "visibilitychange",
          handleVisibilityChange,
        );
        clearScheduledFrame();
      };
    }, [
      trailStates,
      timeRange.duration,
      frozen,
      scheduleFlushClicks,
      scheduleRipplePrune,
      setActiveClickEffects,
    ]);

    const debug = useDebugHover();

    return (
      <svg
        ref={svgRef}
        className="trails-svg"
        width="100%"
        height="100%"
        preserveAspectRatio="none"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          pointerEvents: "none",
        }}
      >
        <defs>
          {renderer.svgDefs && (
            <g dangerouslySetInnerHTML={{ __html: renderer.svgDefs }} />
          )}
        </defs>
        {showClickRipples && (
          <RippleLayer ref={rippleLayerRef} settings={settings} />
        )}
        {debug.enabled && (
          <g style={{ pointerEvents: "stroke" }}>
            {trailStates.map((ts, idx) => {
              const points = ts.variedPoints;
              if (!points || points.length < 2) return null;
              const pathData = buildStraightPathSegment(
                points,
                0,
                points.length - 1,
              );
              const trail = ts.trail;
              const id = `debug-trail-${idx}`;
              const onEnter = () => {
                debug.show({
                  kind: "Cursor trail",
                  id,
                  color: trail.color,
                  title: `Trail #${idx}`,
                  fields: [
                    { label: "points", value: String(trail.points.length) },
                    { label: "clicks", value: String(trail.clicks.length) },
                    {
                      label: "duration",
                      value: `${Math.round(ts.durationMs)} ms`,
                    },
                    {
                      label: "start",
                      value: trail.startTime
                        ? new Date(trail.startTime).toLocaleString()
                        : "—",
                    },
                    {
                      label: "span",
                      value: `${Math.round((trail.endTime - trail.startTime) / 1000)}s`,
                    },
                  ],
                });
              };
              const onLeave = () => debug.hide(id);
              return (
                <path
                  key={id}
                  d={pathData}
                  fill="none"
                  stroke="rgba(0,0,0,0.001)"
                  strokeWidth={18}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ cursor: "help" }}
                  onMouseEnter={onEnter}
                  onMouseMove={onEnter}
                  onMouseLeave={onLeave}
                />
              );
            })}
          </g>
        )}
        <g ref={pathLayerRef}>
          {trailStates.map((ts, idx) => (
            <TrailPath
              key={`trail-path-${idx}`}
              ref={(handle) => {
                while (trailHandles.current.length <= idx) {
                  trailHandles.current.push(null);
                }
                trailHandles.current[idx] = handle;
              }}
              trailState={ts}
              fixedMonoStrokeWidth={1 + ((idx * 7 + 3) % 5)}
              renderer={renderer}
            />
          ))}
        </g>
        {trailStates.map((ts, idx) => (
          <TrailCursor
            key={`trail-cursor-${idx}`}
            ref={(handle) => {
              while (cursorHandles.current.length <= idx) {
                cursorHandles.current.push(null);
              }
              cursorHandles.current[idx] = handle;
            }}
            trailState={ts}
            renderer={renderer}
          />
        ))}
      </svg>
    );
  },
  (prevProps, nextProps) => {
    return (
      prevProps.trailStates === nextProps.trailStates &&
      prevProps.timeRange === nextProps.timeRange &&
      prevProps.showClickRipples === nextProps.showClickRipples &&
      prevProps.frozen === nextProps.frozen &&
      prevProps.windowSize === nextProps.windowSize &&
      prevProps.documentSpace === nextProps.documentSpace &&
      prevProps.keepFinishedTrails === nextProps.keepFinishedTrails &&
      prevProps.maxKeptTrails === nextProps.maxKeptTrails &&
      prevProps.cinematic === nextProps.cinematic &&
      prevProps.cinematicNextSignal === nextProps.cinematicNextSignal &&
      prevProps.soundEngine === nextProps.soundEngine &&
      prevProps.trailPositions === nextProps.trailPositions &&
      prevProps.settings.strokeWidth === nextProps.settings.strokeWidth &&
      prevProps.settings.trailOpacity === nextProps.settings.trailOpacity &&
      prevProps.settings.animationSpeed === nextProps.settings.animationSpeed &&
      prevProps.settings.trailVisualStyle ===
        nextProps.settings.trailVisualStyle &&
      prevProps.settings.clickMinRadius === nextProps.settings.clickMinRadius &&
      prevProps.settings.clickMaxRadius === nextProps.settings.clickMaxRadius &&
      prevProps.settings.clickCoreRadius ===
        nextProps.settings.clickCoreRadius &&
      prevProps.settings.clickMinDuration ===
        nextProps.settings.clickMinDuration &&
      prevProps.settings.clickMaxDuration ===
        nextProps.settings.clickMaxDuration &&
      prevProps.settings.clickExpansionDuration ===
        nextProps.settings.clickExpansionDuration &&
      prevProps.settings.clickStrokeWidth ===
        nextProps.settings.clickStrokeWidth &&
      prevProps.settings.clickOpacity === nextProps.settings.clickOpacity &&
      prevProps.settings.clickNumRings === nextProps.settings.clickNumRings &&
      prevProps.settings.clickRingDelayMs ===
        nextProps.settings.clickRingDelayMs &&
      prevProps.settings.clickAnimationStopPoint ===
        nextProps.settings.clickAnimationStopPoint
    );
  },
);
