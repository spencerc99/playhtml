// ABOUTME: Checks when a room sends document updates right away and when it merges them.
// ABOUTME: Runs the real y-partyserver startup so a change in its listeners is caught.
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import * as decoding from "lib0/decoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import {
  createBroadcastCoalescer,
  getBroadcastWaitMs,
  MAX_BROADCAST_WAIT_MS,
  startWithCoalescedBroadcasts,
} from "../broadcastCoalescer";
import {
  encodeDocToBase64,
  jsonToDoc,
  replaceDocFromSnapshot,
  REPLACE_DOC_ORIGIN,
} from "../docUtils";

mock.module("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  },
  env: {
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_KEY: "test-supabase-key",
    ADMIN_TOKEN: "test-admin-token",
    PARTYKIT_BRIDGE_SECRET: "test-bridge-secret",
    Main: {},
  },
}));

const START = 1_800_000_000_000;

// A hand-rolled clock, so a send can appear to take time: like a Durable
// Object's, it only moves between callbacks.
let now = START;
let timers: Array<{ id: number; at: number; run: () => void }> = [];
let nextTimerId = 1;
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
let dateSpy: ReturnType<typeof spyOn>;

beforeEach(() => {
  now = START;
  timers = [];
  dateSpy = spyOn(Date, "now").mockImplementation(() => now);
  globalThis.setTimeout = ((run: () => void, ms = 0) => {
    const id = nextTimerId++;
    timers.push({ id, at: now + ms, run });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    timers = timers.filter((timer) => timer.id !== id);
  }) as unknown as typeof clearTimeout;
});

afterEach(() => {
  dateSpy.mockRestore();
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
});

/** Moves the clock and runs the timers that were due before the move. */
function advance(ms: number): void {
  now += ms;
  const due = timers.filter((timer) => timer.at <= now);
  timers = timers.filter((timer) => timer.at > now);
  for (const timer of due.sort((a, b) => a.at - b.at)) timer.run();
}

function createCoalescedDoc() {
  const doc = new Y.Doc();
  const sent: Uint8Array[] = [];
  const coalescer = createBroadcastCoalescer((update) => sent.push(update), {
    replaceOrigin: REPLACE_DOC_ORIGIN,
  });
  doc.on("update", coalescer.listener);
  const map = doc.getMap<number>("play");
  return { doc, map, sent, coalescer };
}

function readBack(updates: Uint8Array[]): Record<string, unknown> {
  const doc = new Y.Doc();
  for (const update of updates) Y.applyUpdate(doc, update);
  return doc.getMap("play").toJSON();
}

describe("getBroadcastWaitMs", () => {
  it("adds no wait when a send is too quick to measure", () => {
    expect(getBroadcastWaitMs(0)).toBe(0);
    expect(getBroadcastWaitMs(1)).toBe(0);
  });

  it("waits as long as the send took, up to the cap", () => {
    expect(getBroadcastWaitMs(12)).toBe(12);
    expect(getBroadcastWaitMs(5_000)).toBe(MAX_BROADCAST_WAIT_MS);
  });
});

describe("createBroadcastCoalescer", () => {
  it("sends each update right away while sends are quick", () => {
    const { map, sent } = createCoalescedDoc();
    for (let count = 1; count <= 3; count += 1) {
      map.set("count", count);
      expect(sent).toHaveLength(count);
      advance(0);
    }
  });

  it("merges updates that arrive during and after a slow send", () => {
    const { map, sent } = createCoalescedDoc();
    map.set("a", 1);
    expect(sent).toHaveLength(1);

    map.set("b", 2);
    advance(20);
    map.set("a", 3);
    expect(sent).toHaveLength(1);

    advance(20);
    expect(sent).toHaveLength(2);
    expect(readBack(sent)).toEqual({ a: 3, b: 2 });
  });

  it("goes back to sending right away once the room is quiet", () => {
    const { map, sent } = createCoalescedDoc();
    map.set("a", 1);
    advance(20);
    advance(20);

    map.set("a", 2);
    expect(sent).toHaveLength(2);
  });

  it("flush sends waiting updates once", () => {
    const { map, sent, coalescer } = createCoalescedDoc();
    map.set("a", 1);
    map.set("a", 2);
    coalescer.flush();
    coalescer.flush();
    expect(sent).toHaveLength(2);

    advance(1_000);
    expect(sent).toHaveLength(2);
    expect(readBack(sent)).toEqual({ a: 2 });
  });

  it("never merges edits with a document swap", () => {
    const { doc, map, sent } = createCoalescedDoc();
    map.set("a", 1);
    map.set("a", 2);
    expect(sent).toHaveLength(1);

    const fresh = jsonToDoc({ "can-move": { lamp: { x: 5 } } });
    replaceDocFromSnapshot(doc, encodeDocToBase64(fresh));

    // The waiting edit left on its own, before the swapped-in document.
    expect(sent).toHaveLength(3);
    expect(readBack(sent.slice(0, 2))).toEqual({ a: 2 });
    expect(readBack(sent.slice(2))).toEqual({ "can-move": { lamp: { x: 5 } } });
  });
});

describe("startWithCoalescedBroadcasts", () => {
  it("leaves broadcasts alone when the library's listeners are not recognised", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const doc = new Y.Doc();
    const seen: string[] = [];
    try {
      const coalescer = await startWithCoalescedBroadcasts(
        doc,
        () => {
          doc.on("update", () => seen.push("one"));
          doc.on("update", () => seen.push("two"));
        },
        { replaceOrigin: REPLACE_DOC_ORIGIN }
      );
      expect(coalescer).toBeNull();
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }

    doc.getMap("play").set("a", 1);
    expect(seen).toEqual(["one", "two"]);
  });
});

describe("PartyServer broadcasts", () => {
  async function createRoom() {
    const { PartyServer } = await import("../party");
    const doc = new Y.Doc() as Y.Doc & {
      awareness: awarenessProtocol.Awareness;
    };
    doc.awareness = new awarenessProtocol.Awareness(doc);
    const received: Array<Uint8Array | string> = [];
    const connection = {
      send: (message: Uint8Array | string) => received.push(message),
    };
    const room = Object.create(PartyServer.prototype, {
      name: { value: "busy-room" },
      document: { value: doc },
      onLoad: { value: async () => {} },
      onSave: { value: async () => {} },
      getConnections: { value: () => [connection] },
    }) as any;
    await room.startRealtimeSync();
    received.length = 0;
    return { room, doc, received };
  }

  function applyMessages(messages: Array<Uint8Array | string>): Y.Doc {
    const doc = new Y.Doc();
    for (const message of messages) {
      if (typeof message === "string") continue;
      const decoder = decoding.createDecoder(message);
      expect(decoding.readVarUint(decoder)).toBe(0);
      expect(decoding.readVarUint(decoder)).toBe(
        syncProtocol.messageYjsUpdate
      );
      Y.applyUpdate(doc, decoding.readVarUint8Array(decoder));
    }
    return doc;
  }

  it("merges a burst of edits into one message", async () => {
    const { doc, received } = await createRoom();
    const map = doc.getMap("play");
    for (let step = 1; step <= 50; step += 1) map.set("x", step);
    advance(10);
    advance(10);

    expect(received).toHaveLength(2);
    expect(applyMessages(received).getMap("play").toJSON()).toEqual({ x: 50 });
    doc.awareness.destroy();
  });

  it("delivers waiting edits before a room-reset message", async () => {
    const { room, doc, received } = await createRoom();
    const map = doc.getMap("play");
    map.set("x", 1);
    map.set("x", 2);
    expect(received).toHaveLength(1);

    room.broadcastCustomMessage(room.getRoomResetMessage(START));

    expect(received).toHaveLength(3);
    expect(received[2]).toStartWith("__YPS:");
    expect(applyMessages(received).getMap("play").toJSON()).toEqual({ x: 2 });
    doc.awareness.destroy();
  });
});
