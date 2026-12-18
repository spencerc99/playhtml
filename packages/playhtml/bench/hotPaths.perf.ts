// ABOUTME: Measures work per shared update and per pointer move as rooms grow.
// ABOUTME: Times include observer delivery. Operation counts are collected separately.
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { playhtml, elementHandlers } from "../src/index";
import * as snapshots from "../src/utils";
import { SpatialGrid } from "../src/cursors/spatial-grid";
import { createTransportCursorClient } from "../src/__tests__/presence-test-utils";
import {
  doc,
  initPage,
  median,
  now,
  provider,
  resetPage,
  writeCapabilityMetrics,
  type Metrics,
} from "./capabilities/harness";

const metrics: Metrics = {};
const samplesPerRun = 5;
beforeEach(resetPage);
afterAll(() => writeCapabilityMetrics("hotPaths", metrics));

async function measure(key: string, run: () => Promise<void>) {
  await run();
  const samples = [];
  for (let i = 0; i < samplesPerRun; i++) {
    const start = now();
    await run();
    samples.push(now() - start);
  }
  metrics[key] = median(samples);
}

function records(size: number) {
  return Object.fromEntries(
    Array.from({ length: size }, (_, id) => [
      "k" + id,
      { x: 0, y: id, label: "sticker", color: "#ffcc00" },
    ]),
  );
}

it("delivers each local edit and each incoming Yjs update to a renderer", async () => {
  let renders = 0;
  const element = document.createElement("div");
  element.id = "hot-board";
  element.setAttribute("can-play", "");
  Object.assign(element, {
    defaultData: records(200),
    updateElement: () => renders++,
  });
  document.body.append(element);
  await initPage("/hot-board");
  const handler = elementHandlers.get("can-play")!.get(element.id)!;

  // Prepare the incoming updates outside the timer. The sender's encoding
  // cost is separate from the work the receiving tab does before rendering.
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc()));
  const tag = peer.getMap<Y.Map<Y.Map<Y.Map<number>>>>("play").get("can-play")!;
  const row = tag.get(element.id)!.get("k0")!;
  const updates: Uint8Array[] = [];
  peer.on("update", (update) => updates.push(update));
  for (let i = 1; i <= 60 * (samplesPerRun + 1); i++) row.set("x", i);
  peer.destroy();
  let received = 0;
  const before = renders;
  await measure("sync_remote_ms", async () => {
    for (let i = 0; i < 60; i++) {
      Y.applyUpdate(doc(), updates[received++], provider());
      await Promise.resolve();
    }
  });
  expect(handler.data.k0.x).toBe(received);
  expect(renders - before).toBe(received);

  let written = 0;
  await measure("sync_local_ms", async () => {
    for (let i = 0; i < 60; i++) {
      handler.setData((draft: ReturnType<typeof records>) => {
        draft.k0.x = ++written;
      });
      await Promise.resolve();
    }
  });
  expect(handler.data.k0.x).toBe(written);
  expect(renders - before).toBe(received + written);
});

it("times data delivery independently of network traffic and listener count", async () => {
  await initPage("/hot-data");
  const point = playhtml.createPageData("point", { x: 0, y: 0 });
  let latest = 0;
  point.onUpdate(({ x }) => {
    latest = x;
  });
  let sent = 0;
  await measure("sync_point_ms", async () => {
    for (let i = 0; i < 1000; i++) {
      point.setData({ x: ++sent, y: i });
      await Promise.resolve();
    }
  });
  expect(latest).toBe(sent);
  point.destroy();

  for (const size of [10, 100, 1000]) {
    const channel = playhtml.createPageData("board" + size, records(size));
    let writes = 0;
    let delivered = 0;
    const edit = async () => {
      for (let i = 0; i < 20; i++) {
        channel.setData((draft) => {
          draft.k0.x = ++writes;
        });
        await Promise.resolve();
      }
    };
    const unsubscribe = channel.onUpdate((state) => {
      delivered = state.k0.x;
    });
    await measure("sync_map_" + size + "_ms", edit);
    expect(delivered).toBe(writes);
    if (size === 1000) {
      // A snapshot can visit maps directly instead of looking up each field.
      // Count those lookups outside the timing loop, with no writes in flight.
      // SyncedStore instruments individual maps, shadowing prototype.get.
      const board = doc()
        .getMap<Y.Map<Y.Map<unknown>>>("play")
        .get("__page__")!
        .get("board1000")!;
      const reads = vi.spyOn(board, "get");
      try {
        const snapshot = channel.getData();
        metrics.snapshot_lookups = reads.mock.calls.length;
        expect(snapshot.k0.x).toBe(writes);
      } finally {
        reads.mockRestore();
      }
    }
    unsubscribe();
    if (size === 1000) {
      await measure("sync_quiet_ms", edit);
      const spy = vi.spyOn(snapshots, "cloneStoreValue");
      try {
        await edit();
        metrics.quiet_snapshots = spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
      expect(channel.getData().k0.x).toBe(writes);
    }
    channel.destroy();
  }
});

it("hydrates a populated room and edits an ordered list", async () => {
  await initPage("/hot-list");
  const initial = Array.from({ length: 500 }, (_, id) => ({ id, votes: 0 }));
  const list = playhtml.createPageData("poll", { items: initial });
  // A fresh source excludes unrelated records retained across page resets.
  const source = new Y.Doc();
  const board = new Y.Array<Y.Map<number>>();
  source.getMap("play").set("items", board);
  board.push(
    initial.map(
      ({ id, votes }) =>
        new Y.Map<number>([
          ["id", id],
          ["votes", votes],
        ]),
    ),
  );
  const encoded = Y.encodeStateAsUpdate(source);
  source.destroy();
  await measure("sync_hydrate_ms", async () => {
    const joining = new Y.Doc();
    Y.applyUpdate(joining, encoded);
    const state = joining.getMap("play").toJSON();
    expect(state.items.length).toBe(500);
    joining.destroy();
  });
  let state = list.getData();
  list.onUpdate((next) => {
    state = next;
  });
  await measure("sync_list_ms", async () => {
    const items = state.items.slice();
    items.push({ id: 500, votes: 0 });
    list.setData({ items });
    await Promise.resolve();
    list.setData((draft) => {
      draft.items[250].votes++;
    });
    await Promise.resolve();
    list.setData({ items: state.items.slice(1).concat(state.items[0]) });
    await Promise.resolve();
    list.setData({ items: initial });
    await Promise.resolve();
  });
  expect(state.items).toEqual(initial);
  list.destroy();
});

it.each([20, 100, 500])(
  "moves a pointer among %i peers with distance filtering",
  async (size) => {
    vi.useFakeTimers();
    const identity = (publicKey: string) => ({
      publicKey,
      playerStyle: { colorPalette: ["#00ff00"] },
    });
    const { client, transport } = createTransportCursorClient({
      enabled: true,
      visibilityThreshold: 100,
      playerIdentity: identity("self") as any,
    });
    const move = (x: number) => {
      document.dispatchEvent(
        new MouseEvent("mousemove", { clientX: x, clientY: 20, bubbles: true }),
      );
      vi.advanceTimersByTime(17);
    };
    try {
      move(10);
      const peers = Object.fromEntries(
        Array.from({ length: size }, (_, i) => [
          "conn-" + i,
          {
            identity: identity("peer-" + i),
            cursor: {
              cursor: { x: 10 + i * 10, y: 20, pointer: "mouse" },
              page: "/",
              at: Date.now(),
            },
          },
        ]),
      );
      transport.emit({ type: "presence-sync", peers } as any);
      const cursors = document.querySelectorAll<HTMLElement>(
        ".playhtml-cursor-other",
      );
      expect(cursors.length).toBe(size);
      await measure("visibility_" + size + "_ms", async () => {
        for (let i = 0; i < 10; i++) move(i % 2 ? 10 : 150);
      });
      expect(
        Array.from(cursors).filter((el) => el.style.display === "block"),
      ).toHaveLength(10);
      if (size !== 500) return;
      const scans = vi.spyOn(SpatialGrid.prototype, "getAll");
      try {
        move(150);
        metrics.visibility_500_scans = scans.mock.calls.length;
        expect(
          Array.from(cursors).filter((el) => el.style.display === "block")
            .length,
        ).toBeGreaterThan(10);
      } finally {
        scans.mockRestore();
      }
    } finally {
      client.destroy();
      vi.useRealTimers();
    }
  },
);
