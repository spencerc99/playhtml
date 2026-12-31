// ABOUTME: Test helpers that write and read version 2 websocket text the way real peers do.
// ABOUTME: Operations travel as short frames; every other message is a JSON object.

import type { ClientOperationMessage } from "@playhtml/common";
import {
  decodeServerFrame,
  encodeClientOperations,
} from "../../packages/common/src/protocol/wire";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Returns the text a client would send over a connection for a message. An
 * operation always goes out as a frame, so a test that wants a malformed
 * operation has to build the frame by hand. A frame names no client: the
 * server reads it from the connection, so the two must agree.
 */
export const clientText = (
  connection: { readonly id: string },
  message: unknown,
): string => {
  if (!isRecord(message) || message.type !== "operation") {
    return JSON.stringify(message);
  }
  if (message.clientId !== connection.id) {
    throw new Error(
      `Operation from client ${String(message.clientId)} cannot be sent over connection ${connection.id}`,
    );
  }
  const frames = encodeClientOperations([
    message as unknown as ClientOperationMessage,
  ]);
  if (frames.length !== 1) throw new Error("Expected exactly one frame");
  return frames[0];
};

/**
 * Returns the messages a server text stands for. A frame of operations
 * becomes one "operation" message per operation; the note a sender gets
 * about its own operations becomes one "acknowledgement" message.
 */
export const readServerText = (text: string): any[] => {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) return [parsed];
  const frame = decodeServerFrame(parsed);
  if (frame.kind === "acknowledgement") {
    const { kind, ...fields } = frame;
    return [{ type: "acknowledgement", ...fields }];
  }
  return frame.operations.map((payload) => ({
    type: "operation",
    protocolVersion: frame.protocolVersion,
    payload,
  }));
};
