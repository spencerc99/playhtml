// ABOUTME: Saves the drifting scraps arrangement on the scraps page as a framed JPEG.
// ABOUTME: Reuses the collage studio's piece drawing and mat, skipping scraps that cannot be drawn.

import type { DriftArrangement } from "@movement/components/ScrapCollage";
import {
  canvasPng,
  collageCanvas,
  drawPiece,
  paintPaper,
  prepareCollagePieces,
  type PreparedPiece,
} from "./bakeCollage";
import { madeOn } from "./CollageMat";
import { collageExportName } from "./collageFile";
import { FULL_CROP } from "./collageGeometry";
import type { CollagePiece } from "./collageRecord";
import { downloadFile, saveFromTap } from "./ExportReady";
import { frameExport } from "./frameExport";

/** The scraps page's own paper, so the picture matches what was on screen. */
const DRIFT_PAPER = "#faf9f6";
/** Drawn at twice the stage's size; the mat then caps it at 3000px. */
const DRIFT_SCALE = 2;
const DRIFT_TITLE = "internet scraps";

/** The arrangement as collage pieces, stacked as the page stacks its tiles. */
export function driftPieces(arrangement: DriftArrangement): CollagePiece[] {
  return arrangement.scraps.map((scrap, index) => ({
    id: `drift-${index}`,
    scrapId: scrap.item.id,
    scrap: scrap.item,
    x: scrap.x,
    y: scrap.y,
    width: scrap.width,
    height: scrap.height,
    rotation: scrap.rotation,
    // Tiles with the same z-index stack in the order the page lays them out.
    z: scrap.zIndex * arrangement.scraps.length + index,
    crop: { ...FULL_CROP },
    flipX: false,
    flipY: false,
  }));
}

/** What the mat's caption says under the picture. */
export function driftCaption(count: number, at: number) {
  return {
    title: DRIFT_TITLE,
    detail: `${count} scrap${count === 1 ? "" : "s"} · ${madeOn(at)}`,
  };
}

/**
 * Whether a save has to wait for a fresh tap. A touch browser only saves or
 * shares a file straight from a tap, and the bake outlasts the one that
 * started it, so there the finished file waits for a second tap.
 */
export function savesFromTap(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

/**
 * Draws the arrangement and hands it to the browser as a download. A scrap
 * whose picture cannot be fetched again is left out rather than failing the
 * whole export, since the arrangement is the page's, not one the person made.
 * Where a save needs a fresh tap, the finished file comes back as a save to
 * run from that tap instead.
 */
export async function exportDrift(
  arrangement: DriftArrangement,
): Promise<void | (() => Promise<void>)> {
  const frame = { width: arrangement.width, height: arrangement.height };
  const pieces = driftPieces(arrangement);
  const prepared = (
    await Promise.all(
      pieces.map((piece) =>
        prepareCollagePieces([piece]).then(
          ([ready]) => ready ?? null,
          () => null,
        ),
      ),
    )
  )
    .filter((entry): entry is PreparedPiece => entry !== null)
    .sort((a, b) => a.piece.z - b.piece.z);
  if (prepared.length === 0) {
    throw new Error("None of these scraps could be drawn");
  }
  const { canvas, context } = collageCanvas(
    frame,
    Math.round(frame.width * DRIFT_SCALE),
    Math.round(frame.height * DRIFT_SCALE),
  );
  await paintPaper(context, frame, DRIFT_PAPER, false);
  for (const { piece, source, still } of prepared) {
    drawPiece(context, piece, source, still);
  }
  const picture = await canvasPng(canvas, "The scraps produced no image");
  const now = Date.now();
  const file = await frameExport(picture, driftCaption(prepared.length, now));
  const name = `${collageExportName(DRIFT_TITLE, new Date(now))}.jpg`;
  if (savesFromTap()) return () => saveFromTap(file, name);
  downloadFile(file, name);
}
