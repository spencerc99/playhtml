// ABOUTME: Tests what a collage's share link does when the studio is left or the page closed around an upload.
// ABOUTME: Renders the real publish section against a stand-in share server.

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScrapItem } from "@movement/components/ScrapCollage";
import { PublishSection } from "../entrypoints/scraps/PublishSection";
import type {
  CollagePiece,
  CollagePublication,
  CollageRecord,
} from "../entrypoints/scraps/collageRecord";
import { publicationContentKey } from "../entrypoints/scraps/publishCollage";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "AAAAAAAAAAAAAAAAAAAAAA";

function piece(id: string): CollagePiece {
  return {
    id,
    scrapId: id,
    scrap: {
      id,
      key: id,
      kind: "heading",
      text: id,
      level: 1,
      styles: {},
      pageTitle: "A page",
      domain: "example.test",
      pageUrl: "https://example.test/a",
      ts: 1_000,
    } as ScrapItem,
    x: 10,
    y: 20,
    width: 100,
    height: 80,
    rotation: 0,
    z: 0,
    crop: { x: 0, y: 0, width: 1, height: 1 },
    flipX: false,
    flipY: false,
  };
}

function collage(pieces: CollagePiece[]): Omit<CollageRecord, "preview"> {
  return {
    id: "collage_1",
    title: "a walk",
    createdAt: 1,
    updatedAt: 1,
    frame: { width: 1500, height: 1000 },
    format: "postcard",
    paper: { color: "#fffdf9", grain: false },
    backShows: "pieces",
    pieces,
  };
}

interface Sent {
  method: string;
  pieces: string[];
  answer: () => void;
}

let sent: Sent[];
let record: Omit<CollageRecord, "preview">;
let shared: CollagePublication[];
let root: Root;
let container: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  shared = [];
  record = collage([piece("one"), piece("two")]);
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    const body = JSON.parse(
      (init.body as FormData).get("collage") as string,
    ) as { pieces: { content: { text: string } }[] };
    return new Promise<Response>((resolve) => {
      sent.push({
        method: init.method ?? "GET",
        pieces: body.pieces.map((each) => each.content.text),
        answer: () =>
          resolve(
            new Response(
              JSON.stringify(
                init.method === "PUT"
                  ? { id: ID, url: "https://viewer.test", revision: 1 }
                  : {
                      id: ID,
                      url: "https://viewer.test",
                      deleteToken: "token",
                    },
              ),
            ),
          ),
      });
    });
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function show(
  share: CollagePublication | undefined,
  changedAt = 1,
  isReplaced?: () => boolean,
) {
  act(() =>
    root.render(
      <PublishSection
        share={share}
        canShare
        record={() => record}
        workerUrl="https://share.test"
        materialFor={() => Promise.reject(new Error("no pictures here"))}
        onShared={(next) => shared.push(next)}
        onUnshared={() => {}}
        onProblem={() => {}}
        changedAt={changedAt}
        isReplaced={isReplaced}
      />,
    ),
  );
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

function liveLink(): CollagePublication {
  return {
    id: ID,
    deleteToken: "token",
    sharedAt: 1,
    url: "https://viewer.test",
    contentKey: publicationContentKey(record, undefined),
  };
}

/** Whether closing the page now makes the browser ask first. */
function closingAsks(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("PublishSection", () => {
  it("sends a waiting update as the studio is left", async () => {
    const link = liveLink();
    show(link);
    record = collage([piece("one")]);
    show(link, 2);
    await settle();
    expect(sent).toHaveLength(0);

    act(() => root.render(null));
    await settle();

    expect(sent.map(({ method, pieces }) => [method, pieces])).toEqual([
      ["PUT", ["one"]],
    ]);
  });

  it("leaves a waiting update to the studio that opens in its place", async () => {
    const link = liveLink();
    let replaced = false;
    show(link, 1, () => replaced);
    record = collage([piece("one")]);
    show(link, 2, () => replaced);
    await settle();

    replaced = true;
    act(() => root.render(null));
    await settle();

    expect(sent).toHaveLength(0);
  });

  it("sends nothing on leaving a link that is up to date", async () => {
    show(liveLink());
    act(() => root.render(null));
    await settle();
    expect(sent).toHaveLength(0);
  });

  it("catches a new link up when the collage changed while it uploaded", async () => {
    show(undefined);
    act(() => container.querySelector("button")!.click());
    await settle();
    record = collage([piece("one")]);
    show(undefined, 2);
    act(() => root.render(null));
    sent[0].answer();
    await settle();

    expect(sent.map(({ method, pieces }) => [method, pieces])).toEqual([
      ["POST", ["one", "two"]],
      ["PUT", ["one"]],
    ]);
    sent[1].answer();
    await settle();
    expect(shared.at(-1)?.contentKey).toBe(
      publicationContentKey(record, undefined),
    );
    expect(sent).toHaveLength(2);
  });

  it("asks before the page closes on an upload or a waiting update", async () => {
    show(undefined);
    expect(closingAsks()).toBe(false);
    act(() => container.querySelector("button")!.click());
    await settle();
    expect(closingAsks()).toBe(true);
    sent[0].answer();
    await settle();
    const link = shared[0];
    show(link, 2);
    expect(closingAsks()).toBe(false);

    record = collage([piece("one")]);
    show(link, 3);
    expect(closingAsks()).toBe(true);
  });
});
