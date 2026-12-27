// ABOUTME: Keeps the letter someone has open on screen until they close it.
// ABOUTME: Other people's bottles arriving, or the page redrawing, must not unmount a draft.

import type { PageDataChannel } from "@playhtml/common";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BottleOverlay } from "../components/BottleOverlay";
import {
  BottleManager,
  type BottlePageData,
  type BottleRecord,
  type RenderedBottle,
} from "../features/BottleManager";
import { __resetPouchForTests, pouchCount } from "../features/letter-pouch";

vi.mock("webextension-polyfill", () => ({ default: {} }));

vi.mock("../components/MessageBottle", () => ({
  MessageBottle: ({ onOpened }: { onOpened: () => void }) =>
    createElement("button", { onClick: onOpened }, "bottle"),
}));

function letterFrom(pid: string, id: string, createdAt: number): BottleRecord {
  return {
    id,
    anchor: { selector: "#essay", offsetX: 0.5, offsetY: 0.5 },
    notes: [{ text: "hi", createdAt, createdBy: pid, authorColor: "#c33" }],
  };
}

describe("an open letter", () => {
  let publish: (data: BottlePageData) => void;
  let shown: RenderedBottle[];
  let manager: BottleManager;
  let room: string;
  let saved: number;

  function start(data: BottlePageData) {
    const channel = {
      getData: () => data,
      setData: () => {
        saved++;
      },
      onUpdate: (callback: (next: BottlePageData) => void) => {
        publish = callback;
        return () => {};
      },
      destroy: () => {},
    } as PageDataChannel<BottlePageData>;
    manager = new BottleManager(
      "#4a9a8a",
      "me",
      <T>() => channel as unknown as PageDataChannel<T>,
      () => room,
    );
    manager.init(({ bottles }) => {
      shown = bottles;
    });
    publish(data);
  }

  beforeEach(() => {
    localStorage.clear();
    __resetPouchForTests();
    room = "Octopus";
    saved = 0;
    document.body.innerHTML = "<p id='essay'>An essay.</p>";
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(300, 100, 400, 50),
    );
  });

  afterEach(() => {
    manager?.destroy();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("stays when someone else leaves a bottle, and goes once closed", () => {
    start({ bottles: {} });
    manager.placeAndOpen({ selector: "#essay", offsetX: 0.5, offsetY: 0.5 });
    const mine = shown[0].id;
    manager.markOpened(mine);
    // Redraw under the open letter: the spot it was placed on is gone.
    document.getElementById("essay")!.id = "redrawn";

    publish({ bottles: { theirs: letterFrom("them", "theirs", 1) } });
    expect(shown.map((b) => b.id)).toContain(mine);

    manager.markClosed(mine);
    expect(shown.map((b) => b.id)).not.toContain(mine);
  });

  it("is not left in another page's room", () => {
    start({ bottles: {} });
    manager.placeAndOpen({ selector: "#essay", offsetX: 0.5, offsetY: 0.5 });
    const mine = shown[0];
    manager.markOpened(mine.id);
    const letters = pouchCount();

    room = "Squid";
    expect(manager.canSeal()).toBe(false);
    expect(manager.seal("for the octopus", mine)).toBe(false);
    expect(saved).toBe(0);
    expect(pouchCount()).toBe(letters);

    // Back where it was started, the same letter can be left.
    room = "Octopus";
    expect(manager.seal("for the octopus", mine)).toBe(true);
    expect(saved).toBe(1);
  });

  it("stays when newer bottles fill the visible slots", () => {
    const old = letterFrom("them", "old", 1);
    start({ bottles: { old } });
    manager.markOpened("old");

    const newer = Object.fromEntries(
      [2, 3, 4].map((n) => [`b${n}`, letterFrom("them", `b${n}`, n)]),
    );
    publish({ bottles: { old, ...newer } });

    expect(shown.map((b) => b.id)).toContain("old");
  });

  it("keeps its last place on screen when the page redraws under it", () => {
    const props = {
      canSeal: () => true,
      onSeal: vi.fn(),
      onOpened: vi.fn(),
      onClosed: vi.fn(),
      onDismissPlaced: vi.fn(),
      onAnchorLost: vi.fn(),
      portalContainer: null,
    };
    const bottles: RenderedBottle[] = [
      {
        id: "empty-1",
        anchor: { selector: "#essay", offsetX: 0.5, offsetY: 0.5 },
        isEmpty: true,
        canReply: true,
      },
    ];
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    act(() => root.render(createElement(BottleOverlay, { ...props, bottles })));
    act(() => container.querySelector("button")!.click());
    document.getElementById("essay")!.remove();
    act(() =>
      root.render(
        createElement(BottleOverlay, { ...props, bottles: [...bottles] }),
      ),
    );

    expect(container.querySelector("button")).not.toBeNull();
    expect(props.onAnchorLost).not.toHaveBeenCalled();
    act(() => root.unmount());
  });
});
