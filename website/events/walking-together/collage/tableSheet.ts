// ABOUTME: The table collage's title, size and paper, which everyone at the table shares.
// ABOUTME: Reads them from room data that may predate them, and lists the sizes on offer.

import {
  DEFAULT_PAPER,
  FORMAT_SIZES,
  parsePaper,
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

/** The paper the table is set to, or the usual paper when none was picked. */
export function paperOf(data: Partial<CollageData> | undefined): CollagePaper {
  if (!data?.paper) return DEFAULT_PAPER;
  try {
    return parsePaper(data.paper);
  } catch {
    return DEFAULT_PAPER;
  }
}
