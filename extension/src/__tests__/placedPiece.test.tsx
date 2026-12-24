// ABOUTME: Tests that a placed piece looks the way the bake draws it.
// ABOUTME: Covers a picture stretched out of its proportions.

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PieceMaterial } from "../entrypoints/scraps/PieceMaterial";
import { PIECE_MATERIAL_STYLES } from "../entrypoints/scraps/collageSheetStyles";
import type {
  CollagePiece,
  ScrapSnapshot,
} from "../entrypoints/scraps/collageRecord";

const WHOLE = { x: 0, y: 0, width: 1, height: 1 };
const BASE = {
  id: "scrap",
  key: "scrap",
  pageTitle: "Low tide",
  domain: "tidepool.example",
  pageUrl: "https://tidepool.example/",
  ts: 1_784_000_000_000,
};

function piece(scrap: Partial<ScrapSnapshot>): CollagePiece {
  return {
    id: "piece",
    scrapId: "scrap",
    x: 0,
    y: 0,
    width: 300,
    height: 300,
    rotation: 0,
    z: 0,
    crop: WHOLE,
    flipX: false,
    flipY: false,
    scrap: { ...BASE, ...scrap } as ScrapSnapshot,
  };
}

/** What the piece styles set a property to on an element, last rule wins. */
function styleValue(element: Element, property: string): string | undefined {
  const rules = PIECE_MATERIAL_STYLES.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(
    /([^{}]+)\{([^{}]*)\}/g,
  );
  let value: string | undefined;
  for (const [, selector, body] of rules) {
    if (!element.matches(selector.replace(/\s+/g, " ").trim())) continue;
    const set = new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`).exec(body);
    if (set) value = set[1].trim();
  }
  return value;
}

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("a placed piece", () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("stretches a picture with its box instead of leaving bare edges", () => {
    act(() =>
      root.render(
        <div className="collage-piece__source">
          <PieceMaterial
            piece={piece({
              kind: "image",
              src: "https://tidepool.example/a.png",
              naturalWidth: 300,
              naturalHeight: 200,
            })}
          />
        </div>,
      ),
    );
    const picture = host.querySelector(".scrap-collage__image")!;
    expect(styleValue(picture, "object-fit")).toBe("fill");
  });
});
