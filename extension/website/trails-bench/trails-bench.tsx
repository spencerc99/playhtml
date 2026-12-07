// ABOUTME: Frame-time bench for the page overlay's cursor trails, for comparing browsers (Safari especially).
// ABOUTME: Renders a text-heavy page, the paper texture and the looping trails over synthetic history.

import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { AnimatedTrails } from "@movement/components/AnimatedTrails";
import { useCursorTrails } from "@movement/hooks/useCursorTrails";
import type { CollectionEvent } from "@movement/types";
import { PaperGrainLayer } from "@extension/components/PaperGrainLayer";

// Query params:
//   trails=N       synthetic trails in the history (default 1500)
//   points=N       points per trail (default 120)
//   riso=canvas|live|off  paper texture: the shipped tile layer, the old
//                  full-screen SVG filters, or none (default canvas)
//   seconds=N      measured seconds (default 8)
//   warmup=MS      wait before measuring (default 3000)
const params = new URLSearchParams(location.search);
const TRAIL_COUNT = Number(params.get("trails") ?? 1500);
const POINTS = Number(params.get("points") ?? 120);
const RISO = params.get("riso") ?? "canvas";
const SECONDS = Number(params.get("seconds") ?? 8);
const WARMUP_MS = Number(params.get("warmup") ?? 3000);
const URL_ = "https://en.wikipedia.org/wiki/Bench";

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeEvents(): CollectionEvent[] {
  const rand = mulberry32(42);
  const events: CollectionEvent[] = [];
  let ts = Date.UTC(2026, 0, 1);
  for (let t = 0; t < TRAIL_COUNT; t++) {
    const pid = `p${t % 7}`;
    let x = rand();
    let y = rand();
    let vx = (rand() - 0.5) * 0.02;
    let vy = (rand() - 0.5) * 0.02;
    for (let p = 0; p < POINTS; p++) {
      vx = vx * 0.9 + (rand() - 0.5) * 0.01;
      vy = vy * 0.9 + (rand() - 0.5) * 0.01;
      x = Math.min(1, Math.max(0, x + vx));
      y = Math.min(1, Math.max(0, y + vy));
      const isClick = p > 0 && rand() < 0.02;
      events.push({
        id: `${t}-${p}`,
        type: "cursor",
        ts,
        data: {
          event: isClick ? "click" : "move",
          x,
          y,
          cursor: rand() < 0.2 ? "pointer" : "default",
        },
        meta: { pid, sid: `s${t}`, url: URL_, vw: 1280, vh: 800, tz: "UTC" },
      } as CollectionEvent);
      ts += 150;
    }
    ts += 10 * 60 * 1000;
  }
  return events;
}

function LiveRiso() {
  // The overlay's paper texture as it was before the Safari fix, for comparison.
  return (
    <svg
      width="100%"
      height="100%"
      style={{
        position: "absolute",
        inset: 0,
        opacity: 0.7,
        pointerEvents: "none",
        mixBlendMode: "multiply",
      }}
    >
      <defs>
        <filter id="bench-noise">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" stitchTiles="stitch" />
          <feColorMatrix type="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 2 -1" />
        </filter>
        <filter id="bench-grain">
          <feTurbulence type="turbulence" baseFrequency="0.5" numOctaves="2" stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
          <feComponentTransfer>
            <feFuncA type="discrete" tableValues="0 0.2 0.3 0.4" />
          </feComponentTransfer>
        </filter>
      </defs>
      <rect width="100%" height="100%" filter="url(#bench-noise)" />
      <rect width="100%" height="100%" filter="url(#bench-grain)" style={{ opacity: 0.3 }} />
    </svg>
  );
}

function Page() {
  const paragraphs = useMemo(() => {
    const words =
      "the bench is a long seat on which several people may sit at the same time benches are typically made of wood but may also be made of metal stone or synthetic materials".split(
        " ",
      );
    const rand = mulberry32(7);
    return Array.from({ length: 60 }, () =>
      Array.from({ length: 90 }, () => words[Math.floor(rand() * words.length)]).join(" "),
    );
  }, []);
  return (
    <div style={{ font: "15px/1.6 Georgia, serif", maxWidth: 900, margin: "0 auto", padding: 24, color: "#202122" }}>
      <h1>Bench</h1>
      {paragraphs.map((p, i) => (
        <p key={i}>
          {p} <a href="#">a link</a>
        </p>
      ))}
    </div>
  );
}

const SETTINGS = {
  strokeWidth: 5,
  trailOpacity: 0.7,
  animationSpeed: 1,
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
};

type BenchResult = {
  trails: number;
  riso: string;
  frames: number;
  fps: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  over33: number;
  mountMs: number;
};

declare global {
  interface Window {
    __benchResult?: BenchResult;
  }
}

function Bench() {
  const events = useMemo(makeEvents, []);
  const viewport = useMemo(() => ({ width: window.innerWidth, height: window.innerHeight }), []);
  const cursorSettings = useMemo(
    () => ({
      trailOpacity: 0.7,
      randomizeColors: false,
      filters: [{ domain: "en.wikipedia.org", path: "" }],
      pidFilter: "",
      eventFilter: { move: true, click: true, hold: true, cursor_change: true },
      trailStyle: "chaotic" as const,
      chaosIntensity: 1.0,
      trailAnimationMode: "stagger" as const,
      maxConcurrentTrails: 15,
      overlapFactor: 0.75,
      minGapBetweenTrails: 0.2,
      documentSpace: false,
    }),
    [],
  );
  const { trailStates, timeBounds, cycleDuration } = useCursorTrails(events, viewport, cursorSettings);
  const timeRange = useMemo(
    () => ({ min: timeBounds.min || 0, max: timeBounds.max || 0, duration: cycleDuration > 0 ? cycleDuration : 60000 }),
    [timeBounds, cycleDuration],
  );
  const [result, setResult] = useState<BenchResult | null>(null);
  const mountStart = useMemo(() => performance.now(), []);

  useEffect(() => {
    const mountMs = performance.now() - mountStart;
    const deltas: number[] = [];
    let last = 0;
    let stop = false;
    const begin = performance.now() + WARMUP_MS;
    const end = begin + SECONDS * 1000;
    const tick = (t: number) => {
      if (stop) return;
      if (t >= begin) {
        if (last) deltas.push(t - last);
        last = t;
      }
      if (t < end) {
        requestAnimationFrame(tick);
        return;
      }
      const sorted = [...deltas].sort((a, b) => a - b);
      const sum = deltas.reduce((a, b) => a + b, 0);
      const r: BenchResult = {
        trails: trailStates.length,
        riso: RISO,
        frames: deltas.length,
        fps: Math.round((deltas.length / sum) * 1000 * 10) / 10,
        meanMs: Math.round((sum / deltas.length) * 10) / 10,
        p50Ms: Math.round(sorted[Math.floor(sorted.length * 0.5)] * 10) / 10,
        p95Ms: Math.round(sorted[Math.floor(sorted.length * 0.95)] * 10) / 10,
        maxMs: Math.round(sorted[sorted.length - 1] * 10) / 10,
        over33: deltas.filter((d) => d > 33.4).length,
        mountMs: Math.round(mountMs),
      };
      window.__benchResult = r;
      setResult(r);
      console.log("[trails-bench]", JSON.stringify(r));
      // A local runner can collect results from browsers it can't script.
      fetch("/result", { method: "POST", body: JSON.stringify({ query: location.search, ...r }) }).catch(() => {});
    };
    requestAnimationFrame(tick);
    return () => {
      stop = true;
    };
  }, [trailStates, mountStart]);

  return (
    <>
      <Page />
      <div
        id="bench-overlay"
        style={{ position: "fixed", inset: 0, zIndex: 2147483647, pointerEvents: "none", overflow: "hidden" }}
      >
        {RISO === "live" && <LiveRiso />}
        {RISO === "canvas" && <PaperGrainLayer />}
        <AnimatedTrails
          trailStates={trailStates}
          timeRange={timeRange}
          showClickRipples
          windowSize={45}
          settings={SETTINGS}
        />
      </div>
      <pre
        id="bench-result"
        style={{ position: "fixed", left: 8, bottom: 8, margin: 0, padding: 6, background: "#fff", font: "11px monospace", zIndex: 2147483647 }}
      >
        {result ? JSON.stringify(result) : `measuring ${trailStates.length} trails…`}
      </pre>
    </>
  );
}

createRoot(document.getElementById("reactContent")!).render(<Bench />);
