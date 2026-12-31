// ABOUTME: Verifies how a page asks the background for a history record.
// ABOUTME: Covers progress for its own record, the early base record, and background errors.

import { beforeEach, describe, expect, it, vi } from "vitest";
import browser from "webextension-polyfill";
import { loadWalkingRecord } from "../history/loadWalkingRecord";
import { walkingRecordCacheKey } from "../history/walkingRecordCache";

const range = { startTs: 1_000, endTs: 2_000 };
const base = { rangeLabel: "base" };
const full = { rangeLabel: "full" };

describe("loadWalkingRecord", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("hands over the base record first and passes on this record's progress", async () => {
    let finish!: (response: unknown) => void;
    vi.mocked(browser.runtime.sendMessage).mockImplementation(
      async (message: { stage: string }) =>
        message.stage === "base"
          ? { success: true, record: base }
          : new Promise((resolve) => (finish = resolve)),
    );
    const onProgress = vi.fn();
    const onBaseRecord = vi.fn();
    const loading = loadWalkingRecord(
      "week",
      range,
      "#4a9a8a",
      onProgress,
      onBaseRecord,
    );
    await vi.waitFor(() => expect(onBaseRecord).toHaveBeenCalledWith(base));

    const [listener] = vi.mocked(browser.runtime.onMessage.addListener).mock
      .calls[0] as unknown as [(message: unknown) => unknown];
    const progress = { completed: 1, total: 4, message: "reading" };
    const send = (key: string) =>
      listener({ type: "WALKING_RECORD_PROGRESS", key, progress });
    send(walkingRecordCacheKey("month", range, "#4a9a8a"));
    expect(onProgress).not.toHaveBeenCalled();
    send(walkingRecordCacheKey("week", range, "#4a9a8a"));
    expect(onProgress).toHaveBeenCalledWith(progress);

    finish({ success: true, record: full });
    await expect(loading).resolves.toBe(full);
    expect(browser.runtime.onMessage.removeListener).toHaveBeenCalledWith(
      listener,
    );
  });

  it("surfaces background reload guidance", async () => {
    vi.mocked(browser.runtime.sendMessage).mockResolvedValue({
      success: false,
      error:
        "Local history is waiting for an older extension process to close. Reload the extension and open a new tab.",
    });
    await expect(
      loadWalkingRecord("week", range, "#4a9a8a", vi.fn()),
    ).rejects.toThrow("Reload the extension and open a new tab.");
  });
});
