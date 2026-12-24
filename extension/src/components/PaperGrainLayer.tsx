// ABOUTME: The page overlay's riso paper texture, painted from a pre-computed tile onto one canvas.
// ABOUTME: Replaces live full-screen SVG turbulence filters, which Safari re-ran on every trail frame.

import { useEffect, useRef } from "react";
import { detailForPage } from "../entrypoints/content/pageDetail";
import {
  PAPER_GRAIN_OPACITY,
  PAPER_GRAIN_TILE_CSS_PX,
  renderPaperGrainPixelsInSlices,
  type PaperGrainPixels,
} from "../utils/paperGrainTile";

// Retina is enough; a 3x tile costs twice as much to compute and looks the same
// at this grain size.
const MAX_TILE_SCALE = 2;

// One tile per scale for the life of the page, so reopening the overlay is free.
const tileCache = new Map<number, Promise<PaperGrainPixels | null>>();

function getTile(scale: number): Promise<PaperGrainPixels | null> {
  let pending = tileCache.get(scale);
  if (!pending) {
    pending = renderPaperGrainPixelsInSlices(scale).catch(() => null);
    tileCache.set(scale, pending);
  }
  return pending;
}

function tileScale(): number {
  return Math.min(MAX_TILE_SCALE, Math.max(1, window.devicePixelRatio || 1));
}

/**
 * Fills its positioned parent with the paper grain, multiplied onto the page
 * beneath it. Static: nothing here repaints while trails animate above it.
 */
export function PaperGrainLayer() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    // Without canvas pixels (jsdom, very old engines) there is nothing to
    // paint, and computing the tile would be wasted work.
    if (typeof ImageData === "undefined") return;
    let cancelled = false;
    let tileCanvas: HTMLCanvasElement | null = null;
    const scale = tileScale();

    const paint = () => {
      const canvas = canvasRef.current;
      if (!canvas || !tileCanvas) return;
      const width = Math.max(1, Math.round(canvas.clientWidth * scale));
      const height = Math.max(1, Math.round(canvas.clientHeight * scale));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const pattern = ctx.createPattern(tileCanvas, "repeat");
      if (!pattern) return;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, width, height);
    };

    getTile(scale).then((tile) => {
      if (cancelled || !tile) return;
      tileCanvas = document.createElement("canvas");
      tileCanvas.width = tile.width;
      tileCanvas.height = tile.height;
      const tileCtx = tileCanvas.getContext("2d");
      if (!tileCtx) return;
      // Firefox throws on pixels made in the content script, because the canvas
      // belongs to the page.
      const pixels = detailForPage(new Uint8ClampedArray(tile.data));
      tileCtx.putImageData(new ImageData(pixels, tile.width, tile.height), 0, 0);
      paint();
    });

    window.addEventListener("resize", paint);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", paint);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="riso-pattern"
      data-tile-css-px={PAPER_GRAIN_TILE_CSS_PX}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        opacity: PAPER_GRAIN_OPACITY,
        pointerEvents: "none",
        mixBlendMode: "multiply",
      }}
    />
  );
}
