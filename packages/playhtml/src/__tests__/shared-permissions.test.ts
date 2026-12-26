// ABOUTME: Verifies how `shared` attribute values map to permission modes.
// ABOUTME: Covers the parser and the diagnostics listing that reads it.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import {
  clearSharedPermissions,
  findSharedElementsOnPage,
  isSharedReadOnly,
  parseSharedPermission,
  setSharedPermission,
} from "../sharing";
import { listSharedElements } from "../shared-elements";
import { elementHandlers, playhtml, resetPlayHTML } from "../index";

describe("parseSharedPermission", () => {
  it("treats empty and absent values as read-write", () => {
    expect(parseSharedPermission(null)).toBe("read-write");
    expect(parseSharedPermission("")).toBe("read-write");
  });

  it("accepts read-only, ro, and any casing", () => {
    expect(parseSharedPermission("read-only")).toBe("read-only");
    expect(parseSharedPermission("ro")).toBe("read-only");
    expect(parseSharedPermission("RO")).toBe("read-only");
    expect(parseSharedPermission("Read-Only")).toBe("read-only");
  });

  it("treats other values as read-write", () => {
    expect(parseSharedPermission("read-write")).toBe("read-write");
    expect(parseSharedPermission("rw")).toBe("read-write");
  });
});

describe("shared element listings", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("lists shared=\"ro\" sources as read-only", () => {
    vi.spyOn(console, "table").mockImplementation(() => {});
    document.body.innerHTML = `<div id="board" shared="ro"></div>`;

    const listed = listSharedElements();
    expect(listed).toHaveLength(1);
    expect(listed[0].permissions).toBe("read-only");
    expect(findSharedElementsOnPage()[0].permissions).toBe("read-only");
  });

  it("parses data-source consumers and skips malformed ones", () => {
    vi.spyOn(console, "table").mockImplementation(() => {});
    document.body.innerHTML = `
      <div data-source="example.com/fridge.html#words"></div>
      <div data-source="example.com#"></div>
    `;

    const listed = listSharedElements();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      type: "consumer",
      elementId: "words",
      dataSource: "example.com/fridge.html#words",
      normalized: "example.com/fridge#words",
    });
  });
});

describe("isSharedReadOnly", () => {
  afterEach(() => clearSharedPermissions());

  it("applies a source's read-only setting to consumers, not to the source", () => {
    setSharedPermission("lock", "read-only");
    const consumer = document.createElement("div");
    consumer.setAttribute("data-source", "example.com#lock");
    const source = document.createElement("div");
    source.id = "lock";
    source.setAttribute("shared", "read-only");

    expect(isSharedReadOnly(consumer)).toBe(true);
    expect(isSharedReadOnly(source)).toBe(false);
  });

  it("unlocks consumers when the source becomes read-write", () => {
    document.body.innerHTML = `
      <div data-source="example.com#lock" class="consumer"></div>
      <div data-source="example.com#lock" data-source-read-only class="own"></div>`;
    const consumer = document.querySelector<HTMLElement>(".consumer")!;
    const own = document.querySelector<HTMLElement>(".own")!;

    setSharedPermission("lock", "read-only");
    expect(consumer.hasAttribute("data-source-read-only")).toBe(true);
    expect(isSharedReadOnly(consumer)).toBe(true);

    setSharedPermission("lock", "read-write");
    expect(consumer.hasAttribute("data-source-read-only")).toBe(false);
    expect(isSharedReadOnly(consumer)).toBe(false);
    // The page asked for this one itself.
    expect(isSharedReadOnly(own)).toBe(true);

    setSharedPermission("lock", "read-only");
    clearSharedPermissions();
    expect(isSharedReadOnly(consumer)).toBe(false);
    expect(isSharedReadOnly(own)).toBe(true);
    document.body.innerHTML = "";
  });
});

describe("telling the server about shared elements", () => {
  let provider: any;

  // The fake provider has no socket; these stand in for an open one.
  function openConnection() {
    provider = (globalThis as any).PLAYHTML_TEST_PROVIDERS.at(-1);
    provider.wsconnected = true;
    provider.sendMessage = vi.fn();
  }

  function sentMessages(): any[] {
    return provider.sendMessage.mock.calls.map(([message]: [string]) =>
      JSON.parse(message),
    );
  }

  function appendConsumer(): HTMLElement {
    const consumer = document.createElement("div");
    consumer.id = "consumer";
    consumer.setAttribute("data-source", "example.com#lamp");
    consumer.setAttribute("can-toggle", "");
    document.body.append(consumer);
    return consumer;
  }

  beforeEach(async () => {
    await resetPlayHTML();
    document.body.innerHTML = "";
    delete (window as any).playhtml;
    (globalThis as any).PLAYHTML_TEST_PROVIDERS = [];
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = true;
  });

  afterEach(async () => {
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
    document.body.innerHTML = "";
    await resetPlayHTML();
    vi.restoreAllMocks();
  });

  it("announces elements added after the connection URL was built", async () => {
    const ready = playhtml.init({ room: "/late" } as any);
    openConnection();
    provider.options.params();
    provider.wsconnected = false;
    playhtml.setupPlayElement(appendConsumer());
    const source = document.createElement("div");
    source.id = "couch";
    source.setAttribute("shared", "");
    document.body.append(source);

    provider.wsconnected = true;
    provider.emit("sync", true);
    await ready;

    expect(sentMessages()).toContainEqual({
      type: "add-shared-reference",
      reference: { domain: "example.com", path: "/", elementId: "lamp" },
    });
    expect(sentMessages()).toContainEqual(
      expect.objectContaining({
        type: "register-shared-element",
        element: expect.objectContaining({ elementId: "couch" }),
      }),
    );
  });

  it("announces a reference again after moving to another room", async () => {
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
    let room = "/one";
    await playhtml.init({ room: () => room } as any);
    openConnection();
    const first = appendConsumer();
    playhtml.setupPlayElement(first);
    expect(sentMessages().map((message) => message.type)).toContain(
      "add-shared-reference",
    );

    first.remove();
    room = "/two";
    await playhtml.handleNavigation();
    openConnection();
    playhtml.setupPlayElement(appendConsumer());

    expect(sentMessages().map((message) => message.type)).toContain(
      "add-shared-reference",
    );
  });

  it("sets up the rest of the page when one data-source is malformed", async () => {
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    document.body.innerHTML = `
      <div id="typo" data-source="example.com/no-id" can-toggle></div>
      <div id="fine" can-toggle></div>
    `;

    await playhtml.init({ room: "/malformed" } as any);
    await vi.waitFor(() =>
      expect(elementHandlers.get("can-toggle")?.has("fine")).toBe(true),
    );

    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(`invalid data-source "example.com/no-id"`),
    );
  });
});
