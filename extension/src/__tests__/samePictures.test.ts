// ABOUTME: Verifies which image scraps are given the same picture name.
// ABOUTME: Covers look-alikes on one site and on others, and one file met on several sites.

import { describe, expect, it } from "vitest";
import { nameSamePictures, type CopyLook } from "../storage/samePictures";

/** Copies by hash: when each was stored, and the look it shares with others. */
const copies: Record<string, CopyLook> = Object.fromEntries(
  [
    { hash: "thumbnail", storedAt: 1, picture: "thumbnail" },
    { hash: "preview", storedAt: 2, picture: "thumbnail" },
    { hash: "original", storedAt: 3, picture: "thumbnail" },
    { hash: "other", storedAt: 4, picture: "other" },
  ].map((copy) => [copy.hash, copy]),
);

function name(...images: [hash: string, domain: string][]) {
  return nameSamePictures(
    images.map(([contentHash, domain]) => ({
      src: `https://images.test/${contentHash}`,
      contentHash,
      domain,
    })),
    ({ contentHash }) => copies[contentHash!],
  );
}

describe("nameSamePictures", () => {
  it("names look-alikes from one site after the first copy, in any order", () => {
    expect(
      name(
        ["original", "a.test"],
        ["other", "a.test"],
        ["thumbnail", "a.test"],
      ),
    ).toEqual(["thumbnail", "other", "thumbnail"]);
  });

  it("keeps look-alikes from different sites apart", () => {
    expect(name(["thumbnail", "a.test"], ["original", "b.test"])).toEqual([
      "thumbnail",
      "original",
    ]);
  });

  it("gives one exact file one name on every site it was met", () => {
    expect(
      name(
        ["thumbnail", "a.test"],
        ["original", "a.test"],
        ["original", "b.test"],
        ["preview", "c.test"],
      ),
    ).toEqual(["thumbnail", "thumbnail", "thumbnail", "preview"]);
  });

  it("leaves an image without a described copy unnamed", () => {
    expect(name(["missing", "a.test"], ["thumbnail", "a.test"])).toEqual([
      undefined,
      "thumbnail",
    ]);
  });
});
