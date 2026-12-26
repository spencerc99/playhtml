// ABOUTME: Tests for the background-owned Wikipedia article-name storage.
// ABOUTME: Covers persistence, filtering, rerolls, and concurrent tab initialization.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import browser from "webextension-polyfill";
import { getOrCreateHandle as requestWikipediaHandle } from "../features/chat-handle";
import {
  getOrCreateWikipediaHandle,
  rerollWikipediaHandle,
  setWikipediaHandle,
  _resetWikipediaHandleForTest,
} from "../storage/wikipediaHandle";

const STORAGE_KEY = "wiki_chat_handle";

function setupStorage(): { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  vi.mocked(browser.storage.local.get).mockImplementation((keys: any) => {
    if (typeof keys === "string")
      return Promise.resolve({ [keys]: data[keys] });
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      keys.forEach((k) => {
        out[k] = data[k];
      });
      return Promise.resolve(out);
    }
    return Promise.resolve({ ...data });
  });
  vi.mocked(browser.storage.local.set).mockImplementation((items: any) => {
    Object.assign(data, items);
    return Promise.resolve();
  });
  return { data };
}

function mockFetchOnce(title: string) {
  return vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ title }),
  } as Response);
}

describe("chat-handle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupStorage();
    _resetWikipediaHandleForTest();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns stored handle if present", async () => {
    const { data } = setupStorage();
    data[STORAGE_KEY] = "Tundra Swan";
    _resetWikipediaHandleForTest();
    const handle = await getOrCreateWikipediaHandle();
    expect(handle).toBe("Tundra Swan");
  });

  it("rolls a new handle on miss and persists it", async () => {
    globalThis.fetch = mockFetchOnce("Pyotr Stolypin") as typeof fetch;
    const handle = await getOrCreateWikipediaHandle();
    expect(handle).toBe("Pyotr Stolypin");
    expect(browser.storage.local.set).toHaveBeenCalledWith({
      [STORAGE_KEY]: "Pyotr Stolypin",
    });
  });

  it("retries on profane rolls and returns a clean one", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ title: "Shit Article" }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ title: "Octopus" }),
      } as Response);
    globalThis.fetch = fetchMock as typeof fetch;
    const handle = await getOrCreateWikipediaHandle();
    expect(handle).toBe("Octopus");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to Anonymous after 5 profane rolls", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ title: "shit" }),
    } as Response);
    globalThis.fetch = fetchMock as typeof fetch;
    const handle = await getOrCreateWikipediaHandle();
    expect(handle).toBe("Anonymous");
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("falls back to Anonymous on network failure", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error("net down")) as typeof fetch;
    const handle = await getOrCreateWikipediaHandle();
    expect(handle).toBe("Anonymous");
  });

  it("rerollHandle ignores stored value and refetches", async () => {
    const { data } = setupStorage();
    data[STORAGE_KEY] = "Old Name";
    _resetWikipediaHandleForTest();
    globalThis.fetch = mockFetchOnce("New Name") as typeof fetch;
    const handle = await rerollWikipediaHandle();
    expect(handle).toBe("New Name");
    expect(browser.storage.local.set).toHaveBeenCalledWith({
      [STORAGE_KEY]: "New Name",
    });
  });

  it("keeps the current name when a reroll gets nothing from Wikipedia", async () => {
    const { data } = setupStorage();
    data[STORAGE_KEY] = "Sea otter";
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({
        ok: false,
        status: 429,
      } as Response) as typeof fetch;

    await expect(rerollWikipediaHandle()).resolves.toBe("Sea otter");
    expect(data[STORAGE_KEY]).toBe("Sea otter");
  });

  it("tries for a name again on the next visit after a failed first roll", async () => {
    const { data } = setupStorage();
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error("net down")) as typeof fetch;
    await expect(getOrCreateWikipediaHandle()).resolves.toBe("Anonymous");

    globalThis.fetch = mockFetchOnce("Sea otter") as typeof fetch;
    await expect(getOrCreateWikipediaHandle()).resolves.toBe("Sea otter");
    expect(data[STORAGE_KEY]).toBe("Sea otter");
  });

  it("creates one name when multiple tabs initialize together", async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const first = getOrCreateWikipediaHandle();
    const second = getOrCreateWikipediaHandle();

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    resolveFetch({
      ok: true,
      json: () => Promise.resolve({ title: "Stable Name" }),
    } as Response);

    await expect(Promise.all([first, second])).resolves.toEqual([
      "Stable Name",
      "Stable Name",
    ]);
  });

  it("handles a missing title without rejecting", async () => {
    globalThis.fetch = mockFetchOnce("Fallback Name") as typeof fetch;

    await expect(setWikipediaHandle(undefined)).resolves.toBe("Fallback Name");
  });

  it("surfaces background storage errors to the caller", async () => {
    vi.mocked(browser.runtime.sendMessage).mockResolvedValue({
      error: "Storage unavailable",
    });

    await expect(requestWikipediaHandle()).rejects.toThrow(
      "Storage unavailable",
    );
  });
});
