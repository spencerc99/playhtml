// ABOUTME: Portrait page entrypoint — full movement visualization using local IndexedDB data
// ABOUTME: Loads all locally-collected events and passes them to MovementCanvas for rendering

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { ExtensionPageNav } from "../../components/ExtensionPageNav";
import { PortraitCard } from "../../components/PortraitCard";
import { useDarkMode } from "../../utils/useDarkMode";
import { createRoot } from "react-dom/client";
import browser from "webextension-polyfill";
import "../../styles/options.scss";
import "@movement/portrait-styles.scss";
import type { CollectionEvent, DayCounts } from "@movement/types";
import { MovementCanvas } from "@movement/components/MovementCanvas";
import {
  DEFAULT_ACTIVE_VISUALIZATIONS,
  deriveRequiredEventTypes,
} from "@movement/components/registry";
import type { PortraitCardProps } from "../../components/PortraitCard";
import type { ScreenTimeSession } from "../../storage/LocalEventStore";
import { hourBucketsForSessions } from "../../storage/screenTimeSessions";
import { portraitDayFromSearch } from "../../utils/portraitDay";
import { singleDay, type DayRange } from "@movement/utils/dayRange";
import { calculateCursorDistance } from "../../utils/cursorDistance";
import { followTheme } from "../../utils/theme";
import { loadEvents } from "../../utils/loadEvents";

const SLOW_LOAD_MS = 800;

const PortraitPage = () => {
  const [events, setEvents] = useState<CollectionEvent[]>([]);
  const [loading, setLoading] = useState(true);
  // Share of the range read so far, once a load is slow enough to show it.
  const [slowProgress, setSlowProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedDays, setSelectedDays] = useState<DayRange | null>(() => {
    const day = portraitDayFromSearch(window.location.search);
    return day ? singleDay(day) : null;
  });
  const [dayCounts, setDayCounts] = useState<DayCounts>(new Map());
  const [activeVisualizations, setActiveVisualizations] = useState<string[]>(
    DEFAULT_ACTIVE_VISUALIZATIONS,
  );
  const [cardMinimized, setCardMinimized] = useState(false);
  const dark = useDarkMode();

  // Each load bumps the generation; an older load stops at its next page
  // so it can't overwrite events from a newer selection.
  const loadGeneration = useRef(0);
  const loadSelection = useCallback(
    async (days?: DayRange | null) => {
      const generation = ++loadGeneration.current;
      const isCurrent = () => generation === loadGeneration.current;
      let progress = 0;
      setLoading(true);
      setSlowProgress(null);
      setError(null);
      // A quick load swaps the trails in place. A slow one clears the earlier
      // selection's trails and says how far along it is.
      const slowTimer = window.setTimeout(() => {
        if (!isCurrent()) return;
        setEvents([]);
        setSlowProgress(progress);
      }, SLOW_LOAD_MS);
      try {
        const loaded = await loadEvents({
          types: Array.from(deriveRequiredEventTypes(activeVisualizations)),
          isCurrent,
          onProgress: (fraction) => {
            progress = fraction;
            setSlowProgress((shown) => (shown === null ? null : fraction));
          },
          ...(days
            ? {
                range: {
                  startTs: new Date(days.start + "T00:00:00").getTime(),
                  endTs: new Date(days.end + "T23:59:59.999").getTime(),
                },
              }
            : { limit: 10_000 }),
        });
        if (!isCurrent() || !loaded) return;
        setEvents(loaded);
      } catch (err) {
        if (!isCurrent()) return;
        // The trails on screen belong to an earlier selection.
        setEvents([]);
        setError("couldn't load your trails");
        console.error("Error loading local events:", err);
      } finally {
        window.clearTimeout(slowTimer);
        if (isCurrent()) {
          setLoading(false);
          setSlowProgress(null);
        }
      }
    },
    [activeVisualizations],
  );

  const reload = useCallback(
    () => loadSelection(selectedDays),
    [loadSelection, selectedDays],
  );
  useEffect(() => {
    reload();
  }, [reload]);

  // Fetch accurate per-day event counts (full scan, not capped like events)
  useEffect(() => {
    if (loading) return;

    const run = () => {
      browser.runtime
        .sendMessage({ type: "GET_DAY_COUNTS" })
        .then((res: any) => {
          if (res?.success && res.counts) {
            setDayCounts(
              new Map(Object.entries(res.counts) as [string, number][]),
            );
          }
        })
        .catch((e: unknown) =>
          console.error("[Portrait] GET_DAY_COUNTS error:", e),
        );
    };

    const idle = window as typeof window & {
      requestIdleCallback?: (
        callback: () => void,
        options?: { timeout: number },
      ) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (idle.requestIdleCallback) {
      const handle = idle.requestIdleCallback(run, { timeout: 2_000 });
      return () => idle.cancelIdleCallback?.(handle);
    }

    const handle = window.setTimeout(run, 250);
    return () => window.clearTimeout(handle);
  }, [loading]);

  // Screen time stats: uses the all-time stats for the unfiltered view,
  // falls back to GET_SCREEN_TIME for day-filtered views.
  const [globalStats, setGlobalStats] = useState<{
    totalTimeMs: number;
    hourBuckets: number[];
    uniqueUrlCount: number;
    firstVisit: number;
    lastVisit: number;
  } | null>(null);
  const [dayScreenTime, setDayScreenTime] = useState<{
    totalMs: number;
    sessions: ScreenTimeSession[];
  } | null>(null);

  useEffect(() => {
    if (selectedDays) {
      // Day filter: global aggregate doesn't support date ranges, so
      // fall back to GET_SCREEN_TIME with date bounds.
      setGlobalStats(null);
      setDayScreenTime(null);
      const startTs = new Date(selectedDays.start + "T00:00:00").getTime();
      const endTs = new Date(selectedDays.end + "T23:59:59.999").getTime();
      browser.runtime
        .sendMessage({ type: "GET_SCREEN_TIME", options: { startTs, endTs } })
        .then((res: any) => {
          if (res?.success) {
            setDayScreenTime({ totalMs: res.totalMs, sessions: res.sessions });
          }
        })
        .catch((e: unknown) =>
          console.error("[Portrait] GET_SCREEN_TIME error:", e),
        );
      return;
    }
    // No day filter: all-time stats
    setDayScreenTime(null);
    browser.runtime
      .sendMessage({ type: "GET_GLOBAL_STATS" })
      .then((res: any) => {
        if (res?.success && res.stats) {
          setGlobalStats({
            totalTimeMs: res.stats.totalTimeMs,
            hourBuckets: res.stats.hourBuckets,
            uniqueUrlCount: res.stats.uniqueUrlCount,
            firstVisit: res.stats.firstVisit,
            lastVisit: res.stats.lastVisit,
          });
        } else {
          setGlobalStats(null);
        }
      })
      .catch((e: unknown) =>
        console.error("[Portrait] GET_GLOBAL_STATS error:", e),
      );
  }, [selectedDays]);

  // Build portrait card props from whichever data source is available.
  const portraitStats = useMemo((): PortraitCardProps | null => {
    const cursorDistancePx = calculateCursorDistance(events);

    // The distance and pages come from events that are still being read.
    if (slowProgress !== null) {
      return {
        domain: "",
        totalTimeMs: null,
        hourBuckets: new Array(24).fill(0),
        cursorDistancePx,
        dateRange: null,
      };
    }

    // Unfiltered: use pre-computed global aggregate
    if (globalStats && !selectedDays) {
      return {
        domain: "",
        totalTimeMs: globalStats.totalTimeMs,
        hourBuckets: globalStats.hourBuckets,
        cursorDistancePx,
        dateRange:
          globalStats.firstVisit && globalStats.lastVisit
            ? {
                oldest: new Date(globalStats.firstVisit).toISOString(),
                newest: new Date(globalStats.lastVisit).toISOString(),
              }
            : null,
        uniquePageCount: globalStats.uniqueUrlCount,
      };
    }

    // Day-filtered: use GET_SCREEN_TIME result for accurate per-day stats
    if (selectedDays && dayScreenTime) {
      // Events hold only the types the canvas draws, so a page read without
      // moving the cursor is known from its visit alone.
      const uniqueUrls = new Set(dayScreenTime.sessions.map(({ url }) => url));
      for (const evt of events) {
        if (evt.meta?.url) uniqueUrls.add(evt.meta.url);
      }
      return {
        domain: "",
        totalTimeMs: dayScreenTime.totalMs,
        hourBuckets: hourBucketsForSessions(dayScreenTime.sessions),
        cursorDistancePx,
        // Local instants: a bare "YYYY-MM-DD" parses as UTC midnight, which
        // lands on the previous day west of UTC.
        dateRange: {
          oldest: new Date(`${selectedDays.start}T00:00:00`).toISOString(),
          newest: new Date(`${selectedDays.end}T23:59:59.999`).toISOString(),
        },
        uniquePageCount: uniqueUrls.size,
      };
    }

    // Still loading or no data
    if (events.length === 0) return null;

    // Events loaded but screen time not yet — show card with null time (loading)
    return {
      domain: "",
      totalTimeMs: null,
      hourBuckets: new Array(24).fill(0),
      cursorDistancePx,
      dateRange: null,
    };
  }, [events, globalStats, dayScreenTime, selectedDays, slowProgress]);

  return (
    <div
      style={{
        width: "100vw",
        height: "100vh",
        overflow: "hidden",
        position: "relative",
        background: "var(--wwo-bg, #faf7f2)",
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 200,
          // Right padding keeps the nav links clear of the canvas sound button.
          padding: "14px 64px 14px 20px",
          pointerEvents: "auto",
        }}
      >
        <ExtensionPageNav currentPage="portrait" />
      </div>

      {/* Portrait card — bottom-right, with minimize toggle */}
      {portraitStats && (
        <div
          style={{
            position: "absolute",
            bottom: 20,
            right: 20,
            width: 260,
            zIndex: 200,
            display: "flex",
            flexDirection: "column",
            gap: 6,
            alignItems: "stretch",
          }}
        >
          {!cardMinimized && (
            <div
              style={{
                position: "relative",
                width: 260,
                height: 160,
                pointerEvents: "none",
              }}
            >
              <PortraitCard
                domain={portraitStats.domain}
                totalTimeMs={portraitStats.totalTimeMs}
                hourBuckets={portraitStats.hourBuckets ?? new Array(24).fill(0)}
                cursorDistancePx={portraitStats.cursorDistancePx ?? 0}
                dateRange={portraitStats.dateRange}
                uniquePageCount={portraitStats.uniquePageCount}
                dark={dark}
              />
            </div>
          )}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 12,
              padding: "0 4px",
              pointerEvents: "auto",
            }}
          >
            <button
              type="button"
              onClick={() => setCardMinimized((v) => !v)}
              title={
                cardMinimized ? "Show portrait card" : "Hide portrait card"
              }
              style={{
                background: "none",
                border: "none",
                padding: "2px 4px",
                cursor: "pointer",
                fontFamily: "'Martian Mono', monospace",
                fontSize: "10px",
                color: "var(--wwo-text-muted, #8a8279)",
                lineHeight: 1,
                letterSpacing: "0.04em",
              }}
              onMouseEnter={(e) =>
                (e.currentTarget.style.color = "var(--wwo-accent-teal, #4a9a8a)")
              }
              onMouseLeave={(e) =>
                (e.currentTarget.style.color = "var(--wwo-text-muted, #8a8279)")
              }
            >
              {cardMinimized ? "show portrait" : "hide"}
            </button>
          </div>
        </div>
      )}

      {(error || slowProgress !== null) && (
        <div
          role={error ? "alert" : "status"}
          style={{
            position: "absolute",
            top: "45%",
            left: 0,
            right: 0,
            zIndex: 100,
            textAlign: "center",
            pointerEvents: "none",
            fontFamily: "'Martian Mono', monospace",
            fontSize: "12px",
            color: "var(--text-muted)",
          }}
        >
          {error ?? `loading trails ${Math.floor((slowProgress ?? 0) * 100)}%`}
        </div>
      )}

      <MovementCanvas
        events={events}
        loading={loading}
        error={error}
        fetchEvents={reload}
        dayCounts={dayCounts}
        selectedDays={selectedDays}
        onSelectDays={setSelectedDays}
        activeVisualizations={activeVisualizations}
        onSetActiveVisualizations={setActiveVisualizations}
        defaultSoundEnabled
      />
    </div>
  );
};

followTheme();

const container = document.getElementById("root");
if (container) {
  const root = createRoot(container);
  root.render(<PortraitPage />);
}
