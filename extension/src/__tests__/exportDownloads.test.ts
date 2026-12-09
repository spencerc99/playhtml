// ABOUTME: Tests that the downloads of one collage export start apart from each other.
// ABOUTME: Safari keeps only the last of several downloads started together.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DOWNLOAD_SPACING_MS,
  downloadFile,
  downloadFiles,
} from "../entrypoints/scraps/ExportReady";

describe("collage downloads", () => {
  const started: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    started.length = 0;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        started.push(this.download);
      },
    );
    Object.defineProperty(URL, "createObjectURL", {
      value: () => "blob:test",
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: () => {},
      configurable: true,
    });
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (URL as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
  });

  it("starts an export's first file at once and the next a moment later", () => {
    downloadFiles([
      { file: new Blob(["a"]), name: "collage front.jpg" },
      { file: new Blob(["b"]), name: "collage back.jpg" },
    ]);

    expect(started).toEqual(["collage front.jpg"]);
    vi.advanceTimersByTime(DOWNLOAD_SPACING_MS - 1);
    expect(started).toEqual(["collage front.jpg"]);
    vi.advanceTimersByTime(1);
    expect(started).toEqual(["collage front.jpg", "collage back.jpg"]);
  });

  it("starts a single download at once, even right after another", () => {
    downloadFile(new Blob(["a"]), "one.json");
    downloadFile(new Blob(["b"]), "two.json");
    expect(started).toEqual(["one.json", "two.json"]);
  });
});
