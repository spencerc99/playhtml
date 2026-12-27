// ABOUTME: Shows how far each trail has faded: labels on the page, a count per stage, and the fade curve.
// ABOUTME: Pointing at a trail shows when that part was drawn, how visible it is and what comes next.

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { InkTrailsHandle } from "@movement/hooks/useInkCanvas";
import type { Rgb, StageColors } from "@movement/ink/InkCanvas";
import {
  fadeAt,
  stageAt,
  stageStarts,
  type FadeStage,
  type InkFade,
} from "@movement/ink/inkFade";
import type { TrailAge } from "@movement/ink/inkInspect";
import { spreadOut } from "./labelSpots";

const UPDATE_MS = 100;
const LABEL_FONT = '10px "Martian Mono", monospace';
const LABEL_GAP = { x: 54, y: 24 };
/** Labels sit just above the end of their trail, clear of its cursor. */
const LABEL_LIFT_PX = 14;
/** How close to a trail the pointer has to be, in px. */
const POINTER_SLACK_PX = 4;

const CHART = { width: 252, height: 64 };
/** Time per update for finding trails that others have covered. */
const COVER_CHECK_MS = 3;

export const STAGE_COLORS: StageColors = {
  fading: [0.88, 0.35, 0.05],
  lingering: [0.42, 0.29, 0.87],
  faintest: [0.1, 0.56, 0.53],
};

type Step = "drawing" | FadeStage;

const STEPS: readonly Step[] = ["drawing", "fading", "lingering", "faintest"];
const STEP_NAMES: Record<Step, string> = {
  drawing: "drawing",
  fading: "fading",
  lingering: "lingering",
  faintest: "at its faintest",
};

const css = (color: Rgb) =>
  `rgb(${color.map((part) => Math.round(part * 255)).join(" ")})`;
const STEP_CSS: Record<Step, string> = {
  drawing: "#3d3833",
  fading: css(STAGE_COLORS.fading),
  lingering: css(STAGE_COLORS.lingering),
  faintest: css(STAGE_COLORS.faintest),
};

export function formatAge(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

interface Pointed {
  /** On screen. */
  x: number;
  y: number;
  ageMs: number;
  step: Step;
  trail: TrailAge | null;
}

interface Reading {
  now: number;
  counts: Record<Step, number>;
  pointed: Pointed | null;
}

export function InspectLayer({
  handleRef,
  fade,
}: {
  handleRef: RefObject<InkTrailsHandle | null>;
  fade: InkFade;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const latestFade = useRef(fade);
  latestFade.current = fade;

  useEffect(() => {
    let pointer: { x: number; y: number } | null = null;
    const onMove = (event: PointerEvent) => {
      const overPage = (event.target as Element | null)?.closest?.(".stage");
      pointer = overPage ? { x: event.clientX, y: event.clientY } : null;
    };
    const onLeave = () => (pointer = null);

    /** Trails whose end lies under another, by when that end was drawn. Ink
     * stays covered until its trail is drawn again. */
    const covered = new Map<number, number>();
    /** Where the next check starts, since one update can't check every trail. */
    let checkFrom = 0;

    const update = () => {
      const handle = handleRef.current;
      const canvas = canvasRef.current;
      if (!handle || !canvas) return;
      const fade = latestFade.current;
      const { now, view, trails } = handle.survey();
      const scale = window.innerWidth / view.w;
      const stepOf = (trail: TrailAge): Step =>
        trail.drawing ? "drawing" : stageAt(now - trail.newest, fade);

      const counts = { drawing: 0, fading: 0, lingering: 0, faintest: 0 };
      const onScreen = [];
      for (const trail of trails) {
        const step = stepOf(trail);
        counts[step]++;
        const x = (trail.x - view.x) * scale;
        const y = (trail.y - view.y) * scale;
        if (covered.get(trail.slot) === trail.newest) continue;
        if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) {
          continue;
        }
        const share = fadeAt(now - trail.newest, fade);
        onScreen.push({ x, y, newest: trail.newest, step, share, trail });
      }
      const labels = spreadOut(onScreen, LABEL_GAP.x, LABEL_GAP.y);
      drawLabels(canvas, labels);

      const began = performance.now();
      for (let checked = 0; checked < labels.length; checked++) {
        if (performance.now() - began > COVER_CHECK_MS) break;
        const { trail } = labels[checkFrom++ % labels.length];
        if (trail.drawing) continue;
        const top = handle.inkAt(trail, 0);
        if (top && top.slot !== trail.slot) {
          covered.set(trail.slot, trail.newest);
        }
      }

      const at = pointer && {
        x: view.x + pointer.x / scale,
        y: view.y + pointer.y / scale,
      };
      // What is right under the pointer comes before anything newer beside it.
      const spot =
        at &&
        (handle.inkAt(at, 0) ?? handle.inkAt(at, POINTER_SLACK_PX / scale));
      const ageMs = spot ? Math.max(0, now - spot.drawnAt) : 0;
      setReading({
        now,
        counts,
        pointed: pointer &&
          spot && {
            ...pointer,
            ageMs,
            step: stageAt(ageMs, fade),
            trail: trails.find(({ slot }) => slot === spot.slot) ?? null,
          },
      });
    };

    update();
    const timer = window.setInterval(update, UPDATE_MS);
    window.addEventListener("pointermove", onMove);
    document.addEventListener("pointerleave", onLeave);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
    };
  }, [handleRef]);

  const starts = useMemo(() => stageStarts(fade), [fade]);
  const pointed = reading?.pointed ?? null;
  return (
    <>
      <canvas ref={canvasRef} className="inspect-labels" />
      {reading && (
        <section className="inspect" aria-label="fade">
          <ul>
            {STEPS.map((step) => (
              <li key={step}>
                <i style={{ background: STEP_CSS[step] }} />
                <span>{STEP_NAMES[step]}</span>
                <span>{startOf(step, starts)}</span>
                <output>{reading.counts[step].toLocaleString()}</output>
              </li>
            ))}
          </ul>
          <FadeCurve fade={fade} starts={starts} ageMs={pointed?.ageMs} />
        </section>
      )}
      {reading && pointed && (
        <PointedCard
          pointed={pointed}
          now={reading.now}
          fade={fade}
          starts={starts}
        />
      )}
    </>
  );
}

type Starts = ReturnType<typeof stageStarts>;

function startOf(step: Step, starts: Starts): string {
  if (step === "faintest") return `from ${formatAge(starts.faintest)}`;
  if (step === "lingering" && starts.lingering < starts.faintest) {
    return `from ${formatAge(starts.lingering)}`;
  }
  return "";
}

function drawLabels(
  canvas: HTMLCanvasElement,
  labels: readonly { x: number; y: number; step: Step; share: number }[],
): void {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(window.innerWidth * ratio);
  const height = Math.round(window.innerHeight * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  ctx.font = LABEL_FONT;
  ctx.textBaseline = "middle";
  for (const { x, y: end, step, share } of labels) {
    const y = end - LABEL_LIFT_PX;
    const text = percent(share);
    const box = ctx.measureText(text).width + 19;
    ctx.fillStyle = "#faf7f2";
    ctx.fillRect(x - box / 2, y - 8, box, 16);
    ctx.fillStyle = STEP_CSS[step];
    ctx.fillRect(x - box / 2 + 4, y - 3, 6, 6);
    ctx.fillStyle = "#3d3833";
    ctx.fillText(text, x - box / 2 + 14, y + 0.5);
  }
}

/** Opacity by age, each stage in its color, with a dot at `ageMs`. */
function FadeCurve({
  fade,
  starts,
  ageMs,
}: {
  fade: InkFade;
  starts: Starts;
  ageMs: number | undefined;
}) {
  const { width, height } = CHART;
  const spanMs = starts.faintest * 1.15;
  const place = (ms: number) => {
    const x = Math.min(1, ms / spanMs) * width;
    return `${x.toFixed(1)},${((1 - fadeAt(ms, fade)) * height).toFixed(1)}`;
  };
  const stretch = (from: number, to: number) =>
    Array.from({ length: 41 }, (_, i) =>
      place(from + ((to - from) * i) / 40),
    ).join(" ");
  const stretches: [FadeStage, number, number][] = [
    ["fading", 0, starts.lingering],
    ["lingering", starts.lingering, starts.faintest],
    ["faintest", starts.faintest, spanMs],
  ];
  const [dotX, dotY] = place(ageMs ?? 0).split(",");
  return (
    <svg
      viewBox={`-4 -4 ${width + 8} ${height + 8}`}
      width={width + 8}
      height={height + 8}
      role="img"
      aria-label={`From 100% down to ${percent(fade.minimum)} after ${formatAge(starts.faintest)}`}
    >
      <path d={`M0 ${height}H${width}`} stroke="#d0c9bf" />
      {stretches
        .filter(([, from, to]) => to > from)
        .map(([stage, from, to]) => (
          <polyline
            key={stage}
            points={stretch(from, to)}
            fill="none"
            stroke={STEP_CSS[stage]}
            strokeWidth={2}
          />
        ))}
      {ageMs !== undefined && (
        <circle
          cx={dotX}
          cy={dotY}
          r={4}
          fill={STEP_CSS[stageAt(ageMs, fade)]}
          stroke="#faf7f2"
        />
      )}
    </svg>
  );
}

function PointedCard({
  pointed: { x, y, ageMs, step, trail },
  now,
  fade,
  starts,
}: {
  pointed: Pointed;
  now: number;
  fade: InkFade;
  starts: Starts;
}) {
  const shareOf = (drawnAt: number) => percent(fadeAt(now - drawnAt, fade));
  const toRight = x < window.innerWidth / 2;
  const below = y < window.innerHeight / 2;
  const rows: [string, string][] = [
    ["drawn", `${formatAge(ageMs)} ago`],
    [
      "faintest",
      step === "faintest" ? "now" : `in ${formatAge(starts.faintest - ageMs)}`,
    ],
  ];
  if (trail) {
    rows.push(
      ["oldest part", shareOf(trail.oldest)],
      ["newest part", trail.drawing ? "drawing" : shareOf(trail.newest)],
    );
  }
  return (
    <div
      className="inspect-card"
      style={{
        left: x,
        top: y,
        transform: `translate(${toRight ? "14px" : "calc(-100% - 14px)"}, ${below ? "14px" : "calc(-100% - 14px)"})`,
      }}
    >
      <p>
        <i style={{ background: STEP_CSS[step] }} />
        <strong>{percent(fadeAt(ageMs, fade))}</strong> {STEP_NAMES[step]}
      </p>
      <dl>
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
