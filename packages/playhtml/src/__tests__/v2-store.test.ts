// ABOUTME: Verifies optimistic version 2 client synchronization and reconciliation.
// ABOUTME: Drives client stores and reconnect transport against the shared apply engine.

import { describe, expect, it, vi } from "vitest";
import type {
  ClientOperationMessage,
  ClientToServerMessage,
  Operation,
  ReceivedOperation,
  RoomSnapshot,
  SequencedOperation,
  ServerOperationMessage,
  ServerOperationRejectedMessage,
  ServerToClientMessage,
} from "@playhtml/common";
import { encodeServerMessage, expandClientMessage } from "@playhtml/common";
import {
  PENDING_OPERATION_MAX_AGE_MS,
  PROTOCOL_VERSION,
} from "@playhtml/common";
import {
  applyOperation,
  checkSnapshotIntegrity,
  packSnapshot,
} from "@playhtml/common";
import { V2Store, type V2StoreTransport } from "../v2/store";
import { UPDATE_SEND_INTERVAL_MS } from "../updateCoalescer";
import {
  V2Transport,
  type ReceivedSnapshotMessage,
  type V2Socket,
  type V2SocketFactory,
} from "../v2/transport";
import {
  RECONNECT_DELAY_JITTER_MS,
  RECONNECT_DELAY_MIN_MS,
} from "../presence-transport";

const initialSnapshot = (): RoomSnapshot => ({
  state: {
    play: {
      first: { count: 0, items: ["base"] },
      second: { count: 0 },
    },
  },
  arrays: [
    {
      capability: "play",
      elementId: "first",
      path: ["items"],
      itemIds: ["base-item"],
    },
  ],
  lastMutationIds: {},
});

class InProcessServer {
  snapshot: RoomSnapshot;
  generation = 1;
  sequence = 0;

  constructor(snapshot: RoomSnapshot = initialSnapshot()) {
    this.snapshot = structuredClone(snapshot);
  }

  receive(message: ClientToServerMessage): ServerToClientMessage | undefined {
    if (message.type === "snapshot-request") {
      const received = this.snapshotMessage();
      return { ...received, snapshot: packSnapshot(received.snapshot) };
    }
    if (message.type === "play-event") return undefined;
    if (message.generation !== this.generation) {
      return {
        type: "operation-rejected",
        protocolVersion: PROTOCOL_VERSION,
        sequence: this.sequence,
        clientId: message.clientId,
        mutationId: message.mutationId,
        code: "stale-generation",
        message: "The room was reset",
      };
    }
    if (
      message.mutationId <=
      (this.snapshot.lastMutationIds[message.clientId] ?? 0)
    ) {
      return undefined;
    }

    const applied = applyOperation(this.snapshot, message.operation);
    if (!applied.ok) {
      return {
        type: "operation-rejected",
        protocolVersion: PROTOCOL_VERSION,
        sequence: this.sequence,
        clientId: message.clientId,
        mutationId: message.mutationId,
        code: applied.code,
        message: applied.message,
      };
    }
    this.sequence += 1;
    this.snapshot = {
      ...applied.snapshot,
      lastMutationIds: {
        ...applied.snapshot.lastMutationIds,
        [message.clientId]: message.mutationId,
      },
    };
    return {
      type: "operation",
      protocolVersion: PROTOCOL_VERSION,
      payload: {
        sequence: this.sequence,
        generation: this.generation,
        clientId: message.clientId,
        mutationId: message.mutationId,
        operation: message.operation,
      },
    };
  }

  applyRemote(
    clientId: string,
    mutationId: number,
    operation: Operation,
  ): ServerOperationMessage {
    const result = this.receive({
      type: "operation",
      protocolVersion: PROTOCOL_VERSION,
      generation: this.generation,
      clientId,
      mutationId,
      operation,
    });
    if (!result || result.type !== "operation") {
      throw new Error("Remote operation was not accepted");
    }
    return result;
  }

  snapshotMessage(): ReceivedSnapshotMessage {
    return {
      type: "snapshot",
      protocolVersion: PROTOCOL_VERSION,
      sequence: this.sequence,
      generation: this.generation,
      snapshot: structuredClone(this.snapshot),
    };
  }
}

const LOCAL_CLIENT_ID = "local-client";

// What the local client's transport hands the store for an accepted
// operation: the mutation number is there only for the client's own.
const received = ({
  sequence,
  generation,
  clientId,
  mutationId,
  operation,
}: SequencedOperation): ReceivedOperation =>
  clientId === LOCAL_CLIENT_ID
    ? { sequence, generation, mutationId, operation }
    : { sequence, generation, operation };

class StoreTransport implements V2StoreTransport {
  sent: ClientOperationMessage[] = [];
  snapshotRequests = 0;

  send(messages: readonly ClientOperationMessage[]): void {
    this.sent.push(...messages);
  }

  requestSnapshot(): void {
    this.snapshotRequests += 1;
  }
}

const createStore = (
  transport = new StoreTransport(),
  snapshot = initialSnapshot(),
) => ({
  transport,
  store: new V2Store({
    snapshot,
    generation: 1,
    transport,
    clientId: "local-client",
  }),
});

const element = <Value>(snapshot: RoomSnapshot, elementId: string): Value =>
  snapshot.state.play[elementId] as Value;

const waitForOutgoingFlush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, UPDATE_SEND_INTERVAL_MS + 20));

class FakeSocket implements V2Socket {
  readyState = WebSocket.CONNECTING;
  sent: string[] = [];
  private listeners = new Map<string, Set<EventListener>>();

  send(message: string): void {
    this.sent.push(message);
  }

  close(): void {
    this.readyState = WebSocket.CLOSED;
  }

  addEventListener(type: string, listener: EventListener): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  open(): void {
    this.readyState = WebSocket.OPEN;
    this.dispatch("open", new Event("open"));
  }

  disconnect(): void {
    this.readyState = WebSocket.CLOSED;
    this.dispatch("close", new Event("close"));
  }

  receive(message: ServerToClientMessage): void {
    for (const data of encodeServerMessage(message, LOCAL_CLIENT_ID)) {
      this.dispatch("message", new MessageEvent("message", { data }));
    }
  }

  receiveRaw(data: string): void {
    this.dispatch("message", new MessageEvent("message", { data }));
  }

  private dispatch(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

describe("V2Store", () => {
  it("replaces only changed element values inside its live snapshot", () => {
    const { store } = createStore();
    const liveSnapshot = store.getSnapshot();
    const state = liveSnapshot.state;
    const capability = liveSnapshot.state.play;
    const first = liveSnapshot.state.play.first;
    const second = liveSnapshot.state.play.second;

    store.mutate<{ count: number }>("play", "second", (draft) => {
      draft.count = 1;
    });

    expect(store.getSnapshot()).toBe(liveSnapshot);
    expect(liveSnapshot.state).toBe(state);
    expect(liveSnapshot.state.play).toBe(capability);
    expect(liveSnapshot.state.play.first).toBe(first);
    expect(liveSnapshot.state.play.second).not.toBe(second);
    expect(checkSnapshotIntegrity(liveSnapshot)).toEqual({ ok: true });
  });

  it("notifies room listeners only after a multi-operation view is complete", () => {
    const { store } = createStore();
    const listener = vi.fn((value: RoomSnapshot) => {
      expect(
        element<{ count: number; items: string[] }>(value, "first"),
      ).toEqual({ count: 1, items: ["base", "added"] });
      expect(checkSnapshotIntegrity(value)).toEqual({ ok: true });
    });
    store.subscribeRoom(listener);

    store.mutate<{ count: number; items: string[] }>(
      "play",
      "first",
      (draft) => {
        draft.count = 1;
        draft.items.push("added");
      },
    );

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("applies a mutation optimistically and retires it on its server echo", async () => {
    const server = new InProcessServer();
    const { store, transport } = createStore();

    const [message] = store.mutate<{ count: number; items: string[] }>(
      "play",
      "first",
      (draft) => {
        draft.count = 1;
      },
    );

    expect(element<{ count: number }>(store.getSnapshot(), "first").count).toBe(
      1,
    );
    expect(store.getPendingOperations()).toHaveLength(1);
    await waitForOutgoingFlush();
    const echo = server.receive(message);
    expect(echo?.type).toBe("operation");
    store.applyServerOperation(received(echo.payload));

    expect(store.getPendingOperations()).toHaveLength(0);
    expect(element<{ count: number }>(store.getSnapshot(), "first").count).toBe(
      1,
    );
    expect(transport.sent[0].mutationId).toBe(1);
  });

  it("rebases a pending array insert over an interleaved remote insert", () => {
    const server = new InProcessServer();
    const { store, transport } = createStore();

    const [local] = store.mutate<{ count: number; items: string[] }>(
      "play",
      "first",
      (draft) => {
        draft.items.push("local");
      },
    );
    const remote = server.applyRemote("remote-client", 1, {
      type: "insert",
      capability: "play",
      elementId: "first",
      path: ["items"],
      target: { kind: "array", index: 1, itemId: "remote-item" },
      value: "remote",
      arrays: [],
    });

    store.applyServerOperation(received(remote.payload));
    expect(
      element<{ items: string[] }>(store.getSnapshot(), "first").items,
    ).toEqual(["base", "local", "remote"]);

    const localEcho = server.receive(local);
    store.applyServerOperation(received(localEcho.payload));
    expect(
      element<{ items: string[] }>(store.getSnapshot(), "first").items,
    ).toEqual(["base", "local", "remote"]);
    expect(store.getPendingOperations()).toHaveLength(0);
  });

  it("discards confirmed operations and replays unconfirmed ones on snapshot", () => {
    const server = new InProcessServer();
    const { store, transport } = createStore();

    const [first] = store.mutate<{ count: number; items: string[] }>(
      "play",
      "first",
      (draft) => {
        draft.count = 1;
      },
    );
    store.mutate<{ count: number }>("play", "second", (draft) => {
      draft.count = 2;
    });
    server.receive(first);

    store.applyServerSnapshot(server.snapshotMessage());

    expect(
      store.getPendingOperations().map((message) => message.mutationId),
    ).toEqual([2]);
    expect(element<{ count: number }>(store.getSnapshot(), "first").count).toBe(
      1,
    );
    expect(
      element<{ count: number }>(store.getSnapshot(), "second").count,
    ).toBe(2);
  });

  it("drops a rejected operation and emits a write-rejected event", () => {
    const { store } = createStore();
    const listener = vi.fn();
    store.subscribeStatus(listener);
    const [message] = store.mutate<{ count: number }>(
      "play",
      "second",
      (draft) => {
        draft.count = 4;
      },
    );
    const rejection: ServerOperationRejectedMessage = {
      type: "operation-rejected",
      protocolVersion: PROTOCOL_VERSION,
      sequence: 0,
      clientId: store.clientId,
      mutationId: message.mutationId,
      code: "permission-denied",
      message: "Read-only element",
    };

    store.handleRejection(rejection);

    expect(store.getPendingOperations()).toHaveLength(0);
    expect(
      element<{ count: number }>(store.getSnapshot(), "second").count,
    ).toBe(0);
    expect(listener).toHaveBeenCalledWith({
      type: "write-rejected",
      rejection,
    });
  });

  it("drops all pending operations and requests a snapshot when generation is stale", () => {
    const { store, transport } = createStore();
    const [message] = store.mutate<{ count: number }>(
      "play",
      "second",
      (draft) => {
        draft.count = 8;
      },
    );

    store.handleRejection({
      type: "operation-rejected",
      protocolVersion: PROTOCOL_VERSION,
      sequence: 1,
      clientId: store.clientId,
      mutationId: message.mutationId,
      code: "stale-generation",
      message: "The room was reset",
    });

    expect(store.getPendingOperations()).toHaveLength(0);
    expect(
      element<{ count: number }>(store.getSnapshot(), "second").count,
    ).toBe(0);
    expect(transport.snapshotRequests).toBe(1);
  });

  it("only notifies subscribers whose element value changed", () => {
    const server = new InProcessServer();
    const { store } = createStore();
    const firstListener = vi.fn();
    const secondListener = vi.fn();
    store.subscribe("play", "first", firstListener);
    store.subscribe("play", "second", secondListener);

    const [local] = store.mutate<{ count: number; items: string[] }>(
      "play",
      "first",
      (draft) => {
        draft.count = 1;
      },
    );
    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(secondListener).not.toHaveBeenCalled();

    const remote = server.applyRemote("remote-client", 1, {
      type: "set",
      capability: "play",
      elementId: "second",
      path: ["count"],
      value: 2,
      arrays: [],
    });
    store.applyServerOperation(received(remote.payload));
    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(secondListener).toHaveBeenCalledTimes(1);

    const echo = server.receive(local) as ServerOperationMessage;
    store.applyServerOperation(received(echo.payload));
    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(secondListener).toHaveBeenCalledTimes(1);
  });

  it("replaces a waiting set to the same path when no later write depends on it", async () => {
    vi.useFakeTimers();
    try {
      const { store, transport } = createStore();
      const [first] = store.mutate<{ count: number }>(
        "play",
        "second",
        (draft) => {
          draft.count = 1;
        },
      );
      const [replacement] = store.mutate<{ count: number }>(
        "play",
        "second",
        (draft) => {
          draft.count = 2;
        },
      );

      expect(replacement.mutationId).toBe(first.mutationId);
      expect(store.getPendingOperations()).toEqual([replacement]);
      expect(transport.sent).toEqual([]);

      store.mutate<{ count: number; items: string[] }>(
        "play",
        "first",
        (draft) => {
          draft.count = 3;
        },
      );
      const [afterOtherPath] = store.mutate<{ count: number }>(
        "play",
        "second",
        (draft) => {
          draft.count = 4;
        },
      );
      // A write to another element does not depend on this one's order.
      expect(afterOtherPath.mutationId).toBe(first.mutationId);

      store.mutate<{ count: number }>("play", "second", (draft) => {
        draft.count += 1;
      });
      // The increment is not a set, so it waits as its own operation.
      expect(store.getPendingOperations()).toHaveLength(3);

      // The queue flushes on a microtask (one send per synchronous burst).
      await Promise.resolve();
      expect(transport.sent).toEqual(store.getPendingOperations());

      const [afterFlush] = store.mutate<{ count: number }>(
        "play",
        "second",
        (draft) => {
          draft.count = 9;
        },
      );
      expect(afterFlush.mutationId).toBeGreaterThan(
        transport.sent.at(-1)?.mutationId ?? 0,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps one waiting set per field when writes to two fields alternate", () => {
    type Point = { x: number; y: number };
    const snapshot = initialSnapshot();
    snapshot.state.play.second = { x: 0, y: 0 };
    const { store } = createStore(new StoreTransport(), snapshot);
    for (const step of [1, 2, 3]) {
      store.mutate<Point>("play", "second", (draft) => {
        draft.x = step;
      });
      store.mutate<Point>("play", "second", (draft) => {
        draft.y = step * 10;
      });
    }

    expect(
      store.getPendingOperations().map(({ operation }) => operation),
    ).toEqual([
      expect.objectContaining({ type: "set", path: ["x"], value: 3 }),
      expect.objectContaining({ type: "set", path: ["y"], value: 30 }),
    ]);
  });

  it("adds waiting increments to the same field together", () => {
    type Counter = { count: number; other: number };
    const snapshot = initialSnapshot();
    snapshot.state.play.second = { count: 5, other: 0 };
    const { store } = createStore(new StoreTransport(), snapshot);
    const sent = [1, 2, 3].map(
      () =>
        store.mutate<Counter>("play", "second", (draft) => {
          draft.count += 1;
        })[0],
    );
    store.mutate<Counter>("play", "second", (draft) => {
      draft.other = 9;
    });
    store.mutate<Counter>("play", "second", (draft) => {
      draft.count += 2;
    });

    expect(new Set(sent.map(({ mutationId }) => mutationId)).size).toBe(1);
    expect(
      store.getPendingOperations().map(({ operation }) => operation),
    ).toEqual([
      expect.objectContaining({ type: "increment", path: ["count"], delta: 5 }),
      expect.objectContaining({ type: "set", path: ["other"], value: 9 }),
    ]);
  });

  it("does not add an increment to one that was already sent", async () => {
    type Counter = { count: number };
    const snapshot = initialSnapshot();
    snapshot.state.play.second = { count: 5 };
    const { store, transport } = createStore(new StoreTransport(), snapshot);
    const [first] = store.mutate<Counter>("play", "second", (draft) => {
      draft.count += 1;
    });
    store.flushOutgoing();
    const [second] = store.mutate<Counter>("play", "second", (draft) => {
      draft.count += 1;
    });

    expect(second.mutationId).toBeGreaterThan(first.mutationId);
    expect(transport.sent).toEqual([
      expect.objectContaining({
        mutationId: first.mutationId,
        operation: expect.objectContaining({ type: "increment", delta: 1 }),
      }),
    ]);
    expect(
      store.getPendingOperations().map(({ operation }) => operation),
    ).toEqual([
      expect.objectContaining({ type: "increment", delta: 1 }),
      expect.objectContaining({ type: "increment", delta: 1 }),
    ]);
  });

  it("does not add an increment across a waiting set of the same field", () => {
    type Counter = { count: number };
    const snapshot = initialSnapshot();
    snapshot.state.play.second = { count: 5 };
    const { store } = createStore(new StoreTransport(), snapshot);
    store.mutate<Counter>("play", "second", (draft) => {
      draft.count += 1;
    });
    store.mutate<Counter>("play", "second", (draft) => {
      draft.count = 100;
    });
    store.mutate<Counter>("play", "second", (draft) => {
      draft.count += 1;
    });

    expect(
      store.getPendingOperations().map(({ operation }) => operation),
    ).toEqual([
      expect.objectContaining({ type: "increment", delta: 1 }),
      expect.objectContaining({ type: "set", value: 100 }),
      expect.objectContaining({ type: "increment", delta: 1 }),
    ]);
  });

  it("does not replace a waiting set when a later write is inside it", () => {
    type Nested = { nested: { a: number } };
    const snapshot = initialSnapshot();
    snapshot.state.play.second = { nested: { a: 0 } };
    const { store } = createStore(new StoreTransport(), snapshot);
    store.mutate<Nested>("play", "second", (draft) => {
      draft.nested = { a: 1 };
    });
    store.mutate<Nested>("play", "second", (draft) => {
      draft.nested.a = 2;
    });
    store.mutate<Nested>("play", "second", (draft) => {
      draft.nested = { a: 3 };
    });

    expect(store.getPendingOperations()).toHaveLength(3);
  });

  it("sends the first write right away, then one message per send interval", async () => {
    vi.useFakeTimers();
    try {
      const { store, transport } = createStore();
      const write = (count: number) =>
        store.mutate<{ count: number }>("play", "second", (draft) => {
          draft.count = count;
        });

      write(1);
      await Promise.resolve();
      expect(transport.sent).toHaveLength(1);

      write(2);
      write(3);
      await Promise.resolve();
      vi.advanceTimersByTime(UPDATE_SEND_INTERVAL_MS - 1);
      expect(transport.sent).toHaveLength(1);

      vi.advanceTimersByTime(1);
      expect(transport.sent).toHaveLength(2);
      expect(transport.sent[1].operation).toEqual(
        expect.objectContaining({ type: "set", value: 3 }),
      );

      write(4);
      store.flushOutgoing();
      expect(transport.sent).toHaveLength(3);
      vi.advanceTimersByTime(UPDATE_SEND_INTERVAL_MS);
      expect(transport.sent).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("V2Transport", () => {
  it("requests a snapshot then resends pending operations with original mutation IDs", async () => {
    const server = new InProcessServer();
    const socket = new FakeSocket();
    let socketOptions: Parameters<V2SocketFactory>[0] | undefined;
    const transport = new V2Transport((options) => {
      socketOptions = options;
      return socket;
    });
    transport.connect("example.com", "room-1", {
      clientId: "local-client",
      generation: 1,
    });
    expect(socketOptions).toMatchObject({
      host: "example.com",
      room: "room-1",
      party: "v2",
      id: "local-client",
      maxEnqueuedMessages: 0,
    });
    expect(socketOptions?.minReconnectionDelay).toBeGreaterThanOrEqual(
      RECONNECT_DELAY_MIN_MS,
    );
    expect(socketOptions?.minReconnectionDelay).toBeLessThanOrEqual(
      RECONNECT_DELAY_MIN_MS + RECONNECT_DELAY_JITTER_MS,
    );
    const store = new V2Store({
      snapshot: initialSnapshot(),
      generation: 1,
      transport,
      clientId: "local-client",
    });
    transport.subscribeMessage((message) => {
      if (message.type === "operation") {
        store.applyServerOperation(message.payload);
      } else if (message.type === "snapshot") {
        store.applyServerSnapshot(message);
      } else {
        store.handleRejection(message);
      }
    });

    socket.open();
    const [first] = store.mutate<{ count: number }>(
      "play",
      "second",
      (draft) => {
        draft.count = 1;
      },
    );
    const [second] = store.mutate<{ count: number; items: string[] }>(
      "play",
      "first",
      (draft) => {
        draft.count = 2;
      },
    );
    await waitForOutgoingFlush();
    server.receive(first);
    server.receive(second);
    socket.disconnect();
    socket.sent = [];

    socket.open();

    const resent = socket.sent.flatMap(
      (message) =>
        expandClientMessage(
          JSON.parse(message),
          LOCAL_CLIENT_ID,
        ) as ClientToServerMessage[],
    );
    expect(resent[0]).toEqual({
      type: "snapshot-request",
      protocolVersion: PROTOCOL_VERSION,
    });
    expect(
      resent
        .slice(1)
        .map((message) =>
          message.type === "operation" ? message.mutationId : undefined,
        ),
    ).toEqual([first.mutationId, second.mutationId]);

    for (const message of resent) {
      const response = server.receive(message);
      if (response) socket.receive(response);
    }
    expect(store.getPendingOperations()).toHaveLength(0);
    expect(
      element<{ count: number }>(store.getSnapshot(), "second").count,
    ).toBe(1);
    expect(element<{ count: number }>(store.getSnapshot(), "first").count).toBe(
      2,
    );
  });

  it("replays an operation whose store queue flushed while disconnected", async () => {
    vi.useFakeTimers();
    try {
      const socket = new FakeSocket();
      const transport = new V2Transport(() => socket);
      transport.connect("example.com", "room-1", {
        clientId: "local-client",
        generation: 1,
      });
      socket.open();
      socket.disconnect();
      socket.sent = [];
      const store = new V2Store({
        snapshot: initialSnapshot(),
        generation: 1,
        transport,
        clientId: "local-client",
      });

      const [message] = store.mutate<{ count: number }>(
        "play",
        "second",
        (draft) => {
          draft.count = 7;
        },
      );
      // The queue flushes on a microtask; the socket is disconnected, so the
      // transport holds the operation for reconnect replay.
      await Promise.resolve();
      expect(socket.sent).toEqual([]);

      socket.open();
      const replayed = socket.sent.flatMap(
        (value) =>
          expandClientMessage(
            JSON.parse(value),
            LOCAL_CLIENT_ID,
          ) as ClientToServerMessage[],
      );
      expect(replayed.at(-1)).toEqual(message);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("V2Store element deletion", () => {
  it("removes the element locally at once and sends a delete operation", async () => {
    const server = new InProcessServer();
    const { store, transport } = createStore();
    const seen: unknown[] = [];
    store.subscribe("play", "first", (value) => seen.push(value));

    const message = store.deleteElement("play", "first");

    expect(store.getSnapshot().state.play.first).toBeUndefined();
    expect(store.getSnapshot().arrays).toEqual([]);
    expect(seen).toEqual([undefined]);
    expect(checkSnapshotIntegrity(store.getSnapshot())).toEqual({ ok: true });

    await waitForOutgoingFlush();
    expect(transport.sent).toEqual([message]);
    expect(message.operation).toEqual({
      type: "delete-element",
      capability: "play",
      elementId: "first",
      path: [],
    });

    const echo = server.receive(message);
    if (echo?.type !== "operation") throw new Error("Delete was not accepted");
    store.applyServerOperation(received(echo.payload));
    expect(store.getPendingOperations()).toEqual([]);
    expect(store.getSnapshot().state).toEqual({
      play: { second: { count: 0 } },
    });
    expect(server.snapshot.state).toEqual({ play: { second: { count: 0 } } });
  });

  it("tells a peer's listener the element is gone", () => {
    const server = new InProcessServer();
    const { store } = createStore();
    const seen: unknown[] = [];
    store.subscribe("play", "first", (value) => seen.push(value));

    const remote = server.applyRemote("remote-client", 1, {
      type: "delete-element",
      capability: "play",
      elementId: "first",
      path: [],
    });
    store.applyServerOperation(received(remote.payload));

    expect(seen).toEqual([undefined]);
    expect(store.getSnapshot().state.play.first).toBeUndefined();
    expect(checkSnapshotIntegrity(store.getSnapshot())).toEqual({ ok: true });
  });

  it("keeps the delete across a snapshot that does not confirm it yet", () => {
    const server = new InProcessServer();
    const { store } = createStore();

    store.deleteElement("play", "first");
    store.applyServerSnapshot(server.snapshotMessage());

    expect(store.getSnapshot().state.play.first).toBeUndefined();
    expect(store.getPendingOperations()).toHaveLength(1);
  });
});

describe("pending operations past the replay age limit", () => {
  it("the store drops an old unconfirmed operation on snapshot and keeps a fresh one", () => {
    const server = new InProcessServer();
    const transport = new StoreTransport();
    let now = 1_000_000;
    const store = new V2Store({
      snapshot: initialSnapshot(),
      generation: 1,
      transport,
      clientId: "local-client",
      now: () => now,
    });

    store.mutate<{ count: number }>("play", "first", (draft) => {
      draft.count = 1;
    });
    now += PENDING_OPERATION_MAX_AGE_MS + 1;
    store.mutate<{ count: number }>("play", "second", (draft) => {
      draft.count = 2;
    });

    store.applyServerSnapshot(server.snapshotMessage());

    expect(
      store.getPendingOperations().map((message) => message.mutationId),
    ).toEqual([2]);
    expect(element<{ count: number }>(store.getSnapshot(), "first").count).toBe(
      0,
    );
    expect(
      element<{ count: number }>(store.getSnapshot(), "second").count,
    ).toBe(2);
  });

  it("the transport never resends an old unconfirmed operation when it reconnects", () => {
    const socket = new FakeSocket();
    let now = 1_000_000;
    const transport = new V2Transport(
      () => socket,
      () => now,
    );
    transport.connect("example.com", "room-1", {
      clientId: "local-client",
      generation: 1,
    });
    socket.open();
    const operation = (mutationId: number): ClientOperationMessage => ({
      type: "operation",
      protocolVersion: PROTOCOL_VERSION,
      generation: 1,
      clientId: "local-client",
      mutationId,
      operation: {
        type: "set",
        capability: "play",
        elementId: "second",
        path: ["count"],
        value: mutationId,
        arrays: [],
      },
    });

    transport.send([operation(1)]);
    now += PENDING_OPERATION_MAX_AGE_MS + 1;
    transport.send([operation(2)]);
    socket.disconnect();
    socket.sent = [];
    // Real reconnect order: the socket opens and pending operations are
    // resent before any snapshot from the server can arrive.
    socket.open();

    const resent = socket.sent
      .flatMap(
        (message) =>
          expandClientMessage(
            JSON.parse(message),
            LOCAL_CLIENT_ID,
          ) as ClientToServerMessage[],
      )
      .filter((message) => message.type === "operation");
    expect(resent).toEqual([operation(2)]);
  });
});

describe("V2Transport play events", () => {
  const connect = () => {
    const socket = new FakeSocket();
    const transport = new V2Transport(() => socket);
    transport.connect("example.com", "room-1", {
      clientId: "local-client",
      generation: 1,
    });
    return { socket, transport };
  };

  it("sends an event in its own envelope", () => {
    const { socket, transport } = connect();
    socket.open();
    socket.sent = [];

    transport.sendPlayEvent({ type: "confetti", eventPayload: { n: 1 } });

    expect(
      socket.sent.flatMap((message) =>
        expandClientMessage(JSON.parse(message), LOCAL_CLIENT_ID),
      ),
    ).toEqual([
      {
        type: "play-event",
        protocolVersion: PROTOCOL_VERSION,
        event: { type: "confetti", eventPayload: { n: 1 } },
      },
    ]);
  });

  it("drops an event sent while disconnected instead of queueing it", () => {
    const { socket, transport } = connect();

    transport.sendPlayEvent({ type: "confetti" });
    socket.open();

    expect(
      socket.sent
        .flatMap(
          (message) =>
            expandClientMessage(JSON.parse(message), LOCAL_CLIENT_ID) as {
              type: string;
            }[],
        )
        .filter((message) => message.type === "play-event"),
    ).toEqual([]);
  });

  it("ignores a server operation sent as a JSON object", () => {
    const { socket, transport } = connect();
    const messages: unknown[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    transport.subscribeMessage((message) => messages.push(message));
    socket.open();

    socket.receiveRaw(
      JSON.stringify({
        type: "operation",
        protocolVersion: PROTOCOL_VERSION,
        payload: {
          sequence: 1,
          generation: 0,
          clientId: "someone",
          mutationId: 1,
          operation: {
            type: "set",
            capability: "can-play",
            elementId: "board",
            path: [],
            value: 1,
            arrays: [],
          },
        },
      }),
    );

    expect(messages).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "[playhtml] Ignored invalid version 2 server message",
    );
    warn.mockRestore();
  });

  it("delivers a relayed event to event listeners and not to operation listeners", () => {
    const { socket, transport } = connect();
    const events: unknown[] = [];
    const messages: unknown[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    transport.subscribePlayEvent((event) => events.push(event));
    transport.subscribeMessage((message) => messages.push(message));
    socket.open();

    socket.receiveRaw(
      JSON.stringify({
        type: "play-event",
        protocolVersion: PROTOCOL_VERSION,
        event: { type: "snapshot", eventPayload: "hello" },
      }),
    );

    expect(events).toEqual([{ type: "snapshot", eventPayload: "hello" }]);
    expect(messages).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("V2Transport operation frames", () => {
  const connect = () => {
    const socket = new FakeSocket();
    const transport = new V2Transport(() => socket);
    transport.connect("example.com", "room-1", {
      clientId: LOCAL_CLIENT_ID,
      generation: 1,
    });
    const store = new V2Store({
      snapshot: initialSnapshot(),
      generation: 1,
      transport,
      clientId: LOCAL_CLIENT_ID,
    });
    transport.subscribeMessage((message) => {
      if (message.type === "operation") {
        store.applyServerOperation(message.payload);
      } else if (message.type === "snapshot") {
        store.applyServerSnapshot(message);
      } else {
        store.handleRejection(message);
      }
    });
    socket.open();
    socket.sent = [];
    return { socket, store, transport };
  };

  it("sends every change of one mutation in one frame and retires them on one acknowledgement", async () => {
    const { socket, store } = connect();

    store.mutate<{ count: number; label?: string }>(
      "play",
      "second",
      (draft) => {
        draft.count = 3;
        draft.label = "a";
      },
    );
    await waitForOutgoingFlush();

    expect(socket.sent).toEqual([
      '[2,1,1,"play","second",[0,"count",3],[1,[],"label","a"]]',
    ]);
    expect(store.getPendingOperations()).toHaveLength(2);

    socket.receiveRaw("[2,1,1,1,2]");

    expect(store.getPendingOperations()).toEqual([]);
    expect(element(store.getSnapshot(), "second")).toEqual({
      count: 3,
      label: "a",
    });
  });

  it("sends changes to different elements in separate frames", async () => {
    const { socket, store } = connect();

    store.mutate<{ count: number }>("play", "second", (draft) => {
      draft.count = 1;
    });
    store.mutate<{ count: number }>("play", "first", (draft) => {
      draft.count = 2;
    });
    await waitForOutgoingFlush();

    expect(socket.sent).toEqual([
      '[2,1,1,"play","second",[0,"count",1]]',
      '[2,1,2,"play","first",[0,"count",2]]',
    ]);
  });

  it("applies a frame of changes from another client and keeps its own waiting changes", async () => {
    const { socket, store } = connect();
    store.mutate<{ count: number }>("play", "first", (draft) => {
      draft.count = 2;
    });
    await waitForOutgoingFlush();

    socket.receiveRaw(
      '[2,1,1,"play","second",[0,"count",9],[1,[],"label","b"]]',
    );

    expect(element(store.getSnapshot(), "second")).toEqual({
      count: 9,
      label: "b",
    });
    expect(store.getPendingOperations()).toHaveLength(1);
    expect(element<{ count: number }>(store.getSnapshot(), "first").count).toBe(
      2,
    );
  });

  it("asks for the whole room when the server acknowledges a change it does not hold", () => {
    const { socket, transport } = connect();
    const messages: unknown[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    transport.subscribeMessage((message) => messages.push(message));

    socket.receiveRaw("[2,1,1,7,1]");

    expect(messages).toEqual([]);
    expect(socket.sent.map((text) => JSON.parse(text))).toEqual([
      { type: "snapshot-request", protocolVersion: PROTOCOL_VERSION },
    ]);
    expect(warn).toHaveBeenCalledWith(
      "[playhtml] Server acknowledged unknown operation 7; requesting fresh snapshot",
    );
    warn.mockRestore();
  });
});
