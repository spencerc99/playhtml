// ABOUTME: Verifies the new-tab internet-scraps launch card states, dismissal, and feature gate.
// ABOUTME: Covers the example pile, the reader's pile, the compact pile after dismissal or enough views, and the dark-feature case.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import browser from "webextension-polyfill";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PILE_CAPACITY, ScrapsLaunchCard, scrapSites } from "./ScrapsLaunchCard";

function cleanup(root: Root, container: HTMLDivElement) {
  act(() => root.unmount());
  container.remove();
}

const WEEK = { startTs: 1_000, endTs: 9_000 };

async function renderCard() {
  const container = document.createElement("div");
  const root = createRoot(container);
  document.body.appendChild(container);
  await act(async () => {
    root.render(<ScrapsLaunchCard range={WEEK} />);
  });
  return { container, root };
}

function scrapImage(key: string) {
  return {
    id: key,
    key,
    domain: "example.com",
    pageUrl: "https://example.com/page",
    ts: 1,
    pageTitle: "example",
    kind: "image" as const,
    src: `https://example.com/${key}.png`,
    alt: `${key} alt`,
    naturalWidth: 60,
    naturalHeight: 60,
  };
}

function mockScraps(scraps: unknown[], total = scraps.length) {
  vi.mocked(browser.runtime.sendMessage).mockImplementation(
    async (message: unknown) =>
      (message as { type: string }).type === "GET_SCRAP_COUNT"
        ? { total }
        : { scraps },
  );
}

describe("ScrapsLaunchCard", () => {
  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    Object.assign(browser.runtime, {
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
    });
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      wwoFeatureAccess: { features: { SCRAPS: { stage: "beta", available: true } }, checkedAt: 1 },
      wwoFeatureOverrides: { SCRAPS: true },
    });
    vi.mocked(browser.storage.local.set).mockResolvedValue(undefined);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("shows hosted examples when nothing has been collected yet", async () => {
    mockScraps([]);
    const { container, root } = await renderCard();

    try {
      expect(container.textContent).toContain("things you came across");
      expect(container.textContent).toContain("WWO now collects images");
      expect(container.textContent).not.toContain("so far");
      expect(container.querySelector(".scraps-launch__pile")).not.toBeNull();
      expect(
        container.querySelector(".scraps-launch__strip-chip")?.textContent,
      ).toBe("examples");
      expect(
        container.querySelector<HTMLAnchorElement>(".scraps-launch__cta")?.href,
      ).toBe("chrome-extension://test/scraps.html");
    } finally {
      cleanup(root, container);
    }
  });

  it("asks for the period's newest scraps and shows the reader's own pile", async () => {
    const scraps = Array.from({ length: 12 }, (_unused, index) =>
      scrapImage(`scrap-${index}`),
    );
    mockScraps(scraps);
    const { container, root } = await renderCard();

    try {
      expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
        type: "GET_SCRAPS",
        options: { limit: PILE_CAPACITY, range: WEEK },
      });
      expect(container.textContent).toContain("(12 scraps so far)");
      expect(container.querySelector(".scraps-launch__pile")).not.toBeNull();
      expect(container.querySelector(".scraps-launch__strip-chip")).toBeNull();
    } finally {
      cleanup(root, container);
    }
  });

  it("hides the previous period's pile while the next period loads", async () => {
    mockScraps([scrapImage("this-week")], 2);
    const { container, root } = await renderCard();

    try {
      expect(container.querySelector(".scraps-launch__pile")).not.toBeNull();

      let releaseNextWeek: (value: unknown) => void = () => {};
      vi.mocked(browser.runtime.sendMessage).mockImplementation(
        (message: unknown) =>
          (message as { type: string }).type === "GET_SCRAP_COUNT"
            ? Promise.resolve({ total: 2 })
            : new Promise((resolve) => {
                releaseNextWeek = resolve;
              }),
      );
      const lastWeek = { startTs: 10_000, endTs: 19_000 };
      await act(async () => {
        root.render(<ScrapsLaunchCard range={lastWeek} />);
      });
      expect(container.querySelector(".scraps-launch__pile")).toBeNull();

      await act(async () => {
        releaseNextWeek({ scraps: [scrapImage("last-week")] });
      });
      expect(container.querySelector(".scraps-launch__pile")).not.toBeNull();
      expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
        type: "GET_SCRAPS",
        options: { limit: PILE_CAPACITY, range: lastWeek },
      });
    } finally {
      cleanup(root, container);
    }
  });

  it("counts every collected scrap, not only the loaded page", async () => {
    mockScraps([scrapImage("only")], 431);
    const { container, root } = await renderCard();

    try {
      expect(container.textContent).toContain("(431 scraps so far)");
    } finally {
      cleanup(root, container);
    }
  });

  it("keeps the pile as a compact window once the text is dismissed", async () => {
    mockScraps([scrapImage("kept")], 7);
    const { container, root } = await renderCard();

    try {
      const dismiss = container.querySelector<HTMLButtonElement>(
        ".scraps-launch__dismiss",
      );
      expect(dismiss).not.toBeNull();

      await act(async () => {
        dismiss?.click();
      });

      expect(container.querySelector(".scraps-launch__text")).toBeNull();
      expect(container.querySelector("h2")?.textContent).toBe("things you came across");
      expect(container.querySelector(".scraps-launch--compact")).not.toBeNull();
      expect(
        container.querySelector(".scraps-launch__sites")?.textContent,
      ).toBe("from 1 siteexample.com1");
      expect(container.querySelector(".scraps-launch__pile")).not.toBeNull();
      expect(
        container.querySelector(".scraps-launch__footer-link")?.textContent,
      ).toBe("view all 7 →");
      expect(browser.storage.local.set).toHaveBeenCalledWith({
        "announcement_seen_scraps-2026-08-newtab": "dismissed",
      });
    } finally {
      cleanup(root, container);
    }
  });

  it("leaves nothing behind once dismissed with no scraps yet", async () => {
    mockScraps([]);
    const { container, root } = await renderCard();

    try {
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>(".scraps-launch__dismiss")
          ?.click();
      });

      expect(container.querySelector(".scraps-launch")).toBeNull();
    } finally {
      cleanup(root, container);
    }
  });

  it("does not render while the scraps feature is unreachable", async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      wwoFeatureAccess: { features: { SCRAPS: { stage: "beta", available: false } }, checkedAt: 1 },
      wwoFeatureOverrides: { SCRAPS: true },
    });
    mockScraps([]);
    const { container, root } = await renderCard();

    try {
      expect(container.querySelector(".scraps-launch")).toBeNull();
      expect(browser.runtime.sendMessage).not.toHaveBeenCalled();
    } finally {
      cleanup(root, container);
    }
  });

  it("shows the pile as drift even when the scraps page was left on packed", async () => {
    localStorage.setItem("scraps-drift-layout", "packed");
    mockScraps([scrapImage("one"), scrapImage("two")]);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 300),
    );
    const { container, root } = await renderCard();

    try {
      const tiles = container.querySelectorAll(".scrap-collage__tile");
      expect(tiles).toHaveLength(2);
      expect(
        container.querySelector(".scrap-collage__tile--packed"),
      ).toBeNull();
    } finally {
      cleanup(root, container);
      localStorage.clear();
    }
  });

  it("lists the pile's sites with the most scraps first", () => {
    const at = (domain: string, ts: number, faviconUrl?: string) => ({
      ...scrapImage(`${domain}-${ts}`),
      domain,
      ts,
      faviconUrl,
    });
    expect(
      scrapSites([
        at("a.com", 1),
        at("b.com", 5),
        at("b.com", 2, "https://b.com/icon.png"),
        at("c.com", 9),
        at("a.com", 3),
      ]),
    ).toEqual([
      { domain: "b.com", count: 2, faviconUrl: "https://b.com/icon.png" },
      { domain: "a.com", count: 2, faviconUrl: undefined },
      { domain: "c.com", count: 1, faviconUrl: undefined },
    ]);
  });
});

describe("ScrapsLaunchCard notice views", () => {
  const VIEWS_KEY = "announcement_views_scraps-2026-08-newtab";
  const SEEN_KEY = "announcement_seen_scraps-2026-08-newtab";
  let stored: Record<string, unknown>;
  let scrollNoticeIntoView: (() => void) | null;

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    stored = {
      wwoFeatureAccess: { features: { SCRAPS: { stage: "beta", available: true } }, checkedAt: 1 },
      wwoFeatureOverrides: { SCRAPS: true },
    };
    scrollNoticeIntoView = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          scrollNoticeIntoView = () =>
            this.callback(
              [{ target, isIntersecting: true } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            );
        }
        unobserve() {}
        disconnect() {
          scrollNoticeIntoView = null;
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    document.body.innerHTML = "";
  });

  // Fresh modules stand in for a new page load; storage carries over.
  async function openPage() {
    vi.resetModules();
    const react = await import("react");
    const { createRoot: createPageRoot } = await import("react-dom/client");
    const { default: pageBrowser } = await import("webextension-polyfill");
    const { ScrapsLaunchCard: Card } = await import("./ScrapsLaunchCard");
    vi.mocked(pageBrowser.storage.local.get).mockImplementation(
      async () => ({ ...stored }),
    );
    vi.mocked(pageBrowser.storage.local.set).mockImplementation(
      async (values) => void Object.assign(stored, values),
    );
    vi.mocked(pageBrowser.runtime.sendMessage).mockImplementation(
      async (message: unknown) =>
        (message as { type: string }).type === "GET_SCRAP_COUNT"
          ? { total: 1 }
          : { scraps: [scrapImage("one")] },
    );

    const container = document.createElement("div");
    document.body.appendChild(container);
    let root = createPageRoot(container);
    const mount = () =>
      react.act(async () => root.render(<Card range={WEEK} />));
    await mount();
    return {
      container,
      noticeShown: () =>
        container.querySelector(".scraps-launch__text") !== null,
      scrollToNotice: () => react.act(async () => scrollNoticeIntoView?.()),
      dismiss: () =>
        react.act(async () =>
          container
            .querySelector<HTMLButtonElement>(".scraps-launch__dismiss")
            ?.click(),
        ),
      remount: async () => {
        react.act(() => root.unmount());
        root = createPageRoot(container);
        await mount();
      },
      close: () => react.act(() => root.unmount()),
    };
  }

  it("dismisses itself after three page opens that showed the notice", async () => {
    for (const view of [1, 2, 3]) {
      const page = await openPage();
      await page.scrollToNotice();
      expect(page.noticeShown()).toBe(true);
      expect(stored[VIEWS_KEY]).toBe(view);
      page.close();
    }
    expect(stored[SEEN_KEY]).toBe("dismissed");

    const next = await openPage();
    expect(next.noticeShown()).toBe(false);
    expect(
      next.container.querySelector(".scraps-launch--compact"),
    ).not.toBeNull();
    next.close();
  });

  it("keeps the notice for the rest of the page open that reached the limit", async () => {
    stored[VIEWS_KEY] = 2;
    const page = await openPage();
    await page.scrollToNotice();
    expect(stored[SEEN_KEY]).toBe("dismissed");
    await page.remount();
    expect(page.noticeShown()).toBe(true);

    await page.dismiss();
    await page.remount();
    expect(page.noticeShown()).toBe(false);
    page.close();
  });

  it("honors a dismissal made in another tab when the period changes", async () => {
    const page = await openPage();
    await page.scrollToNotice();
    stored[SEEN_KEY] = "dismissed";
    await page.remount();
    expect(page.noticeShown()).toBe(false);
    page.close();
  });

  it("does not count a page open where the notice stayed off screen", async () => {
    const page = await openPage();
    expect(page.noticeShown()).toBe(true);
    expect(stored[VIEWS_KEY]).toBeUndefined();
    page.close();
  });

  it("counts one view per page open, however often the period changes", async () => {
    const page = await openPage();
    await page.scrollToNotice();
    await page.remount();
    await page.scrollToNotice();
    expect(page.noticeShown()).toBe(true);
    expect(stored[VIEWS_KEY]).toBe(1);
    page.close();
  });
});
