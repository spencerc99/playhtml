// ABOUTME: Verifies cursor coords round-trip through a transformed container.
// ABOUTME: Stubs DOMMatrixReadOnly because jsdom doesn't ship it.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createTransportCursorClient } from "../../__tests__/presence-test-utils";

// Minimal DOMMatrixReadOnly polyfill for tests. Supports the affine subset
// (translate + scale) that the fridge uses; that's all the production code
// invokes on the matrix.
class TestMatrix {
  a = 1;
  b = 0;
  c = 0;
  d = 1;
  e = 0;
  f = 0;
  constructor(init?: string) {
    if (!init || init === "none") return;
    // Accept "matrix(a, b, c, d, e, f)" — the form getComputedStyle returns.
    const match = /matrix\(([^)]+)\)/.exec(init);
    if (match) {
      const [a, b, c, d, e, f] = match[1]
        .split(",")
        .map((s) => parseFloat(s.trim()));
      Object.assign(this, { a, b, c, d, e, f });
      return;
    }
    // Accept "translate(Xpx, Ypx) scale(S)" for convenience.
    const tx = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(init);
    const sc = /scale\(([-\d.]+)\)/.exec(init);
    if (tx) {
      this.e = parseFloat(tx[1]);
      this.f = parseFloat(tx[2]);
    }
    if (sc) {
      this.a = parseFloat(sc[1]);
      this.d = parseFloat(sc[1]);
    }
  }
  inverse(): TestMatrix {
    const m = new TestMatrix();
    m.a = 1 / this.a;
    m.d = 1 / this.d;
    m.e = -this.e / this.a;
    m.f = -this.f / this.d;
    return m;
  }
  transformPoint(p: { x: number; y: number }): { x: number; y: number } {
    return {
      x: this.a * p.x + this.c * p.y + this.e,
      y: this.b * p.x + this.d * p.y + this.f,
    };
  }
}

function remoteCursorAt(x: number, y: number) {
  return {
    type: "presence-sync",
    peers: {
      remote: {
        identity: {
          publicKey: "remote",
          playerStyle: { colorPalette: ["#00ff00"] },
        },
        cursor: { cursor: { x, y, pointer: "mouse" }, page: "/", at: Date.now() },
      },
    },
  } as any;
}

describe("transformed cursor container", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    document.body.innerHTML = "";
    document.head
      .querySelectorAll("#playhtml-cursor-styles")
      .forEach((n) => n.remove());
    vi.stubGlobal("DOMMatrixReadOnly", TestMatrix);
  });

  it("client→storage→client round-trips through a translate+scale container", () => {
    const container = document.createElement("div");
    container.id = "fridge-content";
    document.body.appendChild(container);

    // Stub the parts of the DOM that aren't implemented in jsdom.
    container.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 50,
        width: 0,
        height: 0,
        right: 0,
        bottom: 0,
        x: 100,
        y: 50,
        toJSON() {},
      }) as DOMRect;
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          transform: "translate(20px, 30px) scale(2)",
        }) as CSSStyleDeclaration,
    );

    const { client } = createTransportCursorClient({
      enabled: true,
      coordinateMode: "absolute",
      container: "#fridge-content",
      playerIdentity: {
        publicKey: "pk-test",
        playerStyle: { colorPalette: ["#ff0000"] },
      } as any,
    });

    // Access the private helpers via the instance for the round-trip check.
    const c2s = (client as any).clientToStorage.bind(client);
    const s2c = (client as any).storageToClient.bind(client);

    const stored = c2s(300, 200);
    const back = s2c(stored.x, stored.y);
    expect(back.x).toBeCloseTo(300, 5);
    expect(back.y).toBeCloseTo(200, 5);

    // Container's getBoundingClientRect already reflects its transform —
    // rect.left = 100 means the post-transform top-left is at viewport
    // (100, 50). Translate is already absorbed in the rect, so the inverse
    // is purely (clientX - rect.left) / scale. With scale=2:
    //   (300 - 100) / 2 = 100
    //   (200 - 50) / 2  = 75
    expect(stored.x).toBeCloseTo(100, 5);
    expect(stored.y).toBeCloseTo(75, 5);

    client.destroy();
  });

  it("falls through to default coords when the container is document.body", () => {
    const { client } = createTransportCursorClient({
      enabled: true,
      coordinateMode: "absolute",
      // container undefined → resolves to document.body → identity branch
      playerIdentity: {
        publicKey: "pk-test-2",
        playerStyle: { colorPalette: ["#00ff00"] },
      } as any,
    });
    const c2s = (client as any).clientToStorage.bind(client);
    const stored = c2s(500, 400);
    // In absolute mode with no scroll/zoom, document coords == client coords.
    expect(stored.x).toBeCloseTo(500, 5);
    expect(stored.y).toBeCloseTo(400, 5);
    client.destroy();
  });

  it("doesn't clamp container coordinates to the viewport in relative mode", () => {
    const container = document.createElement("div");
    container.id = "canvas";
    container.style.position = "relative";
    document.body.appendChild(container);

    const { client, transport } = createTransportCursorClient({
      enabled: true,
      coordinateMode: "relative",
      container: "#canvas",
      playerIdentity: {
        publicKey: "pk-test",
        playerStyle: { colorPalette: ["#ff0000"] },
      } as any,
    });
    transport.emit(remoteCursorAt(window.innerWidth + 2000, 1200));

    const cursor = container.querySelector<HTMLElement>(".playhtml-cursor-other")!;
    expect(cursor.style.left).toBe(`${window.innerWidth + 2000}px`);
    client.destroy();
  });

  it("uses page coordinates in a static, untransformed container", () => {
    const layer = document.createElement("div");
    layer.id = "cursor-layer";
    layer.style.position = "static";
    document.body.appendChild(layer);
    layer.getBoundingClientRect = () => new DOMRect(0, 1500, 800, 0);

    const { client } = createTransportCursorClient({
      enabled: true,
      container: "#cursor-layer",
      playerIdentity: {
        publicKey: "pk-test",
        playerStyle: { colorPalette: ["#ff0000"] },
      } as any,
    });
    expect((client as any).clientToStorage(300, 200)).toEqual({ x: 300, y: 200 });
    client.destroy();
  });

  it("measures from a positioned panel around a static container", () => {
    const panel = document.createElement("div");
    panel.style.position = "absolute";
    panel.getBoundingClientRect = () => new DOMRect(200, 100, 400, 400);
    Object.defineProperty(panel, "clientLeft", { value: 5 });
    panel.scrollTop = 30;
    const layer = document.createElement("div");
    layer.id = "cursor-layer";
    layer.style.position = "static";
    layer.getBoundingClientRect = () => new DOMRect(205, 70, 400, 0);
    panel.appendChild(layer);
    document.body.appendChild(panel);

    const { client } = createTransportCursorClient({
      enabled: true,
      coordinateMode: "absolute",
      container: "#cursor-layer",
      playerIdentity: {
        publicKey: "pk-test",
        playerStyle: { colorPalette: ["#ff0000"] },
      } as any,
    });
    expect((client as any).clientToStorage(300, 200)).toEqual({ x: 95, y: 130 });
    expect((client as any).storageToClient(95, 130)).toEqual({ x: 300, y: 200 });
    client.destroy();
  });

  it("measures from the panel inside a zoomed canvas in relative mode", () => {
    // Cursors here are position: absolute, so they land on the panel, drawn
    // at the canvas's scale.
    const canvas = document.createElement("div");
    canvas.style.transform = "matrix(2, 0, 0, 2, 0, 0)";
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 800);
    const panel = document.createElement("div");
    panel.style.position = "relative";
    panel.getBoundingClientRect = () => new DOMRect(160, 120, 400, 400);
    const layer = document.createElement("div");
    layer.id = "cursor-layer";
    panel.appendChild(layer);
    canvas.appendChild(panel);
    document.body.appendChild(canvas);

    const { client } = createTransportCursorClient({
      enabled: true,
      coordinateMode: "relative",
      container: "#cursor-layer",
      playerIdentity: {
        publicKey: "pk-test",
        playerStyle: { colorPalette: ["#ff0000"] },
      } as any,
    });
    expect((client as any).clientToStorage(300, 200)).toEqual({ x: 70, y: 40 });
    expect((client as any).storageToClient(70, 40)).toEqual({ x: 300, y: 200 });
    client.destroy();
  });

  it("draws a zone cursor inside the container's own space", () => {
    const container = document.createElement("div");
    container.id = "canvas";
    container.style.transform = "matrix(2, 0, 0, 2, -300, -100)";
    container.getBoundingClientRect = () => new DOMRect(-300, -100, 0, 0);
    const zone = document.createElement("div");
    zone.id = "zone";
    zone.getBoundingClientRect = () => new DOMRect(300, 300, 200, 200);
    container.appendChild(zone);
    document.body.appendChild(container);

    const { client, transport } = createTransportCursorClient({
      enabled: true,
      container: "#canvas",
      playerIdentity: {
        publicKey: "pk-test",
        playerStyle: { colorPalette: ["#ff0000"] },
      } as any,
    });
    client.registerZone(zone);
    const message = remoteCursorAt(0, 0);
    message.peers.remote.cursor.zone = { zoneId: "zone", relX: 0.5, relY: 0.5 };
    transport.emit(message);

    // The zone's center is viewport (400, 400): 2 * 350 - 300, 2 * 250 - 100.
    const cursor = container.querySelector<HTMLElement>(".playhtml-cursor-other")!;
    expect(cursor.style.left).toBe("350px");
    expect(cursor.style.top).toBe("250px");
    client.destroy();
  });

  for (const [mode, stored] of [
    ["absolute", { x: 300, y: 1500 }],
    ["relative", { x: 75, y: 62.5 }],
  ] as const) {
    it(`ignores pinch-zoom in ${mode} mode`, () => {
      // A 400x800 page zoomed in 2x and panned, scrolled down 1000px.
      vi.stubGlobal("visualViewport", {
        scale: 2,
        width: 200,
        height: 400,
        offsetLeft: 150,
        offsetTop: 200,
        pageLeft: 150,
        pageTop: 1200,
        addEventListener() {},
        removeEventListener() {},
      });
      vi.stubGlobal("scrollY", 1000);

      const { client } = createTransportCursorClient({
        enabled: true,
        coordinateMode: mode,
        playerIdentity: {
          publicKey: "pk-test",
          playerStyle: { colorPalette: ["#ff0000"] },
        } as any,
      });
      expect((client as any).clientToStorage(300, 500)).toEqual(stored);
      expect((client as any).storageToClient(stored.x, stored.y)).toEqual({
        x: 300,
        y: 500,
      });
      client.destroy();
    });
  }
});
