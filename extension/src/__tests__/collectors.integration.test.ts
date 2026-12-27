// ABOUTME: Integration tests for the full collector pipeline with CollectorManager.
// ABOUTME: Tests collector coordination, event buffering, and upload flow end-to-end.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CollectorManager } from "../collectors/CollectorManager";
import { CursorCollector } from "../collectors/CursorCollector";
import { KeyboardCollector } from "../collectors/KeyboardCollector";
import { NavigationCollector } from "../collectors/NavigationCollector";
import { ViewportCollector } from "../collectors/ViewportCollector";
import { EventBuffer } from "../storage/EventBuffer";
import {
  advanceTime,
  createTestElement,
  simulateClick,
  simulateMouseMove,
  simulateScroll,
} from "./test-utils";
import browser from "webextension-polyfill";

// Mock the storage module
vi.mock("../storage/sync", () => ({
  uploadEvents: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../storage/participant", () => ({
  requestSessionId: vi.fn().mockResolvedValue("test-sid"),
  getTimezone: vi.fn().mockReturnValue("America/New_York"),
}));

const publicIdentity = {
  publicKey: "test-pid",
  playerStyle: { colorPalette: ["#4a9a8a"] },
};

describe("Collector Integration", () => {
  let manager: CollectorManager;
  let storageData: Record<string, any>;

  beforeEach(() => {
    vi.useFakeTimers();
    storageData = {};

    // Mock browser.storage.local
    vi.mocked(browser.storage.local.get).mockImplementation((keys) => {
      let result: Record<string, any> = {};
      if (Array.isArray(keys)) {
        keys.forEach((key) => {
          result[key] = storageData[key];
        });
      } else if (typeof keys === "string") {
        result[keys] = storageData[keys];
      } else {
        result = { ...storageData };
      }
      return Promise.resolve(result);
    });

    vi.mocked(browser.storage.local.set).mockImplementation((items) => {
      Object.assign(storageData, items);
      return Promise.resolve();
    });

    vi.mocked(browser.runtime.sendMessage).mockImplementation((message) => {
      if ((message as { type?: string }).type === "GET_PUBLIC_PLAYER_IDENTITY") {
        return Promise.resolve(publicIdentity);
      }
      if ((message as { type?: string }).type === "STORE_EVENTS") {
        return Promise.resolve({ success: true });
      }
      return Promise.resolve({});
    });

    manager = new CollectorManager();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe("collector registration", () => {
    it("registers multiple collectors", () => {
      const cursorCollector = new CursorCollector();
      const navigationCollector = new NavigationCollector();
      const viewportCollector = new ViewportCollector();

      manager.registerCollector(cursorCollector);
      manager.registerCollector(navigationCollector);
      manager.registerCollector(viewportCollector);

      const statuses = manager.getCollectorStatuses();
      expect(statuses).toHaveLength(3);
      expect(statuses.map((s) => s.type)).toContain("cursor");
      expect(statuses.map((s) => s.type)).toContain("navigation");
      expect(statuses.map((s) => s.type)).toContain("viewport");
    });

    it("retrieves registered collector by type", () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);

      const retrieved = manager.getCollector("cursor");
      expect(retrieved).toBe(cursorCollector);
    });

    it("returns undefined for unregistered collector", () => {
      const retrieved = manager.getCollector("cursor");
      expect(retrieved).toBeUndefined();
    });
  });

  describe("site turned off", () => {
    it("starts nothing when the site is off before init, and keeps saved modes", async () => {
      storageData.collection_mode_cursor = "shared";
      storageData.collection_mode_navigation = "local";
      const cursorCollector = new CursorCollector();
      const navigationCollector = new NavigationCollector();
      manager.registerCollector(cursorCollector);
      manager.registerCollector(navigationCollector);

      await manager.setSiteLevel("off");
      await manager.init();

      expect(cursorCollector.isEnabled()).toBe(false);
      expect(navigationCollector.isEnabled()).toBe(false);
      expect(storageData).toEqual({
        collection_mode_cursor: "shared",
        collection_mode_navigation: "local",
      });

      // A mode change made elsewhere is saved but does not start collection here.
      await manager.enableCollector("cursor");
      expect(cursorCollector.isEnabled()).toBe(false);

      await manager.setSiteLevel("everyone");
      expect(cursorCollector.isEnabled()).toBe(true);
      expect(navigationCollector.isEnabled()).toBe(true);
    });

    it("stops running collectors when the site is turned off", async () => {
      storageData.collection_mode_cursor = "shared";
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);
      await manager.init();
      expect(cursorCollector.isEnabled()).toBe(true);

      await manager.setSiteLevel("off");
      expect(cursorCollector.isEnabled()).toBe(false);
      expect(storageData).toEqual({ collection_mode_cursor: "shared" });
    });

    it("stops everything when the site is turned off while starting", async () => {
      storageData.collection_mode_cursor = "shared";
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);

      const starting = manager.init();
      await manager.setSiteLevel("off");
      await starting;

      expect(cursorCollector.isEnabled()).toBe(false);
    });
  });

  describe("starting", () => {
    it("starts nothing before the person has finished setup", async () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);
      await manager.init();
      expect(cursorCollector.isEnabled()).toBe(false);
      expect(storageData).toEqual({});
    });

    it("follows the saved mode over an old switch another tab wrote", async () => {
      storageData.collection_mode_keyboard = "off";
      storageData.collection_enabled_collectors = { keyboard: true };
      const keyboardCollector = new KeyboardCollector();
      manager.registerCollector(keyboardCollector);
      await manager.init();
      expect(keyboardCollector.isEnabled()).toBe(false);
    });
  });

  describe("what stays on this device", () => {
    const click = async () =>
      simulateClick(100, 100, 50, 0, createTestElement("button"));

    it("settles each event by the choices at the time it was collected", async () => {
      storageData.collection_mode_cursor = "local";
      manager.registerCollector(new CursorCollector());
      await manager.init();
      const addEvent = vi.spyOn(manager.getEventBuffer(), "addEvent");

      await click();
      await manager.setMode("cursor", "shared");
      await click();
      await manager.setSiteLevel("just-me");
      await click();
      await manager.setSiteLevel("everyone");
      await click();
      await vi.advanceTimersByTimeAsync(0);

      expect(
        addEvent.mock.calls
          .filter(([event]) => (event.data as { event: string }).event === "click")
          .map(([, options]) => options?.keepLocal),
      ).toEqual([true, false, true, false]);
    });

    it("keeps a word typed before sharing was turned on", async () => {
      storageData.collection_mode_keyboard = "local";
      manager.registerCollector(new KeyboardCollector());
      (browser.storage as any).onChanged = {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      };
      vi.spyOn(window, "getComputedStyle").mockReturnValue({
        backgroundColor: "rgb(255, 255, 255)",
      } as CSSStyleDeclaration);
      await manager.init();
      const input = createTestElement("input", { id: "note" }) as HTMLInputElement;
      input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
      input.value = "private";
      input.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertText",
          data: "private",
        }),
      );
      const addEvent = vi.spyOn(manager.getEventBuffer(), "addEvent");

      await manager.setMode("keyboard", "shared");
      await vi.advanceTimersByTimeAsync(0);

      expect(addEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: "keyboard" }),
        { keepLocal: true },
      );
      vi.mocked(window.getComputedStyle).mockRestore();
    });
  });

  describe("enable/disable collectors", () => {
    it("enables a collector independently", async () => {
      const cursorCollector = new CursorCollector();
      const navigationCollector = new NavigationCollector();

      manager.registerCollector(cursorCollector);
      manager.registerCollector(navigationCollector);

      await manager.enableCollector("cursor");

      expect(cursorCollector.isEnabled()).toBe(true);
      expect(navigationCollector.isEnabled()).toBe(false);
    });

    it("disables a collector independently", async () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);

      await manager.enableCollector("cursor");
      expect(cursorCollector.isEnabled()).toBe(true);

      await manager.disableCollector("cursor");
      expect(cursorCollector.isEnabled()).toBe(false);
    });

    it("saves enabled state to storage", async () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);

      await manager.enableCollector("cursor");

      expect(browser.storage.local.set).toHaveBeenCalled();
      const call = vi.mocked(browser.storage.local.set).mock.calls[0][0];
      expect(call["collection_enabled_collectors"]?.cursor).toBe(true);
    });

    it("loads enabled state from storage on init", async () => {
      // Pre-populate storage
      storageData["collection_enabled_collectors"] = {
        cursor: true,
        navigation: false,
      };

      const cursorCollector = new CursorCollector();
      const navigationCollector = new NavigationCollector();

      manager.registerCollector(cursorCollector);
      manager.registerCollector(navigationCollector);

      await manager.init();

      expect(cursorCollector.isEnabled()).toBe(true);
      expect(navigationCollector.isEnabled()).toBe(false);
    });
  });

  describe("event emission to buffer", () => {
    it("routes events from collectors to EventBuffer", async () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);

      await manager.enableCollector("cursor");

      // Mock EventBuffer methods
      const eventBuffer = manager.getEventBuffer();
      const createEventSpy = vi.spyOn(eventBuffer, "createEvent");
      const addEventSpy = vi.spyOn(eventBuffer, "addEvent");

      // Trigger event
      simulateMouseMove(100, 100);
      await advanceTime(250);

      // Event should be created and added to buffer
      expect(createEventSpy).toHaveBeenCalled();
      expect(addEventSpy).toHaveBeenCalled();

      createEventSpy.mockRestore();
      addEventSpy.mockRestore();
    });

    it("collects again after a pause, also when turned off and on meanwhile", async () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);
      const createEvent = vi.spyOn(manager.getEventBuffer(), "createEvent");
      await manager.setMode("cursor", "local");

      manager.pauseAll();
      await manager.setMode("cursor", "off");
      manager.resumeAll();
      await manager.setMode("cursor", "local");
      simulateMouseMove(100, 100);
      await advanceTime(250);
      expect(createEvent).toHaveBeenCalled();

      createEvent.mockClear();
      await manager.setMode("cursor", "off");
      manager.pauseAll();
      await manager.setMode("cursor", "local");
      simulateMouseMove(300, 300);
      await advanceTime(250);
      expect(createEvent).not.toHaveBeenCalled();
    });

    it("creates events with correct type and data", async () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);

      await manager.enableCollector("cursor");

      const eventBuffer = manager.getEventBuffer();
      const createEventSpy = vi.spyOn(eventBuffer, "createEvent");

      simulateMouseMove(100, 100);
      await advanceTime(250);

      expect(createEventSpy).toHaveBeenCalledWith(
        "cursor",
        expect.objectContaining({
          x: expect.any(Number),
          y: expect.any(Number),
        })
      );

      createEventSpy.mockRestore();
    });

    it("handles events from multiple collectors", async () => {
      const cursorCollector = new CursorCollector();
      const navigationCollector = new NavigationCollector();
      const viewportCollector = new ViewportCollector();

      manager.registerCollector(cursorCollector);
      manager.registerCollector(navigationCollector);
      manager.registerCollector(viewportCollector);

      await manager.enableCollector("cursor");
      await manager.enableCollector("navigation");
      await manager.enableCollector("viewport");

      const eventBuffer = manager.getEventBuffer();
      const addEventSpy = vi.spyOn(eventBuffer, "addEvent");

      // Trigger events from different collectors
      simulateMouseMove(100, 100);
      window.dispatchEvent(new Event("focus"));
      simulateScroll(0, 100);

      await advanceTime(250);

      // Should have events from multiple collectors
      expect(addEventSpy).toHaveBeenCalled();
      const calls = addEventSpy.mock.calls;
      expect(calls.length).toBeGreaterThan(0);

      addEventSpy.mockRestore();
    });
  });

  describe("collector statuses", () => {
    it("returns status for all registered collectors", () => {
      const cursorCollector = new CursorCollector();
      const navigationCollector = new NavigationCollector();

      manager.registerCollector(cursorCollector);
      manager.registerCollector(navigationCollector);

      const statuses = manager.getCollectorStatuses();
      expect(statuses).toHaveLength(2);

      const cursorStatus = statuses.find((s) => s.type === "cursor");
      expect(cursorStatus).toBeDefined();
      expect(cursorStatus?.description).toBe(cursorCollector.description);
      expect(cursorStatus?.enabled).toBe(false);
    });

    it("reflects enabled state in statuses", async () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);

      let statuses = manager.getCollectorStatuses();
      expect(statuses[0].enabled).toBe(false);

      await manager.enableCollector("cursor");

      statuses = manager.getCollectorStatuses();
      expect(statuses[0].enabled).toBe(true);
    });
  });

  describe("event buffer integration", () => {
    it("provides access to EventBuffer", () => {
      const eventBuffer = manager.getEventBuffer();
      expect(eventBuffer).toBeInstanceOf(EventBuffer);
    });

    it("can flush events manually", async () => {
      const eventBuffer = manager.getEventBuffer();
      const flushSpy = vi.spyOn(eventBuffer, "flushBatch");

      await manager.flushEvents();

      expect(flushSpy).toHaveBeenCalled();
      flushSpy.mockRestore();
    });

    it("flushes queued events when the page unloads", async () => {
      const eventBuffer = manager.getEventBuffer();
      const flushSpy = vi.spyOn(eventBuffer, "manualFlush");

      await manager.flushAll();

      expect(flushSpy).toHaveBeenCalled();
      flushSpy.mockRestore();
    });

    it("stores cursor clicks when the page unloads", async () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);
      vi.mocked(browser.runtime.sendMessage).mockImplementation((message) => {
        if ((message as { type?: string }).type === "GET_PUBLIC_PLAYER_IDENTITY") {
          return Promise.resolve(publicIdentity);
        }
        return Promise.resolve({ success: true });
      });

      await manager.setMode("cursor", "shared");

      const target = createTestElement("button", { id: "stop-click-target" });
      await simulateClick(100, 100, 50, 0, target);
      await manager.flushAll();

      expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
        type: "STORE_EVENTS",
        events: [
          expect.objectContaining({
            type: "cursor",
            data: expect.objectContaining({
              event: "click",
              quantity: 1,
              t: "#stop-click-target",
            }),
            uploaded: false,
          }),
        ],
      });
    });
  });

  describe("leaving the page", () => {
    it("keeps collecting after a flush, since the page may stay", async () => {
      storageData.collection_mode_cursor = "shared";
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);
      await manager.init();

      await manager.flushAll();

      expect(cursorCollector.isEnabled()).toBe(true);
    });

    it("starts again with the settings as they are when the page comes back", async () => {
      storageData.collection_mode_cursor = "shared";
      storageData.collection_mode_navigation = "shared";
      const cursorCollector = new CursorCollector();
      const navigationCollector = new NavigationCollector();
      manager.registerCollector(cursorCollector);
      manager.registerCollector(navigationCollector);
      await manager.init();
      await manager.stopAll();
      expect(cursorCollector.isEnabled()).toBe(false);

      storageData.collection_mode_navigation = "off";
      await manager.resume("everyone");
      expect(cursorCollector.isEnabled()).toBe(true);
      expect(navigationCollector.isEnabled()).toBe(false);

      await manager.stopAll();
      await manager.resume("off");
      expect(cursorCollector.isEnabled()).toBe(false);
    });
  });

  it("collects again after being turned off while paused", async () => {
    const cursorCollector = new CursorCollector();
    manager.registerCollector(cursorCollector);
    await manager.enableCollector("cursor");

    manager.pauseAll();
    await manager.disableCollector("cursor");
    manager.resumeAll();
    await manager.enableCollector("cursor");

    const addSpy = vi.spyOn(manager.getEventBuffer(), "addEvent");
    const target = createTestElement("button", { id: "resumed-target" });
    await simulateClick(100, 100, 50, 0, target);
    await cursorCollector.waitForPendingEvents();

    expect(addSpy).toHaveBeenCalled();
  });

  it("keeps collecting when the page survives beforeunload", async () => {
    // A download link, a mail link, "Stay on page", and the back/forward
    // cache all fire beforeunload without ending the page.
    const cursorCollector = new CursorCollector();
    manager.registerCollector(cursorCollector);
    await manager.enableCollector("cursor");
    await manager.flushAll();

    const addSpy = vi.spyOn(manager.getEventBuffer(), "addEvent");
    const target = createTestElement("button", { id: "after-unload-target" });
    await simulateClick(100, 100, 50, 0, target);
    await cursorCollector.waitForPendingEvents();

    expect(cursorCollector.isEnabled()).toBe(true);
    expect(addSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "cursor",
        data: expect.objectContaining({ event: "click" }),
      }),
      expect.anything(),
    );
  });

  describe("shutdown", () => {
    it("stops collectors without buffering, flushing, or saving collector state", async () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);
      await manager.enableCollector("cursor");
      const eventBuffer = manager.getEventBuffer();
      const addSpy = vi.spyOn(eventBuffer, "addEvent");
      const flushSpy = vi.spyOn(eventBuffer, "flushBatch");
      vi.mocked(browser.storage.local.set).mockClear();

      const target = createTestElement("button", { id: "shutdown-target" });
      await simulateClick(100, 100, 50, 0, target);
      await simulateMouseMove(300, 300);
      manager.shutdown();
      await vi.advanceTimersByTimeAsync(60_000);
      // Events collected before shutdown reach the buffer, which drops them.
      const bufferedIds = addSpy.mock.calls.map(([event]) => event.id);
      expect(bufferedIds.length).toBeGreaterThan(0);

      expect(cursorCollector.isEnabled()).toBe(false);
      expect(flushSpy).not.toHaveBeenCalled();
      expect(browser.storage.local.set).not.toHaveBeenCalled();
      const storedIds = vi
        .mocked(browser.runtime.sendMessage)
        .mock.calls.flatMap(([message]) =>
          (message as { type?: string }).type === "STORE_EVENTS"
            ? (message as { events: { id: string }[] }).events.map((e) => e.id)
            : [],
        );
      for (const id of bufferedIds) expect(storedIds).not.toContain(id);

      await manager.enableCollector("cursor");
      expect(cursorCollector.isEnabled()).toBe(false);
    });
  });

  describe("error handling", () => {
    it("handles errors when adding events gracefully", async () => {
      const cursorCollector = new CursorCollector();
      manager.registerCollector(cursorCollector);

      await manager.enableCollector("cursor");

      const eventBuffer = manager.getEventBuffer();
      vi.spyOn(eventBuffer, "addEvent").mockRejectedValue(
        new Error("Buffer error")
      );

      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      // Should not throw
      simulateMouseMove(100, 100);
      await advanceTime(250);

      expect(consoleErrorSpy).toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
    });
  });
});
