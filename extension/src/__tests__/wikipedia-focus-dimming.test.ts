// ABOUTME: Tests which people look away on Wikipedia, from the focus their tabs report.
// ABOUTME: Someone with a second, background tab open must not be dimmed while they read.

import type { PresenceView } from "@playhtml/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWikipedia } from "../custom-sites/wikipedia";

vi.mock("webextension-polyfill", () => ({
  default: {
    storage: {
      local: { get: vi.fn().mockResolvedValue({}), set: vi.fn() },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: {
      sendMessage: async () => ({ success: true, handle: "Octopus" }),
    },
  },
}));

async function setup() {
  const listeners = new Map<
    string,
    (views: Map<string, PresenceView>) => void
  >();
  const setMyPresence = vi.fn();
  let getCursorStyle: (
    presence: unknown,
  ) => Record<string, string> = () => ({});
  const presence = {
    setMyPresence,
    getPresences: () => new Map(),
    getMyIdentity: () => ({
      publicKey: "me",
      playerStyle: { colorPalette: ["#4a9a8a"] },
    }),
    onPresenceChange: (channel: string, callback: any) => {
      if (!listeners.has(channel)) listeners.set(channel, callback);
      return () => {};
    },
  };
  const channel = {
    getData: () => ({ links: {}, totalClicks: 0 }),
    setData: vi.fn(),
    onUpdate: () => () => {},
    destroy: vi.fn(),
  };
  const cleanup = await initWikipedia({
    createPageData: () => channel,
    createPresenceRoom: undefined,
    savedData: Promise.resolve(),
    presence,
    playerColor: "#4a9a8a",
    cursorClient: {
      configure: (options: any) => {
        if (options.getCursorStyle) getCursorStyle = options.getCursorStyle;
      },
      refreshCursorStyles: vi.fn(),
      onCursorPresencesChange: () => () => {},
      getCursorPresences: () => new Map(),
    },
  } as any);
  const styleFor = (view: Record<string, unknown>) => {
    const views = new Map([["peer", view as unknown as PresenceView]]);
    listeners.get("focused")!(views);
    listeners.get("active")?.(views);
    return getCursorStyle({ playerIdentity: { publicKey: "peer" } });
  };
  return { cleanup, setMyPresence, styleFor };
}

describe("dimming people who look away", () => {
  afterEach(() => vi.restoreAllMocks());

  it("dims someone only when none of their tabs is in use", async () => {
    const { cleanup, styleFor } = await setup();

    expect(styleFor({ focused: false })).toHaveProperty("opacity", "0.3");
    expect(styleFor({ focused: false, active: true })).toEqual({});
    expect(styleFor({ focused: true })).toEqual({});
    cleanup();
  });

  it("marks only the tab in use as active", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { cleanup, setMyPresence } = await setup();
    expect(setMyPresence).toHaveBeenCalledWith("active", true);

    hasFocus.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    expect(setMyPresence).toHaveBeenCalledWith("focused", false);
    expect(setMyPresence).toHaveBeenCalledWith("active", null);
    cleanup();
  });
});
