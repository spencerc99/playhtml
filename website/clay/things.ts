// ABOUTME: What can sit on the clay table: found scraps, words, and shapes drawn or pushed by hand.
// ABOUTME: Holds the saved record for each thing, how it draws, and the geometry for pushing clay.

export type Point = [number, number];

export interface Thing {
  id: string;
  name: string;
  kind: "image" | "button" | "heading" | "shape" | "line";
  x: number;
  y: number;
  w: number;
  h: number;
  turn: number;
  /** The sentence that says what it does. */
  text: string;
  /** Squeezed values, by phrase. */
  amounts: Record<string, { amount: number; pace: number }>;
  /** Words chosen for a phrase by a model, by hand, or from three takes. */
  made: Record<string, string>;
  src?: string;
  label?: string;
  color?: string;
  points?: Point[];
}

export const CLAY = [
  "#c0373c",
  "#e8a63a",
  "#274b9e",
  "#7a9574",
  "#d98a9c",
  "#efe3cd",
];

export const SCRAPS: { name: string; src: string; w: number; h: number }[] = [
  { name: "lamp", src: "lamp.webp", w: 140, h: 203 },
  { name: "bench", src: "bench.webp", w: 200, h: 119 },
  { name: "cortado", src: "cortado.webp", w: 130, h: 144 },
  { name: "espresso machine", src: "espresso-machine.webp", w: 160, h: 197 },
  { name: "hydrant", src: "hydrant.webp", w: 96, h: 170 },
  { name: "cloud", src: "cloud.webp", w: 190, h: 91 },
  { name: "candle", src: "candle.webp", w: 86, h: 120 },
  { name: "lantern", src: "lantern.webp", w: 74, h: 203 },
];

/** A smooth outline through every point. */
export function outline(points: Point[], closed: boolean): string {
  if (points.length < 2) return "";
  const n = points.length;
  const mid = (a: Point, b: Point): Point => [
    (a[0] + b[0]) / 2,
    (a[1] + b[1]) / 2,
  ];
  const f = (p: Point) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
  if (closed) {
    let d = `M${f(mid(points[n - 1], points[0]))}`;
    for (let i = 0; i < n; i++)
      d += `Q${f(points[i])} ${f(mid(points[i], points[(i + 1) % n]))}`;
    return `${d}Z`;
  }
  let d = `M${f(points[0])}`;
  for (let i = 1; i < n - 1; i++)
    d += `Q${f(points[i])} ${f(mid(points[i], points[i + 1]))}`;
  return `${d}L${f(points[n - 1])}`;
}

/** Points spread evenly along a path, so a push moves clay instead of leaving spikes. */
export function spread(points: Point[], gap: number, closed: boolean): Point[] {
  const path = closed ? [...points, points[0]] : points;
  const out: Point[] = [path[0]];
  let carry = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1];
    const [bx, by] = path[i];
    const len = Math.hypot(bx - ax, by - ay);
    let at = gap - carry;
    while (at <= len) {
      out.push([ax + ((bx - ax) * at) / len, ay + ((by - ay) * at) / len]);
      at += gap;
    }
    carry = (carry + len) % gap;
  }
  if (closed && out.length > 3) {
    const [fx, fy] = out[0];
    const [lx, ly] = out[out.length - 1];
    if (Math.hypot(fx - lx, fy - ly) < gap / 2) out.pop();
  }
  return out;
}

/** A thumb of the given radius pressing at (x, y): clay under it moves out of the way. */
export function push(
  points: Point[],
  x: number,
  y: number,
  radius: number,
): boolean {
  let moved = false;
  for (const p of points) {
    const dx = p[0] - x;
    const dy = p[1] - y;
    const d = Math.hypot(dx, dy) || 0.001;
    if (d >= radius) continue;
    const by = (radius - d) * 0.6;
    p[0] += (dx / d) * by;
    p[1] += (dy / d) * by;
    moved = true;
  }
  return moved;
}

/** Moves a shape's points so its middle is at 0,0 again and says how far the middle went. */
export function recenter(points: Point[]): {
  w: number;
  h: number;
  dx: number;
  dy: number;
} {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const dx = (x0 + x1) / 2;
  const dy = (y0 + y1) / 2;
  for (const p of points) {
    p[0] -= dx;
    p[1] -= dy;
  }
  return { w: Math.max(20, x1 - x0), h: Math.max(20, y1 - y0), dx, dy };
}

const SVG = "http://www.w3.org/2000/svg";

/** Draws a thing. `assets` is where scrap pictures live. */
export function drawThing(thing: Thing, assets: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `clay-face clay-face--${thing.kind}`;
  el.style.width = `${thing.w}px`;
  el.style.height = `${thing.h}px`;
  if (thing.kind === "image") {
    const src = /^(?:data|blob):/.test(thing.src ?? "")
      ? thing.src!
      : assets + thing.src;
    const img = document.createElement("img");
    img.src = src;
    img.alt = thing.name;
    img.draggable = false;
    const tint = document.createElement("i");
    tint.className = "clay-tint";
    tint.style.maskImage = `url("${src}")`;
    tint.style.webkitMaskImage = `url("${src}")`;
    el.append(img, tint);
  } else if (thing.kind === "button" || thing.kind === "heading") {
    const span = document.createElement("span");
    span.textContent = thing.label ?? "";
    if (thing.kind === "button")
      span.style.background = `var(--tint, ${thing.color ?? "#2563eb"})`;
    else span.style.color = `var(--tint, ${thing.color ?? "#1c1c1c"})`;
    el.append(span);
  } else {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute(
      "viewBox",
      `${-thing.w / 2} ${-thing.h / 2} ${thing.w} ${thing.h}`,
    );
    svg.setAttribute("preserveAspectRatio", "none");
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", outline(thing.points ?? [], thing.kind === "shape"));
    const color = `var(--tint, ${thing.color ?? CLAY[0]})`;
    if (thing.kind === "shape") {
      path.style.fill = color;
    } else {
      path.style.fill = "none";
      path.style.stroke = color;
      path.style.strokeWidth = "7";
      path.style.strokeLinecap = "round";
      path.style.strokeLinejoin = "round";
    }
    svg.append(path);
    el.append(svg);
  }
  return el;
}

export function newId(): string {
  return `t${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export function makeThing(
  from: Partial<Thing> & Pick<Thing, "kind" | "name">,
): Thing {
  return {
    id: newId(),
    x: 200,
    y: 200,
    w: 140,
    h: 140,
    turn: 0,
    text: "",
    amounts: {},
    made: {},
    ...from,
  };
}
