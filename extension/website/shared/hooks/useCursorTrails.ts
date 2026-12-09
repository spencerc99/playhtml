// ABOUTME: Hook for processing cursor events into animated trails
// ABOUTME: Extracts cursor-specific logic from movement.tsx for cleaner separation of concerns

import { useMemo, useCallback } from "react";
import { CollectionEvent, Trail, TrailState } from "../types";

// Durations over 1 hour are likely the timestamp-as-duration bug (mouseDownTime was 0).
// Replace with the minimum hold threshold so the event still renders as a hold.
const MAX_REASONABLE_HOLD_MS = 3_600_000;
const MIN_HOLD_THRESHOLD_MS = 250;
const LIVE_SEGMENT_SEPARATOR = "|segment:";
const MAX_LIVE_SEGMENT_PX = 20;

function sanitizeHoldDuration(
  duration: number | undefined,
): number | undefined {
  if (duration === undefined) return undefined;
  if (duration > MAX_REASONABLE_HOLD_MS) return MIN_HOLD_THRESHOLD_MS;
  return duration;
}
import { getPacedDrawDuration } from "../utils/trailAnimation";
import {
  applyStyleVariations,
  roundPathCorners,
  resampleUniform,
} from "../utils/styleUtils";
import {
  RISO_COLORS,
  TRAIL_TIME_THRESHOLD,
  getColorForParticipant,
  getColorForEvent,
  eventMatchesAnyFilter,
  type FilterChip,
} from "../utils/eventUtils";

// Settings interface for cursor trails
export interface CursorTrailSettings {
  randomizeColors: boolean;
  filters: readonly FilterChip[];
  pidFilter: string;
  eventFilter: {
    move: boolean;
    click: boolean;
    hold: boolean;
    cursor_change: boolean;
  };
  trailStyle: "straight" | "smooth" | "organic" | "chaotic";
  chaosIntensity: number;
  trailAnimationMode: "natural" | "stagger";
  maxConcurrentTrails: number;
  overlapFactor: number;
  minGapBetweenTrails: number;
  // When true, cursor positions are placed in document space using captured scroll offsets,
  // so movements across a long scrollable page are shown relative to the full document.
  documentSpace: boolean;
  // When true, each participant+url group contributes only its most recent
  // segment. The segment keeps a stable id while its accumulated points grow,
  // and a replacement segment gets a distinct id.
  singleSegmentPerGroup?: boolean;
}

// Trail schedule item for animation timing
interface TrailScheduleItem {
  index: number;
  startTime: number;
  endTime: number;
  duration: number;
  adjustedClicks: Array<{
    x: number;
    y: number;
    ts: number;
    button?: number;
    duration?: number;
  }>;
}

export function buildTrailSchedulePositionLookup(
  orderedIndices: number[],
  trailCount: number,
): Int32Array {
  const positions = new Int32Array(trailCount);
  positions.fill(-1);
  for (let position = 0; position < orderedIndices.length; position++) {
    positions[orderedIndices[position]] = position;
  }
  return positions;
}

export function buildLiveTrailId(
  groupId: string,
  segmentStartTime: number,
): string {
  return `${groupId}${LIVE_SEGMENT_SEPARATOR}${segmentStartTime}`;
}

export function getLiveTrailGroupId(trailId: string): string {
  const separatorIndex = trailId.lastIndexOf(LIVE_SEGMENT_SEPARATOR);
  if (separatorIndex === -1) {
    throw new Error(
      `Live trail id is missing its segment identity: ${trailId}`,
    );
  }
  return trailId.slice(0, separatorIndex);
}

export function getAccumulationEvictions(
  removedTrailIds: string[],
  activeTrailIds: ReadonlySet<string>,
): string[] {
  const groupIds = new Set<string>();
  for (const trailId of removedTrailIds) {
    if (activeTrailIds.has(trailId)) {
      groupIds.add(getLiveTrailGroupId(trailId));
    }
  }
  return Array.from(groupIds);
}

export function densifyGrowingTrail(
  points: Array<{ x: number; y: number }>,
): Array<{ x: number; y: number }> {
  if (points.length < 2) return points;

  const densified = [points[0]];
  for (let index = 1; index < points.length; index++) {
    const start = points[index - 1];
    const end = points[index];
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const segmentCount = Math.max(1, Math.ceil(distance / MAX_LIVE_SEGMENT_PX));

    for (let segment = 1; segment <= segmentCount; segment++) {
      const progress = segment / segmentCount;
      densified.push({
        x: start.x + (end.x - start.x) * progress,
        y: start.y + (end.y - start.y) * progress,
      });
    }
  }

  return densified;
}

/**
 * Whether trails draw at a paced duration (getPacedDrawDuration) over short
 * segments instead of their raw captured duration. Stagger playback already
 * invents each trail's timing, so it always paces: otherwise a quick flick
 * (two or three samples a few ms apart) lands in one frame, and a loop sized
 * to a short burst of data blinks it on and off. Natural mode replays the
 * real timing, and live segments (singleSegmentPerGroup) are paced by
 * LiveTrails itself.
 */
export function pacesDrawing(settings: CursorTrailSettings): boolean {
  return (
    settings.trailAnimationMode === "stagger" && !settings.singleSegmentPerGroup
  );
}

/**
 * For each point of `points`, its index in densifyGrowingTrail(points).
 */
export function densifiedIndexLookup(
  points: Array<{ x: number; y: number }>,
): number[] {
  const lookup = [0];
  for (let index = 1; index < points.length; index++) {
    const start = points[index - 1];
    const end = points[index];
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    lookup.push(
      lookup[index - 1] +
        Math.max(1, Math.ceil(distance / MAX_LIVE_SEGMENT_PX)),
    );
  }
  return lookup;
}

/**
 * Maps a progress fraction over the original points onto the densified path.
 */
export function densifiedProgress(
  densifiedIndexOf: number[],
  progress: number,
): number {
  const last = densifiedIndexOf.length - 1;
  const total = densifiedIndexOf[last];
  if (last <= 0 || total <= 0) return progress;
  const position = Math.min(last, Math.max(0, progress * last));
  const below = Math.floor(position);
  const above = Math.min(last, below + 1);
  const index =
    densifiedIndexOf[below] +
    (densifiedIndexOf[above] - densifiedIndexOf[below]) * (position - below);
  return index / total;
}

export interface UseCursorTrailsResult {
  trails: Trail[];
  trailStates: TrailState[];
  trailSchedule: TrailScheduleItem[];
  timeBounds: { min: number; max: number };
  cycleDuration: number;
  // In document space mode, the logical canvas dimensions differ from the viewport size
  documentCanvasSize: { width: number; height: number } | null;
}

/**
 * Hook for processing cursor events into animated trail states
 *
 * @param events - All collection events (will be filtered to cursor type)
 * @param viewportSize - Current viewport dimensions for coordinate scaling
 * @param settings - Cursor trail settings
 * @returns Trail states ready for rendering, plus time bounds for coordination
 */
export function useCursorTrails(
  events: CollectionEvent[],
  viewportSize: { width: number; height: number },
  settings: CursorTrailSettings,
): UseCursorTrailsResult {
  // Filter to cursor events only
  const cursorEvents = useMemo(() => {
    return events.filter((e) => e.type === "cursor");
  }, [events]);

  // Build trails from cursor events
  const trailsResult = useMemo(() => {
    if (cursorEvents.length === 0 || viewportSize.width === 0) {
      return { trails: [] as Trail[], documentCanvasSize: null };
    }

    // Apply URL-scope chips (OR across chips, AND inside a chip) and the
    // pid filter (exact match on `event.meta.pid`). Both are independent
    // and AND'd against each other; absent filters short-circuit.
    const hasFilters = (settings.filters?.length ?? 0) > 0;
    const filteredEvents =
      hasFilters || settings.pidFilter
        ? cursorEvents.filter((event) => {
            if (settings.pidFilter && event.meta?.pid !== settings.pidFilter) {
              return false;
            }
            return eventMatchesAnyFilter(
              event.meta.url || "",
              settings.filters,
            );
          })
        : cursorEvents;

    // In document space mode, compute the document bounding box so the overlay
    // knows how tall/wide to make itself to cover all trail positions.
    let maxDocX = 0;
    let maxDocY = 0;
    if (settings.documentSpace) {
      filteredEvents.forEach((event) => {
        if (
          !event.data ||
          typeof event.data.x !== "number" ||
          typeof event.data.y !== "number"
        )
          return;
        const vw = event.meta.vw || viewportSize.width;
        const vh = event.meta.vh || viewportSize.height;
        const scrollX = (event.data as { scrollX?: number }).scrollX ?? 0;
        const scrollY = (event.data as { scrollY?: number }).scrollY ?? 0;
        const docX = event.data.x * vw + scrollX;
        const docY = event.data.y * vh + scrollY;
        if (docX > maxDocX) maxDocX = docX;
        if (docY > maxDocY) maxDocY = docY;
      });
    }

    const participantColors = new Map<string, string>();
    const trails: Trail[] = [];
    const eventsByParticipantAndUrl = new Map<string, CollectionEvent[]>();

    // Group events by participant + URL
    filteredEvents.forEach((event) => {
      if (
        !event.data ||
        typeof event.data.x !== "number" ||
        typeof event.data.y !== "number"
      ) {
        return;
      }

      const pid = event.meta.pid;
      const url = event.meta.url || "";
      const key = `${pid}|${url}`;

      if (!eventsByParticipantAndUrl.has(key)) {
        eventsByParticipantAndUrl.set(key, []);
      }
      eventsByParticipantAndUrl.get(key)!.push(event);
    });

    let trailColorIndex = 0;
    eventsByParticipantAndUrl.forEach((groupEvents, groupKey) => {
      groupEvents.sort((a, b) => a.ts - b.ts);

      const pid = groupEvents[0].meta.pid;
      const firstEvent = groupEvents[0];

      // Determine color resolution. When randomizeColors is on, every NEW
      // trail picks a fresh palette color (so a single participant's session
      // shows many colors instead of one). Otherwise the color is stable
      // per participant+session, derived from their chosen cursor color.
      const getTrailColor = (trailStartTs: number): string => {
        if (settings.randomizeColors) {
          const c = RISO_COLORS[trailColorIndex % RISO_COLORS.length];
          trailColorIndex++;
          return c;
        }
        if (firstEvent.meta.cursor_color)
          return getColorForEvent(firstEvent, trailStartTs);
        if (!participantColors.has(pid)) {
          participantColors.set(pid, getColorForParticipant(pid));
        }
        return participantColors.get(pid)!;
      };

      let currentTrail: Array<{
        x: number;
        y: number;
        ts: number;
        cursor?: string;
      }> = [];
      let currentClicks: Array<{
        x: number;
        y: number;
        ts: number;
        button?: number;
        duration?: number;
      }> = [];
      let lastTimestamp = 0;

      groupEvents.forEach((event) => {
        const eventType = event.data.event || "move";

        // Apply event type filters
        if (eventType === "move" && !settings.eventFilter.move) return;
        if (eventType === "click" && !settings.eventFilter.click) return;
        if (eventType === "hold" && !settings.eventFilter.hold) return;
        if (
          eventType === "cursor_change" &&
          !settings.eventFilter.cursor_change
        )
          return;

        // Convert normalized coordinates (0-1) to pixel coordinates.
        // In document space mode: reconstruct the absolute document position using
        // the scroll offset captured at event time. Coordinates are in document
        // pixels so the overlay can be absolutely positioned over the full page.
        // In viewport space mode: scale normalized coords to current canvas size.
        let x: number;
        let y: number;
        // Only cursor events carry a position, and only cursor events reach
        // here — but the payload type covers every kind, so read them once and
        // skip anything that turns out not to have them.
        const normalizedX = event.data.x;
        const normalizedY = event.data.y;
        if (normalizedX === undefined || normalizedY === undefined) return;
        if (settings.documentSpace) {
          const vw = event.meta.vw || viewportSize.width;
          const vh = event.meta.vh || viewportSize.height;
          const scrollX = (event.data as { scrollX?: number }).scrollX ?? 0;
          const scrollY = (event.data as { scrollY?: number }).scrollY ?? 0;
          x = normalizedX * vw + scrollX;
          y = normalizedY * vh + scrollY;
        } else {
          x = normalizedX * viewportSize.width;
          y = normalizedY * viewportSize.height;
        }
        const isClick = eventType === "click";
        const isHold = eventType === "hold";
        const cursorType = event.data.cursor;

        // Start new trail if time gap exceeds threshold, or in document space
        // mode if the spatial jump is too large (e.g. cursor staying put while
        // user rapidly scrolls, producing huge diagonal slashes).
        const lastPoint = currentTrail[currentTrail.length - 1];
        const spatialJumpTooLarge =
          settings.documentSpace &&
          lastPoint !== undefined &&
          Math.abs(y - lastPoint.y) > viewportSize.height * 0.5;

        if (
          currentTrail.length === 0 ||
          event.ts - lastTimestamp > TRAIL_TIME_THRESHOLD ||
          spatialJumpTooLarge
        ) {
          // Push completed trail if it has enough points. In single-segment
          // mode we keep only the group's final segment, so earlier completed
          // segments are dropped here (they would collide on the group id).
          if (currentTrail.length >= 2 && !settings.singleSegmentPerGroup) {
            const startTime = currentTrail[0].ts;
            const endTime = currentTrail[currentTrail.length - 1].ts;

            trails.push({
              points: [...currentTrail],
              color: getTrailColor(startTime),
              opacity: 1,
              // Multi-segment (archive) mode: each segment needs a distinct id
              // so two segments of the same group don't collide. (Live mode uses
              // singleSegmentPerGroup and a bare groupKey for a stable id.)
              id: `${groupKey}|${startTime}`,
              pid,
              startTime,
              endTime,
              clicks: [...currentClicks],
            });
          }
          currentTrail = [{ x, y, ts: event.ts, cursor: cursorType }];
          currentClicks = [];

          if (isClick) {
            currentClicks.push({
              x,
              y,
              ts: event.ts,
              button: event.data.button,
            });
          } else if (isHold) {
            currentClicks.push({
              x,
              y,
              ts: event.ts,
              button: event.data.button,
              duration: sanitizeHoldDuration(event.data.duration),
            });
          }
        } else {
          currentTrail.push({ x, y, ts: event.ts, cursor: cursorType });

          if (isClick) {
            currentClicks.push({
              x,
              y,
              ts: event.ts,
              button: event.data.button,
            });
          } else if (isHold) {
            currentClicks.push({
              x,
              y,
              ts: event.ts,
              button: event.data.button,
              duration: sanitizeHoldDuration(event.data.duration),
            });
          }
        }

        lastTimestamp = event.ts;
      });

      // Don't forget the last trail
      if (currentTrail.length >= 2) {
        const startTime = currentTrail[0].ts;
        const endTime = currentTrail[currentTrail.length - 1].ts;

        trails.push({
          points: currentTrail,
          color: getTrailColor(startTime),
          opacity: 1,
          id: settings.singleSegmentPerGroup
            ? buildLiveTrailId(groupKey, startTime)
            : groupKey,
          pid,
          startTime,
          endTime,
          clicks: [...currentClicks],
        });
      }
    });

    const documentCanvasSize =
      settings.documentSpace && maxDocX > 0 && maxDocY > 0
        ? { width: maxDocX, height: maxDocY }
        : null;

    return { trails, documentCanvasSize };
  }, [
    cursorEvents,
    settings.randomizeColors,
    settings.filters,
    settings.pidFilter,
    settings.eventFilter,
    settings.documentSpace,
    settings.singleSegmentPerGroup,
    viewportSize,
  ]);

  const { trails, documentCanvasSize } = trailsResult;

  // Calculate time bounds and trail schedule
  const { timeBounds, cycleDuration, trailSchedule } = useMemo(() => {
    if (trails.length === 0) {
      return {
        timeBounds: { min: 0, max: 0 },
        cycleDuration: 0,
        trailSchedule: [] as TrailScheduleItem[],
      };
    }

    const allTimes = trails.flatMap((t) => [t.startTime, t.endTime]);
    const min = Math.min(...allTimes);
    const max = Math.max(...allTimes);
    const dataDuration = max - min;

    // How long each trail takes to draw: its captured duration, stretched when
    // paced so a fast or sparse trail draws over a readable span. Pacing only
    // ever lengthens: a long, slow session keeps its real timing (the paced
    // cap that LiveTrails uses would squeeze a ten-minute visit into two and
    // leave the rest of the loop empty).
    const paced = pacesDrawing(settings);
    const drawDurations = trails.map((t) => {
      const capturedMs = t.endTime - t.startTime;
      return paced
        ? Math.max(
            capturedMs,
            getPacedDrawDuration(densifyGrowingTrail(t.points), capturedMs),
          )
        : capturedMs;
    });

    // Calculate scheduling parameters
    const avgDuration =
      drawDurations.reduce((sum, duration) => sum + duration, 0) /
      trails.length;
    const minGapMs = settings.minGapBetweenTrails * 1000;
    const overlapMultiplier = 1 - settings.overlapFactor * 0.8;
    const baseSpacing =
      (avgDuration / settings.maxConcurrentTrails) * overlapMultiplier;
    const actualSpacing = Math.max(minGapMs, baseSpacing);

    const totalTimeNeeded = trails.length * actualSpacing;
    let cycleDuration = Math.max(
      totalTimeNeeded,
      dataDuration > 0 ? dataDuration : 60000,
    );

    // Group trails by color for interleaved scheduling
    const trailsByColor = new Map<string, number[]>();
    trails.forEach((trail, index) => {
      if (!trailsByColor.has(trail.color)) {
        trailsByColor.set(trail.color, []);
      }
      trailsByColor.get(trail.color)!.push(index);
    });

    const colorGroups = Array.from(trailsByColor.values());
    const orderedIndices: number[] = [];
    const maxGroupSize = Math.max(...colorGroups.map((g) => g.length));

    // Interleave trails by color for visual variety
    for (let i = 0; i < maxGroupSize; i++) {
      for (const group of colorGroups) {
        if (i < group.length) {
          orderedIndices.push(group[i]);
        }
      }
    }
    const schedulePositions = buildTrailSchedulePositionLookup(
      orderedIndices,
      trails.length,
    );

    // Create schedule for each trail
    const schedule = trails.map((trail, originalIndex) => {
      if (settings.trailAnimationMode === "natural") {
        return {
          index: originalIndex,
          startTime: trail.startTime,
          endTime: trail.endTime,
          duration: trail.endTime - trail.startTime,
          adjustedClicks: trail.clicks,
        };
      } else {
        // Stagger mode - choreograph trail timing
        const trailDuration = drawDurations[originalIndex];
        const scheduledPosition = schedulePositions[originalIndex];
        const startOffset = (scheduledPosition * actualSpacing) % cycleDuration;
        const timeOffset = min + startOffset - trail.startTime;

        const adjustedClicks = trail.clicks.map((click) => ({
          ...click,
          ts: click.ts + timeOffset,
        }));

        return {
          index: originalIndex,
          startTime: min + startOffset,
          endTime: min + startOffset + trailDuration,
          duration: trailDuration,
          adjustedClicks,
        };
      }
    });

    if (paced) {
      // A paced trail can outlast its captured span, so stretch the loop until
      // the last one finishes; otherwise the wrap would erase it mid-line.
      // Measured as each trail's start offset plus its draw time, the same sum
      // playback uses; subtracting the epoch-sized `min` back out of endTime
      // can land a fraction of a millisecond short.
      for (const item of schedule) {
        const startOffsetMs = item.startTime - min;
        cycleDuration = Math.max(cycleDuration, startOffsetMs + item.duration);
      }
    }

    return {
      timeBounds: { min, max },
      cycleDuration,
      trailSchedule: schedule,
    };
  }, [
    trails,
    settings.trailAnimationMode,
    settings.singleSegmentPerGroup,
    settings.maxConcurrentTrails,
    settings.overlapFactor,
    settings.minGapBetweenTrails,
  ]);

  // Apply style variations callback
  const applyStyleVariationsLocal = useCallback(
    (
      points: Array<{ x: number; y: number }>,
      style: string,
      seed: number,
      chaosIntensity: number = 1.0,
    ): Array<{ x: number; y: number }> => {
      return applyStyleVariations(points, style, seed, chaosIntensity);
    },
    [],
  );

  // Generate trail states with visual variations
  const trailStates = useMemo((): TrailState[] => {
    if (trails.length === 0) return [];

    return trails.map((trail, index) => {
      const schedule = trailSchedule[index];
      if (!schedule) {
        return {
          trail,
          startOffsetMs: 0,
          durationMs: trail.endTime - trail.startTime,
          variedPoints: trail.points,
          clicksWithProgress: [],
        };
      }

      const startOffsetMs = schedule.startTime - timeBounds.min;
      const durationMs = schedule.duration;

      // Apply style variations for organic/chaotic effects
      const seed = trail.points[0]?.x + trail.points[0]?.y || 0;
      const styledPoints = applyStyleVariationsLocal(
        trail.points,
        settings.trailStyle,
        seed,
        settings.chaosIntensity || 1.0,
      );
      // A growing live path must remain prefix-stable: appending points cannot
      // reshape ink that is already on screen. Archive paths are fixed, so they
      // can still round and resample their complete geometry before playback.
      let variedPoints = settings.singleSegmentPerGroup
        ? densifyGrowingTrail(styledPoints)
        : styledPoints;
      // Where each point before densifying sits in the densified path, so
      // clicks land when the stroke reaches them rather than early.
      let densifiedIndexOf: number[] | null = null;
      if (!settings.singleSegmentPerGroup) {
        const roundedPoints = roundPathCorners(styledPoints);
        // roundPathCorners returns the SAME array when no corner was sharp
        // enough to touch. Only resample when rounding changed the geometry.
        variedPoints =
          roundedPoints === styledPoints
            ? styledPoints
            : resampleUniform(roundedPoints, roundedPoints.length);
        // Drawing advances one rendered point at a time, so a long gap between
        // two samples would appear in one step. When pacing stretched a trail
        // past its captured time, short segments keep it moving. Trails that
        // keep their real timing keep their points, so long sessions cost no
        // more to draw than before.
        if (
          pacesDrawing(settings) &&
          durationMs > trail.endTime - trail.startTime
        ) {
          const densified = densifyGrowingTrail(variedPoints);
          if (densified.length !== variedPoints.length) {
            densifiedIndexOf = densifiedIndexLookup(variedPoints);
            variedPoints = densified;
          }
        }
      }

      // Calculate click progress along the trail
      const clicksWithProgress = trail.clicks.map((click) => {
        let clickPointIndex = 0;
        let minTimeDiff = Math.abs(trail.points[0]?.ts - click.ts);

        for (let i = 1; i < trail.points.length; i++) {
          const timeDiff = Math.abs(trail.points[i].ts - click.ts);
          if (timeDiff < minTimeDiff) {
            minTimeDiff = timeDiff;
            clickPointIndex = i;
          }
        }

        let progress =
          trail.points.length > 1
            ? clickPointIndex / (trail.points.length - 1)
            : 0;
        if (densifiedIndexOf) {
          progress = densifiedProgress(densifiedIndexOf, progress);
        }

        return {
          x: click.x,
          y: click.y,
          ts: click.ts,
          progress,
          duration: click.duration,
        };
      });

      return {
        trail,
        startOffsetMs,
        durationMs,
        variedPoints,
        clicksWithProgress,
      };
    });
  }, [
    trails,
    trailSchedule,
    timeBounds.min,
    settings.trailStyle,
    settings.chaosIntensity,
    settings.trailAnimationMode,
    applyStyleVariationsLocal,
  ]);

  return {
    trails,
    trailStates,
    trailSchedule,
    timeBounds,
    cycleDuration,
    documentCanvasSize,
  };
}
