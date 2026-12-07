// ABOUTME: Main overlay component that renders historical browsing data on pages
// ABOUTME: Reuses visualization components from extension/website/shared/

import React, { useState, useEffect, useRef, useMemo } from "react";
import browser from "webextension-polyfill";
import {
  EVERYONE_TRAILS_LIMIT,
  loadHistoricalData,
  type FilterMode,
  type TrailSource,
} from "../storage/historyLoader";
import {
  getCachedTrails,
  sameTrails,
  setCachedTrails,
  trailsCacheKey,
} from "../storage/trailsCache";
import { isFeatureEnabled } from "../features/featureAccess";
import { VERBOSE } from "../config";
import type { CollectionEvent, CollectionEventType } from "../collectors/types";
import type { CollectionEvent as MovementCollectionEvent } from "@movement/types";
import { determineFilterScope, extractDomain } from "../utils/urlNormalization";
import {
  compositePagePortrait,
  pagePortraitFilename,
} from "../utils/portraitExport";
import { PortraitCard, type PortraitCardProps } from "./PortraitCard";
import { usePhoneLayout } from "../entrypoints/scraps/phoneLayout";

// Import visualization components from movement
import { AnimatedTrails } from "@movement/components/AnimatedTrails";
import {
  AnimatedClicks,
  type ScheduledClick,
} from "@movement/components/AnimatedClicks";
import { AnimatedTyping } from "@movement/components/AnimatedTyping";
import { AnimatedScrollViewports } from "@movement/components/AnimatedScrollViewports";

// Import hooks
import { useCursorTrails } from "@movement/hooks/useCursorTrails";
import { useKeyboardTyping } from "@movement/hooks/useKeyboardTyping";
import { useViewportScroll } from "@movement/hooks/useViewportScroll";
import { SoundEngine } from "@movement/sound/SoundEngine";
import { DEV_MODE_KEY } from "../features/debugModes/debugModes";

// Note: Styles are inlined below since this component is injected into arbitrary web pages
// and external stylesheets don't get bundled with content script injections

interface OverlaySettings {
  // Visibility toggles
  showCursorTrails: boolean;
  showCursorClicks: boolean;
  showTyping: boolean;
  showScrolls: boolean;

  // Visual settings
  trailOpacity: number;
  animationSpeed: number;
  strokeWidth: number;

  // Animation settings
  trailStyle: "straight" | "smooth" | "organic" | "chaotic";
  maxConcurrentTrails: number;
  randomizeColors: boolean;

  // When true, cursor positions are shown in document space (full scrollable page)
  documentSpace: boolean;
}

const defaultSettings: OverlaySettings = {
  showCursorTrails: true,
  showCursorClicks: false,
  showTyping: false,
  showScrolls: false,
  trailOpacity: 0.7,
  animationSpeed: 1.0,
  strokeWidth: 5,
  trailStyle: "chaotic",
  maxConcurrentTrails: 15,
  randomizeColors: false,
  documentSpace: false,
};

// A type alias rather than an interface, so it fits injectShadowReact's
// Record<string, unknown> props constraint.
type Props = {
  visible: boolean;
  currentUrl: string;
  onClose: () => void;
  /** Whose trails to open with. 'everyone' needs the EVERYONE_TRAILS feature. */
  initialSource?: TrailSource;
  /** Open with the controls hidden, for clean recordings and stills. */
  initialUiHidden?: boolean;
};

const DOUBLE_TAP_THRESHOLD_MS = 300;

type OverlayLoadState = "loading" | "ready" | "empty" | "error";

/** Shown in place of the trails when a load fails; the dev bar has the details. */
export const LOAD_FAILED_TEXT = "couldn't load trails";

/**
 * Cmd+Shift+9 (Mac) or Ctrl+Shift+9 toggles forced server backfill. Shift turns
 * the "9" key into "(" on US layouts, so this matches the physical key.
 */
export function isServerBackfillShortcut(
  event: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "shiftKey">,
): boolean {
  return (event.metaKey || event.ctrlKey) && event.shiftKey && event.code === "Digit9";
}

export function HistoricalOverlay({
  visible,
  currentUrl,
  onClose,
  initialSource = "mine",
  initialUiHidden = false,
}: Props) {
  const [events, setEvents] = useState<CollectionEvent[]>([]);
  // Whose trails `events` holds, so a source switch never reports the old
  // source's events as the new one's.
  const [loadedSource, setLoadedSource] = useState<TrailSource | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Hides the overlay controls while the tab is captured so the saved image
  // shows only the page, the trails, and the portrait card.
  const [capturing, setCapturing] = useState(false);
  const [settings, setSettings] = useState<OverlaySettings>(defaultSettings);
  const [viewportSize, setViewportSize] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  const containerRef = useRef<HTMLDivElement>(null);

  const [filterMode, setFilterMode] = useState<FilterMode>("auto");
  const [forceServerBackfill, setForceServerBackfill] = useState(false);
  const [devMode, setDevMode] = useState(false);
  const [requestedSource, setRequestedSource] =
    useState<TrailSource>(initialSource);
  // null until the feature check resolves, so an "everyone" launch doesn't
  // flash this browser's own trails first.
  const [everyoneAvailable, setEveryoneAvailable] = useState<boolean | null>(
    null,
  );
  const [uiHidden, setUiHidden] = useState(initialUiHidden);
  // On a phone the card docks to the bottom as a sheet: it rests small,
  // swipes up for the controls, and swipes down to close.
  const phone = usePhoneLayout();
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const sheetDragStartY = useRef<number | null>(null);
  const [portraitStats, setPortraitStats] = useState<PortraitCardProps | null>(
    null,
  );
  const [portraitStatsLoaded, setPortraitStatsLoaded] = useState(false);
  const prevDomainRef = useRef<string>(extractDomain(currentUrl));
  // Default sound on — the AudioContext starts suspended until the user's
  // first gesture, then auto-resumes via the engine's internal tick.
  const [soundEnabled, setSoundEnabled] = useState(true);
  const soundEngineRef = useRef<SoundEngine | null>(null);
  // Mirrors the ref so the trails re-render once the engine is ready.
  const [soundEngine, setSoundEngine] = useState<SoundEngine | null>(null);

  // Load dev mode setting from storage once on mount
  useEffect(() => {
    browser.storage.local
      .get([DEV_MODE_KEY])
      .then((result) => {
        setDevMode(Boolean(result[DEV_MODE_KEY]));
      })
      .catch(() => {});
  }, []);

  // Everyone's trails are an internal feature; the switch only shows for
  // people who have it.
  useEffect(() => {
    isFeatureEnabled("EVERYONE_TRAILS")
      .then(setEveryoneAvailable)
      .catch(() => setEveryoneAvailable(false));
  }, []);

  const source: TrailSource =
    requestedSource === "everyone" && everyoneAvailable ? "everyone" : "mine";

  // When URL changes, reset filterMode only if the domain changed
  useEffect(() => {
    const newDomain = extractDomain(currentUrl);
    if (newDomain !== prevDomainRef.current) {
      setFilterMode("auto");
      prevDomainRef.current = newDomain;
    }
  }, [currentUrl]);

  // Determine filter scope based on current URL
  const filterScope = useMemo(() => {
    return determineFilterScope(currentUrl);
  }, [currentUrl]);

  const actualMode = filterMode === "auto" ? filterScope.mode : filterMode;
  const domain = useMemo(() => extractDomain(currentUrl), [currentUrl]);

  // Sync documentSpace with actualMode: domain view never uses doc space,
  // page view defaults to doc space (trails shown relative to full scrollable page)
  useEffect(() => {
    setSettings((prev) => ({
      ...prev,
      documentSpace: actualMode !== "domain",
    }));
  }, [actualMode]);

  // Fetch only the event types that are enabled for rendering
  const requestedTypes = useMemo((): CollectionEventType[] => {
    const types: CollectionEventType[] = [];
    if (settings.showCursorTrails || settings.showCursorClicks) {
      types.push("cursor");
    }
    if (settings.showTyping) {
      types.push("keyboard");
    }
    if (settings.showScrolls) {
      types.push("viewport");
    }
    // Always fetch at least cursor events to prevent empty state
    if (types.length === 0) {
      types.push("cursor");
    }
    return types;
  }, [
    settings.showCursorTrails,
    settings.showCursorClicks,
    settings.showTyping,
    settings.showScrolls,
  ]);

  // Load events when overlay becomes visible or when enabled event types change
  useEffect(() => {
    if (!visible || everyoneAvailable === null) return;

    if (VERBOSE)
      console.log(
        `[HistoricalOverlay] Loading ${source} data - forceServerBackfill: ${forceServerBackfill}`,
      );

    let cancelled = false;
    const cacheKey = trailsCacheKey({
      source,
      mode: actualMode,
      currentUrl,
      types: requestedTypes,
      forceServerBackfill,
    });
    // Trails this tab already loaded show at once; the read below refreshes
    // them and only replaces them when something changed.
    const cached = getCachedTrails(cacheKey);
    const loadData = async () => {
      if (cached) {
        setEvents(cached);
        setLoadedSource(source);
        setError(null);
        setLoading(false);
      } else {
        setLoading(true);
        setError(null);
      }

      try {
        const historicalEvents = await loadHistoricalData(
          currentUrl,
          filterMode,
          {
            limit: source === "everyone" ? EVERYONE_TRAILS_LIMIT : 1000,
            types: requestedTypes,
            forceServerBackfill,
            source,
          },
        );
        if (cancelled) return;

        if (VERBOSE)
          console.log(
            `[HistoricalOverlay] Loaded ${historicalEvents.length} total events`,
          );
        setCachedTrails(cacheKey, historicalEvents);
        if (!cached || !sameTrails(cached, historicalEvents)) {
          setEvents(historicalEvents);
        }
        setLoadedSource(source);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        console.error("[HistoricalOverlay] Failed to load data:", err);
        // Earlier trails belong to a different request; the failed one
        // replaces them, so the canvas shows the failure rather than them.
        setEvents([]);
        setError(
          err instanceof Error ? err.message : "Failed to load historical data",
        );
        setLoadedSource(source);
        setLoading(false);
      }
    };

    loadData();
    return () => {
      cancelled = true;
    };
  }, [
    visible,
    currentUrl,
    filterMode,
    actualMode,
    requestedTypes,
    forceServerBackfill,
    source,
    everyoneAvailable,
  ]);

  // Double-tap "d" hides and shows the controls, so a recording or still
  // shows only the trails over the page. Same key and window as the
  // wewere.online pages (shared/hooks/useChromeToggle.ts).
  useEffect(() => {
    if (!visible) return;
    let lastDKeyTime = 0;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "d" && e.key !== "D") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.composedPath()[0] as HTMLElement | undefined;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || target?.isContentEditable) {
        return;
      }
      const now = Date.now();
      if (now - lastDKeyTime < DOUBLE_TAP_THRESHOLD_MS) {
        setUiHidden((hidden) => !hidden);
        lastDKeyTime = 0;
      } else {
        lastDKeyTime = now;
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [visible]);

  // Mirror the overlay's state onto its shadow host so automation (an agent
  // driving a recording) can wait for trails without opening the shadow root.
  const loadState: OverlayLoadState =
    loading || loadedSource !== source
      ? "loading"
      : error
        ? "error"
        : events.length > 0
          ? "ready"
          : "empty";
  useEffect(() => {
    const root = containerRef.current?.getRootNode();
    const host = root instanceof ShadowRoot ? root.host : null;
    if (!host) return;
    host.setAttribute("data-wwo-trails-source", source);
    host.setAttribute("data-wwo-trails-state", loadState);
    host.setAttribute("data-wwo-trails-count", String(events.length));
    host.setAttribute("data-wwo-trails-ui", uiHidden ? "hidden" : "shown");
  }, [source, loadState, events.length, uiHidden, visible]);

  // Obscure keyboard shortcut for forced server backfill
  // Mac: Cmd+Shift+9
  // Windows/Linux: Ctrl+Shift+9
  useEffect(() => {
    if (!visible) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isServerBackfillShortcut(e)) {
        e.preventDefault();
        setForceServerBackfill((prev) => {
          const newState = !prev;
          if (VERBOSE)
            console.log(
              `[HistoricalOverlay] Server backfill ${
                newState ? "enabled" : "disabled"
              }`,
            );
          return newState;
        });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [visible]);

  // ── Portrait stats fetch ──────────────────────────────────────────────────
  //
  // Reads pre-computed aggregates from the background's domain_stats store
  // (O(1) IndexedDB lookup — no event scanning). The response drives the
  // PortraitCard which has two states:
  //
  //   portraitStats === null && !portraitStatsLoaded  →  PortraitCard loading
  //   portraitStats !== null                          →  PortraitCard renders
  //   portraitStats === null && portraitStatsLoaded   →  "no data" placeholder
  //
  // The background returns totalTimeMs as a number (0 if no sessions).
  // It only returns stats: null when there is zero data for the domain/page.
  //
  useEffect(() => {
    if (!visible) return;

    // Reset both flags so the card shows its loading state during re-fetch
    // (e.g. when switching between domain/page mode or navigating to a new URL)
    setPortraitStats(null);
    setPortraitStatsLoaded(false);

    // Ignores a response that lands after the mode or page has changed.
    let cancelled = false;
    (async () => {
      try {
        const res: any = await browser.runtime.sendMessage({
          type: "GET_DOMAIN_STATS",
          domain,
          // Page-level lookup: pass the raw URL (background normalizes it)
          ...(actualMode !== "domain" ? { url: currentUrl } : {}),
        });
        if (cancelled) return;
        if (res?.success && res.stats) {
          setPortraitStats({
            domain:
              actualMode === "domain" ? domain : new URL(currentUrl).pathname,
            totalTimeMs: res.stats.totalTimeMs,
            hourBuckets: res.stats.hourBuckets ?? new Array(24).fill(0),
            cursorDistancePx: res.stats.cursorDistancePx ?? 0,
            dateRange: res.stats.dateRange,
            uniquePageCount: res.stats.uniquePageCount,
          });
        }
        setPortraitStatsLoaded(true);
      } catch (e) {
        if (cancelled) return;
        console.error("[HistoricalOverlay] Failed to fetch portrait stats", e);
        setPortraitStatsLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, actualMode, currentUrl, domain]);

  // Track viewport size
  useEffect(() => {
    const updateSize = () => {
      setViewportSize({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    };

    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, []);

  // Manage SoundEngine lifecycle. An engine whose init finishes after this
  // effect is cleaned up (overlay closed or sound toggled off) is disposed
  // instead of stored, so its AudioContext does not outlive the overlay.
  useEffect(() => {
    let cancelled = false;
    if (soundEnabled) {
      if (!soundEngineRef.current) {
        const engine = new SoundEngine();
        engine.init().then(() => {
          if (cancelled) {
            engine.dispose();
            return;
          }
          engine.setCanvasWidth(viewportSize.width);
          soundEngineRef.current = engine;
          setSoundEngine(engine);
        });
      }
    } else if (soundEngineRef.current) {
      soundEngineRef.current.dispose();
      soundEngineRef.current = null;
      setSoundEngine(null);
    }
    return () => {
      cancelled = true;
      soundEngineRef.current?.dispose();
      soundEngineRef.current = null;
      setSoundEngine(null);
    };
  }, [soundEnabled]);

  useEffect(() => {
    soundEngineRef.current?.setCanvasWidth(viewportSize.width);
  }, [viewportSize.width]);

  // Process cursor events. HistoricalOverlay is single-domain by design
  // (it's launched from a specific page) — wrap that as a single-chip
  // filter list to match the shared hook's contract.
  const filters = useMemo(
    () => (domain ? [{ domain, path: "" }] : []),
    [domain],
  );
  const cursorSettings = useMemo(
    () => ({
      trailOpacity: settings.trailOpacity,
      randomizeColors: settings.randomizeColors,
      filters,
      pidFilter: "",
      eventFilter: {
        move: true,
        click: true,
        hold: true,
        cursor_change: true,
      },
      trailStyle: settings.trailStyle,
      chaosIntensity: 1.0,
      trailAnimationMode: "stagger" as const,
      maxConcurrentTrails: settings.maxConcurrentTrails,
      overlapFactor: 0.75,
      minGapBetweenTrails: 0.2,
      documentSpace: settings.documentSpace,
    }),
    [settings, filters],
  );

  const {
    trailStates,
    timeBounds: cursorTimeBounds,
    cycleDuration: cursorCycleDuration,
  } = useCursorTrails(
    events as unknown as MovementCollectionEvent[],
    viewportSize,
    cursorSettings,
  );

  // Compute unified time range
  const timeRange = useMemo(() => {
    const duration = cursorCycleDuration > 0 ? cursorCycleDuration : 60000;
    return {
      min: cursorTimeBounds.min || 0,
      max: cursorTimeBounds.max || 0,
      duration,
    };
  }, [cursorTimeBounds, cursorCycleDuration]);

  // Schedule clicks
  const { scheduledClicks, clickCycleDuration } = useMemo(() => {
    const flat: ScheduledClick[] = [];
    trailStates.forEach((state, trailIndex) => {
      const { startOffsetMs, durationMs, trail, clicksWithProgress } = state;
      clicksWithProgress.forEach((click, clickIdx) => {
        const spawnAtMs = startOffsetMs + click.progress * durationMs;
        flat.push({
          id: `trail-${trailIndex}-click-${clickIdx}`,
          x: click.x,
          y: click.y,
          color: trail.color,
          spawnAtMs,
          holdDuration: click.duration,
        });
      });
    });

    if (flat.length === 0)
      return { scheduledClicks: [], clickCycleDuration: 0 };

    flat.sort((a, b) => a.spawnAtMs - b.spawnAtMs);

    const avgRippleDurationMs = 1500;
    const overlapMultiplier = 0.6;
    const baseInterval =
      (avgRippleDurationMs / settings.maxConcurrentTrails) * overlapMultiplier;
    const minGapMs = 500;
    const actualSpawnIntervalMs = Math.max(minGapMs, baseInterval);

    const scheduledClicks: ScheduledClick[] = flat.map((c, i) => ({
      ...c,
      spawnAtMs: i * actualSpawnIntervalMs,
    }));

    const clickCycleDuration = flat.length * actualSpawnIntervalMs;

    return { scheduledClicks, clickCycleDuration };
  }, [trailStates, settings.maxConcurrentTrails]);

  // Process keyboard events
  const keyboardSettings = useMemo(
    () => ({
      filters,
      pidFilter: "",
      keyboardOverlapFactor: 0.9,
      keyboardMinFontSize: 12,
      keyboardMaxFontSize: 18,
      keyboardPositionRandomness: 0.3,
      keyboardRandomizeOrder: false,
      maxConcurrentTyping: 15,
      keyboardSizeCap: 0.5,
      keyboardMaxAspect: 2.2,
    }),
    [filters],
  );

  const { typingStates } = useKeyboardTyping(
    events as unknown as MovementCollectionEvent[],
    viewportSize,
    keyboardSettings,
  );

  // Process viewport events
  const viewportSettings = useMemo(
    () => ({
      filters,
      pidFilter: "",
      viewportEventFilter: {
        scroll: true,
        resize: true,
        zoom: true,
      },
    }),
    [filters],
  );

  const { animations: scrollAnimations } = useViewportScroll(
    events as unknown as MovementCollectionEvent[],
    viewportSize,
    viewportSettings,
  );

  async function handleCapturePagePortrait() {
    try {
      setCapturing(true);
      // Two frames: one for React to commit, one for the browser to paint.
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
      let response: { dataUrl?: string; error?: string };
      try {
        response = await browser.runtime.sendMessage({
          type: "CAPTURE_PAGE_PORTRAIT",
        });
      } finally {
        setCapturing(false);
      }
      if (response.error || !response.dataUrl) {
        console.error("[HistoricalOverlay] Capture failed:", response.error);
        return;
      }
      const svgEl = containerRef.current?.querySelector(
        ".trails-svg",
      ) as SVGSVGElement | null;
      if (!svgEl) {
        console.error("[HistoricalOverlay] Could not find .trails-svg element");
        return;
      }
      await compositePagePortrait(
        response.dataUrl,
        svgEl,
        pagePortraitFilename(domain),
      );
    } catch (err) {
      console.error("[HistoricalOverlay] Export failed:", err);
    }
  }

  if (!visible) return null;

  // Always use position: fixed to avoid:
  // 1. Extending the page's scrollable area (position: absolute inflates scroll height)
  // 2. Containment issues when an ancestor has position/overflow set
  // In doc mode, AnimatedTrails updates its SVG viewBox imperatively each frame
  // to track window.scrollX/scrollY, making trails appear glued to the page.
  const overlayStyles: React.CSSProperties = {
    position: "fixed",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    zIndex: 2147483647,
    pointerEvents: "none",
    overflow: "hidden",
    background: "transparent",
  };

  // Shared micro-button style for action strip
  const actionBtnBase: React.CSSProperties = {
    background: "none",
    border: "none",
    padding: "0 6px",
    cursor: "pointer",
    fontSize: "11px",
    color: "rgba(61,56,51,0.6)",
    fontFamily: "'Martian Mono', 'Space Mono', 'Courier New', monospace",
    lineHeight: 1,
    transition: "color 0.15s",
    whiteSpace: "nowrap" as const,
  };

  const phoneRow: React.CSSProperties = phone
    ? { height: "48px", padding: "0 14px" }
    : {};
  const phoneBtn: React.CSSProperties = phone
    ? { fontSize: "13px", minHeight: "44px" }
    : {};

  const SHEET_SWIPE_PX = 36;
  const sheetHandlers: React.HTMLAttributes<HTMLDivElement> = phone
    ? {
        onPointerDown: (e) => {
          sheetDragStartY.current = e.clientY;
        },
        onPointerUp: (e) => {
          const start = sheetDragStartY.current;
          sheetDragStartY.current = null;
          if (start === null) return;
          const dy = e.clientY - start;
          if (dy < -SHEET_SWIPE_PX) setSheetExpanded(true);
          else if (dy > SHEET_SWIPE_PX) {
            if (sheetExpanded) setSheetExpanded(false);
            else onClose();
          }
        },
        onPointerCancel: () => {
          sheetDragStartY.current = null;
        },
      }
    : {};

  const scopeBtnStyle = (active: boolean): React.CSSProperties => ({
    ...actionBtnBase,
    color: active ? "#3d3833" : "rgba(61,56,51,0.4)",
    fontWeight: active ? 600 : 400,
  });

  return (
    <div style={overlayStyles} ref={containerRef}>
      {/* Floating portrait card + action strip — bottom-right corner */}
      <div
        {...sheetHandlers}
        data-wwo-trails-sheet={
          phone ? (sheetExpanded ? "open" : "peek") : undefined
        }
        style={{
          display: uiHidden ? "none" : "flex",
          position: "fixed",
          zIndex: 2147483647,
          pointerEvents: "auto",
          flexDirection: "column",
          gap: "0",
          ...(phone
            ? {
                left: 0,
                right: 0,
                bottom: 0,
                padding: "8px 12px calc(12px + env(safe-area-inset-bottom))",
                background: "rgba(246,242,236,0.98)",
                borderRadius: "18px 18px 0 0",
                boxShadow: "0 -8px 30px rgba(61,56,51,0.16)",
                touchAction: "none",
              }
            : { bottom: "20px", right: "20px", width: "280px" }),
        }}
      >
        {phone && !capturing && (
          <button
            type="button"
            aria-label={sheetExpanded ? "Show less" : "Show more"}
            onClick={() => setSheetExpanded((v) => !v)}
            style={{
              alignSelf: "center",
              width: "64px",
              height: "24px",
              marginBottom: "6px",
              padding: 0,
              border: "none",
              background: "none",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <span
              style={{
                width: "40px",
                height: "5px",
                borderRadius: "3px",
                background: "#cfc7bb",
              }}
            />
          </button>
        )}
        {/* Portrait card */}
        <div
          style={{
            position: "relative",
            height: phone ? "150px" : "160px",
            borderRadius:
              capturing || (phone && !sheetExpanded) ? "10px" : "10px 10px 0 0",
            overflow: "hidden",
            boxShadow: "0 4px 24px rgba(0,0,0,0.22)",
            border: "1px solid rgba(61,56,51,0.12)",
            borderBottom: capturing ? undefined : "none",
          }}
        >
          {portraitStats ? (
            <PortraitCard {...portraitStats} />
          ) : portraitStatsLoaded ? (
            <div
              style={{
                position: "absolute",
                inset: 0,
                background: "#f5f0e8",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "11px",
                color: "rgba(61,56,51,0.4)",
                fontFamily: "'Martian Mono', monospace",
              }}
            >
              no data
            </div>
          ) : (
            <PortraitCard
              domain={
                actualMode === "domain" ? domain : new URL(currentUrl).pathname
              }
              totalTimeMs={null}
              hourBuckets={new Array(24).fill(0)}
              cursorDistancePx={0}
              dateRange={null}
              uniquePageCount={0}
            />
          )}
        </div>

        {/* Action strip — two rows */}
        <div
          style={{
            display:
              capturing || (phone && !sheetExpanded) ? "none" : undefined,
            background: forceServerBackfill
              ? "rgba(212,184,92,0.95)"
              : "rgba(250,247,242,0.97)",
            borderRadius: "0 0 10px 10px",
            border: "1px solid rgba(61,56,51,0.12)",
            borderTop: "1px solid rgba(61,56,51,0.08)",
            backdropFilter: "blur(8px)",
            boxShadow: "0 4px 16px rgba(0,0,0,0.15)",
          }}
        >
          {/* Row 1: scope toggle + full portrait link */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              padding: "0 10px",
              height: "30px",
              borderBottom: "1px solid rgba(61,56,51,0.07)",
              gap: "2px",
              ...phoneRow,
            }}
          >
            <button
              style={{ ...scopeBtnStyle(actualMode === "domain"), ...phoneBtn }}
              onClick={() => setFilterMode("domain")}
              title="Show all pages on this domain"
            >
              ◉ Domain
            </button>
            <span style={{ color: "rgba(61,56,51,0.18)", fontSize: "10px" }}>
              |
            </span>
            <button
              style={{ ...scopeBtnStyle(actualMode !== "domain"), ...phoneBtn }}
              onClick={() => setFilterMode("url")}
              title="Show this page only"
            >
              ▤ Page
            </button>
            <span
              style={{
                color: "rgba(61,56,51,0.18)",
                fontSize: "10px",
                padding: "0 4px",
              }}
            >
              |
            </span>
            <button
              style={{ ...actionBtnBase, fontSize: "10px", ...phoneBtn }}
              onClick={() =>
                browser.runtime.sendMessage({
                  type: "OPEN_TAB",
                  url: browser.runtime.getURL("portrait.html"),
                })
              }
              title="Open full internet portrait in new tab"
              onMouseEnter={(e) => {
                e.currentTarget.style.color = "#3d3833";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = "rgba(61,56,51,0.6)";
              }}
            >
              the internet ↗
            </button>
          </div>

          {/* Row 2: save + close */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              padding: "0 10px",
              height: "30px",
              ...phoneRow,
            }}
          >
            <button
              style={{ ...actionBtnBase, ...phoneBtn }}
              onClick={handleCapturePagePortrait}
              title="Save page portrait as image"
              onMouseEnter={(e) => {
                e.currentTarget.style.color = "#3d3833";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = "rgba(61,56,51,0.6)";
              }}
            >
              ↓ save image
            </button>

            <button
              style={{
                ...actionBtnBase,
                marginLeft: 8,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                opacity: soundEnabled ? 1 : 0.55,
                ...phoneBtn,
              }}
              onClick={() => setSoundEnabled((v) => !v)}
              title={soundEnabled ? "Mute trail sounds" : "Play trail sounds"}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = "#3d3833";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = "rgba(61,56,51,0.6)";
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M11 5L6 9H2v6h4l5 4V5z" />
                {soundEnabled ? (
                  <>
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </>
                ) : (
                  <>
                    <line x1="23" y1="9" x2="17" y2="15" />
                    <line x1="17" y1="9" x2="23" y2="15" />
                  </>
                )}
              </svg>
              sound
            </button>

            {!phone && (
              <button
                style={{ ...actionBtnBase, marginLeft: "auto" }}
                onClick={onClose}
                title="Close overlay"
                onMouseEnter={(e) => {
                  e.currentTarget.style.color = "#3d3833";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.color = "rgba(61,56,51,0.6)";
                }}
              >
                close ✕
              </button>
            )}
          </div>

          {/* Row 3 (internal): whose trails + hide controls */}
          {everyoneAvailable && !phone && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                padding: "0 10px",
                height: "30px",
                borderTop: "1px solid rgba(61,56,51,0.07)",
                gap: "2px",
              }}
            >
              <button
                style={scopeBtnStyle(source === "mine")}
                onClick={() => setRequestedSource("mine")}
                title="Show only your trails"
              >
                ◌ mine
              </button>
              <span style={{ color: "rgba(61,56,51,0.18)", fontSize: "10px" }}>
                |
              </span>
              <button
                style={scopeBtnStyle(source === "everyone")}
                onClick={() => setRequestedSource("everyone")}
                title="Show everyone's trails (internal)"
              >
                ◍ everyone
              </button>
              <button
                style={{
                  ...actionBtnBase,
                  marginLeft: "auto",
                  fontSize: "10px",
                }}
                onClick={() => setUiHidden(true)}
                title="Hide controls for recording (double-tap d brings them back)"
                onMouseEnter={(e) => {
                  e.currentTarget.style.color = "#3d3833";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.color = "rgba(61,56,51,0.6)";
                }}
              >
                hide ui
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Dev mode bottom bar — event type toggles and status */}
      {devMode && !uiHidden && !capturing && (
        <div
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 2147483647,
            pointerEvents: "auto",
            display: "flex",
            alignItems: "center",
            gap: "12px",
            padding: "8px 16px",
            background: forceServerBackfill
              ? "rgba(212,184,92,0.92)"
              : "rgba(250,247,242,0.97)",
            borderTop: "1px solid rgba(61,56,51,0.15)",
            backdropFilter: "blur(8px)",
            fontFamily:
              "'Martian Mono', 'Space Mono', 'Courier New', monospace",
            fontSize: "11px",
            color: "#3d3833",
          }}
        >
          <span
            style={{
              fontWeight: 600,
              fontSize: "10px",
              letterSpacing: "0.06em",
              textTransform: "uppercase",
              color: "rgba(61,56,51,0.5)",
            }}
          >
            dev
          </span>
          {[
            { label: "Trails", key: "showCursorTrails" as const },
            { label: "Doc space", key: "documentSpace" as const },
            { label: "Clicks", key: "showCursorClicks" as const },
            { label: "Typing", key: "showTyping" as const },
            { label: "Scrolls", key: "showScrolls" as const },
          ].map(({ label, key }) => (
            <label
              key={key}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "5px",
                cursor: "pointer",
                userSelect: "none",
                fontSize: "11px",
                fontWeight: 600,
                color: settings[key] ? "#3d3833" : "rgba(61,56,51,0.4)",
                letterSpacing: "0.03em",
                textTransform: "uppercase",
              }}
            >
              <input
                type="checkbox"
                checked={settings[key]}
                onChange={(e) =>
                  setSettings({ ...settings, [key]: e.target.checked })
                }
                style={{
                  cursor: "pointer",
                  width: "14px",
                  height: "14px",
                  accentColor: "#4a9a8a",
                }}
              />
              {label}
            </label>
          ))}
          {loading && (
            <span style={{ marginLeft: "auto", color: "rgba(61,56,51,0.5)" }}>
              loading...
            </span>
          )}
          {error && (
            <span style={{ marginLeft: "auto", color: "#9a5a3a" }}>
              {error}
            </span>
          )}
          {forceServerBackfill && (
            <span style={{ color: "rgba(61,56,51,0.6)", fontSize: "10px" }}>
              • server
            </span>
          )}
        </div>
      )}

      {/* RISO paper texture overlay */}
      <svg
        width="100%"
        height="100%"
        className="riso-pattern"
        style={{
          position: "absolute",
          inset: 0,
          opacity: 0.7,
          pointerEvents: "none",
          mixBlendMode: "multiply",
        }}
      >
        <defs>
          <filter id="overlay-noise">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.9"
              numOctaves="3"
              stitchTiles="stitch"
            />
            <feColorMatrix
              type="matrix"
              values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 2 -1"
            />
          </filter>
          <filter id="overlay-grain">
            <feTurbulence
              type="turbulence"
              baseFrequency="0.5"
              numOctaves="2"
              stitchTiles="stitch"
            />
            <feColorMatrix type="saturate" values="0" />
            <feComponentTransfer>
              <feFuncA type="discrete" tableValues="0 0.2 0.3 0.4" />
            </feComponentTransfer>
          </filter>
        </defs>
        <rect width="100%" height="100%" filter="url(#overlay-noise)" />
        <rect
          width="100%"
          height="100%"
          filter="url(#overlay-grain)"
          style={{ opacity: 0.3 }}
        />
      </svg>

      {/* Loading / empty state for canvas area */}
      {!uiHidden && (loading || events.length === 0) && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: "11px",
            color: "rgba(61,56,51,0.4)",
            fontFamily: "'Martian Mono', monospace",
            pointerEvents: "none",
          }}
        >
          {loading ? "loading..." : error ? LOAD_FAILED_TEXT : "no data"}
        </div>
      )}

      {/* Animation layers */}
      {!loading && events.length > 0 && (
        <>
          {settings.showCursorTrails && (
            <AnimatedTrails
              trailStates={trailStates}
              timeRange={timeRange}
              showClickRipples={!settings.showCursorClicks}
              windowSize={settings.maxConcurrentTrails * 3}
              documentSpace={settings.documentSpace}
              soundEngine={soundEnabled ? soundEngine : null}
              settings={{
                strokeWidth: settings.strokeWidth,
                trailOpacity: settings.trailOpacity,
                animationSpeed: settings.animationSpeed,
                clickMinRadius: 10,
                clickMaxRadius: 80,
                clickCoreRadius: 3,
                clickMinDuration: 500,
                clickMaxDuration: 2500,
                clickExpansionDuration: 12300,
                clickStrokeWidth: 4,
                clickOpacity: 0.3,
                clickNumRings: 6,
                clickRingDelayMs: 360,
                clickAnimationStopPoint: 0.45,
              }}
            />
          )}

          {settings.showCursorClicks && (
            <AnimatedClicks
              scheduledClicks={scheduledClicks}
              timeRange={{ duration: clickCycleDuration }}
              settings={{
                animationSpeed: settings.animationSpeed,
                clickMinRadius: 10,
                clickMaxRadius: 80,
                clickCoreRadius: 3,
                clickMinDuration: 500,
                clickMaxDuration: 2500,
                clickExpansionDuration: 12300,
                clickStrokeWidth: 4,
                clickOpacity: 0.3,
                clickNumRings: 6,
                clickRingDelayMs: 360,
                clickAnimationStopPoint: 0.45,
              }}
            />
          )}

          {settings.showTyping && (
            <AnimatedTyping
              typingStates={typingStates}
              timeRange={timeRange}
              settings={{
                animationSpeed: settings.animationSpeed,
                textboxOpacity: 0.2,
                keyboardShowCaret: true,
                keyboardAnimationSpeed: 0.5,
                keyboardLegibilityPct: 100,
                maxConcurrentTyping: 15,
              }}
            />
          )}

          {settings.showScrolls &&
            scrollAnimations &&
            scrollAnimations.length > 0 && (
              <AnimatedScrollViewports
                animations={scrollAnimations}
                canvasSize={viewportSize}
                settings={{
                  scrollSpeed: 1.0,
                  backgroundOpacity: 0.7,
                  maxConcurrentScrolls: 5,
                  randomizeColors: settings.randomizeColors,
                }}
              />
            )}
        </>
      )}
    </div>
  );
}
