// ABOUTME: Tests the short websocket frames that carry version 2 operations.
// ABOUTME: Every operation type must come back from a frame exactly as it went in.

import { describe, expect, it } from "vitest";
import {
  PROTOCOL_VERSION,
  type ClientOperationMessage,
  type Operation,
  type SequencedOperation,
} from "../index";
import {
  decodeClientOperations,
  decodeServerFrame,
  encodeClientOperations,
  encodeServerAcknowledgements,
  encodeServerMessage,
  encodeServerOperations,
  expandClientMessage,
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

const clientMessage = (
  operation: Operation,
  mutationId = 41,
): ClientOperationMessage => ({
  type: "operation",
  protocolVersion: PROTOCOL_VERSION,
  generation: 3,
  clientId: "client-a",
  mutationId,
  operation,
});

const accepted = (
  operation: Operation,
  sequence = 900,
  mutationId = 41,
): SequencedOperation => ({
  sequence,
  generation: 3,
  clientId: "client-a",
  mutationId,
  operation,
});

const setX: Operation = operations["set a field"];
const setY: Operation = { ...setX, path: ["y"], value: 7 } as Operation;
const elsewhere: Operation = { ...setX, elementId: "other" } as Operation;

describe("operation frames", () => {
  for (const [name, operation] of Object.entries(operations)) {
    it(`carries a client operation unchanged: ${name}`, () => {
      const message = clientMessage(operation);
      const frames = encodeClientOperations([message]);
      expect(frames).toHaveLength(1);
      expect(decodeClientOperations(JSON.parse(frames[0]), "client-a")).toEqual(
        [message],
      );
    });

    it(`carries a server operation unchanged: ${name}`, () => {
      const frames = encodeServerOperations([accepted(operation)]);
      expect(frames).toHaveLength(1);
      expect(decodeServerFrame(JSON.parse(frames[0]))).toEqual({
        kind: "operations",
        protocolVersion: PROTOCOL_VERSION,
        operations: [{ sequence: 900, generation: 3, operation }],
      });
    });
  }

  it("sends no field names and no client id with a small edit", () => {
    expect(encodeClientOperations([clientMessage(setX)])).toEqual([
      '[2,3,41,"can-play","board",[0,"x",123]]',
    ]);
  });

  it("puts neighbouring edits to one element in one client frame", () => {
    const messages = [clientMessage(setX, 41), clientMessage(setY, 42)];
    const frames = encodeClientOperations(messages);
    expect(frames).toEqual([
      '[2,3,41,"can-play","board",[0,"x",123],[0,"y",7]]',
    ]);
    expect(decodeClientOperations(JSON.parse(frames[0]), "client-a")).toEqual(
      messages,
    );
  });

  it("starts a new client frame at another element or a gap in mutation numbers", () => {
    const messages = [
      clientMessage(setX, 41),
      clientMessage(elsewhere, 42),
      clientMessage(setX, 43),
      clientMessage(setY, 45),
    ];
    const frames = encodeClientOperations(messages);
    expect(frames).toHaveLength(4);
    expect(
      frames.flatMap((frame) =>
        decodeClientOperations(JSON.parse(frame), "client-a"),
      ),
    ).toEqual(messages);
  });

  it("puts neighbouring accepted edits to one element in one server frame", () => {
    const frames = encodeServerOperations([
      accepted(setX, 900, 41),
      accepted(setY, 901, 42),
    ]);
    expect(frames).toEqual([
      '[2,900,3,"can-play","board",[0,"x",123],[0,"y",7]]',
    ]);
    expect(decodeServerFrame(JSON.parse(frames[0]))).toEqual({
      kind: "operations",
      protocolVersion: PROTOCOL_VERSION,
      operations: [
        { sequence: 900, generation: 3, operation: setX },
        { sequence: 901, generation: 3, operation: setY },
      ],
    });
  });

  it("starts a new server frame at another element or a gap in sequence numbers", () => {
    expect(
      encodeServerOperations([
        accepted(setX, 900),
        accepted(elsewhere, 901),
        accepted(setX, 902),
        accepted(setY, 904),
      ]),
    ).toHaveLength(4);
  });

  it("tells the sender which of its edits were accepted without repeating them", () => {
    const frames = encodeServerAcknowledgements([
      accepted(setX, 900, 41),
      accepted(setY, 901, 42),
    ]);
    expect(frames).toEqual(["[2,900,3,41,2]"]);
    expect(decodeServerFrame(JSON.parse(frames[0]))).toEqual({
      kind: "acknowledgement",
      protocolVersion: PROTOCOL_VERSION,
      sequence: 900,
      generation: 3,
      mutationId: 41,
      count: 2,
    });
  });

  it("starts a new acknowledgement at a gap in sequence or mutation numbers", () => {
    expect(
      encodeServerAcknowledgements([
        accepted(setX, 900, 41),
        accepted(setY, 902, 42),
        accepted(setX, 903, 44),
      ]),
    ).toEqual(["[2,900,3,41,1]", "[2,902,3,42,1]", "[2,903,3,44,1]"]);
  });

  it("decodes a frame that is too short to messages with missing fields", () => {
    expect(decodeClientOperations([2, 0], "client-a")).toEqual([]);
    expect(decodeClientOperations([2, 0, 1, "can-play", "board", 5], "c")).toEqual(
      [
        {
          type: "operation",
          protocolVersion: 2,
          generation: 0,
          clientId: "c",
          mutationId: 1,
          operation: undefined,
        },
      ],
    );
  });

  it("leaves every other message as a JSON object", () => {
    const request = {
      type: "snapshot-request",
      protocolVersion: PROTOCOL_VERSION,
    } as const;
    expect(expandClientMessage(request, "client-a")).toEqual([request]);

    const rejection = {
      type: "operation-rejected",
      protocolVersion: PROTOCOL_VERSION,
      sequence: 4,
      code: "size-limit",
      message: "too big",
    } as const;
    expect(
      encodeServerMessage(rejection, "client-a").map((text) =>
        JSON.parse(text),
      ),
    ).toEqual([rejection]);
  });

  it("sends an accepted edit to its sender as an acknowledgement and to others in full", () => {
    const message = {
      type: "operation",
      protocolVersion: PROTOCOL_VERSION,
      payload: accepted(setX),
    } as const;
    expect(encodeServerMessage(message, "client-a")).toEqual(["[2,900,3,41,1]"]);
    expect(encodeServerMessage(message, "client-b")).toEqual([
      '[2,900,3,"can-play","board",[0,"x",123]]',
    ]);
  });
});
