// ABOUTME: Which bottles show as a page's own content and address change under them.
// ABOUTME: Covers pages that build their text late, single-page navigation, and old bottles without a spot.

import type { PageDataChannel } from "@playhtml/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BottleManager,
  type BottlePageData,
  type BottleRecord,
  type RenderedBottle,
} from "../features/BottleManager";
import { __resetPouchForTests } from "../features/letter-pouch";

vi.mock("webextension-polyfill", () => ({ default: {} }));

function letter(id: string, selector: string, createdAt = 1): BottleRecord {
  return {
    id,
    anchor: { selector, offsetX: 0.5, offsetY: 0.5 },
    pageUrl: window.location.href,
    notes: [{ text: "hi", createdAt, createdBy: "them", authorColor: "#c33" }],
  };
}

describe("bottles as the page changes", () => {
  let shown: RenderedBottle[];
  let manager: BottleManager;
  let data: BottlePageData;
  const letters = () => shown.filter((b) => !b.isEmpty).map((b) => b.id);

  function start(records: BottleRecord[]) {
    data = { bottles: Object.fromEntries(records.map((r) => [r.id, r])) };
    const channel = {
      getData: () => data,
      setData: (mutate: (draft: BottlePageData) => void) => mutate(data),
      onUpdate: () => () => {},
      destroy: () => {},
    } as unknown as PageDataChannel<BottlePageData>;
    manager = new BottleManager(
      "#4a9a8a",
      "me",
      <T>() => channel as unknown as PageDataChannel<T>,
      () => "room",
    );
    manager.init(({ bottles }) => {
      shown = bottles;
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    __resetPouchForTests();
    window.history.replaceState({}, "", "/home");
    document.body.innerHTML = "<p id='essay'>An essay.</p>";
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(300, 100, 400, 50),
    );
  });

  afterEach(() => {
    manager.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("shows a letter once the text it sits beside has loaded", () => {
    start([letter("b1", "#late")]);
    vi.advanceTimersByTime(1000);
    expect(letters()).toEqual([]);

    document.body.innerHTML = "<p id='late'>Now it is here.</p>";
    vi.advanceTimersByTime(6000);

    expect(letters()).toEqual(["b1"]);
  });

  it("shows the newest letter however many older ones have lost their spot", () => {
    const old = Array.from({ length: 9 }, (_, i) => letter(`old${i}`, "#gone"));
    start([...old, letter("new", "#essay", 2)]);
    vi.advanceTimersByTime(100);

    expect(letters()).toEqual(["new"]);
  });

  it("swaps to the new page's letters when the address changes without loading", () => {
    const home = letter("home", "#essay");
    window.history.replaceState({}, "", "/other");
    const other = letter("other", "#essay");
    window.history.replaceState({}, "", "/home");
    start([home, other]);
    vi.advanceTimersByTime(100);
    expect(letters()).toEqual(["home"]);

    window.history.pushState({}, "", "/other");
    manager.handlePageChange();

    expect(letters()).toEqual(["other"]);
  });

  it("saves a letter to the page it was opened on", () => {
    start([]);
    const anchor = { selector: "#essay", offsetX: 0.5, offsetY: 0.5 };
    manager.placeAndOpen(anchor);
    const { id } = shown[0];
    manager.markOpened(id);

    window.history.pushState({}, "", "/other");
    manager.handlePageChange();
    expect(shown.map((b) => b.id)).toContain(id);
    manager.seal("about home", { id, anchor });

    const [saved] = Object.values(data.bottles);
    expect(saved.pageUrl).toMatch(/\/home$/);
    expect(saved.notes[0].pageUrl).toMatch(/\/home$/);
  });
});
