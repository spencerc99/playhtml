// ABOUTME: Tests reading a picture out of the page that already loaded it.
// ABOUTME: Covers the page's own pictures, other sites' pictures, and answers that must be refused.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readLoadedPicture } from "../loadedPicture";

const LIMIT = 1000;
const own = `${window.location.origin}/own.png`;

function answer(type: string, body = "abc", status = 200): void {
  vi.mocked(fetch).mockResolvedValue({
    ok: status < 400,
    headers: new Headers({ "content-type": type }),
    blob: async () => new Blob([body], { type }),
  } as Response);
}

describe("readLoadedPicture", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => vi.unstubAllGlobals());

  it("gives the page's own picture from the cache, never the network", async () => {
    answer("image/png");
    expect(await readLoadedPicture(own, "original", LIMIT)).toBe(
      "data:image/png;base64,YWJj",
    );
    expect(fetch).toHaveBeenCalledWith(
      own,
      expect.objectContaining({ cache: "only-if-cached" }),
    );
  });

  it("does not ask for another site's picture", async () => {
    expect(
      await readLoadedPicture("https://cdn.test/a.png", "original", LIMIT),
    ).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses pages, errors, oversized files and pictures not in the cache", async () => {
    answer("text/html");
    expect(await readLoadedPicture(own, "original", LIMIT)).toBeUndefined();
    answer("image/png", "abc", 403);
    expect(await readLoadedPicture(own, "original", LIMIT)).toBeUndefined();
    answer("image/png", "x".repeat(LIMIT + 1));
    expect(await readLoadedPicture(own, "original", LIMIT)).toBeUndefined();
    vi.mocked(fetch).mockRejectedValue(new TypeError("not cached"));
    expect(await readLoadedPicture(own, "original", LIMIT)).toBeUndefined();
  });

  it("has nothing to redraw once the picture has left the page", async () => {
    expect(await readLoadedPicture(own, "redrawn", LIMIT)).toBeUndefined();
  });
});
