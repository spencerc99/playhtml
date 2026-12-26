// ABOUTME: Verifies the overlay's paper grain is painted from pixels the page's canvas accepts.
// ABOUTME: Firefox refuses ImageData backed by a content-script array unless it is cloned into the page.

import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { PaperGrainLayer } from "../components/PaperGrainLayer";

vi.mock("../utils/paperGrainTile", () => ({
  PAPER_GRAIN_OPACITY: 0.5,
  PAPER_GRAIN_TILE_CSS_PX: 1,
  renderPaperGrainPixelsInSlices: async () => ({
    width: 1,
    height: 1,
    data: new Uint8ClampedArray([1, 2, 3, 4]),
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("paints the grain from pixels cloned into the page on Firefox", async () => {
  const cloned = new Uint8ClampedArray([1, 2, 3, 4]);
  vi.stubGlobal("cloneInto", () => cloned);
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(readonly data: Uint8ClampedArray) {}
    },
  );
  const putImageData = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    putImageData,
    createPattern: () => null,
  } as unknown as null);

  const root = createRoot(document.createElement("div"));
  root.render(<PaperGrainLayer />);
  await vi.waitFor(() => expect(putImageData).toHaveBeenCalled());
  root.unmount();

  expect(putImageData.mock.calls[0][0].data).toBe(cloned);
});
