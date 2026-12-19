// ABOUTME: Test helpers that write and read version 2 websocket text the way real peers do.
// ABOUTME: Operations travel as short frames; every other message is a JSON object.

import type { ClientOperationMessage } from "@playhtml/common";
import {
  encodeClientOperation,
  expandServerMessage,
} from "../../packages/common/src/protocol/wire";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Returns the text a client would send for a message. */
export const clientText = (message: unknown): string =>
  isRecord(message) &&
  message.type === "operation" &&
  isRecord(message.operation) &&
  typeof message.operation.type === "string" &&
  Array.isArray(message.operation.path)
    ? encodeClientOperation(message as unknown as ClientOperationMessage)
    : JSON.stringify(message);

/** Returns a message the server sent, with an operation frame expanded. */
export const readServerText = (text: string): any =>
  expandServerMessage(JSON.parse(text));
