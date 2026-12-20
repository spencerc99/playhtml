// ABOUTME: Turns operation messages into the short frames sent over the websocket and back.
// ABOUTME: A frame is a JSON array read by position, so no field name is sent with an edit.

import type {
  ClientId,
  ClientOperationMessage,
  Operation,
  PathSegment,
  ProtocolPath,
  SequencedOperation,
  ServerPlayEventMessage,
  ServerToClientMessage,
  ValueArrayIdentity,
} from "./index";
import { PROTOCOL_VERSION } from "./index";

/*
 * Frame layout. Every other message type stays a JSON object, so "is it an
 * array" tells a frame apart from everything else on the socket.
 *
 * A frame carries one or more operations on one element. The operations of
 * a frame have consecutive mutation numbers (client frames) or consecutive
 * sequence numbers (server frames), so only the first number is sent.
 *
 *   client to server:
 *     [protocolVersion, generation, firstMutationId, capability, elementId, ...operations]
 *   server to the other clients:
 *     [protocolVersion, firstSequence, generation, capability, elementId, ...operations]
 *   server to the client that sent the operations:
 *     [protocolVersion, firstSequence, generation, firstMutationId, count]
 *
 * A client frame names no client: the server uses the id of the connection
 * the frame arrived on. The sender already holds its own operations, so it
 * is only told which of them were accepted and at which sequence numbers.
 * The fourth entry tells the two server frames apart: a string is a
 * capability, a number is a mutation number.
 *
 *   operation:
 *     set             [0, path, value, arrays?]
 *     insert (object) [1, path, key, value, arrays?]
 *     insert (array)  [2, path, index, itemId, value, arrays?]
 *     remove (object) [3, path, key]
 *     remove (array)  [4, path, itemId]
 *     increment       [5, path, delta]
 *     delete-element  [6]
 *
 *   path:   a path of one object key is sent as that key alone. Any other
 *           path is a list where object keys stay strings and an array item
 *           is [itemId].
 *   arrays: [[path, itemIds], ...], left out when the value holds no array
 */

const SET = 0;
const INSERT_OBJECT = 1;
const INSERT_ARRAY = 2;
const REMOVE_OBJECT = 3;
const REMOVE_ARRAY = 4;
const INCREMENT = 5;
const DELETE_ELEMENT = 6;

type Frame = readonly unknown[];

const encodePath = (path: ProtocolPath): unknown =>
  path.length === 1 && typeof path[0] === "string"
    ? path[0]
    : path.map((segment) =>
        typeof segment === "string" ? segment : [segment.itemId],
      );

const encodeArrays = (arrays: readonly ValueArrayIdentity[]): unknown[] =>
  arrays.length === 0
    ? []
    : [arrays.map(({ path, itemIds }) => [encodePath(path), itemIds])];

const encodeOperation = (operation: Operation): unknown[] => {
  const path = encodePath(operation.path);
  switch (operation.type) {
    case "set":
      return [SET, path, operation.value, ...encodeArrays(operation.arrays)];
    case "insert":
      return operation.target.kind === "object"
        ? [
            INSERT_OBJECT,
            path,
            operation.target.key,
            operation.value,
            ...encodeArrays(operation.arrays),
          ]
        : [
            INSERT_ARRAY,
            path,
            operation.target.index,
            operation.target.itemId,
            operation.value,
            ...encodeArrays(operation.arrays),
          ];
    case "remove":
      return operation.target.kind === "object"
        ? [REMOVE_OBJECT, path, operation.target.key]
        : [REMOVE_ARRAY, path, operation.target.itemId];
    case "increment":
      return [INCREMENT, path, operation.delta];
    case "delete-element":
      return [DELETE_ELEMENT];
  }
};

// The decoders only move values back to their named fields. They do not
// check them: a frame that is too short or holds the wrong kind of value
// decodes to a message with missing or wrong fields, which the receiver's
// message validation then refuses.

const decodePath = (path: unknown): unknown => {
  if (typeof path === "string") return [path];
  if (!Array.isArray(path)) return path;
  return path.map((segment: unknown): unknown =>
    Array.isArray(segment) && segment.length === 1
      ? ({ itemId: segment[0] } as PathSegment)
      : segment,
  );
};

const decodeArrays = (arrays: unknown): unknown => {
  if (arrays === undefined) return [];
  if (!Array.isArray(arrays)) return arrays;
  return arrays.map((identity: unknown): unknown =>
    Array.isArray(identity) && identity.length === 2
      ? { path: decodePath(identity[0]), itemIds: identity[1] }
      : identity,
  );
};

const decodeOperation = (
  encoded: unknown,
  capability: unknown,
  elementId: unknown,
): unknown => {
  if (!Array.isArray(encoded)) return undefined;
  const kind = encoded[0];
  const address = { capability, elementId, path: decodePath(encoded[1]) };
  switch (kind) {
    case SET:
      return {
        type: "set",
        ...address,
        value: encoded[2],
        arrays: decodeArrays(encoded[3]),
      };
    case INSERT_OBJECT:
      return {
        type: "insert",
        ...address,
        target: { kind: "object", key: encoded[2] },
        value: encoded[3],
        arrays: decodeArrays(encoded[4]),
      };
    case INSERT_ARRAY:
      return {
        type: "insert",
        ...address,
        target: { kind: "array", index: encoded[2], itemId: encoded[3] },
        value: encoded[4],
        arrays: decodeArrays(encoded[5]),
      };
    case REMOVE_OBJECT:
      return {
        type: "remove",
        ...address,
        target: { kind: "object", key: encoded[2] },
      };
    case REMOVE_ARRAY:
      return {
        type: "remove",
        ...address,
        target: { kind: "array", itemId: encoded[2] },
      };
    case INCREMENT:
      return { type: "increment", ...address, delta: encoded[2] };
    case DELETE_ELEMENT:
      return { type: "delete-element", capability, elementId, path: [] };
    default:
      return undefined;
  }
};

// Splits a list into runs of neighbours that may share one frame.
const splitIntoRuns = <Item>(
  items: readonly Item[],
  continuesRun: (previous: Item, next: Item) => boolean,
): Item[][] => {
  const runs: Item[][] = [];
  for (const item of items) {
    const run = runs.at(-1);
    if (run && continuesRun(run[run.length - 1], item)) run.push(item);
    else runs.push([item]);
  }
  return runs;
};

const sameElement = (left: Operation, right: Operation): boolean =>
  left.capability === right.capability && left.elementId === right.elementId;

// Counts up from the first number of a frame. A first number that is not a
// number is passed through so validation refuses the decoded message.
const numberAt = (first: unknown, position: number): unknown =>
  typeof first === "number" ? first + position : first;

/**
 * Returns the frames a client sends to submit operations, in order.
 * Neighbouring operations on the same element with consecutive mutation
 * numbers share a frame.
 */
export function encodeClientOperations(
  messages: readonly ClientOperationMessage[],
): string[] {
  return splitIntoRuns(
    messages,
    (previous, next) =>
      next.mutationId === previous.mutationId + 1 &&
      next.generation === previous.generation &&
      next.protocolVersion === previous.protocolVersion &&
      sameElement(previous.operation, next.operation),
  ).map(([first, ...rest]) =>
    JSON.stringify([
      first.protocolVersion,
      first.generation,
      first.mutationId,
      first.operation.capability,
      first.operation.elementId,
      ...[first, ...rest].map(({ operation }) => encodeOperation(operation)),
    ]),
  );
}

/**
 * Rebuilds the messages a client frame stands for, as sent by the client
 * whose connection delivered it. The results are unchecked: validate each as
 * a `ClientOperationMessage` before using it.
 */
export function decodeClientOperations(
  frame: Frame,
  clientId: ClientId,
): Record<string, unknown>[] {
  const [protocolVersion, generation, firstMutationId, capability, elementId] =
    frame;
  return frame.slice(5).map((encoded, position) => ({
    type: "operation",
    protocolVersion,
    generation,
    clientId,
    mutationId: numberAt(firstMutationId, position),
    operation: decodeOperation(encoded, capability, elementId),
  }));
}

/**
 * Returns the frames that tell the other clients about accepted operations.
 * Neighbouring operations on the same element with consecutive sequence
 * numbers share a frame.
 */
export function encodeServerOperations(
  accepted: readonly SequencedOperation[],
): string[] {
  return splitIntoRuns(
    accepted,
    (previous, next) =>
      next.sequence === previous.sequence + 1 &&
      next.generation === previous.generation &&
      sameElement(previous.operation, next.operation),
  ).map(([first, ...rest]) =>
    JSON.stringify([
      PROTOCOL_VERSION,
      first.sequence,
      first.generation,
      first.operation.capability,
      first.operation.elementId,
      ...[first, ...rest].map(({ operation }) => encodeOperation(operation)),
    ]),
  );
}

/**
 * Returns the frames that tell one client which of its own operations were
 * accepted. Every operation passed in must come from that client.
 */
export function encodeServerAcknowledgements(
  accepted: readonly SequencedOperation[],
): string[] {
  return splitIntoRuns(
    accepted,
    (previous, next) =>
      next.sequence === previous.sequence + 1 &&
      next.mutationId === previous.mutationId + 1 &&
      next.generation === previous.generation,
  ).map((run) =>
    JSON.stringify([
      PROTOCOL_VERSION,
      run[0].sequence,
      run[0].generation,
      run[0].mutationId,
      run.length,
    ]),
  );
}

/** One accepted operation from another client, as decoded from a frame. */
export type DecodedServerOperation = {
  readonly sequence: unknown;
  readonly generation: unknown;
  readonly operation: unknown;
};

/** What a server frame stands for. The fields are unchecked. */
export type DecodedServerFrame =
  | {
      readonly kind: "operations";
      readonly protocolVersion: unknown;
      readonly operations: readonly DecodedServerOperation[];
    }
  | {
      readonly kind: "acknowledgement";
      readonly protocolVersion: unknown;
      readonly sequence: unknown;
      readonly generation: unknown;
      readonly mutationId: unknown;
      readonly count: unknown;
    };

/**
 * Rebuilds what a server frame stands for. The result is unchecked: validate
 * its fields before using them.
 */
export function decodeServerFrame(frame: Frame): DecodedServerFrame {
  const [protocolVersion, firstSequence, generation, fourth, fifth] = frame;
  if (typeof fourth !== "string") {
    return {
      kind: "acknowledgement",
      protocolVersion,
      sequence: firstSequence,
      generation,
      mutationId: fourth,
      count: fifth,
    };
  }
  return {
    kind: "operations",
    protocolVersion,
    operations: frame.slice(5).map((encoded, position) => ({
      sequence: numberAt(firstSequence, position),
      generation,
      operation: decodeOperation(encoded, fourth, fifth),
    })),
  };
}

/**
 * Returns the texts a server sends one client for a message. An accepted
 * operation reaches the client that sent it as an acknowledgement and every
 * other client as an operation frame.
 */
export function encodeServerMessage(
  message: ServerToClientMessage | ServerPlayEventMessage,
  recipientClientId: ClientId,
): string[] {
  if (message.type !== "operation") return [JSON.stringify(message)];
  return message.payload.clientId === recipientClientId
    ? encodeServerAcknowledgements([message.payload])
    : encodeServerOperations([message.payload]);
}

/**
 * Returns the messages a parsed client text stands for, with an operation
 * frame turned back into named fields. Anything that is not a frame is
 * returned as it is.
 */
export function expandClientMessage(
  parsed: unknown,
  clientId: ClientId,
): unknown[] {
  return Array.isArray(parsed)
    ? decodeClientOperations(parsed, clientId)
    : [parsed];
}
