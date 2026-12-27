// ABOUTME: BottleManager.seal() unit tests — new optional note fields and the
// ABOUTME: latest-author self-reply guard.

import type { PageDataChannel } from "@playhtml/common";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  BottleManager,
  type BottlePageData,
  type BottleRenderRequest,
} from "../features/BottleManager";
import type { BottleAnchor } from "../features/bottle-anchor";
import { __resetPouchForTests, POUCH_MAX } from "../features/letter-pouch";
import { normalizeUrl } from "../utils/urlNormalization";

const anchor: BottleAnchor = {
  selector: "body",
  offsetX: 0.5,
  offsetY: 0.5,
};

class MemoryPageDataChannel<T> implements PageDataChannel<T> {
  private listeners = new Set<(data: T) => void>();

  constructor(private data: T) {}

  getData(): T {
    return structuredClone(this.data);
  }

  setData(next: T | ((draft: T) => void)): void {
    if (typeof next === "function") {
      const draft = structuredClone(this.data);
      const mutate = next as (draft: T) => void;
      mutate(draft);
      this.data = draft;
    } else {
      this.data = structuredClone(next);
    }
    for (const listener of this.listeners) listener(this.getData());
  }

  onUpdate(callback: (data: T) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  destroy(): void {
    this.listeners.clear();
  }

  // Test-only accessor for reading current state without cloning semantics
  // mattering to the assertion.
  read(): T {
    return this.getData();
  }
}

function createPageDataWith(data: BottlePageData) {
  return <T>(_name: string, _defaultValue: T): PageDataChannel<T> =>
    new MemoryPageDataChannel(data as T);
}

function makeManager(
  channel: MemoryPageDataChannel<BottlePageData>,
  pid = "me",
  onRender: (request: BottleRenderRequest) => void = () => {},
) {
  const createPageData = <T>(_name: string, _defaultValue: T) =>
    channel as unknown as PageDataChannel<T>;
  const mgr = new BottleManager("#4a9a8a", pid, createPageData, () => "room");
  onTestFinished(() => mgr.destroy());
  mgr.init(onRender);
  return mgr;
}

describe("BottleManager.seal", () => {
  beforeEach(() => {
    localStorage.clear();
    __resetPouchForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("persists authorName, styleId, and pageUrl on the note", () => {
    const channel = new MemoryPageDataChannel<BottlePageData>({ bottles: {} });
    const mgr = makeManager(channel);
    const ok = mgr.seal(
      "hello",
      { id: "b1", anchor },
      { authorName: "Spencer", styleId: "stationery" },
    );
    expect(ok).toBe(true);
    const bottle = Object.values(channel.read().bottles)[0];
    expect(bottle.notes[0].authorName).toBe("Spencer");
    expect(bottle.notes[0].styleId).toBe("stationery");
    expect(bottle.notes[0].pageUrl).toBe(window.location.href);
  });

  it("omits meta fields when not provided (legacy-shaped note)", () => {
    const channel = new MemoryPageDataChannel<BottlePageData>({ bottles: {} });
    const mgr = makeManager(channel);
    mgr.seal("hello", { id: "b1", anchor });
    const bottle = Object.values(channel.read().bottles)[0];
    expect(bottle.notes[0].authorName).toBeUndefined();
    expect(bottle.notes[0].styleId).toBeUndefined();
  });

  it("rejects a reply when the latest note is our own", () => {
    const channel = new MemoryPageDataChannel<BottlePageData>({
      bottles: {
        b1: {
          id: "b1",
          anchor,
          notes: [
            {
              text: "first",
              createdAt: 1,
              createdBy: "me",
              authorColor: "#000",
            },
          ],
        },
      },
    });
    const mgr = makeManager(channel, "me");
    const ok = mgr.seal("again", { id: "b1", anchor });
    expect(ok).toBe(false);
    expect(channel.read().bottles.b1.notes).toHaveLength(1);
  });

  it("allows a reply when the latest note is someone else's", () => {
    const channel = new MemoryPageDataChannel<BottlePageData>({
      bottles: {
        b1: {
          id: "b1",
          anchor,
          notes: [
            {
              text: "first",
              createdAt: 1,
              createdBy: "them",
              authorColor: "#000",
            },
          ],
        },
      },
    });
    const mgr = makeManager(channel, "me");
    const ok = mgr.seal("reply", { id: "b1", anchor });
    expect(ok).toBe(true);
    expect(channel.read().bottles.b1.notes).toHaveLength(2);
  });

  it("captures pageTitle and pageUrl on new bottles", () => {
    document.title = "The Tomato Failures | Susan's Garden";
    const channel = new MemoryPageDataChannel<BottlePageData>({ bottles: {} });
    const mgr = makeManager(channel);
    mgr.seal("hello", { id: "b1", anchor });
    const bottle = Object.values(channel.read().bottles)[0];
    expect(bottle.pageUrl).toBeDefined();
    expect(bottle.notes[0].pageTitle).toBe(
      "The Tomato Failures | Susan's Garden",
    );
  });

  it("stops authoring when the pouch is spent", () => {
    const channel = new MemoryPageDataChannel<BottlePageData>({ bottles: {} });
    const mgr = makeManager(channel);
    for (let i = 0; i < POUCH_MAX; i++) {
      expect(mgr.seal(`note ${i}`, { id: `b${i}`, anchor })).toBe(true);
    }
    expect(mgr.seal("one too many", { id: "b-extra", anchor })).toBe(false);
    expect(Object.keys(channel.read().bottles)).toHaveLength(POUCH_MAX);
  });

  it("renders only bottles on the current page", () => {
    // jsdom gives every element a zero-size rect, which makes anchor
    // resolution hard-reject all bottles (see bottle-anchor.ts). Stub body's
    // rect to fill the mocked 1024x768 viewport so "here" resolves.
    vi.spyOn(document.body, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 1024,
      bottom: 768,
      width: 1024,
      height: 768,
      toJSON() {},
    } as DOMRect);
    // jsdom doesn't implement elementsFromPoint; the anchor scorer uses it to
    // check the sample area is empty background. Report body at every point.
    const originalElementsFromPoint = document.elementsFromPoint;
    document.elementsFromPoint = () => [document.body];
    try {
      const channel = new MemoryPageDataChannel<BottlePageData>({
        bottles: {
          here: {
            id: "here",
            anchor,
            pageUrl: normalizeUrl(window.location.href),
            notes: [
              {
                text: "here",
                createdAt: 1,
                createdBy: "them",
                authorColor: "#000",
              },
            ],
          },
          elsewhere: {
            id: "elsewhere",
            anchor,
            pageUrl: "https://example.com/other-page",
            notes: [
              {
                text: "away",
                createdAt: 2,
                createdBy: "them",
                authorColor: "#000",
              },
            ],
          },
        },
      });
      let rendered: string[] = [];
      const mgr = makeManager(channel, "me", (req) => {
        rendered = req.bottles.filter((b) => !b.isEmpty).map((b) => b.id);
      });
      if (rendered.length === 0) mgr.markSeen("__none__");
      expect(rendered).toEqual(["here"]);
    } finally {
      // Restore elementsFromPoint to its original value or delete if it didn't exist
      if (originalElementsFromPoint !== undefined) {
        document.elementsFromPoint = originalElementsFromPoint;
      } else {
        delete (document as any).elementsFromPoint;
      }
    }
  });
});

describe("BottleManager.placeAndOpen", () => {
  beforeEach(() => {
    localStorage.clear();
    __resetPouchForTests();
    // `body` anchors resolve via getBoundingClientRect; jsdom reports zero-size
    // rects, so stub a real box (see the render test above).
    vi.spyOn(document.body, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 1024,
      bottom: 768,
      width: 1024,
      height: 768,
      toJSON() {},
    } as DOMRect);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders a just-placed bottle as the sole slot, flagged justPlaced", () => {
    const channel = new MemoryPageDataChannel<BottlePageData>({ bottles: {} });
    let rendered: { id: string; isEmpty: boolean; justPlaced?: boolean }[] = [];
    const mgr = makeManager(channel, "me", (req) => {
      rendered = req.bottles.map((b) => ({
        id: b.id,
        isEmpty: b.isEmpty,
        justPlaced: b.justPlaced,
      }));
    });

    mgr.placeAndOpen(anchor);
    expect(rendered).toHaveLength(1);
    expect(rendered[0].isEmpty).toBe(true);
    expect(rendered[0].justPlaced).toBe(true);
    expect(rendered[0].id.startsWith("placed-")).toBe(true);
  });

  it("dismissPlaced drops the placed bottle from the render list", () => {
    const channel = new MemoryPageDataChannel<BottlePageData>({ bottles: {} });
    let rendered: string[] = [];
    const mgr = makeManager(channel, "me", (req) => {
      rendered = req.bottles.map((b) => b.id);
    });

    mgr.placeAndOpen(anchor);
    const placedId = rendered[0];
    expect(placedId).toBeDefined();

    mgr.dismissPlaced(placedId);
    expect(rendered).toEqual([]);
  });

  it("sealing into a placed bottle persists a real bottle and clears the placement", () => {
    const channel = new MemoryPageDataChannel<BottlePageData>({ bottles: {} });
    let rendered: { id: string; justPlaced?: boolean }[] = [];
    const mgr = makeManager(channel, "me", (req) => {
      rendered = req.bottles.map((b) => ({
        id: b.id,
        justPlaced: b.justPlaced,
      }));
    });

    mgr.placeAndOpen(anchor);
    const placedId = rendered[0].id;

    // The overlay seals under the placed bottle's id; since no record exists
    // under it, seal() creates a fresh persisted bottle.
    const ok = mgr.seal("a placed letter", { id: placedId, anchor });
    expect(ok).toBe(true);

    const persisted = Object.values(channel.read().bottles);
    expect(persisted).toHaveLength(1);
    expect(persisted[0].notes[0].text).toBe("a placed letter");

    // The placement no longer wins the render slot (it's the author's own
    // bottle, so it's marked seen and filtered out).
    expect(rendered.some((b) => b.justPlaced)).toBe(false);
  });
});
