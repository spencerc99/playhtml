// ABOUTME: End-to-end tests for playhtml.handleNavigation — room switch
// ABOUTME: detection, playhtml:navigated dispatch, and fire-when-cursors-disabled.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { getYjsDoc, syncedStore } from "@syncedstore/core";
import * as Y from "yjs";
import { elementHandlers, playhtml, resetPlayHTML } from "../index";

describe("playhtml.handleNavigation", () => {
  beforeEach(async () => {
    try { await resetPlayHTML(); } catch {}
    document.body.innerHTML = "";
    localStorage.clear();
    (globalThis as any).PLAYHTML_TEST_PROVIDERS = [];
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
    delete (window as any).playhtml;
    delete document.documentElement.dataset.playhtml;
    document.head.querySelectorAll("link[href*='playhtml']").forEach((n) => n.remove());
    document.querySelectorAll("#playhtml-cursor-styles").forEach((n) => n.remove());
  });

  it("no-ops when not initialized", async () => {
    await expect(playhtml.handleNavigation()).resolves.toBeUndefined();
  });

  it("dispatches playhtml:navigated with current room", async () => {
    await playhtml.init({ host: "http://localhost:1999", room: "/test-room" } as any);

    const listener = vi.fn();
    document.addEventListener("playhtml:navigated", listener as EventListener);

    await playhtml.handleNavigation();

    expect(listener).toHaveBeenCalled();
    const evt = listener.mock.calls[0][0] as CustomEvent;
    expect(evt.detail.room).toBeTruthy();

    document.removeEventListener("playhtml:navigated", listener as EventListener);
  });

  it("dispatches playhtml:navigated even when cursors are disabled", async () => {
    await playhtml.init({
      host: "http://localhost:1999",
      room: "/no-cursors",
      cursors: { enabled: false },
    } as any);

    const listener = vi.fn();
    document.addEventListener("playhtml:navigated", listener as EventListener);

    await playhtml.handleNavigation();

    expect(listener).toHaveBeenCalled();
    document.removeEventListener("playhtml:navigated", listener as EventListener);
  });

  it("does not throw when called with unchanged URL", async () => {
    document.body.innerHTML = `<div id="test-el" can-move>test</div>`;
    await playhtml.init({ host: "http://localhost:1999", room: "/same" } as any);

    await expect(playhtml.handleNavigation()).resolves.toBeUndefined();
    expect(document.getElementById("test-el")).toBeTruthy();
  });

  // Helper: init at `from`, navigate to `to`, return the two emitted room IDs.
  async function roomsAcrossNav(
    from: string,
    to: string,
    initOptions: any = {},
  ): Promise<{ before: string; after: string }> {
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", from);
      await playhtml.init({ host: "http://localhost:1999", ...initOptions });

      const listener = vi.fn();
      document.addEventListener("playhtml:navigated", listener as EventListener);

      // Capture current room via an initial nav trigger (no URL change yet)
      await playhtml.handleNavigation();
      const before = (listener.mock.calls[0][0] as CustomEvent).detail.room;

      history.replaceState(null, "", to);
      await playhtml.handleNavigation();
      const after = (
        listener.mock.calls[listener.mock.calls.length - 1][0] as CustomEvent
      ).detail.room;

      document.removeEventListener(
        "playhtml:navigated",
        listener as EventListener,
      );
      return { before, after };
    } finally {
      history.replaceState(null, "", origPath);
    }
  }

  it("re-derives default room from pathname on navigation", async () => {
    const { before, after } = await roomsAcrossNav("/page-a", "/page-b");
    expect(before).toContain("page-a");
    expect(after).toContain("page-b");
    expect(before).not.toEqual(after);
  });

  it("ignores query params by default (includeSearch: false)", async () => {
    const { before, after } = await roomsAcrossNav("/same?x=1", "/same?x=2");
    expect(before).toEqual(after);
  });

  it("includes query params in room when defaultRoomOptions.includeSearch is true", async () => {
    const { before, after } = await roomsAcrossNav("/same?x=1", "/same?x=2", {
      defaultRoomOptions: { includeSearch: true },
    });
    expect(before).not.toEqual(after);
    expect(before).toContain("x%3D1");
    expect(after).toContain("x%3D2");
  });

  it("ignores hash changes", async () => {
    const { before, after } = await roomsAcrossNav("/h#one", "/h#two");
    expect(before).toEqual(after);
  });

  it("keeps static explicit room stable across navigation", async () => {
    const { before, after } = await roomsAcrossNav("/a", "/b", {
      room: "my-app-room",
    });
    expect(before).toEqual(after);
    expect(before).toContain("my-app-room");
  });

  it("recomputes a function explicit room on navigation", async () => {
    // A function room is re-invoked on each nav, so a path-derived room follows
    // the URL — unlike a static string, which stays fixed.
    const { before, after } = await roomsAcrossNav("/a", "/b", {
      room: () => `wwo${window.location.pathname}`,
    });
    expect(before).toContain("wwo");
    expect(before).toContain("a");
    expect(after).toContain("b");
    expect(before).not.toEqual(after);
  });

  it("keeps the first explicit room when a later init passes a different room", async () => {
    const origPath = window.location.pathname + window.location.search;
    // The conflicting second init() warns; capture it so test output stays clean.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      history.replaceState(null, "", "/");
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/",
      } as any);
      const before = playhtml.roomId;

      history.replaceState(null, "", "/about");
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/about",
      } as any);

      expect(playhtml.roomId).toEqual(before);
      expect(playhtml.roomId).toContain("%2F");
      expect(playhtml.roomId).not.toContain("%2Fabout");
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      history.replaceState(null, "", origPath);
    }
  });

  it("keeps the active explicit room when a later init has no room option", async () => {
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/about");
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/about",
      } as any);
      const before = playhtml.roomId;

      history.replaceState(null, "", "/support");
      await playhtml.init({} as any);
      await playhtml.handleNavigation();

      expect(playhtml.roomId).toEqual(before);
      expect(playhtml.roomId).toContain("%2Fabout");
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("locks cursor config to the first init; a later conflicting init is ignored", async () => {
    // Config is first-declaration-wins for ALL options uniformly — cursors are
    // not special. To enable cursors when you can't put a single init at the
    // top, declare them up front (here, the first init / or playhtml.configure).
    // A later init that disagrees warns and is ignored.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/cursors-toggle",
        cursors: { enabled: false },
      } as any);
      expect(playhtml.cursorClient).toBeNull();

      await playhtml.init({
        host: "http://localhost:1999",
        cursors: { enabled: true },
      } as any);

      // Locked to the first declaration (cursors off) — later enable ignored.
      expect(playhtml.cursorClient).toBeNull();
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps cursor options from the first init when a later init disables cursors", async () => {
    // The conflicting second init() warns; capture it so test output stays clean.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/cursors-toggle-off",
        cursors: { enabled: true },
      } as any);
      expect(playhtml.cursorClient).not.toBeNull();

      await playhtml.init({
        host: "http://localhost:1999",
        cursors: { enabled: false },
      } as any);

      expect(playhtml.cursorClient).not.toBeNull();
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("strips filename extension from pathname when deriving default room", async () => {
    const { before, after } = await roomsAcrossNav(
      "/page.html",
      "/page",
    );
    // `/page.html` and `/page` should resolve to the same room — extension stripped.
    expect(before).toEqual(after);
  });

  it("does not duplicate elementHandlers on elements that survive navigation", async () => {
    // Regression test for ba1ee0c. Before that fix, runHandleNavigation
    // flushed the Map unconditionally and setupElements re-registered every
    // connected DOM node, attaching a second listener set on already-wired
    // elements. This is observable as Map.size growing per-nav.
    document.body.innerHTML = `<div id="survivor" can-move style="width:10px;height:10px;">x</div>`;
    await playhtml.init({ host: "http://localhost:1999", room: "/stay" } as any);

    const sizeBefore = elementHandlers.get("can-move")?.size ?? 0;
    expect(sizeBefore).toBe(1);

    await playhtml.handleNavigation();
    await playhtml.handleNavigation();
    await playhtml.handleNavigation();

    const sizeAfter = elementHandlers.get("can-move")?.size ?? 0;
    expect(sizeAfter).toBe(1);

    // The handler should still point at the live DOM node.
    const handler = elementHandlers.get("can-move")?.get("survivor");
    expect(handler).toBeTruthy();
    expect((handler as any).element).toBe(document.getElementById("survivor"));
  });

  it("drops handlers for elements removed from the DOM during navigation", async () => {
    document.body.innerHTML = `<div id="doomed" can-move style="width:10px;height:10px;">x</div>`;
    await playhtml.init({ host: "http://localhost:1999", room: "/drop" } as any);
    expect(elementHandlers.get("can-move")?.has("doomed")).toBe(true);

    // Simulate a body-swap that removes the element from the DOM.
    document.body.innerHTML = "";
    await playhtml.handleNavigation();

    expect(elementHandlers.get("can-move")?.has("doomed")).toBe(false);
  });

  it("does not carry page-data into the next room on navigation", async () => {
    // Page data is room-scoped: a channel's contents written in room /a must
    // NOT survive into room /b. The doc is reused across room rebuilds, so
    // without an explicit reset the old room's page-data would persist in the
    // doc and sync into the new room. Tested at the local-doc layer (no socket).
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/room-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const channelA = playhtml.createPageData("notes", { items: [] as string[] });
      channelA.setData({ items: ["from-a"] });
      await new Promise((r) => queueMicrotask(r));
      expect(channelA.getData()).toEqual({ items: ["from-a"] });

      // Navigate to a different room.
      history.replaceState(null, "", "/room-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      // A channel opened in room /b must start from its default, not /a's data.
      const channelB = playhtml.createPageData("notes", { items: [] as string[] });
      expect(channelB.getData()).toEqual({ items: [] });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("keeps a surviving page-data handle usable after a room change", async () => {
    // A consumer that holds a channel handle across an SPA route change must
    // still be able to read/write it — the room-change reset clears the DATA
    // but must not orphan the handle's proxy (which would make setData throw).
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/survive-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const channel = playhtml.createPageData("counter", { n: 0 });
      channel.setData({ n: 1 });
      await new Promise((r) => queueMicrotask(r));

      history.replaceState(null, "", "/survive-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      // Same handle, after nav: reads the cleared default, and writing works.
      expect(channel.getData()).toEqual({ n: 0 });
      expect(() => channel.setData({ n: 5 })).not.toThrow();
      await new Promise((r) => queueMicrotask(r));
      expect(channel.getData()).toEqual({ n: 5 });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("keeps notifying a surviving handle's onUpdate after a room change", async () => {
    // A handle that registered onUpdate and survives a room change must keep
    // receiving updates: when its proxy is re-acquired on the next setData, the
    // deep observer has to be re-attached, or notifications go silently dead.
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/notify-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const channel = playhtml.createPageData("live", { n: 0 });
      const updates: any[] = [];
      channel.onUpdate((d) => updates.push(d));

      history.replaceState(null, "", "/notify-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      // Writing through the surviving handle must still notify its listener.
      channel.setData({ n: 7 });
      await new Promise((r) => queueMicrotask(r));
      expect(updates).toContainEqual({ n: 7 });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("a surviving handle reads its default after a room change (acts like a fresh page)", async () => {
    // After a room change every channel must behave as if freshly opened in the
    // new room: getData returns the handle's DEFAULT, not the old room's data
    // and not a bare empty object.
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/fresh-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const channel = playhtml.createPageData("doc", { title: "untitled", n: 0 });
      channel.setData({ title: "hello", n: 3 });
      await new Promise((r) => queueMicrotask(r));
      expect(channel.getData()).toEqual({ title: "hello", n: 3 });

      history.replaceState(null, "", "/fresh-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      expect(channel.getData()).toEqual({ title: "untitled", n: 0 });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("delivers a remote update to a listen-only surviving handle after a room change", async () => {
    // A handle that only listens (never writes) after the room change must
    // still receive updates — its observer must be live, not waiting for a
    // local setData to revive it. We simulate a 'remote' update by writing
    // through a SECOND handle on the same channel.
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/remote-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const listener = playhtml.createPageData("feed", { items: [] as string[] });
      const seen: any[] = [];
      listener.onUpdate((d) => seen.push(d));

      history.replaceState(null, "", "/remote-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      // Another handle writes (stands in for a remote peer). The listen-only
      // handle must be notified without having written anything itself.
      const writer = playhtml.createPageData("feed", { items: [] as string[] });
      writer.setData({ items: ["hi"] });
      await new Promise((r) => queueMicrotask(r));

      expect(seen).toContainEqual({ items: ["hi"] });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("a stale handle's destroy after a room change does not break a reopened channel", async () => {
    // After nav, code often re-creates its channel. Destroying the OLD handle
    // (e.g. in a cleanup) must not tear down the freshly reopened same-name
    // channel's listeners/observer/proxy.
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/stale-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const oldHandle = playhtml.createPageData("shared", { v: "a" });
      await new Promise((r) => queueMicrotask(r));

      history.replaceState(null, "", "/stale-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      // Reopen the same channel name in the new room, then destroy the old one.
      const newHandle = playhtml.createPageData("shared", { v: "default" });
      const updates: any[] = [];
      newHandle.onUpdate((d) => updates.push(d));
      oldHandle.destroy();

      // The reopened channel must still be live: its writes apply and notify.
      newHandle.setData({ v: "b" });
      await new Promise((r) => queueMicrotask(r));
      expect(newHandle.getData()).toEqual({ v: "b" });
      expect(updates).toContainEqual({ v: "b" });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("cleans up presence transports on destroy and allows re-init", async () => {
    // A second init must create fresh transport subscriptions rather than
    // retaining listeners or sockets owned by the destroyed instance.
    await playhtml.init({
      host: "http://localhost:1999",
      room: "/room-a",
    } as any);
    await resetPlayHTML();

    await playhtml.init({
      host: "http://localhost:1999",
      room: "/room-a",
    } as any);
    await expect(resetPlayHTML()).resolves.toBeUndefined();
  });

  // ============================================================
  // "Acts like a fresh page": after a room change, page data must behave
  // exactly as if the new page had loaded and run its own init. These assert
  // the holistic property, not just individual surviving-handle behaviors.
  // ============================================================

  it("a channel opened AFTER navigation behaves like a fresh page-load init", async () => {
    // The real model: the new page's code calls createPageData itself. A
    // channel opened after the room change must be fully live — reads default,
    // writes, and notifies — identical to opening it on a first page load, with
    // no residue from the previous room.
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/after-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const before = playhtml.createPageData("doc", { text: "" });
      before.setData({ text: "from-a" });
      await new Promise((r) => queueMicrotask(r));

      history.replaceState(null, "", "/after-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      // Brand-new handle opened on the "new page" — not the surviving one.
      const fresh = playhtml.createPageData("doc", { text: "default" });
      const updates: any[] = [];
      fresh.onUpdate((d) => updates.push(d));

      // Reads the default (no /after-a residue), writes apply, listener fires.
      expect(fresh.getData()).toEqual({ text: "default" });
      fresh.setData({ text: "from-b" });
      await new Promise((r) => queueMicrotask(r));
      expect(fresh.getData()).toEqual({ text: "from-b" });
      expect(updates).toContainEqual({ text: "from-b" });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("does not leak page-data back to the original room on a round trip (A→B→A)", async () => {
    // Core isolation guarantee: writing in room B must not bleed into room A.
    // Returning to A shows A's original data, and B's value is gone from A.
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/trip-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const ch = playhtml.createPageData("note", { v: "" });
      ch.setData({ v: "alpha" });
      await new Promise((r) => queueMicrotask(r));

      history.replaceState(null, "", "/trip-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));
      // In B, the channel starts from default; write a B-only value.
      expect(playhtml.createPageData("note", { v: "" }).getData()).toEqual({ v: "" });
      playhtml.createPageData("note", { v: "" }).setData({ v: "beta" });
      await new Promise((r) => queueMicrotask(r));

      history.replaceState(null, "", "/trip-a");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));
      // Back in A: the doc was re-inited on each room change (discard, not
      // delete), so neither B's "beta" nor a stale "alpha" bleeds in — the
      // channel reads its default. Crucially the reset never deleted from the
      // original room's doc (which would have synced a tombstone back and
      // destroyed A's persisted data — the P1 data-loss bug we removed).
      expect(playhtml.createPageData("note", { v: "" }).getData()).toEqual({
        v: "",
      });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("does NOT reset data on same-room navigation (preserves #85 persistence)", async () => {
    // The reset only happens on a ROOM change. Navigating within the same room
    // (e.g. a hash change, or an explicit static room) must preserve page data —
    // this is the persist-across-route behavior #85 added for element data.
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/stayroom#one");
      // Static explicit room → same room regardless of path/hash.
      await playhtml.init({ host: "http://localhost:1999", room: "fixed" } as any);

      const ch = playhtml.createPageData("keep", { v: "" });
      ch.setData({ v: "persisted" });
      await new Promise((r) => queueMicrotask(r));

      // Navigate (hash change) — room is unchanged, so NO reset.
      history.replaceState(null, "", "/stayroom#two");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      // Data survives the same-room navigation.
      expect(ch.getData()).toEqual({ v: "persisted" });
      expect(playhtml.createPageData("keep", { v: "" }).getData()).toEqual({
        v: "persisted",
      });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("resets multiple page-data channels together on a room change", async () => {
    // A real page has several channels; all of them must reset on nav, not just
    // the first one iterated.
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/multi-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const a = playhtml.createPageData("a", { v: 0 });
      const b = playhtml.createPageData("b", { v: 0 });
      const c = playhtml.createPageData("c", { v: 0 });
      a.setData({ v: 1 });
      b.setData({ v: 2 });
      c.setData({ v: 3 });
      await new Promise((r) => queueMicrotask(r));

      history.replaceState(null, "", "/multi-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      // Every channel is back to its default in the new room.
      expect(a.getData()).toEqual({ v: 0 });
      expect(b.getData()).toEqual({ v: 0 });
      expect(c.getData()).toEqual({ v: 0 });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("resets connected element handler data on a room change", async () => {
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/element-a");
      document.body.innerHTML = `<div id="counter" can-play>count</div>`;
      const element = document.getElementById("counter") as HTMLElement & {
        defaultData: { count: number };
        updateElement: (event: { data: { count: number } }) => void;
      };
      element.defaultData = { count: 0 };
      element.updateElement = ({ data }) => {
        element.dataset.count = String(data.count);
      };

      await playhtml.init({ host: "http://localhost:1999" } as any);
      const handler = elementHandlers.get("can-play")?.get("counter");
      expect(handler).toBeTruthy();
      handler?.setData({ count: 7 });
      await new Promise((r) => queueMicrotask(r));
      expect(handler?.data).toEqual({ count: 7 });
      expect(element.dataset.count).toBe("7");

      history.replaceState(null, "", "/element-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      expect(handler?.data).toEqual({ count: 0 });
      expect(element.dataset.count).toBe("0");
    } finally {
      document.body.innerHTML = "";
      history.replaceState(null, "", origPath);
    }
  });

  it("handles server room-reset by reconnecting the current room without a page reload", async () => {
    const origPath = window.location.pathname + window.location.search;
    const providers = ((globalThis as any).PLAYHTML_TEST_PROVIDERS = []);
    try {
      history.replaceState(null, "", "/server-reset");
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/server-reset",
      } as any);

      const room = playhtml.roomId;
      const page = playhtml.createPageData("p", { v: 0 });
      page.setData({ v: 9 });
      await new Promise((r) => queueMicrotask(r));
      expect(page.getData()).toEqual({ v: 9 });

      const providerBefore = providers[providers.length - 1];
      expect(providerBefore).toBeTruthy();

      providerBefore.emit(
        "custom-message",
        JSON.stringify({ type: "room-reset", resetEpoch: 12345 }),
      );
      await new Promise((r) => queueMicrotask(r));
      await new Promise((r) => queueMicrotask(r));

      expect(localStorage.getItem(`playhtml_resetEpoch_${room}`)).toBe("12345");
      expect(providers.length).toBeGreaterThan(1);
      expect(playhtml.roomId).toBe(room);
      expect(page.getData()).toEqual({ v: 0 });
    } finally {
      history.replaceState(null, "", origPath);
      localStorage.clear();
    }
  });

  it("drops the old provider before storing the new epoch on room-reset", async () => {
    const origPath = window.location.pathname + window.location.search;
    const providers = ((globalThis as any).PLAYHTML_TEST_PROVIDERS = []);
    try {
      history.replaceState(null, "", "/server-reset-race");
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/server-reset-race",
      } as any);

      const providerBefore = providers[providers.length - 1];
      let epochSeenAtTeardown: string | null | undefined;
      const destroy = providerBefore.destroy.bind(providerBefore);
      providerBefore.destroy = () => {
        if (epochSeenAtTeardown === undefined) {
          epochSeenAtTeardown =
            providerBefore.options.params().clientResetEpoch;
        }
        destroy();
      };

      providerBefore.emit(
        "custom-message",
        JSON.stringify({ type: "room-reset", resetEpoch: 4242 }),
      );

      // Synchronously, with no await: the old provider (and its pre-reset
      // doc) is gone before any reconnect could carry the new epoch.
      expect(epochSeenAtTeardown).toBeNull();
      await new Promise((r) => queueMicrotask(r));
      await new Promise((r) => queueMicrotask(r));
      const providerAfter = providers[providers.length - 1];
      expect(providerAfter).not.toBe(providerBefore);
      expect(providerAfter.options.params().clientResetEpoch).toBe("4242");
    } finally {
      history.replaceState(null, "", origPath);
      localStorage.clear();
    }
  });

  it("remembers a reset-epoch notice without reconnecting and sends it on reconnect", async () => {
    const origPath = window.location.pathname + window.location.search;
    const providers = ((globalThis as any).PLAYHTML_TEST_PROVIDERS = []);
    try {
      history.replaceState(null, "", "/server-epoch-notice");
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/server-epoch-notice",
      } as any);

      const room = playhtml.roomId;
      const page = playhtml.createPageData("p", { v: 0 });
      page.setData({ v: 4 });
      await new Promise((r) => queueMicrotask(r));

      const provider = providers[providers.length - 1];
      const providerCount = providers.length;
      provider.emit(
        "custom-message",
        JSON.stringify({ type: "reset-epoch", resetEpoch: 555 }),
      );
      await new Promise((r) => queueMicrotask(r));

      expect(providers.length).toBe(providerCount);
      expect(page.getData()).toEqual({ v: 4 });
      expect(localStorage.getItem(`playhtml_resetEpoch_${room}`)).toBe("555");
      expect(provider.options.params().clientResetEpoch).toBe("555");
    } finally {
      history.replaceState(null, "", origPath);
      localStorage.clear();
    }
  });

  it("ignores a reset epoch another tab stores after this page connected", async () => {
    const origPath = window.location.pathname + window.location.search;
    const providers = ((globalThis as any).PLAYHTML_TEST_PROVIDERS = []);
    try {
      history.replaceState(null, "", "/server-epoch-other-tab");
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/server-epoch-other-tab",
      } as any);

      const room = playhtml.roomId;
      const page = playhtml.createPageData("p", { v: 0 });
      page.setData({ v: 3 });
      await new Promise((r) => queueMicrotask(r));

      // Another tab handled a room-reset this page missed. This page still
      // holds pre-reset history, so it must reconnect with the epoch it had,
      // letting the server hold it and send room-reset.
      localStorage.setItem(`playhtml_resetEpoch_${room}`, "999");

      const provider = providers[providers.length - 1];
      expect(provider.options.params().clientResetEpoch).toBeNull();

      provider.emit(
        "custom-message",
        JSON.stringify({ type: "room-reset", resetEpoch: 999 }),
      );
      await new Promise((r) => queueMicrotask(r));
      await new Promise((r) => queueMicrotask(r));

      const providerAfter = providers[providers.length - 1];
      expect(providerAfter).not.toBe(provider);
      expect(providerAfter.options.params().clientResetEpoch).toBe("999");
    } finally {
      history.replaceState(null, "", origPath);
      localStorage.clear();
    }
  });

  it("reconnects with the reset epoch when localStorage writes fail", async () => {
    const origPath = window.location.pathname + window.location.search;
    const providers = ((globalThis as any).PLAYHTML_TEST_PROVIDERS = []);
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      history.replaceState(null, "", "/server-reset-no-storage");
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/server-reset-no-storage",
      } as any);

      const providerBefore = providers[providers.length - 1];
      providerBefore.emit(
        "custom-message",
        JSON.stringify({ type: "room-reset", resetEpoch: 777 }),
      );
      await new Promise((r) => queueMicrotask(r));
      await new Promise((r) => queueMicrotask(r));

      const providerAfter = providers[providers.length - 1];
      expect(providerAfter).not.toBe(providerBefore);
      expect(providerAfter.options.params().clientResetEpoch).toBe("777");
      expect(consoleWarn).toHaveBeenCalledWith(
        "[PLAYHTML] Could not store the room reset epoch",
        expect.any(Error),
      );
    } finally {
      setItem.mockRestore();
      consoleWarn.mockRestore();
      history.replaceState(null, "", origPath);
      localStorage.clear();
    }
  });

  it("runs another reconnect when a newer server reset arrives during reconnect", async () => {
    const origPath = window.location.pathname + window.location.search;
    const providers = ((globalThis as any).PLAYHTML_TEST_PROVIDERS = []);
    try {
      history.replaceState(null, "", "/server-reset-overlap");
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/server-reset-overlap",
      } as any);

      const room = playhtml.roomId;
      const page = playhtml.createPageData("p", { v: 0 });
      page.setData({ v: 9 });
      await new Promise((r) => queueMicrotask(r));

      const providerBefore = providers[providers.length - 1];
      (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = true;
      providerBefore.emit(
        "custom-message",
        JSON.stringify({ type: "room-reset", resetEpoch: 100 }),
      );
      await new Promise((r) => queueMicrotask(r));

      const reconnectingProvider = providers[providers.length - 1];
      expect(reconnectingProvider).not.toBe(providerBefore);
      reconnectingProvider.emit(
        "custom-message",
        JSON.stringify({ type: "room-reset", resetEpoch: 101 }),
      );
      await new Promise((r) => queueMicrotask(r));
      expect(localStorage.getItem(`playhtml_resetEpoch_${room}`)).toBe("101");

      reconnectingProvider.emit("sync", true);
      await new Promise((r) => queueMicrotask(r));
      await new Promise((r) => queueMicrotask(r));

      expect(providers.length).toBe(3);
      providers[providers.length - 1].emit("sync", true);
      await new Promise((r) => queueMicrotask(r));
      await new Promise((r) => queueMicrotask(r));

      expect(page.getData()).toEqual({ v: 0 });
    } finally {
      (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
      history.replaceState(null, "", origPath);
      localStorage.clear();
    }
  });

  it("allows another reset attempt after a reconnect never syncs", async () => {
    const origPath = window.location.pathname + window.location.search;
    const providers = ((globalThis as any).PLAYHTML_TEST_PROVIDERS = []);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    vi.useFakeTimers();

    try {
      history.replaceState(null, "", "/server-reset-timeout");
      await playhtml.init({
        host: "http://localhost:1999",
        room: "/server-reset-timeout",
      } as any);

      const providerBefore = providers[providers.length - 1];
      (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = true;
      providerBefore.emit(
        "custom-message",
        JSON.stringify({ type: "room-reset", resetEpoch: 200 }),
      );
      await new Promise((r) => queueMicrotask(r));

      expect(providers.length).toBe(2);
      const timedOutProvider = providers[providers.length - 1];

      await vi.advanceTimersByTimeAsync(6000);
      await new Promise((r) => queueMicrotask(r));

      timedOutProvider.emit(
        "custom-message",
        JSON.stringify({ type: "room-reset", resetEpoch: 201 }),
      );
      await new Promise((r) => queueMicrotask(r));

      expect(providers.length).toBe(3);
    } finally {
      vi.useRealTimers();
      consoleError.mockRestore();
      (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
      history.replaceState(null, "", origPath);
      localStorage.clear();
    }
  });

  it("resets page data while keeping connected elements registered across navigation", async () => {
    // Page-data reset must not disturb element registration: an element that
    // survives the navigation keeps its handler, and page data still resets.
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/coexist-a");
      document.body.innerHTML = `<div id="el" can-move style="width:10px;height:10px;">x</div>`;
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const page = playhtml.createPageData("p", { v: 0 });
      page.setData({ v: 9 });
      await new Promise((r) => queueMicrotask(r));
      expect(elementHandlers.get("can-move")?.has("el")).toBe(true);

      history.replaceState(null, "", "/coexist-b");
      await playhtml.handleNavigation();
      await new Promise((r) => queueMicrotask(r));

      // Page data reset…
      expect(page.getData()).toEqual({ v: 0 });
      // …and the still-connected element keeps its handler.
      expect(elementHandlers.get("can-move")?.has("el")).toBe(true);
    } finally {
      document.body.innerHTML = "";
      history.replaceState(null, "", origPath);
    }
  });

  it("does not accumulate duplicate update notifications across repeated navigation", async () => {
    // Navigating A→B→A→B must not leave behind extra observers/listeners that
    // make a single write notify multiple times (the page-data analog of the
    // elementHandlers dedup guard).
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/dup-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);

      const ch = playhtml.createPageData("k", { n: 0 });
      const updates: any[] = [];
      ch.onUpdate((d) => updates.push(d));

      for (const path of ["/dup-b", "/dup-a", "/dup-b"]) {
        history.replaceState(null, "", path);
        await playhtml.handleNavigation();
        await new Promise((r) => queueMicrotask(r));
      }

      updates.length = 0; // ignore any reset-time notifications
      ch.setData({ n: 5 });
      await new Promise((r) => queueMicrotask(r));

      // Exactly one notification for the one write — no duplicates.
      expect(updates.filter((u) => u.n === 5)).toHaveLength(1);
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("switches rooms when the page navigates before the first sync", async () => {
    const origPath = window.location.pathname + window.location.search;
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = true;
    try {
      history.replaceState(null, "", "/early-a");
      const init = playhtml.init({ host: "http://localhost:1999" } as any);
      await new Promise((r) => setTimeout(r, 0));

      history.replaceState(null, "", "/early-b");
      const navigated = playhtml.handleNavigation();
      const providers = (globalThis as any).PLAYHTML_TEST_PROVIDERS;
      expect(providers).toHaveLength(2);
      providers[1].emit("sync", true);
      await Promise.all([init, navigated]);

      expect(playhtml.roomId).toContain("early-b");
      expect(playhtml.isLoading).toBe(false);
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("keeps elements loading when the page navigates within a room before its first sync", async () => {
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = true;
    document.body.innerHTML = `<div id="el" can-move></div>`;
    const init = playhtml.init({ host: "http://localhost:1999", room: "/fixed" } as any);
    await new Promise((r) => setTimeout(r, 0));

    const navigated = playhtml.handleNavigation();
    await new Promise((r) => setTimeout(r, 0));
    expect(document.getElementById("el")!.getAttribute("aria-busy")).toBe("true");

    (globalThis as any).PLAYHTML_TEST_PROVIDERS[0].emit("sync", true);
    await Promise.all([init, navigated]);
    expect(document.getElementById("el")!.hasAttribute("aria-busy")).toBe(false);
  });

  it.each([
    ["the same room", "/stuck-a#two"],
    ["another room that never syncs", "/stuck-b"],
  ])("moves on to a new room while a navigation to %s is still waiting", async (_, firstUrl) => {
    const origPath = window.location.pathname + window.location.search;
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = true;
    try {
      history.replaceState(null, "", "/stuck-a");
      const init = playhtml.init({ host: "http://localhost:1999" } as any);
      await new Promise((r) => setTimeout(r, 0));

      history.replaceState(null, "", firstUrl);
      const first = playhtml.handleNavigation();
      await new Promise((r) => setTimeout(r, 0));

      history.replaceState(null, "", "/healthy");
      const second = playhtml.handleNavigation();
      await new Promise((r) => setTimeout(r, 0));
      expect(playhtml.roomId).toContain("healthy");

      (globalThis as any).PLAYHTML_TEST_PROVIDERS.at(-1).emit("sync", true);
      await Promise.all([init, first, second]);
      expect(playhtml.isLoading).toBe(false);
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("holds a page-data write made while the next room loads until that room syncs", async () => {
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/hold-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);
      const hits = playhtml.createPageData("hits", { n: 0 });

      (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = true;
      history.replaceState(null, "", "/hold-b");
      const navigated = playhtml.handleNavigation();
      hits.setData((draft) => {
        draft.n += 1;
      });
      // Nothing may be written before the room's own data arrives.
      expect(playhtml.syncedStore["__page__"]).toBeUndefined();

      const provider = (globalThis as any).PLAYHTML_TEST_PROVIDERS.at(-1);
      const saved = syncedStore<{ play: Record<string, Record<string, unknown>> }>({ play: {} });
      saved.play["__page__"] = { hits: { n: 7 }, guestbook: { names: ["ann"] } };
      Y.applyUpdate(provider.doc, Y.encodeStateAsUpdate(getYjsDoc(saved)), provider);
      provider.emit("sync", true);
      await navigated;

      expect(hits.getData()).toEqual({ n: 8 });
      expect(playhtml.syncedStore["__page__"]).toEqual({
        hits: { n: 8 },
        guestbook: { names: ["ann"] },
      });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("keeps a held page-data write when the page leaves a loading room and comes straight back", async () => {
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/bounce-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);
      const hits = playhtml.createPageData("bounce-hits", { n: 0 });

      (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = true;
      history.replaceState(null, "", "/bounce-b");
      const first = playhtml.handleNavigation();
      await new Promise((r) => setTimeout(r, 0));
      hits.setData({ n: 5 });

      history.replaceState(null, "", "/bounce-c");
      const second = playhtml.handleNavigation();
      history.replaceState(null, "", "/bounce-b");
      const third = playhtml.handleNavigation();
      await new Promise((r) => setTimeout(r, 0));

      (globalThis as any).PLAYHTML_TEST_PROVIDERS.at(-1).emit("sync", true);
      await Promise.all([first, second, third]);
      expect(playhtml.roomId).toContain("bounce-b");
      expect(hits.getData()).toEqual({ n: 5 });
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("tells a surviving page-data handle its default when the next room has no value", async () => {
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/default-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);
      const hits = playhtml.createPageData("shown-hits", { n: 0 });
      let shown = -1;
      hits.onUpdate((data) => {
        shown = data.n;
      });
      hits.setData({ n: 5 });
      await new Promise((r) => queueMicrotask(r));
      expect(shown).toBe(5);

      history.replaceState(null, "", "/default-b");
      await playhtml.handleNavigation();
      expect(shown).toBe(0);

      // Another visitor saves the channel for the first time in this room.
      const provider = (globalThis as any).PLAYHTML_TEST_PROVIDERS.at(-1);
      const peer = syncedStore<{ play: Record<string, Record<string, unknown>> }>({ play: {} });
      peer.play["__page__"] = { "shown-hits": { n: 9 } };
      Y.applyUpdate(provider.doc, Y.encodeStateAsUpdate(getYjsDoc(peer)), provider);
      await new Promise((r) => queueMicrotask(r));
      expect(shown).toBe(9);
    } finally {
      history.replaceState(null, "", origPath);
    }
  });

  it("does not seed an element whose id was hashed for a room the page has left", async () => {
    const origPath = window.location.pathname + window.location.search;
    try {
      history.replaceState(null, "", "/hash-a");
      await playhtml.init({ host: "http://localhost:1999" } as any);
      const element = document.createElement("div");
      element.setAttribute("can-move", "");
      document.body.appendChild(element);
      const setup = playhtml.setupPlayElementForTag(element, "can-move");

      (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = true;
      history.replaceState(null, "", "/hash-b");
      const navigated = playhtml.handleNavigation();
      await setup;
      expect(playhtml.syncedStore["can-move"]).toBeUndefined();

      (globalThis as any).PLAYHTML_TEST_PROVIDERS.at(-1).emit("sync", true);
      await navigated;
      await vi.waitFor(() =>
        expect(elementHandlers.get("can-move")?.has(element.id)).toBe(true),
      );
    } finally {
      history.replaceState(null, "", origPath);
    }
  });
});
