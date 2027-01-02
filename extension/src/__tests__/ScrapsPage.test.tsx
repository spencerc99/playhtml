// ABOUTME: Tests how the scraps page follows scraps kept or deleted while it is open.
// ABOUTME: A large archive must never shrink to its first page under whoever is scrolled into it.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import browser from "webextension-polyfill";
import type { ScrapItem } from "@movement/components/ScrapCollage";
import type { ScrapRecord } from "../entrypoints/scraps/scrapItems";

/** Every list of scraps the archive was drawn with, in order. */
const drawn: string[][] = [];
/** Which picture each image address shows, as the background last worked out. */
let pictures: Record<string, string> = {};
let shown: ScrapItem[] = [];
let deleteFromArchive: ((items: ScrapItem[]) => Promise<void>) | undefined;

vi.mock("@movement/components/ScrapCollage", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@movement/components/ScrapCollage")
  >()),
  ScrapCollage: (props: {
    items: ScrapItem[];
    onDeleteScraps?: (items: ScrapItem[]) => Promise<void>;
  }) => {
    drawn.push(props.items.map((item) => item.id));
    shown = props.items;
    deleteFromArchive = props.onDeleteScraps;
    return null;
  },
}));
vi.mock("../entrypoints/scraps/localScrapImages", () => ({
  serveLocalScrapImages: vi.fn(),
  keepCollageImages: vi.fn(),
  inBackground: vi.fn(),
}));
vi.mock("../storage/ScrapImageCopies", () => ({
  readPictures:
    async () => (image: { src: string; contentHash?: string }) => {
      const picture = pictures[image.src];
      return picture && { hash: image.contentHash, storedAt: 0, picture };
    },
}));
vi.mock("../components/ExtensionPageNav", () => ({
  ExtensionPageNav: () => null,
}));

function heading(id: string, ts: number): ScrapRecord {
  return {
    kind: "heading",
    id,
    key: id,
    text: `heading ${id}`,
    level: 1,
    styles: {},
    pageTitle: "",
    domain: "example.com",
    pageUrl: "https://example.com/",
    ts,
  };
}

function image(id: string, ts: number, width: number): ScrapRecord {
  return {
    kind: "image",
    id,
    key: id,
    src: `https://images.test/${id}`,
    contentHash: id.repeat(64),
    naturalWidth: width,
    naturalHeight: width,
    pageTitle: "",
    domain: "example.com",
    pageUrl: `https://example.com/${id}`,
    ts,
  };
}

/** What the background holds, newest first, handed out two at a time. */
let stored: ScrapRecord[] = [];
let holdNextPage: Promise<void> | null = null;

async function answer(message: unknown): Promise<unknown> {
  const { type, options, ids } = message as {
    type: string;
    options?: { cursor?: { id: string } };
    ids?: string[];
  };
  if (type === "GET_SCRAPS") {
    const list = [...stored];
    if (options?.cursor && holdNextPage) await holdNextPage;
    const start = options?.cursor
      ? list.findIndex((record) => record.id === options.cursor!.id) + 1
      : 0;
    const scraps = list.slice(start, start + 2);
    const last = scraps[scraps.length - 1];
    return {
      scraps,
      nextCursor: start + 2 < list.length ? { ts: last.ts, id: last.id } : null,
    };
  }
  if (type === "DELETE_SCRAPS") {
    stored = stored.filter((record) => !ids?.includes(record.id));
    return { success: true, deleted: ids?.length, ids };
  }
  return undefined;
}

let root: Root;
let container: HTMLDivElement;

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

function scrapsChanged(): void {
  act(() => {
    for (const [listener] of vi.mocked(browser.runtime.onMessage.addListener)
      .mock.calls) {
      (listener as unknown as (message: unknown) => void)({
        type: "SCRAP_PHOTOS_UPDATED",
      });
    }
  });
}

beforeEach(async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  drawn.length = 0;
  pictures = {};
  holdNextPage = null;
  stored = [5, 4, 3, 2, 1].map((n) => heading(`s${n}`, n));
  vi.mocked(browser.runtime.onMessage.addListener).mockClear();
  vi.mocked(browser.runtime.sendMessage).mockImplementation(answer as never);
  const { ScrapsPage } = await import("../entrypoints/scraps/scraps");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<ScrapsPage />));
  await settle();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the open scraps page", () => {
  it("folds a thumbnail into its original from the same site once matched, and deletes both", async () => {
    // The last one looks the same but was met on another site.
    stored = [
      image("a", 9, 200),
      image("b", 8, 900),
      { ...image("c", 7, 400), domain: "elsewhere.test" },
      heading("s1", 1),
    ];
    scrapsChanged();
    await settle();
    expect(drawn.at(-1)).toEqual(["a", "b", "c", "s1"]);

    pictures = {
      "https://images.test/a": "b".repeat(64),
      "https://images.test/b": "b".repeat(64),
      "https://images.test/c": "b".repeat(64),
    };
    scrapsChanged();
    await settle();
    expect(drawn.at(-1)).toEqual(["a", "c", "s1"]);
    expect(shown[0]).toMatchObject({ src: "https://images.test/b" });

    await act(async () => deleteFromArchive!([shown[0]]));
    expect(stored.map((record) => record.id)).toEqual(["c", "s1"]);
    expect(drawn.at(-1)).toEqual(["c", "s1"]);
  });

  it("adds a scrap kept in another tab without dropping back to the first page", async () => {
    expect(drawn.at(-1)).toHaveLength(5);
    drawn.length = 0;

    stored = [heading("s6", 6), ...stored];
    scrapsChanged();
    await settle();

    expect(drawn.at(-1)).toEqual(["s6", "s5", "s4", "s3", "s2", "s1"]);
    expect(Math.min(...drawn.map((ids) => ids.length))).toBeGreaterThanOrEqual(
      5,
    );
  });

  it("does not bring back a scrap deleted while the list was being read", async () => {
    let release = () => {};
    holdNextPage = new Promise((resolve) => {
      release = resolve;
    });
    scrapsChanged();
    await settle();
    await act(async () => {
      await deleteFromArchive?.([
        { ...heading("s5", 5) } as unknown as ScrapItem,
      ]);
    });
    drawn.length = 0;
    release();
    await settle();

    expect(drawn.at(-1)).toEqual(["s4", "s3", "s2", "s1"]);
  });

  it("keeps what it shows when the scraps cannot be read again", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(browser.runtime.sendMessage).mockRejectedValue(new Error("gone"));
    scrapsChanged();
    await settle();
    expect(drawn.at(-1)).toHaveLength(5);
    expect(container.textContent).not.toContain("could not be gathered");
    quiet.mockRestore();
  });
});
