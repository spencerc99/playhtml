// ABOUTME: Tests that back-to-back collage downloads start apart from each other.
// ABOUTME: Safari keeps only the last of several downloads started together.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DOWNLOAD_SPACING_MS,
  downloadFile,
} from "../entrypoints/scraps/ExportReady";

describe("downloadFile", () => {
  const started: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    started.length = 0;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        started.push(this.download);
      },
    );
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("starts the first download at once and the next one a moment later", () => {
    vi.advanceTimersByTime(10_000);
    downloadFile(new Blob(["a"]), "collage front.jpg");
    downloadFile(new Blob(["b"]), "collage back.jpg");

    expect(started).toEqual(["collage front.jpg"]);
    vi.advanceTimersByTime(DOWNLOAD_SPACING_MS - 1);
    expect(started).toEqual(["collage front.jpg"]);
    vi.advanceTimersByTime(1);
    expect(started).toEqual(["collage front.jpg", "collage back.jpg"]);
  });

  it("does not hold back a download asked for well after the last one", () => {
    vi.advanceTimersByTime(10_000);
    downloadFile(new Blob(["a"]), "one.jpg");
    vi.advanceTimersByTime(DOWNLOAD_SPACING_MS * 3);
    downloadFile(new Blob(["b"]), "two.jpg");
    expect(started).toEqual(["one.jpg", "two.jpg"]);
  });
});
