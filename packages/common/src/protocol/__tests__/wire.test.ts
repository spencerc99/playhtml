// ABOUTME: Tests the short websocket frames that carry version 2 operations.
// ABOUTME: Every operation type must come back from a frame exactly as it went in.

import { describe, expect, it } from "vitest";
import {
  PROTOCOL_VERSION,
  type ClientOperationMessage,
  type Operation,
  type ServerOperationMessage,
} from "../index";
import {
  decodeClientOperation,
  decodeServerOperation,
  encodeClientMessage,
  encodeClientOperation,
  encodeServerMessage,
  encodeServerOperation,
  expandClientMessage,
  expandServerMessage,
} from "../wire";

const address = { capability: "can-play", elementId: "board" };

const operations: Record<string, Operation> = {
  "set a field": {
    type: "set",
    ...address,
    path: ["x"],
    value: 123,
    arrays: [],
  },
  "set the whole element": {
    type: "set",
    ...address,
    path: [],
    value: { notes: ["a", "b"], nested: { tags: [] } },
    arrays: [
      { path: ["notes"], itemIds: ["id-a", "id-b"] },
      { path: ["nested", "tags"], itemIds: [] },
    ],
  },
  "set inside an array item": {
    type: "set",
    ...address,
    path: ["notes", { itemId: "id-a" }, "text"],
    value: "hello",
    arrays: [],
  },
  "set a one-item array as the value": {
    type: "set",
    ...address,
    path: ["pair"],
    value: ["only"],
    arrays: [{ path: [], itemIds: ["id-only"] }],
  },
  "insert an object key": {
    type: "insert",
    ...address,
    path: ["people"],
    target: { kind: "object", key: "ada" },
    value: { score: 1 },
    arrays: [],
  },
  "insert an array item": {
    type: "insert",
    ...address,
    path: ["notes"],
    target: { kind: "array", index: 2, itemId: "id-c" },
    value: { text: "c", marks: [1] },
    arrays: [{ path: ["marks"], itemIds: ["id-m"] }],
  },
  "remove an object key": {
    type: "remove",
    ...address,
    path: ["people"],
    target: { kind: "object", key: "ada" },
  },
  "remove an array item": {
    type: "remove",
    ...address,
    path: ["notes"],
    target: { kind: "array", itemId: "id-a" },
  },
  increment: { type: "increment", ...address, path: ["count"], delta: -2.5 },
  "delete an element": { type: "delete-element", ...address, path: [] },
};

const clientMessage = (operation: Operation): ClientOperationMessage => ({
  type: "operation",
  protocolVersion: PROTOCOL_VERSION,
  generation: 3,
  clientId: "client-a",
  mutationId: 41,
  operation,
});

const serverMessage = (operation: Operation): ServerOperationMessage => ({
  type: "operation",
  protocolVersion: PROTOCOL_VERSION,
  payload: {
    sequence: 900,
    generation: 3,
    clientId: "client-a",
    mutationId: 41,
    operation,
  },
});

describe("operation frames", () => {
  for (const [name, operation] of Object.entries(operations)) {
    it(`carries a client operation unchanged: ${name}`, () => {
      const message = clientMessage(operation);
      const frame = JSON.parse(encodeClientOperation(message));
      expect(Array.isArray(frame)).toBe(true);
      expect(decodeClientOperation(frame)).toEqual(message);
    });

    it(`carries a server operation unchanged: ${name}`, () => {
      const message = serverMessage(operation);
      const frame = JSON.parse(encodeServerOperation(message));
      expect(Array.isArray(frame)).toBe(true);
      expect(decodeServerOperation(frame)).toEqual(message);
    });
  }

  it("sends no field names with a small edit", () => {
    const text = encodeClientOperation(
      clientMessage(operations["set a field"]),
    );
    expect(text).toBe('[2,3,"client-a",41,0,"can-play","board",["x"],123]');
  });

  it("decodes a frame that is too short to a message with missing fields", () => {
    expect(decodeClientOperation([2, 0, "client-a"])).toEqual({
      type: "operation",
      protocolVersion: 2,
      generation: 0,
      clientId: "client-a",
      mutationId: undefined,
      operation: undefined,
    });
  });

  it("leaves every other message as a JSON object", () => {
    const request = {
      type: "snapshot-request",
      protocolVersion: PROTOCOL_VERSION,
    } as const;
    expect(JSON.parse(encodeClientMessage(request))).toEqual(request);
    expect(expandClientMessage(request)).toBe(request);

    const rejection = {
      type: "operation-rejected",
      protocolVersion: PROTOCOL_VERSION,
      sequence: 4,
      code: "size-limit",
      message: "too big",
    } as const;
    expect(JSON.parse(encodeServerMessage(rejection))).toEqual(rejection);
    expect(expandServerMessage(rejection)).toBe(rejection);
  });

  it("expands whole messages that are frames", () => {
    const client = clientMessage(operations.increment);
    expect(
      expandClientMessage(JSON.parse(encodeClientMessage(client))),
    ).toEqual(client);
    const server = serverMessage(operations.increment);
    expect(
      expandServerMessage(JSON.parse(encodeServerMessage(server))),
    ).toEqual(server);
  });
});
