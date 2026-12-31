// ABOUTME: The table collage's title, size and paper, which everyone at the table shares.
// ABOUTME: Reads them from room data that may predate them, and lists the sizes on offer.

import {
  DEFAULT_PAPER,
  FORMAT_SIZES,
  isPaperColor,
  type CollagePaper,
  type CollageSize,
} from "@extension/entrypoints/scraps/collageFormats";
import type { CollageData } from "./pieces";
import { TABLE_FRAME } from "./studioBridge";

/** The table's own shape, which a room keeps until someone picks another. */
const TABLE_SIZE: CollageSize = {
  name: "table",
  label: "table",
  ...TABLE_FRAME,
};

export const TABLE_SIZES: readonly CollageSize[] = [
  TABLE_SIZE,
  ...FORMAT_SIZES,
];

/** The size the table is set to, or its own shape when none was picked. */
export function sizeOf(data: Partial<CollageData> | undefined): CollageSize {
  return TABLE_SIZES.find((size) => size.name === data?.size) ?? TABLE_SIZE;
}

/** The paper the table is set to, with the usual paper for whatever was not picked. */
export function paperOf(data: Partial<CollageData> | undefined): CollagePaper {
  const color = data?.paperColor;
  const grain = data?.paperGrain;
  return {
    color: isPaperColor(color) ? color : DEFAULT_PAPER.color,
    grain: typeof grain === "boolean" ? grain : DEFAULT_PAPER.grain,
  };
}
