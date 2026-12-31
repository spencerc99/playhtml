// ABOUTME: Tests for ChatManager — ring buffer, send/throttle, profanity block, presence wiring.
// ABOUTME: Uses a fake PresenceAPI to drive onPresenceChange callbacks deterministically.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import browser from "webextension-polyfill";
import type { PresenceAPI, PresenceView } from "@playhtml/common";
import { ChatManager } from "../features/ChatManager";

const NOW = 1_800_000_000_000;

let emitHandleChange: (handle: string) => void = () => {};

function setupHandleMessages(handle = "TestHandle"): void {
  vi.mocked(browser.runtime.sendMessage).mockImplementation((message: any) => {
    if (message.type === "REROLL_WIKIPEDIA_HANDLE") {
      return Promise.resolve({ handle: "Rerolled Name" });
    }
    if (message.type === "SET_WIKIPEDIA_HANDLE") {
      return Promise.resolve({ handle: message.title });
    }
    return Promise.resolve({ handle });
  });
  let listener:
    | ((
        changes: Record<string, { newValue?: unknown }>,
        areaName: string,
      ) => void)
    | null = null;
  vi.mocked(browser.storage.onChanged.addListener).mockImplementation(
    (nextListener: any) => {
      listener = nextListener;
    },
  );
  emitHandleChange = (nextHandle) => {
    listener?.({ wiki_chat_handle: { newValue: nextHandle } }, "local");
  };
}

function makeFakePresence(
  initialPresences: Map<string, PresenceView> = new Map(),
): {
  api: PresenceAPI;
  /** An update about people who were already on the page. */
  emit: (presences: Map<string, PresenceView>) => void;
  /** An update that is the first we hear of these people. */
  meet: (presences: Map<string, PresenceView>) => void;
  getLastSent: () => unknown;
} {
  let chatChangeCb: ((p: Map<string, PresenceView>) => void) | null = null;
  let anyChangeCb: ((p: Map<string, PresenceView>) => void) | null = null;
  let lastSent: unknown = null;
  const meet = (p: Map<string, PresenceView>) => {
    anyChangeCb?.(p);
    chatChangeCb?.(p);
  };
  const myIdentity = {
    publicKey: "self",
    playerStyle: { colorPalette: ["#c4724e"] },
  } as any;
  const api: PresenceAPI = {
    setMyPresence: (channel, data) => {
      if (channel === "chat") {
        lastSent = data;
        // Mimic Y.js awareness: setLocalStateField fires listeners synchronously.
        // This is what caused the dedupe-before-optimistic-append bug.
        const ownView: PresenceView = {
          playerIdentity: {
            publicKey: "self",
            playerStyle: { colorPalette: ["#c4724e"] },
          } as any,
          cursor: null,
          isMe: true,
          chat: data,
        } as PresenceView;
        meet(new Map([["self", ownView]]));
      }
    },
    getPresences: () => new Map(),
    onPresenceChange: (channel, cb) => {
      if (channel === "*") anyChangeCb = cb;
      if (channel === "chat") chatChangeCb = cb;
      // Mirror the real API: replay the current snapshot on subscribe.
      cb(initialPresences);
      return () => {};
    },
    getMyIdentity: () => myIdentity,
  };
  return {
    api,
    meet,
    emit: (p) => {
      anyChangeCb?.(p);
      vi.setSystemTime(Date.now() + 1_000);
      meet(p);
    },
    getLastSent: () => lastSent,
  };
}

function peerView(pid: string, color: string, chat: unknown): PresenceView {
  return {
    playerIdentity: {
      publicKey: pid,
      playerStyle: { colorPalette: [color] },
    } as any,
    cursor: null,
    isMe: false,
    chat,
  } as PresenceView;
}

describe("ChatManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupHandleMessages();
    vi.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("starts with empty state and loads handle on init", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    expect(mgr.getState().messages).toEqual([]);
    expect(mgr.getState().handle).toBe("TestHandle");
    expect(mgr.getState().articleTitle).toBe("Octopus");
    expect(mgr.getState().isOpen).toBe(false);
    expect(mgr.getState().unread).toBe(false);
    mgr.destroy();
  });

  it("updates an open tab when another tab changes the handle", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();

    emitHandleChange("Shared Name");

    expect(mgr.getState().handle).toBe("Shared Name");
    mgr.destroy();
  });

  it("does not overwrite a rename that arrives during initialization", async () => {
    let resolveInitialHandle!: (value: unknown) => void;
    vi.mocked(browser.runtime.sendMessage).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveInitialHandle = resolve;
        }),
    );
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");

    const initializing = mgr.init();
    emitHandleChange("Shared Name");
    resolveInitialHandle({ handle: "Stale Name" });
    await initializing;

    expect(mgr.getState().handle).toBe("Shared Name");
    mgr.destroy();
  });

  it("receives and sends messages while my chat name is still on its way", () => {
    vi.mocked(browser.runtime.sendMessage).mockImplementation(
      () => new Promise(() => {}),
    );
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    void mgr.init();
    mgr.send("hello");
    expect((fake.getLastSent() as any).text).toBe("hello");
    fake.emit(
      new Map([
        [
          "peer-1",
          peerView("peer-1", "#1144ff", {
            id: "m1",
            text: "hi",
            ts: Date.now(),
            name: "Ada",
          }),
        ],
      ]),
    );
    expect(mgr.getState().messages.map((m) => m.text)).toEqual(["hello", "hi"]);
    mgr.destroy();
  });

  it("send broadcasts via setMyPresence and appends locally", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    mgr.send("hello world");
    const sent = fake.getLastSent() as any;
    expect(sent.text).toBe("hello world");
    expect(sent.name).toBe("TestHandle");
    expect(typeof sent.id).toBe("string");
    expect(typeof sent.ts).toBe("number");
    expect(mgr.getState().messages).toHaveLength(1);
    expect(mgr.getState().messages[0].text).toBe("hello world");
    mgr.destroy();
  });

  it("send blocks profanity and surfaces an error", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    const ok = mgr.send("oh shit");
    expect(ok).toBe(false);
    expect(fake.getLastSent()).toBeNull();
    expect(mgr.getState().sendError).toBeTruthy();
    expect(mgr.getState().messages).toHaveLength(0);
    mgr.destroy();
  });

  it("send silently no-ops on empty/whitespace", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    expect(mgr.send("")).toBe(false);
    expect(mgr.send("   ")).toBe(false);
    expect(mgr.send("\n\t")).toBe(false);
    expect(fake.getLastSent()).toBeNull();
    expect(mgr.getState().sendError).toBeFalsy();
    mgr.destroy();
  });

  it("send caps at 400 chars (truncates)", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    const long = "a".repeat(500);
    mgr.send(long);
    const sent = fake.getLastSent() as any;
    expect(sent.text.length).toBe(400);
    mgr.destroy();
  });

  it("sends messages typed faster than the throttle together", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    expect(mgr.send("yes")).toBe(true);
    expect(mgr.send("ok")).toBe(true);
    expect((fake.getLastSent() as any).text).toBe("yes");
    vi.advanceTimersByTime(500);
    const sent = fake.getLastSent() as any;
    expect(sent.text).toBe("ok");
    expect(sent.earlier.map((m: any) => m.text)).toEqual(["yes"]);
    expect(mgr.getState().messages.map((m) => m.text)).toEqual(["yes", "ok"]);
    mgr.destroy();
  });

  it("shows messages missed while disconnected, in order and once", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    const msg = (n: number) => ({
      id: `m${n}`,
      text: `line ${n}`,
      ts: NOW + n,
      name: "Peer",
    });
    const holds = (chat: unknown) =>
      fake.emit(new Map([["peer-pk", peerView("peer-pk", "#4a9a8a", chat)]]));

    holds(msg(1));
    holds({ ...msg(4), earlier: [msg(1), msg(2), msg(3)] });
    expect(mgr.getState().messages.map((m) => m.text)).toEqual([
      "line 1",
      "line 2",
      "line 3",
      "line 4",
    ]);
    expect(mgr.getState().messages[3]).not.toHaveProperty("earlier");
    mgr.destroy();
  });

  it("does not show a late joiner the earlier messages either", async () => {
    const old = {
      id: "m2",
      text: "two",
      ts: NOW + 2,
      name: "P",
      earlier: [{ id: "m1", text: "one", ts: NOW + 1, name: "P" }],
    };
    const fake = makeFakePresence(new Map([["p", peerView("p", "#aaa", old)]]));
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    fake.emit(
      new Map([
        [
          "p",
          peerView("p", "#aaa", {
            id: "m3",
            text: "three",
            ts: NOW + 3,
            name: "P",
            earlier: [old.earlier[0], { ...old, earlier: undefined }],
          }),
        ],
      ]),
    );
    expect(mgr.getState().messages.map((m) => m.text)).toEqual(["three"]);
    mgr.destroy();
  });

  it("takes messages out of presence two minutes after the last one", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    mgr.send("one");
    vi.advanceTimersByTime(90_000);
    mgr.send("two");
    vi.advanceTimersByTime(90_000);
    mgr.send("three");
    expect((fake.getLastSent() as any).earlier.map((m: any) => m.text)).toEqual(
      ["two"],
    );
    vi.advanceTimersByTime(119_000);
    expect(fake.getLastSent()).not.toBeNull();
    vi.advanceTimersByTime(1_000);
    expect(fake.getLastSent()).toBeNull();
    expect(mgr.getState().messages).toHaveLength(3);
    mgr.destroy();
  });

  it("does not leave a message in presence when the page is left", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    mgr.send("one");
    mgr.destroy();
    expect(fake.getLastSent()).toBeNull();
  });

  it("still sends a waiting message when the page is left", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    mgr.send("one");
    mgr.send("bye");
    mgr.destroy();
    expect((fake.getLastSent() as any).text).toBe("bye");
  });

  it("keeps the broadcast under the presence size limit", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    for (let i = 0; i < 8; i++) {
      mgr.send("日".repeat(400));
      vi.advanceTimersByTime(500);
    }
    const bytes = new TextEncoder().encode(
      JSON.stringify({ at: Date.now(), value: fake.getLastSent() }),
    ).byteLength;
    expect(bytes).toBeLessThanOrEqual(4096);
    expect((fake.getLastSent() as any).earlier.length).toBeGreaterThan(0);
    mgr.destroy();
  });

  it("receives peer messages via onPresenceChange and dedupes by id", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    const msg = { id: "m1", text: "hi", ts: NOW + 1000, name: "Peer One" };
    fake.emit(new Map([["peer-pk", peerView("peer-pk", "#4a9a8a", msg)]]));
    fake.emit(new Map([["peer-pk", peerView("peer-pk", "#4a9a8a", msg)]]));
    expect(mgr.getState().messages.filter((m) => m.id === "m1")).toHaveLength(
      1,
    );
    mgr.destroy();
  });

  it("ignores the subscribe-time replay snapshot (live-session only)", async () => {
    // A late joiner subscribes and the presence API replays the current
    // snapshot — peers' latest messages. We must NOT seed the panel from it
    // (presence can't represent coherent history). Panel stays empty until a
    // fresh message arrives.
    const preExisting = new Map<string, PresenceView>([
      [
        "peer-a",
        peerView("peer-a", "#4a9a8a", {
          id: "old-a",
          text: "earlier",
          ts: NOW + 1,
          name: "A",
        }),
      ],
      [
        "peer-b",
        peerView("peer-b", "#d4b85c", {
          id: "old-b",
          text: "also earlier",
          ts: NOW + 2,
          name: "B",
        }),
      ],
    ]);
    const fake = makeFakePresence(preExisting);
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    // Nothing from the replay should be in the panel.
    expect(mgr.getState().messages).toHaveLength(0);
    expect(mgr.getState().unread).toBe(false);

    // A genuinely new message after we joined DOES appear.
    fake.emit(
      new Map([
        [
          "peer-a",
          peerView("peer-a", "#4a9a8a", {
            id: "new-a",
            text: "live now",
            ts: NOW + 3,
            name: "A",
          }),
        ],
      ]),
    );
    expect(mgr.getState().messages).toHaveLength(1);
    expect(mgr.getState().messages[0].text).toBe("live now");

    // And a peer re-broadcasting one of the pre-existing (already-seen) ids
    // is NOT re-appended.
    fake.emit(
      new Map([
        [
          "peer-a",
          peerView("peer-a", "#4a9a8a", {
            id: "old-a",
            text: "earlier",
            ts: NOW + 1,
            name: "A",
          }),
        ],
      ]),
    );
    expect(mgr.getState().messages).toHaveLength(1);
    mgr.destroy();
  });

  it("treats what people hold when presence first connects as old", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    const holds = (id: string) =>
      new Map([
        [
          "p",
          // From someone whose clock is a minute slow.
          peerView("p", "#4a9a8a", {
            id,
            text: id,
            ts: Date.now() - 60_000,
            name: "P",
          }),
        ],
      ]);

    // Reconnecting announces the person first, then what they hold.
    fake.meet(new Map([["p", peerView("p", "#4a9a8a", undefined)]]));
    vi.advanceTimersByTime(100);
    fake.meet(holds("before I came"));
    expect(mgr.getState().messages).toEqual([]);
    expect(mgr.getState().unread).toBe(false);

    vi.advanceTimersByTime(1_000);
    fake.meet(holds("live"));
    expect(mgr.getState().messages.map((m) => m.text)).toEqual(["live"]);
    mgr.destroy();
  });

  it("shows what someone says right after we meet", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    const holds = (id: string, ts: number) =>
      new Map([
        ["p", peerView("p", "#4a9a8a", { id, text: id, ts, name: "P" })],
      ]);

    fake.meet(holds("before I came", Date.now() - 5_000));
    vi.advanceTimersByTime(300);
    fake.meet(holds("hello", Date.now()));
    expect(mgr.getState().messages.map((m) => m.text)).toEqual(["hello"]);
    expect(mgr.getState().unread).toBe(true);
    mgr.destroy();
  });

  it("sets unread when a peer message arrives and panel is closed", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    expect(mgr.getState().isOpen).toBe(false);
    fake.emit(
      new Map([
        [
          "peer-pk",
          peerView("peer-pk", "#4a9a8a", {
            id: "m1",
            text: "hi",
            ts: NOW + 1,
            name: "P",
          }),
        ],
      ]),
    );
    expect(mgr.getState().unread).toBe(true);
    mgr.toggle();
    expect(mgr.getState().isOpen).toBe(true);
    expect(mgr.getState().unread).toBe(false);
    mgr.destroy();
  });

  it("openOrFocus opens when closed and bumps focusNonce", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    expect(mgr.getState().isOpen).toBe(false);
    const before = mgr.getState().focusNonce;
    mgr.openOrFocus();
    expect(mgr.getState().isOpen).toBe(true);
    expect(mgr.getState().focusNonce).toBe(before + 1);
    mgr.destroy();
  });

  it("openOrFocus does NOT close an open panel — only bumps focusNonce", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    mgr.toggle(); // open
    expect(mgr.getState().isOpen).toBe(true);
    const before = mgr.getState().focusNonce;
    mgr.openOrFocus();
    expect(mgr.getState().isOpen).toBe(true); // stays open
    expect(mgr.getState().focusNonce).toBe(before + 1);
    mgr.destroy();
  });

  it("useCurrentPage adopts the current article as the handle", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus", "Octopus");
    await mgr.init();
    await mgr.useCurrentPage();
    expect(mgr.getState().handle).toBe("Octopus");
    mgr.destroy();
  });

  it("useCurrentPage is a no-op when not on an article (currentArticleName null)", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Wikipedia home", null);
    await mgr.init();
    const before = mgr.getState().handle;
    await mgr.useCurrentPage();
    expect(mgr.getState().handle).toBe(before);
    mgr.destroy();
  });

  it("ring-buffer caps total messages at 50", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    for (let i = 0; i < 60; i++) {
      fake.emit(
        new Map([
          [
            `peer-${i}`,
            peerView(`peer-${i}`, "#aaa", {
              id: `m${i}`,
              text: "x",
              ts: NOW + i,
              name: "P",
            }),
          ],
        ]),
      );
    }
    expect(mgr.getState().messages.length).toBe(50);
    expect(mgr.getState().messages[0].id).toBe("m10");
    expect(mgr.getState().messages[49].id).toBe("m59");
    mgr.destroy();
  });

  it("does not bring back a quiet person's old message after it scrolls out", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    const quiet = peerView("quiet", "#aaa", {
      id: "q1",
      text: "hi",
      ts: NOW + 1,
      name: "Q",
    });
    fake.emit(new Map([["quiet", quiet]]));
    for (let i = 0; i < 52; i++) {
      fake.emit(
        new Map([
          ["quiet", quiet],
          [
            "busy",
            peerView("busy", "#bbb", {
              id: `m${i}`,
              text: "x",
              ts: NOW + i,
              name: "B",
            }),
          ],
        ]),
      );
    }
    expect(mgr.getState().messages).toHaveLength(50);
    expect(mgr.getState().messages.some((m) => m.id === "q1")).toBe(false);
    mgr.destroy();
  });

  it("subscribe notifies on state changes and unsubscribe stops notifications", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    const seen: number[] = [];
    const unsub = mgr.subscribe(() =>
      seen.push(mgr.getState().messages.length),
    );
    mgr.send("a");
    expect(seen.at(-1)).toBe(1);
    unsub();
    mgr.send("b");
    vi.advanceTimersByTime(1000);
    mgr.send("c");
    expect(seen.at(-1)).toBe(1);
    mgr.destroy();
  });

  it("reroll updates handle and notifies", async () => {
    const fake = makeFakePresence();
    const mgr = new ChatManager(fake.api, "Octopus");
    await mgr.init();
    await mgr.reroll();
    expect(mgr.getState().handle).toBe("Rerolled Name");
    mgr.destroy();
  });
});
