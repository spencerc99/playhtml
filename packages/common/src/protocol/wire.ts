// ABOUTME: Turns operation messages into the short frames sent over the websocket and back.
// ABOUTME: A frame is a JSON array read by position, so no field name is sent with an edit.

import type {
  ClientOperationMessage,
  ClientToServerMessage,
  Operation,
  PathSegment,
  ProtocolPath,
  ServerOperationMessage,
  ServerPlayEventMessage,
  ServerToClientMessage,
  ValueArrayIdentity,
} from "./index";

/*
 * Frame layout. Every other message type stays a JSON object, so "is it an
 * array" tells an operation frame apart from everything else on the socket.
 *
 *   client to server: [protocolVersion, generation, clientId, mutationId, ...operation]
 *   server to client: [protocolVersion, sequence, generation, clientId, mutationId, ...operation]
 *
 *   operation:
 *     set             [0, capability, elementId, path, value, arrays?]
 *     insert (object) [1, capability, elementId, path, key, value, arrays?]
 *     insert (array)  [2, capability, elementId, path, index, itemId, value, arrays?]
 *     remove (object) [3, capability, elementId, path, key]
 *     remove (array)  [4, capability, elementId, path, itemId]
 *     increment       [5, capability, elementId, path, delta]
 *     delete-element  [6, capability, elementId]
 *
 *   path:   object keys stay strings, an array item is [itemId]
 *   arrays: [[path, itemIds], ...], left out when the value holds no array
 */

const SET = 0;
const INSERT_OBJECT = 1;
const INSERT_ARRAY = 2;
const REMOVE_OBJECT = 3;
const REMOVE_ARRAY = 4;
const INCREMENT = 5;
const DELETE_ELEMENT = 6;

const CLIENT_OPERATION_OFFSET = 4;
const SERVER_OPERATION_OFFSET = 5;

type Frame = readonly unknown[];

const encodePath = (path: ProtocolPath): unknown[] =>
  path.map((segment) =>
    typeof segment === "string" ? segment : [segment.itemId],
  );

const encodeArrays = (arrays: readonly ValueArrayIdentity[]): unknown[] =>
  arrays.length === 0
    ? []
    : [arrays.map(({ path, itemIds }) => [encodePath(path), itemIds])];

const encodeOperation = (operation: Operation): unknown[] => {
  const address = [
    operation.capability,
    operation.elementId,
    encodePath(operation.path),
  ];
  switch (operation.type) {
    case "set":
      return [
        SET,
        ...address,
        operation.value,
        ...encodeArrays(operation.arrays),
      ];
    case "insert":
      return operation.target.kind === "object"
        ? [
            INSERT_OBJECT,
            ...address,
            operation.target.key,
            operation.value,
            ...encodeArrays(operation.arrays),
          ]
        : [
            INSERT_ARRAY,
            ...address,
            operation.target.index,
            operation.target.itemId,
            operation.value,
            ...encodeArrays(operation.arrays),
          ];
    case "remove":
      return operation.target.kind === "object"
        ? [REMOVE_OBJECT, ...address, operation.target.key]
        : [REMOVE_ARRAY, ...address, operation.target.itemId];
    case "increment":
      return [INCREMENT, ...address, operation.delta];
    case "delete-element":
      return [DELETE_ELEMENT, operation.capability, operation.elementId];
  }
};

// The decoders only move values back to their named fields. They do not
// check them: a frame that is too short or holds the wrong kind of value
// decodes to a message with missing or wrong fields, which the receiver's
// message validation then refuses.

const decodePath = (path: unknown): unknown =>
  Array.isArray(path)
    ? path.map((segment: unknown): unknown =>
        Array.isArray(segment) && segment.length === 1
          ? ({ itemId: segment[0] } as PathSegment)
          : segment,
      )
    : path;

const decodeArrays = (arrays: unknown): unknown => {
  if (arrays === undefined) return [];
  if (!Array.isArray(arrays)) return arrays;
  return arrays.map((identity: unknown): unknown =>
    Array.isArray(identity) && identity.length === 2
      ? { path: decodePath(identity[0]), itemIds: identity[1] }
      : identity,
  );
};

const decodeOperation = (frame: Frame, offset: number): unknown => {
  const kind = frame[offset];
  const capability = frame[offset + 1];
  const elementId = frame[offset + 2];
  const address = {
    capability,
    elementId,
    path: decodePath(frame[offset + 3]),
  };
  const rest = offset + 4;
  switch (kind) {
    case SET:
      return {
        type: "set",
        ...address,
        value: frame[rest],
        arrays: decodeArrays(frame[rest + 1]),
      };
    case INSERT_OBJECT:
      return {
        type: "insert",
        ...address,
        target: { kind: "object", key: frame[rest] },
        value: frame[rest + 1],
        arrays: decodeArrays(frame[rest + 2]),
      };
    case INSERT_ARRAY:
      return {
        type: "insert",
        ...address,
        target: { kind: "array", index: frame[rest], itemId: frame[rest + 1] },
        value: frame[rest + 2],
        arrays: decodeArrays(frame[rest + 3]),
      };
    case REMOVE_OBJECT:
      return {
        type: "remove",
        ...address,
        target: { kind: "object", key: frame[rest] },
      };
    case REMOVE_ARRAY:
      return {
        type: "remove",
        ...address,
        target: { kind: "array", itemId: frame[rest] },
      };
    case INCREMENT:
      return { type: "increment", ...address, delta: frame[rest] };
    case DELETE_ELEMENT:
      return { type: "delete-element", capability, elementId, path: [] };
    default:
      return undefined;
  }
};

/** Returns the frame a client sends to submit one operation. */
export function encodeClientOperation(message: ClientOperationMessage): string {
  return JSON.stringify([
    message.protocolVersion,
    message.generation,
    message.clientId,
    message.mutationId,
    ...encodeOperation(message.operation),
  ]);
}

/**
 * Rebuilds the message a client frame stands for. The result is unchecked:
 * validate it as a `ClientOperationMessage` before using it.
 */
export function decodeClientOperation(frame: Frame): Record<string, unknown> {
  return {
    type: "operation",
    protocolVersion: frame[0],
    generation: frame[1],
    clientId: frame[2],
    mutationId: frame[3],
    operation: decodeOperation(frame, CLIENT_OPERATION_OFFSET),
  };
}

/** Returns the frame a server sends for one accepted operation. */
export function encodeServerOperation(message: ServerOperationMessage): string {
  const { payload } = message;
  return JSON.stringify([
    message.protocolVersion,
    payload.sequence,
    payload.generation,
    payload.clientId,
    payload.mutationId,
    ...encodeOperation(payload.operation),
  ]);
}

/**
 * Rebuilds the message a server frame stands for. The result is unchecked:
 * validate it as a `ServerOperationMessage` before using it.
 */
export function decodeServerOperation(frame: Frame): Record<string, unknown> {
  return {
    type: "operation",
    protocolVersion: frame[0],
    payload: {
      sequence: frame[1],
      generation: frame[2],
      clientId: frame[3],
      mutationId: frame[4],
      operation: decodeOperation(frame, SERVER_OPERATION_OFFSET),
    },
  };
}

/** Returns the text a client sends for any message: a frame for an operation. */
export function encodeClientMessage(message: ClientToServerMessage): string {
  return message.type === "operation"
    ? encodeClientOperation(message)
    : JSON.stringify(message);
}

/** Returns the text a server sends for any message: a frame for an operation. */
export function encodeServerMessage(
  message: ServerToClientMessage | ServerPlayEventMessage,
): string {
  return message.type === "operation"
    ? encodeServerOperation(message)
    : JSON.stringify(message);
}

/**
 * Returns a parsed client message with an operation frame turned back into
 * its named fields. Anything that is not a frame is returned as it is.
 */
export function expandClientMessage(parsed: unknown): unknown {
  return Array.isArray(parsed) ? decodeClientOperation(parsed) : parsed;
}

/**
 * Returns a parsed server message with an operation frame turned back into
 * its named fields. Anything that is not a frame is returned as it is.
 */
export function expandServerMessage(parsed: unknown): unknown {
  return Array.isArray(parsed) ? decodeServerOperation(parsed) : parsed;
}
