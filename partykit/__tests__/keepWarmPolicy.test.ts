// ABOUTME: Verifies when a room's Durable Object skips hibernation to avoid reloading a large document.
import { describe, expect, it } from "bun:test";
import {
  DEFAULT_KEEP_WARM_MIN_DOCUMENT_BYTES,
  shouldKeepRoomWarm,
} from "../keepWarmPolicy";

describe("shouldKeepRoomWarm", () => {
  const minDocumentBytes = DEFAULT_KEEP_WARM_MIN_DOCUMENT_BYTES;

  it("keeps a large room with people in it awake", () => {
    expect(
      shouldKeepRoomWarm({
        documentBytes: 4_225_728,
        openConnections: 120,
        minDocumentBytes,
      }),
    ).toBe(true);
  });

  it("lets a large empty room hibernate", () => {
    expect(
      shouldKeepRoomWarm({
        documentBytes: 4_225_728,
        openConnections: 0,
        minDocumentBytes,
      }),
    ).toBe(false);
  });

  it("lets a small busy room hibernate", () => {
    expect(
      shouldKeepRoomWarm({
        documentBytes: 110_000,
        openConnections: 50,
        minDocumentBytes,
      }),
    ).toBe(false);
  });

  it("counts a document exactly at the threshold as large", () => {
    expect(
      shouldKeepRoomWarm({
        documentBytes: minDocumentBytes,
        openConnections: 1,
        minDocumentBytes,
      }),
    ).toBe(true);
  });
});
