// ABOUTME: Every trail: a canvas where thousands of cursor trails move at once and none are removed.
// ABOUTME: Plays made-up or real trails, or a live crowd, on the GPU or as SVG to compare.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AnimatedTrails } from "@movement/components/AnimatedTrails";
import { InkLiveTrails } from "@movement/components/InkLiveTrails";
import { InkTrails } from "@movement/components/InkTrails";
import { LiveTrails } from "@movement/components/LiveTrails";
import { DEFAULT_SETTINGS } from "@movement/components/settingsDefaults";
import { useChromeToggle } from "@movement/hooks/useChromeToggle";
import { useCursorEventPool } from "@movement/hooks/useCursorEventPool";
import { useCursorTrails } from "@movement/hooks/useCursorTrails";
import type { InkTrailsHandle } from "@movement/hooks/useInkCanvas";
import { INK_FADE } from "@movement/ink/inkFade";
import { DEFAULT_CINEMATIC_CONFIG } from "@movement/utils/cinematicCamera";
import type { TrailState } from "@movement/types";
import { EMPTY_PLAYLIST, appendTrails, type Playlist } from "./growingPlaylist";
import { BATCH_MS, LiveCrowd } from "./liveCrowd";
import { InspectLayer, STAGE_COLORS } from "./InspectLayer";
import { makeTrails } from "./makeTrails";
import { usePanZoom } from "./usePanZoom";
import "./every-trail.css";

/** Below this the controls start closed, as in every-trail.css. */
const NARROW_PX = 800;

const PAPER = "#faf7f2";
const MAX_REAL_EVENTS = 100_000;
const PICTURE_SCALE = 2;

const CHOICES = {
  source: ["made up", "real", "live"],
  style: ["color", "monochrome"],
  drawnBy: ["gpu", "svg"],
  start: ["empty", "half", "full"],
  inspect: ["off", "labels", "stages"],
} as const;

/** How much of the loop is on the page when it opens. */
const START_DRAWN = { empty: 0, half: 0.5, full: 1 } as const;

interface Controls {
  source: (typeof CHOICES.source)[number];
  style: (typeof CHOICES.style)[number];
  drawnBy: (typeof CHOICES.drawnBy)[number];
  start: (typeof CHOICES.start)[number];
  /** Shows how far each trail has faded, over the trails as they look or with
   * each stage in its own color. */
  inspect: (typeof CHOICES.inspect)[number];
  trails: number;
  moving: number;
  speed: number;
  stroke: number;
  /** Seconds in which a trail fades halfway. */
  halfLife: number;
  /** Opacity trails never fade below, in percent of a fresh one's. */
  faintest: number;
  /** How much of a trail fades far slower than the rest, in percent. */
  linger: number;
  /** Canvas size, in screens across. */
  screens: number;
  follow: boolean;
}

const DEFAULTS: Controls = {
  source: "made up",
  style: "color",
  drawnBy: "gpu",
  start: "full",
  inspect: "off",
  trails: 3000,
  moving: 60,
  speed: 1,
  stroke: DEFAULT_SETTINGS.strokeWidth,
  halfLife: INK_FADE.halfLifeMs / 1000,
  faintest: INK_FADE.minimum * 100,
  linger: INK_FADE.linger * 100,
  screens: 1,
  follow: false,
};

function readControls(): Controls {
  const params = new URLSearchParams(window.location.search);
  const number = (key: keyof Controls, min: number, max: number) => {
    const value = Number(params.get(key) ?? NaN);
    return Number.isFinite(value)
      ? Math.min(max, Math.max(min, value))
      : (DEFAULTS[key] as number);
  };
  const choice = <K extends keyof typeof CHOICES>(key: K): Controls[K] => {
    const options = CHOICES[key] as readonly string[];
    const value = params.get(key);
    return (
      value !== null && options.includes(value) ? value : DEFAULTS[key]
    ) as Controls[K];
  };
  return {
    source: choice("source"),
    style: choice("style"),
    drawnBy: choice("drawnBy"),
    start: choice("start"),
    inspect: choice("inspect"),
    trails: number("trails", 1, 50_000),
    moving: number("moving", 1, 5000),
    speed: number("speed", 0, 20),
    stroke: number("stroke", 1, 12),
    halfLife: number("halfLife", 1, 3600),
    faintest: number("faintest", 0, 100),
    linger: number("linger", 0, 100),
    screens: number("screens", 1, 8),
    follow: params.get("follow") === "1",
  };
}

function writeControls(controls: Controls): void {
  const params = new URLSearchParams(window.location.search);
  for (const key of Object.keys(DEFAULTS) as (keyof Controls)[]) {
    const value = controls[key];
    if (value === DEFAULTS[key]) params.delete(key);
    else params.set(key, value === true ? "1" : String(value));
  }
  const query = params.toString();
  window.history.replaceState(null, "", query ? `?${query}` : "./");
}

/** `value`, once it has stopped changing. */
function useSettled<T>(value: T, delayMs = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/** Recent real trails, spread over the canvas as they were over their pages.
 * They load a page at a time, and each page joins the end of the loop. */
function useRealTrails(
  wanted: boolean,
  world: { width: number; height: number },
  moving: number,
): Playlist & { status: string | null; loading: boolean } {
  const pool = useCursorEventPool("", MAX_REAL_EVENTS, wanted);
  const settings = useMemo(
    () => ({
      randomizeColors: false,
      filters: [],
      pidFilter: "",
      eventFilter: { move: true, click: true, hold: true, cursor_change: true },
      trailStyle: DEFAULT_SETTINGS.trailStyle,
      chaosIntensity: DEFAULT_SETTINGS.chaosIntensity,
      trailAnimationMode: "stagger" as const,
      maxConcurrentTrails: moving,
      overlapFactor: DEFAULT_SETTINGS.overlapFactor,
      minGapBetweenTrails: DEFAULT_SETTINGS.minGapBetweenTrails,
      documentSpace: false,
    }),
    [moving],
  );
  // A canvas of another size, or another pace, places every trail afresh.
  const layout = `${world.width}x${world.height}:${moving}`;
  const [placed, setPlaced] = useState({
    layout,
    events: 0,
    playlist: EMPTY_PLAYLIST,
  });
  const alreadyPlaced = placed.layout === layout ? placed.events : 0;
  const loaded = useMemo(
    () => pool.events.slice(alreadyPlaced),
    [pool.events, alreadyPlaced],
  );
  const { trailStates } = useCursorTrails(loaded, world, settings);
  useEffect(() => {
    if (alreadyPlaced === pool.events.length) return;
    setPlaced((before) => ({
      layout,
      events: pool.events.length,
      playlist: appendTrails(
        before.layout === layout ? before.playlist : EMPTY_PLAYLIST,
        trailStates,
      ),
    }));
  }, [trailStates, pool.events.length]);
  const loading =
    pool.loading || pool.deepening || alreadyPlaced < pool.events.length;
  return {
    ...placed.playlist,
    status: loading ? "loading..." : pool.error,
    loading,
  };
}

/** A crowd of people moving right now, in batches as a live page gets them. */
function useLiveCrowd(
  wanted: boolean,
  world: { width: number; height: number },
  size: number,
) {
  const crowd = useMemo(
    () => new LiveCrowd(world.width, world.height),
    [world],
  );
  const [trails, setTrails] = useState<TrailState[]>([]);
  useEffect(() => {
    if (!wanted) return;
    const send = () => setTrails(crowd.advance(size, performance.now()));
    send();
    const timer = window.setInterval(send, BATCH_MS);
    return () => window.clearInterval(timer);
  }, [wanted, crowd, size]);
  const forget = useCallback((ids: string[]) => crowd.forget(ids), [crowd]);
  return { trails, forget };
}

interface FrameRate {
  fps: number;
  slowestMs: number;
}

/** Frames actually shown over the last second, and the longest gap between two. */
function useFrameRate(): FrameRate {
  const [rate, setRate] = useState<FrameRate>({ fps: 0, slowestMs: 0 });
  useEffect(() => {
    let request = 0;
    let frames = 0;
    let slowest = 0;
    let since = performance.now();
    let last = since;
    const tick = (now: number) => {
      frames++;
      slowest = Math.max(slowest, now - last);
      last = now;
      if (now - since >= 1000) {
        setRate({
          fps: Math.round((frames * 1000) / (now - since)),
          slowestMs: Math.round(slowest),
        });
        frames = 0;
        slowest = 0;
        since = now;
      }
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, []);
  return rate;
}

function savePicture(trails: HTMLCanvasElement): void {
  const picture = document.createElement("canvas");
  picture.width = trails.width;
  picture.height = trails.height;
  const ctx = picture.getContext("2d")!;
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, picture.width, picture.height);
  ctx.drawImage(trails, 0, 0);
  picture.toBlob((blob) => {
    if (!blob) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "every-trail.png";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  });
}

function EveryTrail() {
  const [controls, setControls] = useState(readControls);
  const change = (patch: Partial<Controls>) =>
    setControls((before) => ({ ...before, ...patch }));
  useEffect(() => writeControls(controls), [controls]);
  const chromeHidden = useChromeToggle();
  // Software drawing is only for checking the page on a machine without a GPU.
  const allowSoftware = useMemo(
    () => new URLSearchParams(window.location.search).has("software"),
    [],
  );

  const { source, follow } = controls;
  const usesGpu = controls.drawnBy === "gpu";
  const count = useSettled(controls.trails);
  const moving = useSettled(controls.moving);
  const screens = useSettled(controls.screens);
  const halfLife = useSettled(controls.halfLife);
  const fade = useMemo(
    () => ({
      halfLifeMs: halfLife * 1000,
      minimum: controls.faintest / 100,
      linger: controls.linger / 100,
    }),
    [halfLife, controls.faintest, controls.linger],
  );
  const world = useMemo(
    () => ({
      width: window.innerWidth * screens,
      height: window.innerHeight * screens,
    }),
    [screens],
  );

  const madeUp = useMemo(
    () =>
      source === "made up"
        ? makeTrails(count, world.width, world.height, moving)
        : { trails: [], loopMs: 1000 },
    [source, count, world, moving],
  );
  const loadedReal = useRealTrails(source === "real", world, moving);
  // A page that starts with trails on it waits for all of them, or the ones
  // that load later would come in long faded.
  const real =
    controls.start !== "empty" && loadedReal.loading
      ? { ...loadedReal, ...EMPTY_PLAYLIST }
      : loadedReal;
  const live = useLiveCrowd(source === "live", world, moving);
  const playlist = source === "real" ? real : madeUp;

  const settings = useMemo(
    () => ({
      ...DEFAULT_SETTINGS,
      strokeWidth: controls.stroke,
      animationSpeed: controls.speed,
      trailVisualStyle: controls.style,
    }),
    [controls.stroke, controls.speed, controls.style],
  );
  const timeRange = useMemo(
    () => ({ min: 0, max: playlist.loopMs, duration: playlist.loopMs }),
    [playlist.loopMs],
  );

  const stageRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<InkTrailsHandle | null>(null);
  const { viewRef, reset } = usePanZoom(stageRef, world);
  const getView = useCallback(
    () => (follow ? null : viewRef.current),
    [follow, viewRef],
  );

  const rate = useFrameRate();
  const stats = handleRef.current?.stats();
  const onPage = stats
    ? stats.strokes
    : source === "live"
      ? live.trails.length
      : playlist.trails.length;
  const readout = [
    `${rate.fps} fps`,
    `${rate.slowestMs} ms slowest`,
    `${onPage.toLocaleString()} trails`,
    stats && `${stats.moving.toLocaleString()} redrawn`,
    stats && `${Math.round(stats.megabytes)} MB`,
  ].filter(Boolean);

  const shared = {
    settings,
    cinematic: follow ? DEFAULT_CINEMATIC_CONFIG : null,
    showClickRipples: true,
  };
  const startDrawn = START_DRAWN[controls.start];
  const ink = {
    handleRef,
    getView,
    allowSoftware,
    fade,
    stageColors: controls.inspect === "stages" ? STAGE_COLORS : null,
  };
  const loop = {
    ...shared,
    trailStates: playlist.trails,
    timeRange,
    windowSize: Math.min(60, moving * 2),
    keepFinishedTrails: true,
    maxKeptTrails: Infinity,
  };
  const crowd = {
    ...shared,
    trailStates: live.trails,
    onTrailsRemoved: live.forget,
  };
  const Loop = usesGpu ? InkTrails : AnimatedTrails;
  const Live = usesGpu ? InkLiveTrails : LiveTrails;

  return (
    <>
      <div ref={stageRef} className="stage" onDoubleClick={reset}>
        {source === "live" ? (
          <Live key={`live-${screens}`} {...crowd} {...(usesGpu ? ink : {})} />
        ) : (
          <Loop
            key={controls.start}
            {...loop}
            {...(usesGpu ? { ...ink, startDrawn } : {})}
          />
        )}
      </div>

      {usesGpu && controls.inspect !== "off" && (
        <InspectLayer handleRef={handleRef} fade={fade} />
      )}

      {!chromeHidden && (
        <>
          <header className="heading">
            <h1>every trail</h1>
            <p>{readout.join("  ")}</p>
            {source === "real" && real.status && <p>{real.status}</p>}
          </header>

          <details className="panel" open={window.innerWidth > NARROW_PX}>
            <summary>controls</summary>
            <form onSubmit={(event) => event.preventDefault()}>
              <Choice
                label="trails"
                options={CHOICES.source}
                value={source}
                onChange={(source) => change({ source })}
              />
              {source === "made up" && (
                <Slider
                  label="how many"
                  min={100}
                  max={30_000}
                  curved
                  value={controls.trails}
                  onChange={(trails) => change({ trails })}
                />
              )}
              <Slider
                label="moving at once"
                min={1}
                max={3000}
                curved
                value={controls.moving}
                onChange={(moving) => change({ moving })}
              />
              {source !== "live" && (
                <Slider
                  label="speed"
                  min={0}
                  max={5}
                  step={0.1}
                  value={controls.speed}
                  onChange={(speed) => change({ speed })}
                />
              )}
              <Slider
                label="line width"
                min={1}
                max={12}
                step={0.5}
                value={controls.stroke}
                onChange={(stroke) => change({ stroke })}
              />
              {usesGpu && (
                <>
                  <Slider
                    label="half-life (s)"
                    min={1}
                    max={600}
                    curved
                    value={controls.halfLife}
                    onChange={(halfLife) => change({ halfLife })}
                  />
                  <Slider
                    label="faintest %"
                    min={1}
                    max={50}
                    value={controls.faintest}
                    onChange={(faintest) => change({ faintest })}
                  />
                  <Slider
                    label="lingers %"
                    min={0}
                    max={100}
                    step={5}
                    value={controls.linger}
                    onChange={(linger) => change({ linger })}
                  />
                </>
              )}
              {usesGpu && (
                <Choice
                  label="inspect"
                  options={CHOICES.inspect}
                  value={controls.inspect}
                  onChange={(inspect) => change({ inspect })}
                />
              )}
              <Slider
                label="screens wide"
                min={1}
                max={8}
                value={controls.screens}
                onChange={(screens) => change({ screens })}
              />
              <Choice
                label="look"
                options={CHOICES.style}
                names={{ monochrome: "ink" }}
                value={controls.style}
                onChange={(style) => change({ style })}
              />
              <Choice
                label="drawn with"
                options={CHOICES.drawnBy}
                value={controls.drawnBy}
                onChange={(drawnBy) => change({ drawnBy })}
              />
              {source !== "live" && usesGpu && (
                <Choice
                  label="page starts"
                  options={CHOICES.start}
                  value={controls.start}
                  onChange={(start) => change({ start })}
                />
              )}
              <label className="row">
                <span>follow a cursor</span>
                <input
                  type="checkbox"
                  checked={follow}
                  onChange={(event) => change({ follow: event.target.checked })}
                />
              </label>
              <div className="row buttons">
                <button type="button" onClick={reset} disabled={follow}>
                  whole canvas
                </button>
                <button
                  type="button"
                  disabled={!usesGpu}
                  onClick={() => {
                    const picture = handleRef.current?.snapshot(
                      window.innerWidth * PICTURE_SCALE,
                      window.innerHeight * PICTURE_SCALE,
                    );
                    if (picture) savePicture(picture);
                  }}
                >
                  save picture
                </button>
              </div>
            </form>
          </details>
        </>
      )}
    </>
  );
}

interface SliderProps {
  label: string;
  min: number;
  max: number;
  step?: number;
  /** Spreads small numbers out, for ranges from ones to thousands. */
  curved?: boolean;
  value: number;
  onChange: (value: number) => void;
}

/** To two digits, so a curved slider lands on readable numbers. */
function rounded(value: number): number {
  if (value < 20) return Math.round(value);
  const unit = 10 ** (Math.floor(Math.log10(value)) - 1);
  return Math.round(value / unit) * unit;
}

function Slider({
  label,
  min,
  max,
  step = 1,
  curved = false,
  value,
  onChange,
}: SliderProps) {
  return (
    <label className="row">
      <span>{label}</span>
      <input
        type="range"
        min={curved ? Math.log(min) : min}
        max={curved ? Math.log(max) : max}
        step={curved ? 0.01 : step}
        value={curved ? Math.log(value) : value}
        onChange={(event) => {
          const next = Number(event.target.value);
          onChange(curved ? rounded(Math.exp(next)) : next);
        }}
      />
      <output>{value.toLocaleString()}</output>
    </label>
  );
}

interface ChoiceProps<T extends string> {
  label: string;
  options: readonly T[];
  names?: Partial<Record<T, string>>;
  value: T;
  onChange: (value: T) => void;
}

function Choice<T extends string>({
  label,
  options,
  names,
  value,
  onChange,
}: ChoiceProps<T>) {
  return (
    <div className="row" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="choice">
        {options.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === value}
            onClick={() => onChange(option)}
          >
            {names?.[option] ?? option}
          </button>
        ))}
      </div>
    </div>
  );
}

createRoot(document.getElementById("reactContent")!).render(<EveryTrail />);
