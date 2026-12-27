// ABOUTME: Covers saving a page portrait from a screenshot of the tab.
// ABOUTME: Verifies the file is the screenshot itself, with nothing drawn over it.

import { afterEach, expect, it, vi } from "vitest";
import { pagePortraitFilename, savePagePortrait } from "./portraitExport";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("saves the screenshot unchanged", async () => {
  const createObjectURL = vi.fn((_blob: Blob) => "blob:portrait");
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
  const saved: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });

  const png = "\x89PNG\r\n\x00\xff";
  savePagePortrait(`data:image/png;base64,${btoa(png)}`, "page.png");

  expect(saved).toEqual(["page.png"]);
  const [blob] = createObjectURL.mock.calls[0];
  expect(blob.type).toBe("image/png");
  const reader = new FileReader();
  reader.readAsBinaryString(blob);
  await vi.waitFor(() => expect(reader.result).toBe(png));
});

it("names the file with the date where the person is", () => {
  vi.useFakeTimers();
  try {
    // One of these two moments is on another date in UTC, in any timezone
    // but UTC itself.
    for (const hour of [0, 23]) {
      vi.setSystemTime(new Date(2026, 6, 15, hour, 30));
      expect(pagePortraitFilename("a.example")).toBe(
        "we-were-online-a.example-2026-07-15.png",
      );
    }
  } finally {
    vi.useRealTimers();
  }
});
