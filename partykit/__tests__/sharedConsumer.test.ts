// ABOUTME: Drives a room that reads shared elements from another page's room.
// ABOUTME: Checks what it sends back to the source and which permissions it reports.
import { beforeEach, describe, expect, it, mock } from "bun:test";
import * as Y from "yjs";
import { docToJson, jsonToDoc } from "../docUtils";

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

const SOURCE = "source-room";
const SOURCE_DATA = { "can-toggle": { lamp: { on: true } } };

// Requests the consumer sent to the source room, in order.
let requests: any[] = [];

beforeEach(async () => {
  requests = [];
  const { env } = (await import("cloudflare:workers")) as any;
  env.PARTYKIT_BRIDGE_SECRET = "test-bridge-secret";
  env.Main = {
    idFromName: (name: string) => name,
    get: () => ({
      setName: async () => {},
      fetch: async (request: Request) => {
        const body = (await request.json()) as any;
        requests.push(body);
        if (body.action === "subscribe") {
          return Response.json({ ok: true, subtrees: SOURCE_DATA });
        }
        if (body.action === "export-permissions") {
          return Response.json({ permissions: { lamp: "read-only" } });
        }
        return Response.json({ ok: true, applied: true });
      },
    }),
  };
});

async function createConsumerRoom(document: Y.Doc) {
  const { PartyServer } = await import("../party");
  const sent: string[] = [];
  const room = Object.create(PartyServer.prototype, {
    name: { value: "consumer-room" },
    document: { value: document },
    observersAttached: { value: false, writable: true },
    pendingBridgeChanges: { value: new Set(), writable: true },
    pendingBridgeCreations: { value: new Set(), writable: true },
    cachedSubscribers: { value: null, writable: true },
    bridgeHealth: {
      value: { shouldSend: () => true, recordResult: () => false },
    },
    canWriteSharedData: { value: () => true },
    scheduleBridgeFlush: { value: () => {} },
    pruneBridgeLeases: { value: async () => [] },
    getResetEpoch: { value: async () => null },
    getSharedPermissions: { value: async () => ({}) },
    getSharedReferences: {
      value: async () => [{ sourceRoomId: SOURCE, elementIds: ["lamp"] }],
    },
    setSharedReferences: { value: async () => {} },
    sendCustomMessage: {
      value: (_connection: unknown, message: string) => sent.push(message),
    },
  }) as any;
  await room.attachImmediateBridgeObservers();
  return { room, sent };
}

// Applies `edit` the way a visitor's browser would: as a remote update.
function editAsVisitor(document: Y.Doc, edit: (play: Y.Map<any>) => void) {
  const visitor = new Y.Doc();
  Y.applyUpdate(visitor, Y.encodeStateAsUpdate(document));
  visitor.transact(() => edit(visitor.getMap("play")));
  Y.applyUpdate(document, Y.encodeStateAsUpdate(visitor), "connection");
}

describe("a room that reads a shared element", () => {
  it("takes the source's data when a visitor creates the record with defaults", async () => {
    const document = new Y.Doc();
    const { room } = await createConsumerRoom(document);

    editAsVisitor(document, (play) => {
      const lamp = new Y.Map();
      lamp.set("on", false);
      const tag = new Y.Map();
      tag.set("lamp", lamp);
      play.set("can-toggle", tag);
    });
    await room.flushBridgeUpdates(document);

    expect(requests.map((request) => request.action)).toEqual(["subscribe"]);
    expect(docToJson(document)).toEqual(SOURCE_DATA);
  });

  it("sends a visitor's edit to the source", async () => {
    const document = jsonToDoc({ "can-toggle": { lamp: { on: true } } });
    const { room } = await createConsumerRoom(document);

    editAsVisitor(document, (play) => {
      play.get("can-toggle").get("lamp").set("on", false);
    });
    await room.flushBridgeUpdates(document);

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      action: "apply-subtrees-immediate",
      originKind: "consumer",
      subtrees: { "can-toggle": { lamp: { on: false } } },
    });
  });

  it("reports the permissions the source declared", async () => {
    const { room, sent } = await createConsumerRoom(new Y.Doc());

    await room.onCustomMessage(
      { id: "conn-1" },
      JSON.stringify({ type: "export-permissions", elementIds: ["lamp"] })
    );

    expect(sent).toEqual([
      JSON.stringify({ permissions: { lamp: "read-only" } }),
    ]);
  });
});
