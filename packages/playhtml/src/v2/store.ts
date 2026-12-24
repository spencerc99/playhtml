// ABOUTME: Maintains authoritative and optimistic version 2 room snapshots.
// ABOUTME: Rebases pending client operations after server updates and rejections.

import type {
  ClientOperationMessage,
  JsonValue,
  RoomGeneration,
  RoomSnapshot,
  ReceivedOperation,
  ServerOperationRejectedMessage,
} from "@playhtml/common";
import {
  PENDING_OPERATION_MAX_AGE_MS,
  PROTOCOL_VERSION,
} from "@playhtml/common";
import {
  applyOperationInPlace,
  replaceSnapshotElementInPlace,
} from "@playhtml/common";
import {
  randomClientId,
  recordMutation,
  type MutationCallback,
} from "@playhtml/common";
import type { ReceivedSnapshotMessage } from "./transport";
import { UPDATE_SEND_INTERVAL_MS } from "../updateCoalescer";

export type V2StoreTransport = {
  send(messages: readonly ClientOperationMessage[]): void;
  requestSnapshot(): void;
};

export type V2StoreStatusEvent = {
  readonly type: "write-rejected";
  readonly rejection: ServerOperationRejectedMessage;
};

export type V2StoreOptions = {
  readonly snapshot: RoomSnapshot;
  readonly generation: RoomGeneration;
  readonly transport: V2StoreTransport;
  readonly clientId?: string;
  readonly sequence?: number;
  readonly echoWaitElementIds?: readonly string[];
  /** The clock used to age pending operations. Defaults to Date.now. */
  readonly now?: () => number;
};

type ElementListener = (value: JsonValue | undefined) => void;
type RoomListener = (snapshot: RoomSnapshot) => void;
type StatusListener = (event: V2StoreStatusEvent) => void;

// Parts of an element that an update did not touch are the same objects before
// and after, so they compare equal without being walked.
const valuesEqual = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (
    typeof left !== "object" ||
    typeof right !== "object" ||
    left === null ||
    right === null
  ) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!valuesEqual(left[index], right[index])) return false;
    }
    return true;
  }
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) return false;
    if (
      !valuesEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
      )
    ) {
      return false;
    }
  }
  return true;
};

const pathsOverlap = (
  left: ClientOperationMessage["operation"]["path"],
  right: ClientOperationMessage["operation"]["path"],
): boolean => {
  const shared = Math.min(left.length, right.length);
  return pathsEqual(left.slice(0, shared), right.slice(0, shared));
};

const pathsEqual = (
  left: ClientOperationMessage["operation"]["path"],
  right: ClientOperationMessage["operation"]["path"],
): boolean =>
  left.length === right.length &&
  left.every((segment, index) => {
    const other = right[index];
    return (
      typeof segment === typeof other &&
      (typeof segment === "string"
        ? segment === other
        : segment.itemId === (other as { readonly itemId: string }).itemId)
    );
  });

const getElementValue = (
  snapshot: RoomSnapshot,
  capability: string,
  elementId: string,
): JsonValue | undefined => snapshot.state[capability]?.[elementId];

const selectElementSnapshot = (
  snapshot: RoomSnapshot,
  capability: string,
  elementId: string,
): RoomSnapshot => {
  const value = getElementValue(snapshot, capability, elementId);
  return {
    state: value === undefined ? {} : { [capability]: { [elementId]: value } },
    arrays: snapshot.arrays.filter(
      (identity) =>
        identity.capability === capability && identity.elementId === elementId,
    ),
    lastMutationIds: snapshot.lastMutationIds,
  };
};

const applyOwnedOperation = (
  snapshot: RoomSnapshot,
  operation: ClientOperationMessage["operation"],
): void => {
  const applied = applyOperationInPlace(snapshot, operation);
  if (!applied.ok) {
    throw new Error(`Recorded operation was rejected: ${applied.message}`);
  }
};

export class V2Store {
  readonly clientId: string;

  private authoritative: RoomSnapshot;
  private view: RoomSnapshot;
  private generation: RoomGeneration;
  private serverSequence: number;
  private nextMutationId: number;
  private pending: ClientOperationMessage[] = [];
  private outgoing: ClientOperationMessage[] = [];
  private outgoingFlushScheduled = false;
  private outgoingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSentAt = -Infinity;
  private readonly echoWaitElementIds: Set<string>;
  private readonly echoWaitMutationIds = new Set<number>();
  private readonly transport: V2StoreTransport;
  private readonly elementListeners = new Map<string, Set<ElementListener>>();
  private readonly roomListeners = new Set<RoomListener>();
  private readonly statusListeners = new Set<StatusListener>();
  private readonly pendingCreatedAt = new Map<number, number>();
  private readonly now: () => number;

  constructor(options: V2StoreOptions) {
    this.now = options.now ?? Date.now;
    this.clientId = options.clientId ?? randomClientId();
    this.authoritative = structuredClone(options.snapshot);
    this.view = structuredClone(options.snapshot);
    this.generation = options.generation;
    this.serverSequence = options.sequence ?? 0;
    this.nextMutationId =
      (this.authoritative.lastMutationIds[this.clientId] ?? 0) + 1;
    this.transport = options.transport;
    this.echoWaitElementIds = new Set(options.echoWaitElementIds ?? []);
  }

  /**
   * Returns the store's live read-only view. Element values are replaced
   * atomically, but callers must not mutate the snapshot or retain it as
   * historical state.
   */
  getSnapshot(): RoomSnapshot {
    return this.view;
  }

  getGeneration(): RoomGeneration {
    return this.generation;
  }

  getPendingOperations(): readonly ClientOperationMessage[] {
    return this.pending;
  }

  mutate<Value extends JsonValue>(
    capability: string,
    elementId: string,
    mutatorOrValue: Value | MutationCallback<Value>,
  ): readonly ClientOperationMessage[] {
    const previousValue = getElementValue(this.view, capability, elementId);
    const recorded = recordMutation(
      selectElementSnapshot(this.view, capability, elementId),
      capability,
      elementId,
      mutatorOrValue as Value | MutationCallback<Value>,
    );
    const messages = recorded.ops.map((operation) =>
      this.queueOperation(operation),
    );
    if (this.echoWaitElementIds.has(elementId)) {
      for (const message of messages) {
        this.echoWaitMutationIds.add(message.mutationId);
      }
    } else {
      for (const operation of recorded.ops) {
        applyOwnedOperation(this.view, operation);
      }
    }
    // Listeners fired during a local mutation must apply synchronously: the
    // caller (e.g. drag math) reads the element's data right after setData,
    // and a frame-delayed apply makes every step compute from a stale base.
    if (!this.echoWaitElementIds.has(elementId) && messages.length > 0) {
      this.notifyingLocalMutation = true;
      try {
        const key = this.elementKey(capability, elementId);
        this.notifyChanges(
          this.view,
          this.view,
          new Set([key]),
          new Map([[key, previousValue]]),
        );
      } finally {
        this.notifyingLocalMutation = false;
      }
    }
    this.scheduleOutgoingFlush();
    return messages;
  }

  /**
   * Removes an element from the room for everyone. Listeners for the element
   * are told its value is now undefined.
   */
  deleteElement(capability: string, elementId: string): ClientOperationMessage {
    const previousValue = getElementValue(this.view, capability, elementId);
    const message = this.queueOperation({
      type: "delete-element",
      capability,
      elementId,
      path: [],
    });
    applyOwnedOperation(this.view, message.operation);
    const key = this.elementKey(capability, elementId);
    this.notifyChanges(
      this.view,
      this.view,
      new Set([key]),
      new Map([[key, previousValue]]),
    );
    this.scheduleOutgoingFlush();
    return message;
  }

  /** True while listeners for a local mutation are being notified. */
  isNotifyingLocalMutation(): boolean {
    return this.notifyingLocalMutation;
  }

  private notifyingLocalMutation = false;

  applyServerOperation(envelope: ReceivedOperation): void {
    if (
      envelope.generation !== this.generation ||
      envelope.sequence <= this.serverSequence
    ) {
      return;
    }

    const key = this.elementKey(
      envelope.operation.capability,
      envelope.operation.elementId,
    );
    const previousValues = new Map([
      [
        key,
        getElementValue(
          this.view,
          envelope.operation.capability,
          envelope.operation.elementId,
        ),
      ],
    ]);
    const applied = applyOperationInPlace(
      this.authoritative,
      envelope.operation,
    );
    if (!applied.ok) {
      // The server accepted this operation, so a local failure means the
      // authoritative copies have diverged. Resync rather than drift.
      console.warn(
        `[playhtml] Server operation failed locally for ${envelope.operation.capability}/${envelope.operation.elementId}; requesting fresh snapshot: ${applied.message}`,
      );
      this.transport.requestSnapshot();
      return;
    }

    this.serverSequence = envelope.sequence;
    const { mutationId } = envelope;
    if (mutationId !== undefined) {
      this.authoritative.lastMutationIds[this.clientId] = Math.max(
        this.authoritative.lastMutationIds[this.clientId] ?? 0,
        mutationId,
      );
      this.pending = this.pending.filter(
        (message) => message.mutationId !== mutationId,
      );
      this.outgoing = this.outgoing.filter(
        (message) => message.mutationId !== mutationId,
      );
      this.echoWaitMutationIds.delete(mutationId);
      this.pendingCreatedAt.delete(mutationId);
    }
    this.rederiveElement(
      envelope.operation.capability,
      envelope.operation.elementId,
    );
    this.notifyChanges(this.view, this.view, new Set([key]), previousValues);
  }

  applyServerSnapshot(message: ReceivedSnapshotMessage): void {
    const previous = this.view;
    const generationChanged = message.generation !== this.generation;
    this.authoritative = structuredClone(message.snapshot);
    this.generation = message.generation;
    this.serverSequence = message.sequence;
    const confirmedMutationId =
      message.snapshot.lastMutationIds[this.clientId] ?? 0;
    // An operation older than the limit is dropped rather than replayed: the
    // server may have applied it and since forgotten this client, and would
    // then apply it a second time.
    const oldestAllowed = this.now() - PENDING_OPERATION_MAX_AGE_MS;
    const shouldReplay = (pending: ClientOperationMessage): boolean =>
      pending.mutationId > confirmedMutationId &&
      (this.pendingCreatedAt.get(pending.mutationId) ?? oldestAllowed) >=
        oldestAllowed;
    this.pending = generationChanged ? [] : this.pending.filter(shouldReplay);
    this.outgoing = generationChanged ? [] : this.outgoing.filter(shouldReplay);
    const kept = new Set(this.pending.map((pending) => pending.mutationId));
    for (const mutationId of this.pendingCreatedAt.keys()) {
      if (!kept.has(mutationId)) this.pendingCreatedAt.delete(mutationId);
    }
    for (const mutationId of this.echoWaitMutationIds) {
      if (!kept.has(mutationId)) this.echoWaitMutationIds.delete(mutationId);
    }
    if (generationChanged) {
      this.echoWaitMutationIds.clear();
    } else {
      for (const mutationId of this.echoWaitMutationIds) {
        if (mutationId <= confirmedMutationId) {
          this.echoWaitMutationIds.delete(mutationId);
        }
      }
    }
    this.rederiveView();
    this.notifyChanges(previous, this.view);
  }

  handleRejection(message: ServerOperationRejectedMessage): void {
    const previous = this.view;
    let changedKey: string | undefined;
    let previousValue: JsonValue | undefined;
    if (message.code === "stale-generation") {
      this.pending = [];
      this.outgoing = [];
      this.echoWaitMutationIds.clear();
      this.rederiveView();
      this.transport.requestSnapshot();
    } else if (
      message.mutationId !== undefined &&
      (message.clientId === undefined || message.clientId === this.clientId)
    ) {
      const rejected = this.pending.find(
        (pending) => pending.mutationId === message.mutationId,
      );
      if (rejected) {
        changedKey = this.elementKey(
          rejected.operation.capability,
          rejected.operation.elementId,
        );
        previousValue = getElementValue(
          this.view,
          rejected.operation.capability,
          rejected.operation.elementId,
        );
      }
      this.pending = this.pending.filter(
        (pending) => pending.mutationId !== message.mutationId,
      );
      this.outgoing = this.outgoing.filter(
        (pending) => pending.mutationId !== message.mutationId,
      );
      this.echoWaitMutationIds.delete(message.mutationId);
      this.pendingCreatedAt.delete(message.mutationId);
      if (rejected) {
        this.rederiveElement(
          rejected.operation.capability,
          rejected.operation.elementId,
        );
      }
    }
    if (changedKey) {
      this.notifyChanges(
        this.view,
        this.view,
        new Set([changedKey]),
        new Map([[changedKey, previousValue]]),
      );
    } else {
      this.notifyChanges(previous, this.view);
    }
    const event = { type: "write-rejected", rejection: message } as const;
    for (const listener of this.statusListeners) listener(event);
  }

  subscribe(
    capability: string,
    elementId: string,
    listener: ElementListener,
  ): () => void {
    const key = this.elementKey(capability, elementId);
    const listeners = this.elementListeners.get(key) ?? new Set();
    listeners.add(listener);
    this.elementListeners.set(key, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.elementListeners.delete(key);
    };
  }

  subscribeRoom(listener: RoomListener): () => void {
    this.roomListeners.add(listener);
    return () => this.roomListeners.delete(listener);
  }

  subscribeStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private rederiveView(): void {
    this.view = structuredClone(this.authoritative);
    for (const pending of this.pending) {
      if (this.echoWaitMutationIds.has(pending.mutationId)) continue;
      const applied = applyOperationInPlace(this.view, pending.operation);
      if (!applied.ok) continue;
    }
  }

  private rederiveElement(capability: string, elementId: string): void {
    replaceSnapshotElementInPlace(
      this.view,
      this.authoritative,
      capability,
      elementId,
    );
    for (const pending of this.pending) {
      if (
        pending.operation.capability !== capability ||
        pending.operation.elementId !== elementId ||
        this.echoWaitMutationIds.has(pending.mutationId)
      ) {
        continue;
      }
      const applied = applyOperationInPlace(this.view, pending.operation);
      if (!applied.ok) continue;
    }
  }

  private queueOperation(
    operation: ClientOperationMessage["operation"],
  ): ClientOperationMessage {
    if (operation.type === "set" || operation.type === "increment") {
      const queuedIndex = this.findQueuedOperationToFold(operation);
      if (queuedIndex !== -1) {
        const queued = this.outgoing[queuedIndex];
        const folded =
          operation.type === "increment" && queued.operation.type === "increment"
            ? { ...operation, delta: queued.operation.delta + operation.delta }
            : operation;
        const replacement = { ...queued, operation: folded };
        this.outgoing[queuedIndex] = replacement;
        const pendingIndex = this.pending.findIndex(
          (message) => message.mutationId === queued.mutationId,
        );
        if (pendingIndex !== -1) this.pending[pendingIndex] = replacement;
        return replacement;
      }
    }

    const message = {
      type: "operation" as const,
      protocolVersion: PROTOCOL_VERSION,
      generation: this.generation,
      clientId: this.clientId,
      mutationId: this.nextMutationId++,
      operation,
    };
    this.outgoing.push(message);
    this.pending.push(message);
    this.pendingCreatedAt.set(message.mutationId, this.now());
    return message;
  }

  // Finds a waiting operation this one can be folded into: a set takes the
  // place of a waiting set of the same value, and an increment is added to a
  // waiting increment of the same value. Walking back from the newest waiting
  // operation, sets and increments on other parts of the element are skipped
  // because their order does not matter; anything else on the element (a
  // write to an overlapping path, an insert, a remove, a delete) depends on
  // order, so the search stops there.
  private findQueuedOperationToFold(
    operation: Extract<
      ClientOperationMessage["operation"],
      { type: "set" | "increment" }
    >,
  ): number {
    for (let index = this.outgoing.length - 1; index >= 0; index -= 1) {
      const queued = this.outgoing[index].operation;
      if (
        queued.capability !== operation.capability ||
        queued.elementId !== operation.elementId
      ) {
        continue;
      }
      if (queued.type !== "set" && queued.type !== "increment") return -1;
      if (pathsEqual(queued.path, operation.path)) {
        return queued.type === operation.type ? index : -1;
      }
      if (pathsOverlap(queued.path, operation.path)) return -1;
    }
    return -1;
  }

  // Sends the first change of a burst on a microtask, so the writes of one
  // input event share a message, then at most one message per
  // UPDATE_SEND_INTERVAL_MS. A set that is still waiting is replaced by a
  // newer set of the same value, so a drag sends its latest position each
  // interval rather than every step. Waiting increments of the same value
  // are added together.
  private scheduleOutgoingFlush(): void {
    if (this.outgoing.length === 0 || this.outgoingFlushScheduled) return;
    this.outgoingFlushScheduled = true;
    const wait = this.lastSentAt + UPDATE_SEND_INTERVAL_MS - this.now();
    if (wait > 0) {
      this.outgoingTimer = setTimeout(() => this.flushOutgoing(), wait);
      return;
    }
    queueMicrotask(() => {
      if (!this.outgoingFlushScheduled || this.outgoingTimer !== null) return;
      this.flushOutgoing();
    });
  }

  /** Sends every waiting operation now. */
  flushOutgoing(): void {
    if (this.outgoingTimer !== null) {
      clearTimeout(this.outgoingTimer);
      this.outgoingTimer = null;
    }
    this.outgoingFlushScheduled = false;
    if (this.outgoing.length === 0) return;
    const outgoing = this.outgoing;
    this.outgoing = [];
    this.lastSentAt = this.now();
    this.transport.send(outgoing);
  }

  // With a changedKeys set (single-op paths), only those elements' listeners
  // are compared and notified: scanning every subscribed element with a
  // stringify comparison is O(room size) and made large rooms visibly lag on
  // every operation. The full scan remains for snapshot replacement, where
  // anything may have changed.
  private notifyChanges(
    previous: RoomSnapshot,
    next: RoomSnapshot,
    changedKeys?: ReadonlySet<string>,
    previousValues?: ReadonlyMap<string, JsonValue | undefined>,
  ): void {
    if (previous === next && previousValues === undefined) return;
    if (changedKeys !== undefined) {
      for (const key of changedKeys) {
        const listeners = this.elementListeners.get(key);
        if (!listeners) continue;
        const [capability, elementId] = this.parseElementKey(key);
        const previousValue = previousValues?.has(key)
          ? previousValues.get(key)
          : getElementValue(previous, capability, elementId);
        const nextValue = getElementValue(next, capability, elementId);
        if (valuesEqual(previousValue, nextValue)) continue;
        for (const listener of listeners) listener(nextValue);
      }
      for (const listener of this.roomListeners) listener(next);
      return;
    }

    for (const [key, listeners] of this.elementListeners) {
      const [capability, elementId] = this.parseElementKey(key);
      const previousValue = getElementValue(previous, capability, elementId);
      const nextValue = getElementValue(next, capability, elementId);
      if (valuesEqual(previousValue, nextValue)) continue;
      for (const listener of listeners) listener(nextValue);
    }
    for (const listener of this.roomListeners) listener(next);
  }

  private elementKey(capability: string, elementId: string): string {
    return JSON.stringify([capability, elementId]);
  }

  private parseElementKey(key: string): [string, string] {
    return JSON.parse(key) as [string, string];
  }
}
