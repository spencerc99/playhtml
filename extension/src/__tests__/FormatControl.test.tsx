// ABOUTME: Tests the collage's size chips for a collage of one's own and one made together.
// ABOUTME: Covers the question asked before a size change once pieces are down.

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormatControl } from "../entrypoints/scraps/FormatControl";
import {
  DEFAULT_PAPER,
  FORMAT_SIZES,
} from "../entrypoints/scraps/collageFormats";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function press(label: string) {
  const button = [...container.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === label,
  );
  if (!button) throw new Error(`No button reads "${label}"`);
  act(() => button.click());
}

/** Opens the size popover on a postcard and picks the square. */
function pickSquare(pieceCount: number, forEveryone = false) {
  const onFormat = vi.fn();
  act(() =>
    root.render(
      <FormatControl
        sizes={FORMAT_SIZES}
        format="postcard"
        paper={DEFAULT_PAPER}
        zoom={1}
        pieceCount={pieceCount}
        forEveryone={forEveryone}
        onFormat={onFormat}
        onPaper={() => {}}
      />,
    ),
  );
  press("Size: postcard");
  press("square");
  return onFormat;
}

const question = () =>
  container
    .querySelector(".collage-format__confirm span")
    ?.textContent?.replace(/\s+/g, " ")
    .trim();

describe("FormatControl", () => {
  it("changes an empty collage straight away", () => {
    expect(pickSquare(0)).toHaveBeenCalledWith("square");
  });

  it("asks first once pieces are down", () => {
    const onFormat = pickSquare(2);
    expect(onFormat).not.toHaveBeenCalled();
    expect(question()).toBe("change to square? pieces keep their places.");
    press("change it");
    expect(onFormat).toHaveBeenCalledWith("square");
  });

  it("says a shared collage changes for everyone", () => {
    pickSquare(2, true);
    expect(question()).toBe(
      "change to square for everyone? pieces keep their places.",
    );
  });
});
