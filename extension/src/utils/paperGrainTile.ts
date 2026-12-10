// ABOUTME: Draws the page overlay's paper grain once, in script, as a small seamless tile.
// ABOUTME: Same recipe as the SVG feTurbulence filters, so Safari never re-runs the filter per frame.

/**
 * The overlay's paper texture used to be two full-screen SVG `feTurbulence`
 * filters. Safari runs SVG filters on the CPU and runs them again whenever the
 * trails above repaint, which is every frame, so the texture alone held the
 * trails well under 60fps there. Here the same noise is computed once, with the
 * reference algorithm from the filter spec, into a tile that the overlay paints
 * as a pattern. No URL is loaded, so no page's CSP can block it.
 *
 * The two passes match `entrypoints/scraps/paperGrain.ts`:
 *  - noise: fractalNoise, baseFrequency 0.9, 3 octaves, alpha → 2a - 1
 *  - grain: turbulence, baseFrequency 0.5, 2 octaves, desaturated, alpha
 *    stepped to 0 / 0.2 / 0.3 / 0.4, drawn at 30% over the noise
 * Filters work in linearRGB, so colors are converted to sRGB at the end.
 */

const B_SIZE = 0x100;
const BM = 0xff;
const PERLIN_N = 0x1000;
const RAND_M = 2147483647;
const RAND_A = 16807;
const RAND_Q = 127773;
const RAND_R = 2836;

interface Lattice {
  selector: Int32Array;
  // [channel][index][xy] flattened: ((channel * size) + index) * 2 + xy
  gradient: Float64Array;
}

function setupSeed(seed: number): number {
  if (seed <= 0) seed = -(seed % (RAND_M - 1)) + 1;
  if (seed > RAND_M - 1) seed = RAND_M - 1;
  return seed;
}

function nextRandom(seed: number): number {
  let result =
    RAND_A * (seed % RAND_Q) - RAND_R * Math.trunc(seed / RAND_Q);
  if (result <= 0) result += RAND_M;
  return result;
}

function buildLattice(seedIn: number): Lattice {
  const size = B_SIZE + B_SIZE + 2;
  const selector = new Int32Array(size);
  const gradient = new Float64Array(4 * size * 2);
  let seed = setupSeed(seedIn);
  for (let k = 0; k < 4; k++) {
    for (let i = 0; i < B_SIZE; i++) {
      selector[i] = i;
      const base = (k * size + i) * 2;
      for (let j = 0; j < 2; j++) {
        seed = nextRandom(seed);
        gradient[base + j] = ((seed % (B_SIZE + B_SIZE)) - B_SIZE) / B_SIZE;
      }
      const s = Math.sqrt(
        gradient[base] * gradient[base] + gradient[base + 1] * gradient[base + 1],
      );
      gradient[base] /= s;
      gradient[base + 1] /= s;
    }
  }
  for (let i = B_SIZE - 1; i > 0; i--) {
    const k = selector[i];
    seed = nextRandom(seed);
    const j = seed % B_SIZE;
    selector[i] = selector[j];
    selector[j] = k;
  }
  for (let i = 0; i < B_SIZE + 2; i++) {
    selector[B_SIZE + i] = selector[i];
    for (let k = 0; k < 4; k++) {
      const from = (k * size + i) * 2;
      const to = (k * size + B_SIZE + i) * 2;
      gradient[to] = gradient[from];
      gradient[to + 1] = gradient[from + 1];
    }
  }
  return { selector, gradient };
}

interface Stitch {
  width: number;
  height: number;
  wrapX: number;
  wrapY: number;
}

function noise2(
  lattice: Lattice,
  channel: number,
  vx: number,
  vy: number,
  stitch: Stitch,
): number {
  const size = B_SIZE + B_SIZE + 2;
  // Lattice coordinates are compared against the stitch wrap before masking,
  // as browsers do (the spec's sample code masks first, which never stitches).
  const tx = vx + PERLIN_N;
  let bx0 = Math.trunc(tx);
  const rx0 = tx - bx0;
  let bx1 = bx0 + 1;
  const ty = vy + PERLIN_N;
  let by0 = Math.trunc(ty);
  const ry0 = ty - by0;
  let by1 = by0 + 1;
  if (bx0 >= stitch.wrapX) bx0 -= stitch.width;
  if (bx1 >= stitch.wrapX) bx1 -= stitch.width;
  if (by0 >= stitch.wrapY) by0 -= stitch.height;
  if (by1 >= stitch.wrapY) by1 -= stitch.height;
  bx0 &= BM;
  bx1 &= BM;
  by0 &= BM;
  by1 &= BM;
  const rx1 = rx0 - 1;
  const ry1 = ry0 - 1;
  const { selector, gradient } = lattice;
  const i = selector[bx0];
  const j = selector[bx1];
  const b00 = selector[i + by0];
  const b10 = selector[j + by0];
  const b01 = selector[i + by1];
  const b11 = selector[j + by1];
  const sx = rx0 * rx0 * (3 - 2 * rx0);
  const sy = ry0 * ry0 * (3 - 2 * ry0);
  const base = channel * size;
  let q = (base + b00) * 2;
  let u = rx0 * gradient[q] + ry0 * gradient[q + 1];
  q = (base + b10) * 2;
  let v = rx1 * gradient[q] + ry0 * gradient[q + 1];
  const a = u + sx * (v - u);
  q = (base + b01) * 2;
  u = rx0 * gradient[q] + ry1 * gradient[q + 1];
  q = (base + b11) * 2;
  v = rx1 * gradient[q] + ry1 * gradient[q + 1];
  const b = u + sx * (v - u);
  return a + sy * (b - a);
}

const scratchStitch: Stitch = { width: 0, height: 0, wrapX: 0, wrapY: 0 };

/** Frequency nudged so a whole number of lattice cells fits the tile. */
function stitchedFrequency(base: number, tile: number): number {
  const lo = Math.floor(tile * base) / tile;
  const hi = Math.ceil(tile * base) / tile;
  return base / lo < hi / base ? lo : hi;
}

function turbulence(
  lattice: Lattice,
  channel: number,
  px: number,
  py: number,
  baseFrequency: number,
  octaves: number,
  fractalSum: boolean,
  tile: number,
): number {
  const freq = stitchedFrequency(baseFrequency, tile);
  const width = Math.trunc(tile * freq + 0.5);
  const stitch = scratchStitch;
  stitch.width = width;
  stitch.height = width;
  stitch.wrapX = PERLIN_N + width;
  stitch.wrapY = PERLIN_N + width;
  let vx = px * freq;
  let vy = py * freq;
  let sum = 0;
  let ratio = 1;
  for (let octave = 0; octave < octaves; octave++) {
    const n = noise2(lattice, channel, vx, vy, stitch);
    sum += (fractalSum ? n : Math.abs(n)) / ratio;
    vx *= 2;
    vy *= 2;
    ratio *= 2;
    stitch.width += stitch.width;
    stitch.wrapX = 2 * stitch.wrapX - PERLIN_N;
    stitch.height += stitch.height;
    stitch.wrapY = 2 * stitch.wrapY - PERLIN_N;
  }
  return sum;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

const GRAIN_ALPHA_STEPS = [0, 0.2, 0.3, 0.4];
const GRAIN_OPACITY = 0.3;

/** Seam-free tile width in CSS pixels. */
export const PAPER_GRAIN_TILE_CSS_PX = 256;

/** How strongly the whole texture sits over the page, as the SVG did. */
export const PAPER_GRAIN_OPACITY = 0.7;

/**
 * RGBA pixels (unpremultiplied, sRGB) for one tile of the paper grain, drawn at
 * `scale` device pixels per CSS pixel so it stays crisp on Retina screens.
 */
export interface PaperGrainPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

interface TileJob {
  lattice: Lattice;
  scale: number;
  tileCss: number;
  size: number;
  data: Uint8ClampedArray;
}

function startTile(scale: number, tileCss: number): TileJob {
  const size = Math.max(1, Math.round(tileCss * scale));
  return {
    lattice: buildLattice(0),
    scale,
    tileCss,
    size,
    data: new Uint8ClampedArray(size * size * 4),
  };
}

function renderRows(job: TileJob, rowStart: number, rowEnd: number): void {
  const { lattice, scale, tileCss, size, data } = job;
  for (let y = rowStart; y < rowEnd; y++) {
    const py = y / scale;
    for (let x = 0; x < size; x++) {
      const px = x / scale;

      // Fine fractal noise, alpha → 2a - 1.
      const nr = clamp01((turbulence(lattice, 0, px, py, 0.9, 3, true, tileCss) + 1) / 2);
      const ng = clamp01((turbulence(lattice, 1, px, py, 0.9, 3, true, tileCss) + 1) / 2);
      const nb = clamp01((turbulence(lattice, 2, px, py, 0.9, 3, true, tileCss) + 1) / 2);
      const na = clamp01(
        2 * clamp01((turbulence(lattice, 3, px, py, 0.9, 3, true, tileCss) + 1) / 2) - 1,
      );

      // Coarser turbulence, desaturated, alpha stepped.
      const gr = clamp01(turbulence(lattice, 0, px, py, 0.5, 2, false, tileCss));
      const gg = clamp01(turbulence(lattice, 1, px, py, 0.5, 2, false, tileCss));
      const gb = clamp01(turbulence(lattice, 2, px, py, 0.5, 2, false, tileCss));
      const gaRaw = clamp01(turbulence(lattice, 3, px, py, 0.5, 2, false, tileCss));
      const gl = clamp01(0.2126 * gr + 0.7152 * gg + 0.0722 * gb);
      const step = Math.min(
        GRAIN_ALPHA_STEPS.length - 1,
        Math.floor(gaRaw * GRAIN_ALPHA_STEPS.length),
      );
      const ga = GRAIN_ALPHA_STEPS[step] * GRAIN_OPACITY;

      // Grain over noise (source-over), in sRGB like the page composites them.
      const sr = linearToSrgb(nr);
      const sg = linearToSrgb(ng);
      const sb = linearToSrgb(nb);
      const sl = linearToSrgb(gl);
      const outA = ga + na * (1 - ga);
      const i = (y * size + x) * 4;
      if (outA > 0) {
        data[i] = Math.round(((sl * ga + sr * na * (1 - ga)) / outA) * 255);
        data[i + 1] = Math.round(((sl * ga + sg * na * (1 - ga)) / outA) * 255);
        data[i + 2] = Math.round(((sl * ga + sb * na * (1 - ga)) / outA) * 255);
      }
      data[i + 3] = Math.round(outA * 255);
    }
  }
}

export function renderPaperGrainPixels(
  scale: number,
  tileCss = PAPER_GRAIN_TILE_CSS_PX,
): PaperGrainPixels {
  const job = startTile(scale, tileCss);
  renderRows(job, 0, job.size);
  return { width: job.size, height: job.size, data: job.data };
}

/**
 * The same tile, computed a few rows at a time so the page never stalls on it
 * (a Retina tile is about a quarter second of work on a laptop).
 */
export async function renderPaperGrainPixelsInSlices(
  scale: number,
  tileCss = PAPER_GRAIN_TILE_CSS_PX,
  sliceMs = 8,
  signal?: { aborted: boolean },
): Promise<PaperGrainPixels | null> {
  const job = startTile(scale, tileCss);
  let row = 0;
  while (row < job.size) {
    if (signal?.aborted) return null;
    const sliceStart = performance.now();
    while (row < job.size && performance.now() - sliceStart < sliceMs) {
      renderRows(job, row, row + 1);
      row++;
    }
    if (row < job.size) await new Promise((r) => setTimeout(r, 0));
  }
  return { width: job.size, height: job.size, data: job.data };
}
