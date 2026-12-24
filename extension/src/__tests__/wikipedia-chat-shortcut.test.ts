// ABOUTME: Tests the "/" chat shortcut on Wikipedia with the real site wiring.
// ABOUTME: "/" opens the chat from the page but stays a plain slash while writing anywhere.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import browser from "webextension-polyfill";
import { initWikipedia } from "../custom-sites/wikipedia";
import { registerExtensionShadowRoot } from "../features/extensionPageUi";

const presence = {
  setMyPresence: () => {},
  getPresences: () => new Map(),
  onPresenceChange: (
    _channel: string,
    callback: (p: Map<string, unknown>) => void,
  ) => {
    callback(new Map());
    return () => {};
  },
  getMyIdentity: () => ({
    publicKey: "me",
    playerStyle: { colorPalette: ["#4a9a8a"] },
  }),
};

function pressSlash(target: HTMLElement): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "/",
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

const chatPanel = () => document.getElementById("wewere-chat-panel-host");

describe("Wikipedia chat shortcut", () => {
  let cleanup: () => void;

  beforeEach(async () => {
    vi.mocked(browser.runtime.sendMessage).mockResolvedValue({
      handle: "Sea otter",
    });
    cleanup = await initWikipedia({
      presence: presence as any,
      createPageData: (() => ({
        getData: () => ({}),
        setData: () => {},
        onUpdate: () => () => {},
        destroy: () => {},
      })) as any,
      createPresenceRoom: undefined as any,
      savedData: Promise.resolve(),
      cursorClient: null,
      playerColor: "#4a9a8a",
    });
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
  });

  it("opens the chat when pressed on the page", () => {
    expect(pressSlash(document.body).defaultPrevented).toBe(true);
    expect(chatPanel()).not.toBeNull();
  });

  it("types a slash in a note written inside another extension shadow root", () => {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "closed" });
    const note = document.createElement("textarea");
    shadow.append(note);
    document.body.append(host);
    const unregister = registerExtensionShadowRoot(host, shadow);
    note.focus();

    expect(pressSlash(note).defaultPrevented).toBe(false);
    expect(chatPanel()).toBeNull();
    unregister();
  });
});
