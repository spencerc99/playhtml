// ABOUTME: Verifies responsive density and the compact internet-scraps control pane.
// ABOUTME: Covers browsing modes, layouts, filters, search, popover counts, shuffle, and collapse.

import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  responsiveTargetCount,
  ScrapCollage,
  scrapKeysInRect,
  type ScrapItem,
} from "../ScrapCollage";

function buildItems(count: number): ScrapItem[] {
  return Array.from({ length: count }, (_, index) => {
    const base = {
      id: `s${index}`,
      key: `s${index}`,
      pageTitle: `Page ${index}`,
      domain: `d${index}.example`,
      pageUrl: `https://d${index}.example/`,
      ts: index,
    };
    return index % 2 === 0
      ? {
          ...base,
          kind: "image" as const,
          src: `https://cdn.example/s${index}.jpg`,
          naturalWidth: 400,
          naturalHeight: 300,
        }
      : {
          ...base,
          kind: "button" as const,
          text: `Scrap ${index}`,
          styles: {},
        };
  });
}

describe("responsiveTargetCount", () => {
  it("scales with viewport area inside a bounded range", () => {
    expect(responsiveTargetCount(0, 0)).toBe(200);
    expect(responsiveTargetCount(1_000, 800)).toBe(143);
    expect(responsiveTargetCount(1_600, 1_000)).toBe(286);
    expect(responsiveTargetCount(2_400, 1_600)).toBe(500);
  });
});

describe("ScrapCollage controls", () => {
  let container: HTMLDivElement;
  let root: Root;
  let restoreRect: () => void;

  beforeEach(() => {
    localStorage.clear();
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const originalRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function measured(this: Element) {
      return {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: 1_600,
        height: 1_000,
        right: 1_600,
        bottom: 1_000,
        toJSON: () => ({}),
      } as DOMRect;
    };
    restoreRect = () => {
      Element.prototype.getBoundingClientRect = originalRect;
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    restoreRect();
    vi.unstubAllGlobals();
  });

  const render = () => {
    act(() => {
      root.render(
        <ScrapCollage items={buildItems(500)} seed={1} showKindFilter />,
      );
    });
  };

  const tiles = () =>
    container.querySelectorAll<HTMLElement>("[data-scrap-key]");

  it("remembers completed images when their tiles remount between views", () => {
    render();
    const image = container.querySelector<HTMLImageElement>(
      ".scrap-collage__image",
    )!;
    const key =
      image.closest<HTMLElement>("[data-scrap-key]")!.dataset.scrapKey!;
    act(() => image.dispatchEvent(new Event("load")));
    expect(image.classList.contains("scrap-collage__developed")).toBe(true);
    const view = container.querySelector(".scrap-collage__view-switch")!;
    act(() =>
      view.querySelector<HTMLButtonElement>("button:last-child")!.click(),
    );
    act(() =>
      view.querySelector<HTMLButtonElement>("button:first-child")!.click(),
    );
    const remounted = Array.from(tiles()).find(
      (tile) => tile.dataset.scrapKey === key,
    )!;
    expect(
      remounted
        .querySelector(".scrap-collage__image")!
        .classList.contains("scrap-collage__developed"),
    ).toBe(true);
    expect(
      remounted.querySelector(".scrap-collage__swatch--settled"),
    ).not.toBeNull();
  });

  it("makes every visible image source available without a startup gate", () => {
    render();
    const images = Array.from(
      container.querySelectorAll<HTMLImageElement>(
        ".scrap-collage__image, .scrap-collage__cursor",
      ),
    );
    expect(images.length).toBeGreaterThan(6);
    expect(images.every((image) => image.hasAttribute("src"))).toBe(true);
    expect(images.every((image) => !image.hasAttribute("decoding"))).toBe(true);
  });

  it("shows the initial shore immediately and animates later arrivals", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    const attributes = vi.spyOn(Element.prototype, "setAttribute");
    try {
      render();
      expect(tiles().length).toBe(responsiveTargetCount(1_600, 1_000));
      expect(
        attributes.mock.calls.some(
          ([name, value]) =>
            name === "class" &&
            value.includes("scrap-collage__tile--washing-in"),
        ),
      ).toBe(false);
      attributes.mockClear();
      const shuffle = container.querySelector<HTMLButtonElement>(
        '[aria-label="Shuffle"]',
      )!;
      act(() => shuffle.click());
      expect(
        attributes.mock.calls.some(
          ([name, value]) =>
            name === "class" &&
            value.includes("scrap-collage__tile--washing-in"),
        ),
      ).toBe(true);
    } finally {
      attributes.mockRestore();
    }
  });

  it.each(["button", "svg-icon", "cursor"] as const)(
    "finds a %s by an earlier encounter and shows it folded into one",
    (kind) => {
      const content =
        kind === "button"
          ? { kind, text: "Visit", styles: {} }
          : kind === "svg-icon"
            ? {
                kind,
                markup: '<svg><circle r="4" /></svg>',
                width: 20,
                height: 20,
              }
            : { kind, url: "https://cdn.example/cursor.png" };
      const base = { domain: "shop.example", ...content };
      const earlier = {
        ...base,
        id: "earlier",
        key: "earlier",
        ts: 1,
        pageTitle: "Catalog",
        pageUrl: "https://shop.example/shop",
      } as ScrapItem;
      const later = {
        ...earlier,
        id: "later",
        key: "later",
        ts: 2,
        pageTitle: "Welcome",
        pageUrl: "https://shop.example/home",
      };
      act(() =>
        root.render(
          <ScrapCollage items={[earlier, later]} seed={1} showKindFilter />,
        ),
      );
      act(() =>
        container
          .querySelector<HTMLButtonElement>(
            '[aria-label="Scrap view"] button:last-child',
          )!
          .click(),
      );
      expect(tiles()).toHaveLength(1);
      expect(tiles()[0].dataset.scrapKey).toBe("later");
      const search = container.querySelector<HTMLInputElement>(
        'input[aria-label="Search scraps"]',
      )!;
      act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(search, "Catalog");
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(tiles()).toHaveLength(1);
      expect(tiles()[0].dataset.scrapKey).toBe("later");
      act(() =>
        container
          .querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!
          .click(),
      );
      act(() =>
        Array.from(container.querySelectorAll("button"))
          .find((button) => button.textContent?.startsWith("from"))!
          .click(),
      );
      const source = container.querySelector<HTMLInputElement>(
        '[aria-label="Find a domain or page"]',
      )!;
      act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(source, "shop.example/shop");
        source.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() =>
        source
          .closest("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          ),
      );
      expect(tiles()).toHaveLength(1);
      expect(tiles()[0].dataset.scrapKey).toBe("later");
    },
  );

  it("fills the viewport and shuffles in another selection", () => {
    render();
    expect(tiles()).toHaveLength(286);
    expect(
      container.querySelector('[aria-label="Number of scraps shown"]'),
    ).toBeNull();
    const before = new Set(
      Array.from(tiles(), (tile) => tile.dataset.scrapKey),
    );
    const shuffle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Shuffle"]',
    );
    act(() => shuffle?.click());
    expect(
      Array.from(tiles()).some((tile) => !before.has(tile.dataset.scrapKey)),
    ).toBe(true);
  });

  it("filters by kind, shuffles positions, and collapses the pane", () => {
    render();
    act(() =>
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent?.startsWith("type"))
        ?.click(),
    );
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-scrap-kind="image"]')
        ?.click(),
    );
    expect(
      Array.from(tiles()).every(
        (tile) => Number(tile.dataset.scrapKey?.slice(1)) % 2 === 0,
      ),
    ).toBe(true);

    const orderedKeys = () =>
      Array.from(tiles(), (tile) => tile.dataset.scrapKey);
    const beforeShuffle = orderedKeys();
    const shuffle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Shuffle"]',
    );
    act(() => shuffle?.click());
    expect(orderedKeys()).not.toEqual(beforeShuffle);

    const collapse = container.querySelector<HTMLButtonElement>(
      '[aria-label="Hide controls"]',
    );
    act(() => collapse?.click());
    // Hidden controls leave one pill: shuffle, save and the way back.
    expect(
      container.querySelector('[aria-label="Show controls"]'),
    ).not.toBeNull();
    const shuffleWhileHidden = container.querySelector<HTMLButtonElement>(
      '[aria-label="Shuffle"]',
    );
    expect(shuffleWhileHidden).not.toBeNull();
    const beforeHiddenShuffle = orderedKeys();
    act(() => shuffleWhileHidden?.click());
    expect(orderedKeys()).not.toEqual(beforeHiddenShuffle);
    expect(
      container.querySelector('[aria-label="Number of scraps shown"]'),
    ).toBeNull();
  });

  it("opens packed with scraps saved without a size left out", () => {
    localStorage.setItem("scraps-drift-layout", "packed");
    const sizeless: ScrapItem[] = [
      {
        id: "no-size",
        key: "no-size",
        kind: "image",
        src: "https://cdn.example/no-size.jpg",
        naturalWidth: 0,
        naturalHeight: 0,
        pageTitle: "Page",
        domain: "d.example",
        pageUrl: "https://d.example/",
        ts: 1_000,
      },
      {
        id: "no-size-icon",
        key: "no-size-icon",
        kind: "svg-icon",
        markup: "<svg></svg>",
        width: 0,
        height: 24,
        pageTitle: "Page",
        domain: "d.example",
        pageUrl: "https://d.example/",
        ts: 1_001,
      } as ScrapItem,
    ];
    act(() => {
      root.render(
        <ScrapCollage
          items={[...sizeless, ...buildItems(40)]}
          seed={1}
          showKindFilter
        />,
      );
    });
    const keys = Array.from(tiles()).map((tile) => tile.dataset.scrapKey);
    expect(keys.length).toBeGreaterThan(0);
    expect(
      Array.from(tiles()).every((tile) =>
        tile.classList.contains("scrap-collage__tile--packed"),
      ),
    ).toBe(true);
    expect(keys).not.toContain("no-size");
    expect(keys).not.toContain("no-size-icon");
  });

  it("selects packed scraps by dragging, and lets go when the view changes", () => {
    localStorage.setItem("scraps-drift-layout", "packed");
    const onDeleteScraps = vi.fn(async (_items: ScrapItem[]) => {});
    act(() =>
      root.render(
        <ScrapCollage
          items={buildItems(40)}
          seed={1}
          showKindFilter
          onDeleteScraps={onDeleteScraps}
        />,
      ),
    );
    const scroller = container.querySelector<HTMLElement>(
      ".scrap-collage__scroll",
    )!;
    scroller.setPointerCapture = vi.fn();
    const point = (type: string, x: number, y: number) =>
      act(() => {
        scroller.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            button: 0,
            clientX: x,
            clientY: y,
          }),
        );
      });
    const selected = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          ".scrap-collage__tile--selected",
        ),
      ).map((tile) => tile.dataset.scrapKey);
    const rect = { x: 0, y: 0, width: 500, height: 300 };
    const under = scrapKeysInRect(
      Array.from(tiles()).map((tile) => ({
        item: { key: tile.dataset.scrapKey! },
        x: parseFloat(tile.style.left),
        y: parseFloat(tile.style.top),
        width: parseFloat(tile.style.width),
        height: parseFloat(tile.style.height),
        rotation: parseFloat(tile.style.getPropertyValue("--scrap-rotation")),
      })),
      rect,
    );

    point("pointerdown", 0, 0);
    point("pointermove", rect.width, rect.height);
    expect(container.querySelector(".scrap-collage__marquee")).not.toBeNull();
    point("pointerup", rect.width, rect.height);
    expect(container.querySelector(".scrap-collage__marquee")).toBeNull();
    expect(under.length).toBeGreaterThan(1);
    expect(under.length).toBeLessThan(tiles().length);
    expect(selected()).toEqual(under);
    expect(
      container.querySelector(".scrap-collage__selection-hint")?.textContent,
    ).toBe(`${under.length} selected`);

    const pick = (label: string) =>
      act(() =>
        Array.from(
          container.querySelectorAll<HTMLButtonElement>(
            '[aria-label="Scrap view"] button',
          ),
        )
          .find((button) => button.textContent === label)!
          .click(),
      );
    pick("drift");
    expect(
      container.querySelector(".scrap-collage__selection-hint"),
    ).toBeNull();
    pick("packed");
    expect(selected()).toEqual([]);
  });

  it("always piles scraps, with no pile or grid switch", () => {
    localStorage.setItem("scraps-display", "grid");
    render();
    expect(container.querySelector('[aria-label="Scrap layout"]')).toBeNull();
    expect(
      Array.from(tiles()).some(
        (tile) => tile.style.getPropertyValue("--scrap-rotation") !== "0deg",
      ),
    ).toBe(true);
  });

  it("separates drift controls from the chronological archive", () => {
    render();
    const view = container.querySelector('[aria-label="Scrap view"]');
    const drift = view?.querySelector<HTMLButtonElement>("button:first-child");
    const archive = view?.querySelector<HTMLButtonElement>("button:last-child");

    expect(drift?.getAttribute("aria-pressed")).toBe("true");
    expect(archive?.getAttribute("aria-pressed")).toBe("false");

    act(() => archive?.click());

    expect(drift?.getAttribute("aria-pressed")).toBe("false");
    expect(archive?.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain("500 of 500");
    expect(
      container.querySelector('[aria-label="Number of scraps shown"]'),
    ).toBeNull();
    expect(container.querySelector(".scrap-collage__filter--cycle")).toBeNull();
    expect(
      Array.from(container.querySelectorAll("button")).some((button) =>
        button.textContent?.endsWith("shuffle"),
      ),
    ).toBe(false);
  });

  it("cycles grouping with one pill in the archive and in packed, with no sort", () => {
    render();
    const view = container.querySelector('[aria-label="Scrap view"]');
    const pick = (label: string) =>
      Array.from(
        view?.querySelectorAll<HTMLButtonElement>("button") ?? [],
      ).find((button) => button.textContent === label);
    const groupPill = () =>
      container.querySelector<HTMLButtonElement>(
        'button[aria-label^="Group scraps"]',
      );

    expect(groupPill()).toBeNull();
    act(() => pick("archive")?.click());
    expect(container.querySelector('[aria-label="Sort scraps"]')).toBeNull();
    expect(container.querySelector("select")).toBeNull();
    expect(groupPill()?.textContent).toBe("no groups");

    act(() => groupPill()?.click());
    expect(groupPill()?.textContent).toBe("by site");
    expect(localStorage.getItem("scraps-archive-group")).toBe("site");
    act(() => groupPill()?.click());
    expect(groupPill()?.textContent).toBe("by day");
    act(() => groupPill()?.click());
    expect(groupPill()?.textContent).toBe("no groups");

    act(() => pick("packed")?.click());
    expect(groupPill()?.textContent).toBe("no groups");
    act(() => pick("drift")?.click());
    expect(groupPill()).toBeNull();
  });

  const typeInto = (input: HTMLInputElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  const fewItems = (): ScrapItem[] => {
    const base = (
      id: string,
      pageUrl: string,
      pageTitle: string,
      ts: number,
    ) => ({
      id,
      key: id,
      pageUrl,
      pageTitle,
      domain: new URL(pageUrl).hostname,
      ts,
    });
    return [
      {
        ...base("a", "https://are.na/garden", "Garden", 1),
        kind: "image",
        src: "https://cdn.example/a.jpg",
        naturalWidth: 400,
        naturalHeight: 300,
      },
      {
        ...base("b", "https://are.na/shop", "Shop", 2),
        kind: "button",
        text: "Buy",
        styles: {},
      },
      {
        ...base("c", "https://spencer.place/notes", "Notes", 3),
        kind: "image",
        src: "https://cdn.example/c.jpg",
        naturalWidth: 400,
        naturalHeight: 300,
      },
      {
        ...base("d", "https://example.com/", "Garden shop", 4),
        kind: "button",
        text: "Enter",
        styles: {},
      },
    ];
  };

  const chip = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.startsWith(label),
    )!;

  const optionRow = (name: string) =>
    Array.from(
      container.querySelectorAll<HTMLButtonElement>(".scrap-filters__option"),
    ).find(
      (row) => row.querySelector(".scrap-filters__name")?.textContent === name,
    )!;

  it("keeps search visible, shows the match count, and clears in place", () => {
    act(() =>
      root.render(<ScrapCollage items={fewItems()} seed={1} showKindFilter />),
    );
    const search = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search scraps"]',
    )!;
    expect(search).not.toBeNull();
    expect(container.querySelector('[aria-label="Clear search"]')).toBeNull();

    act(() => search.focus());
    typeInto(search, "garden");
    expect(
      container.querySelector(".scrap-filters__matches")?.textContent,
    ).toBe("2");
    expect(tiles()).toHaveLength(2);

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!
        .click(),
    );
    expect(search.value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(container.querySelector('[aria-label="Clear search"]')).toBeNull();
    expect(tiles()).toHaveLength(4);

    typeInto(search, "notes");
    act(() => {
      search.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(search.value).toBe("");
    expect(container.querySelector('input[aria-label="Search scraps"]')).toBe(
      search,
    );
  });

  it("summarises picked sites on the from chip and pins them in the popover", () => {
    act(() =>
      root.render(<ScrapCollage items={fewItems()} seed={1} showKindFilter />),
    );
    expect(chip("from").textContent).toContain("anywhere");
    expect(chip("from").hasAttribute("data-on")).toBe(false);
    act(() => chip("from").click());
    expect(chip("from").getAttribute("aria-expanded")).toBe("true");

    act(() => optionRow("are.na").focus());
    act(() => optionRow("are.na").click());
    expect(chip("from").textContent).toContain("are.na");
    // The picked row moves to the top and keeps focus, so Escape still closes.
    expect(document.activeElement).toBe(optionRow("are.na"));
    act(() => optionRow("spencer.place").click());
    expect(chip("from").textContent).toContain("2 sites");
    expect(chip("from").hasAttribute("data-on")).toBe(true);
    expect(
      container.querySelectorAll(".scrap-filters__row > button"),
    ).toHaveLength(0);

    const names = Array.from(
      container.querySelectorAll(".scrap-filters__option .scrap-filters__name"),
    ).map((name) => name.textContent);
    expect(names).toEqual(["are.na", "spencer.place", "example.com"]);
    expect(
      container.querySelector(".scrap-filters__options hr"),
    ).not.toBeNull();
    expect(tiles()).toHaveLength(3);
  });

  it("counts scraps per site and per type in the popovers", () => {
    act(() =>
      root.render(<ScrapCollage items={fewItems()} seed={1} showKindFilter />),
    );
    act(() => chip("from").click());
    const count = (name: string) =>
      optionRow(name).querySelector(".scrap-filters__count")?.textContent;
    expect(count("are.na")).toBe("2");
    expect(count("spencer.place")).toBe("1");
    expect(count("example.com")).toBe("1");

    act(() => chip("type").click());
    expect(
      container.querySelector(".scrap-filters__popover--places"),
    ).toBeNull();
    const kindCount = (kind: string) =>
      container.querySelector(
        `[data-scrap-kind="${kind}"] .scrap-filters__count`,
      )?.textContent;
    expect(kindCount("all")).toBe("4");
    expect(kindCount("image")).toBe("2");
    expect(kindCount("button")).toBe("2");
    expect(kindCount("cursor")).toBe("0");

    const typeChip = chip("type");
    const kindOption = (kind: string) =>
      container.querySelector<HTMLButtonElement>(
        `[data-scrap-kind="${kind}"]`,
      )!;
    act(() => kindOption("image").click());
    // Types are a multi-select, so the popover stays open for more picks.
    expect(
      container.querySelector(".scrap-filters__popover--type"),
    ).not.toBeNull();
    expect(kindOption("image").getAttribute("aria-pressed")).toBe("true");
    expect(kindOption("all").getAttribute("aria-pressed")).toBe("false");
    expect(typeChip.hasAttribute("data-on")).toBe(true);
    act(() => kindOption("button").click());
    expect(kindOption("image").getAttribute("aria-pressed")).toBe("true");
    expect(kindOption("button").getAttribute("aria-pressed")).toBe("true");
    expect(typeChip.textContent).toContain("images, buttons");
    act(() => kindOption("button").click());
    expect(kindOption("button").getAttribute("aria-pressed")).toBe("false");

    act(() => chip("from").click());
    expect(count("are.na")).toBe("1");
    expect(count("example.com")).toBe("0");
  });

  describe("deleting several scraps", () => {
    const button = (text: string) =>
      [
        ...container.querySelectorAll<HTMLButtonElement>(
          ".scrap-collage__bulk-delete button",
        ),
      ].find((candidate) => candidate.textContent?.trim() === text);
    const onDelete = vi.fn(async (_items: ScrapItem[]) => {});
    /** Runs once its scraps are on the page, before the collage reacts to them. */
    function OnceShown({ run }: { run?: () => void }) {
      useLayoutEffect(() => run?.(), [run]);
      return null;
    }
    const show = (items: ScrapItem[], onceShown?: () => void) =>
      act(() => {
        root.render(
          <>
            <ScrapCollage
              items={items}
              seed={1}
              showKindFilter
              onDeleteScraps={onDelete}
            />
            <OnceShown run={onceShown} />
          </>,
        );
      });
    const select = (key: string) =>
      act(() => {
        container
          .querySelector(`[data-scrap-key="${key}"]`)!
          .dispatchEvent(
            new MouseEvent("click", { bubbles: true, shiftKey: true }),
          );
      });
    /** Two images picked up at different sizes that turn out to be one picture. */
    const regrouped = (items: ScrapItem[]) =>
      items.map((item) =>
        item.key === "s0" ? { ...item, key: "picture" } : item,
      );

    beforeEach(() => onDelete.mockClear());

    const open = (view: string) =>
      act(() =>
        [...container.querySelectorAll("button")]
          .find((candidate) => candidate.textContent === view)!
          .click(),
      );

    it.each(["archive", "packed"])(
      "never widens to everything in %s when the selected scrap regroups",
      (view) => {
        const items = buildItems(6);
        show(items);
        open(view);
        select("s0");
        act(() => button("delete this scrap")!.click());
        expect(button("delete")).toBeDefined();

        show(regrouped(items));
        expect(
          container.querySelector(".scrap-collage__bulk-delete"),
        ).toBeNull();
        expect(onDelete).not.toHaveBeenCalled();
      },
    );

    it.each(["archive", "packed"])(
      "keeps what is still selected in %s, and asks again",
      async (view) => {
        const items = buildItems(6);
        show(items);
        open(view);
        select("s0");
        select("s2");
        act(() => button("delete these 2")!.click());
        show(regrouped(items));
        expect(button("delete")).toBeUndefined();

        act(() => button("delete this scrap")!.click());
        await act(async () => button("delete")!.click());
        expect(onDelete.mock.calls[0][0].map((item) => item.key)).toEqual([
          "s2",
        ]);
      },
    );

    it("does not delete a scrap that arrives as delete is pressed", () => {
      show(buildItems(6));
      act(() =>
        [...container.querySelectorAll("button")]
          .find((candidate) => candidate.textContent?.startsWith("type"))!
          .click(),
      );
      act(() =>
        container
          .querySelector<HTMLButtonElement>('[data-scrap-kind="image"]')!
          .click(),
      );
      act(() => button("delete these 3")!.click());

      const press = vi.fn(() => button("delete")!.click());
      show(buildItems(8), press);
      expect(press).toHaveBeenCalledOnce();
      expect(onDelete).not.toHaveBeenCalled();
      expect(button("delete")).toBeUndefined();
      expect(button("delete these 4")).toBeDefined();
    });
  });
});
