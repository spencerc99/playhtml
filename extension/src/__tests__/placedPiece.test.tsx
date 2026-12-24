// ABOUTME: Tests that a placed piece and its crop look the way the bake draws them.
// ABOUTME: Covers stretched pictures and the layers of a crop session.

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CropSession } from "../entrypoints/scraps/CropSession";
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

const icon = piece({
  kind: "svg-icon",
  markup:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><path fill="#ffffff" d="M12 2 L22 22 L2 22 Z"/></svg>',
  width: 24,
  height: 24,
});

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

  it("keeps an icon at its placed size while it is being cropped", () => {
    act(() =>
      root.render(
        <CropSession
          piece={icon}
          crop={WHOLE}
          framePoint={() => ({ x: 0, y: 0 })}
          onChange={() => {}}
          onCommit={() => {}}
        />,
      ),
    );
    const icons = [...host.querySelectorAll(".scrap-collage__svg svg")];
    expect(icons).toHaveLength(2);
    for (const layer of icons) {
      expect(styleValue(layer, "width")).toBe("100%");
    }
  });
});
