// ABOUTME: Applies version 2 protocol operations to immutable room snapshots.
// ABOUTME: Keeps visible arrays and their stable identity sidecar in lockstep.

import type {
  ArrayIdentity,
  JsonObject,
  JsonValue,
  Operation,
  OperationAddress,
  OperationRejectionCode,
  OperationValue,
  ProtocolPath,
  RoomSnapshot,
} from "./index";

export type ApplyOperationResult =
  | { readonly ok: true; readonly snapshot: RoomSnapshot }
  | {
      readonly ok: false;
      readonly code: OperationRejectionCode;
      readonly message: string;
    };

export type SnapshotIntegrityResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

type MutableArrayIdentity = {
  capability: string;
  elementId: string;
  path: ProtocolPath;
  itemIds: string[];
};

type MutableSnapshot = {
  state: Record<string, Record<string, JsonValue>>;
  arrays: MutableArrayIdentity[];
  lastMutationIds: Record<string, number>;
};

class OperationError extends Error {}

const pathsEqual = (left: ProtocolPath, right: ProtocolPath): boolean =>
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

const pathStartsWith = (path: ProtocolPath, prefix: ProtocolPath): boolean =>
  path.length >= prefix.length &&
  pathsEqual(path.slice(0, prefix.length), prefix);

const formatPath = (path: ProtocolPath): string =>
  path.length === 0
    ? "<root>"
    : path
        .map((segment) =>
          typeof segment === "string" ? segment : `[itemId=${segment.itemId}]`,
        )
        .join(".");

const isObject = (value: JsonValue): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const valuesEqual = (left: JsonValue, right: JsonValue): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

function findArrayIdentity(
  arrays: readonly MutableArrayIdentity[],
  address: OperationAddress,
): MutableArrayIdentity | undefined;
function findArrayIdentity(
  arrays: readonly ArrayIdentity[],
  address: OperationAddress,
): ArrayIdentity | undefined;
function findArrayIdentity(
  arrays: readonly (ArrayIdentity | MutableArrayIdentity)[],
  address: OperationAddress,
): ArrayIdentity | MutableArrayIdentity | undefined {
  return arrays.find(
    (identity) =>
      identity.capability === address.capability &&
      identity.elementId === address.elementId &&
      pathsEqual(identity.path, address.path),
  );
}

const getElementValue = (
  snapshot: RoomSnapshot | MutableSnapshot,
  address: OperationAddress,
): JsonValue => {
  const capability = snapshot.state[address.capability];
  if (!capability || !(address.elementId in capability)) {
    throw new OperationError(
      `Element ${address.capability}/${address.elementId} does not exist`,
    );
  }
  return capability[address.elementId];
};

const getValueAtPath = (
  snapshot: RoomSnapshot | MutableSnapshot,
  address: OperationAddress,
): JsonValue => {
  let value = getElementValue(snapshot, address);
  const traversed: ProtocolPath[number][] = [];

  for (const segment of address.path) {
    if (typeof segment === "string") {
      if (!isObject(value)) {
        throw new OperationError(
          `Expected an object while traversing ${formatPath(traversed)}`,
        );
      }
      if (!(segment in value)) {
        throw new OperationError(
          `Path ${formatPath([...traversed, segment])} is missing`,
        );
      }
      value = value[segment];
    } else {
      if (!Array.isArray(value)) {
        throw new OperationError(
          `Expected an array while traversing ${formatPath(traversed)}`,
        );
      }
      const identity = findArrayIdentity(snapshot.arrays, {
        capability: address.capability,
        elementId: address.elementId,
        path: traversed,
      });
      if (!identity) {
        throw new OperationError(
          `Array identity is missing at ${formatPath(traversed)}`,
        );
      }
      const index = identity.itemIds.indexOf(segment.itemId);
      if (index === -1) {
        throw new OperationError(
          `Array item ${segment.itemId} is missing at ${formatPath(traversed)}`,
        );
      }
      value = value[index];
    }
    traversed.push(segment);
  }

  return value;
};

const copyContainer = (value: JsonValue): JsonValue =>
  Array.isArray(value) ? [...value] : isObject(value) ? { ...value } : value;

/**
 * Returns the element value with a fresh copy of each container the operation
 * writes into, sharing every other part with the original. Element values are
 * never edited in place, so sharing is safe and an edit costs the size of the
 * containers on its path, not the size of the element.
 *
 * A path that cannot be followed stops the copying early; the operation then
 * reports the problem itself.
 */
const copyElementForOperation = (
  value: JsonValue,
  arrays: readonly (ArrayIdentity | MutableArrayIdentity)[],
  operation: Operation,
): JsonValue => {
  // A set or increment writes into the parent of its last segment. An insert
  // or remove writes into the container at the path itself.
  const writesIntoParent =
    operation.type === "set" || operation.type === "increment";
  if (writesIntoParent && operation.path.length === 0) return value;
  const depth = writesIntoParent
    ? operation.path.length - 1
    : operation.path.length;

  const root = copyContainer(value);
  let cursor = root;
  const traversed: ProtocolPath[number][] = [];
  for (let step = 0; step < depth; step += 1) {
    const segment = operation.path[step];
    let key: string | number;
    if (typeof segment === "string") {
      if (!isObject(cursor) || !(segment in cursor)) return root;
      key = segment;
    } else {
      if (!Array.isArray(cursor)) return root;
      const identity = findArrayIdentity(arrays, {
        capability: operation.capability,
        elementId: operation.elementId,
        path: traversed,
      });
      const index = identity ? identity.itemIds.indexOf(segment.itemId) : -1;
      if (index === -1) return root;
      key = index;
    }
    const container = cursor as Record<string | number, JsonValue>;
    const child = copyContainer(container[key]);
    container[key] = child;
    cursor = child;
    traversed.push(segment);
  }
  return root;
};

const cloneSnapshotForOperation = (
  snapshot: RoomSnapshot,
  operation: Operation,
): MutableSnapshot => {
  const capability = snapshot.state[operation.capability];
  const element = capability?.[operation.elementId];
  return {
    state: {
      ...snapshot.state,
      ...(capability
        ? {
            [operation.capability]: {
              ...capability,
              ...(element === undefined
                ? {}
                : {
                    [operation.elementId]: copyElementForOperation(
                      element,
                      snapshot.arrays,
                      operation,
                    ),
                  }),
            },
          }
        : {}),
    },
    arrays: [...snapshot.arrays] as MutableArrayIdentity[],
    lastMutationIds: snapshot.lastMutationIds,
  };
};

const getMutableArrayIdentity = (
  snapshot: MutableSnapshot,
  address: OperationAddress,
): MutableArrayIdentity | undefined => {
  const index = snapshot.arrays.findIndex(
    (identity) =>
      identity.capability === address.capability &&
      identity.elementId === address.elementId &&
      pathsEqual(identity.path, address.path),
  );
  if (index === -1) return undefined;
  const identity = snapshot.arrays[index];
  const mutable = { ...identity, itemIds: [...identity.itemIds] };
  snapshot.arrays[index] = mutable;
  return mutable;
};

const addressKey = (address: OperationAddress): string =>
  JSON.stringify([address.capability, address.elementId, address.path]);

/**
 * Walks a value and reports the address of every array in it, checking each
 * against its identity list on the way.
 */
const collectArrayAddresses = (
  value: JsonValue,
  identities: ReadonlyMap<string, ArrayIdentity | MutableArrayIdentity>,
  address: OperationAddress,
  found: Set<string>,
): void => {
  if (Array.isArray(value)) {
    const key = addressKey(address);
    const identity = identities.get(key);
    if (!identity) {
      throw new OperationError(
        `Array identity is missing at ${formatPath(address.path)}`,
      );
    }
    if (identity.itemIds.length !== value.length) {
      throw new OperationError(
        `Array length and item ID count differ at ${formatPath(address.path)}`,
      );
    }
    if (new Set(identity.itemIds).size !== identity.itemIds.length) {
      throw new OperationError(
        `Array item IDs are not unique at ${formatPath(address.path)}`,
      );
    }
    found.add(key);
    value.forEach((item, index) => {
      collectArrayAddresses(
        item,
        identities,
        {
          ...address,
          path: [...address.path, { itemId: identity.itemIds[index] }],
        },
        found,
      );
    });
    return;
  }

  if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      collectArrayAddresses(
        child,
        identities,
        { ...address, path: [...address.path, key] },
        found,
      );
    }
  }
};

/** Verifies that every visible array has exactly one matching identity list. */
export const checkSnapshotIntegrity = (
  snapshot: RoomSnapshot,
): SnapshotIntegrityResult => {
  try {
    const identities = new Map<string, ArrayIdentity>();
    for (const identity of snapshot.arrays) {
      identities.set(addressKey(identity), identity);
    }
    const found = new Set<string>();

    for (const [capability, elements] of Object.entries(snapshot.state)) {
      for (const [elementId, value] of Object.entries(elements)) {
        collectArrayAddresses(
          value,
          identities,
          { capability, elementId, path: [] },
          found,
        );
      }
    }

    if (found.size !== snapshot.arrays.length) {
      const extra = snapshot.arrays.find(
        (identity) => !found.has(addressKey(identity)),
      );
      throw new OperationError(
        extra
          ? `Array identity has no matching array at ${formatPath(extra.path)}`
          : "Duplicate array identity entries exist",
      );
    }

    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : "Snapshot integrity check failed",
    };
  }
};

const validateOperationValue = (operationValue: OperationValue): void => {
  const snapshot: RoomSnapshot = {
    state: { value: { value: operationValue.value } },
    arrays: operationValue.arrays.map((identity) => ({
      capability: "value",
      elementId: "value",
      path: identity.path,
      itemIds: identity.itemIds,
    })),
    lastMutationIds: {},
  };
  const integrity = checkSnapshotIntegrity(snapshot);
  if (!integrity.ok)
    throw new OperationError(`Invalid operation value: ${integrity.message}`);
};

const installValueArrays = (
  snapshot: MutableSnapshot,
  address: OperationAddress,
  operationValue: OperationValue,
): void => {
  snapshot.arrays.push(
    ...operationValue.arrays.map((identity) => ({
      capability: address.capability,
      elementId: address.elementId,
      path: [...address.path, ...identity.path],
      itemIds: [...identity.itemIds],
    })),
  );
};

const removeValueArrays = (
  snapshot: MutableSnapshot,
  address: OperationAddress,
): void => {
  for (let index = snapshot.arrays.length - 1; index >= 0; index -= 1) {
    const identity = snapshot.arrays[index];
    if (
      identity.capability === address.capability &&
      identity.elementId === address.elementId &&
      pathStartsWith(identity.path, address.path)
    ) {
      snapshot.arrays.splice(index, 1);
    }
  }
};

const setValueAtPath = (
  snapshot: MutableSnapshot,
  address: OperationAddress,
  value: JsonValue,
): void => {
  if (address.path.length === 0) {
    snapshot.state[address.capability][address.elementId] = value;
    return;
  }

  const parentPath = address.path.slice(0, -1);
  const segment = address.path[address.path.length - 1];
  const parent = getValueAtPath(snapshot, { ...address, path: parentPath });
  if (typeof segment === "string") {
    if (!isObject(parent)) {
      throw new OperationError(
        `Expected an object at ${formatPath(parentPath)}`,
      );
    }
    (parent as Record<string, JsonValue>)[segment] = value;
    return;
  }
  if (!Array.isArray(parent)) {
    throw new OperationError(`Expected an array at ${formatPath(parentPath)}`);
  }
  const identity = findArrayIdentity(snapshot.arrays, {
    ...address,
    path: parentPath,
  });
  if (!identity)
    throw new OperationError(
      `Array identity is missing at ${formatPath(parentPath)}`,
    );
  const index = identity.itemIds.indexOf(segment.itemId);
  if (index === -1)
    throw new OperationError(`Array item ${segment.itemId} is missing`);
  (parent as JsonValue[])[index] = value;
};

const applySet = (
  snapshot: MutableSnapshot,
  operation: Operation & { type: "set" },
): void => {
  validateOperationValue(operation);
  // A root set is the only operation that may create its element, because it
  // is how a new element's default data is seeded. Deeper paths still require
  // the element and the full path to exist.
  if (operation.path.length === 0) {
    if (!snapshot.state[operation.capability]) {
      snapshot.state[operation.capability] = {};
    }
    removeValueArrays(snapshot, operation);
    snapshot.state[operation.capability][operation.elementId] = structuredClone(
      operation.value,
    );
    installValueArrays(snapshot, operation, operation);
    return;
  }
  getValueAtPath(snapshot, operation);
  removeValueArrays(snapshot, operation);
  setValueAtPath(snapshot, operation, structuredClone(operation.value));
  installValueArrays(snapshot, operation, operation);
};

const operationValueMatches = (
  snapshot: MutableSnapshot,
  address: OperationAddress,
  operation: OperationValue,
): boolean => {
  const current = getValueAtPath(snapshot, address);
  if (!valuesEqual(current, operation.value)) return false;

  return operation.arrays.every((expected) => {
    const actual = findArrayIdentity(snapshot.arrays, {
      ...address,
      path: [...address.path, ...expected.path],
    });
    return (
      actual !== undefined &&
      actual.itemIds.length === expected.itemIds.length &&
      actual.itemIds.every(
        (itemId, index) => itemId === expected.itemIds[index],
      )
    );
  });
};

const applyInsert = (
  snapshot: MutableSnapshot,
  operation: Operation & { type: "insert" },
): void => {
  validateOperationValue(operation);
  const container = getValueAtPath(snapshot, operation);

  if (operation.target.kind === "object") {
    if (!isObject(container)) {
      throw new OperationError(
        `Insert target at ${formatPath(operation.path)} is not an object`,
      );
    }
    const valueAddress = {
      ...operation,
      path: [...operation.path, operation.target.key],
    };
    if (operation.target.key in container) {
      if (operationValueMatches(snapshot, valueAddress, operation)) return;
      throw new OperationError(
        `Object key ${operation.target.key} is already occupied`,
      );
    }
    (container as Record<string, JsonValue>)[operation.target.key] =
      structuredClone(operation.value);
    installValueArrays(snapshot, valueAddress, operation);
    return;
  }

  if (!Array.isArray(container)) {
    throw new OperationError(
      `Insert target at ${formatPath(operation.path)} is not an array`,
    );
  }
  if (
    !Number.isSafeInteger(operation.target.index) ||
    operation.target.index < 0
  ) {
    throw new OperationError(
      "Array insert index must be a non-negative safe integer",
    );
  }
  const identity = getMutableArrayIdentity(snapshot, operation);
  if (!identity)
    throw new OperationError(
      `Array identity is missing at ${formatPath(operation.path)}`,
    );
  const existingIndex = identity.itemIds.indexOf(operation.target.itemId);
  if (existingIndex !== -1) {
    const valueAddress = {
      ...operation,
      path: [...operation.path, { itemId: operation.target.itemId }],
    };
    if (operationValueMatches(snapshot, valueAddress, operation)) return;
    throw new OperationError(
      `Array item ID ${operation.target.itemId} is already occupied`,
    );
  }

  const index = Math.min(operation.target.index, container.length);
  (container as JsonValue[]).splice(index, 0, structuredClone(operation.value));
  identity.itemIds.splice(index, 0, operation.target.itemId);
  installValueArrays(
    snapshot,
    {
      ...operation,
      path: [...operation.path, { itemId: operation.target.itemId }],
    },
    operation,
  );
};

const applyRemove = (
  snapshot: MutableSnapshot,
  operation: Operation & { type: "remove" },
): void => {
  const container = getValueAtPath(snapshot, operation);
  if (operation.target.kind === "object") {
    if (!isObject(container)) {
      throw new OperationError(
        `Remove target at ${formatPath(operation.path)} is not an object`,
      );
    }
    if (!(operation.target.key in container)) return;
    const valueAddress = {
      ...operation,
      path: [...operation.path, operation.target.key],
    };
    removeValueArrays(snapshot, valueAddress);
    delete (container as Record<string, JsonValue>)[operation.target.key];
    return;
  }

  if (!Array.isArray(container)) {
    throw new OperationError(
      `Remove target at ${formatPath(operation.path)} is not an array`,
    );
  }
  const identity = getMutableArrayIdentity(snapshot, operation);
  if (!identity)
    throw new OperationError(
      `Array identity is missing at ${formatPath(operation.path)}`,
    );
  const index = identity.itemIds.indexOf(operation.target.itemId);
  if (index === -1) return;
  removeValueArrays(snapshot, {
    ...operation,
    path: [...operation.path, { itemId: operation.target.itemId }],
  });
  (container as JsonValue[]).splice(index, 1);
  identity.itemIds.splice(index, 1);
};

const applyIncrement = (
  snapshot: MutableSnapshot,
  operation: Operation & { type: "increment" },
): void => {
  if (!Number.isFinite(operation.delta)) {
    throw new OperationError("Increment delta must be finite");
  }
  const current = getValueAtPath(snapshot, operation);
  if (typeof current !== "number" || !Number.isFinite(current)) {
    throw new OperationError("Increment target must be a finite number");
  }
  const next = current + operation.delta;
  if (!Number.isFinite(next)) {
    throw new OperationError("Increment result must be finite");
  }
  setValueAtPath(snapshot, operation, next);
};

// Removes the element, its array identities, and its capability map once that
// map is empty. A leftover identity or empty map would fail the integrity
// check the next time the room is loaded.
const applyDeleteElement = (
  snapshot: MutableSnapshot,
  operation: Operation & { type: "delete-element" },
): void => {
  if (operation.path.length !== 0) {
    throw new OperationError("Delete element path must be empty");
  }
  for (let index = snapshot.arrays.length - 1; index >= 0; index -= 1) {
    const identity = snapshot.arrays[index];
    if (
      identity.capability === operation.capability &&
      identity.elementId === operation.elementId
    ) {
      snapshot.arrays.splice(index, 1);
    }
  }
  const capability = snapshot.state[operation.capability];
  if (!capability) return;
  delete capability[operation.elementId];
  if (Object.keys(capability).length === 0) {
    delete snapshot.state[operation.capability];
  }
};

export type ApplyOperationOptions = {
  /**
   * Verify full snapshot integrity before and after the apply. The walk is
   * O(room size), so production paths leave it off; tests turn it on.
   */
  readonly validate?: boolean;
};

const applyMutableOperation = (
  snapshot: MutableSnapshot,
  operation: Operation,
): void => {
  switch (operation.type) {
    case "set":
      applySet(snapshot, operation);
      break;
    case "insert":
      applyInsert(snapshot, operation);
      break;
    case "remove":
      applyRemove(snapshot, operation);
      break;
    case "increment":
      applyIncrement(snapshot, operation);
      break;
    case "delete-element":
      applyDeleteElement(snapshot, operation);
      break;
  }
};

type RetainedElementBase = {
  readonly capabilityExisted: boolean;
  readonly arrays: readonly {
    readonly index: number;
    readonly identity: MutableArrayIdentity;
  }[];
};

type RetainedElement = RetainedElementBase &
  (
    | { readonly elementExisted: true; readonly value: JsonValue }
    | { readonly elementExisted: false; readonly value: undefined }
  );

const retainElement = (
  snapshot: MutableSnapshot,
  operation: Operation,
): RetainedElement => {
  const capability = snapshot.state[operation.capability];
  const arrays: Array<{
    index: number;
    identity: MutableArrayIdentity;
  }> = [];
  snapshot.arrays.forEach((identity, index) => {
    if (
      identity.capability === operation.capability &&
      identity.elementId === operation.elementId
    ) {
      arrays.push({ index, identity });
    }
  });
  const retained = {
    capabilityExisted: capability !== undefined,
    arrays,
  };
  if (capability !== undefined && operation.elementId in capability) {
    return {
      ...retained,
      elementExisted: true,
      value: capability[operation.elementId],
    };
  }
  return { ...retained, elementExisted: false, value: undefined };
};

const restoreElement = (
  snapshot: MutableSnapshot,
  operation: Operation,
  retained: RetainedElement,
): void => {
  for (let index = snapshot.arrays.length - 1; index >= 0; index -= 1) {
    const identity = snapshot.arrays[index];
    if (
      identity.capability === operation.capability &&
      identity.elementId === operation.elementId
    ) {
      snapshot.arrays.splice(index, 1);
    }
  }
  for (const entry of retained.arrays) {
    snapshot.arrays.splice(entry.index, 0, entry.identity);
  }

  if (retained.elementExisted && !snapshot.state[operation.capability]) {
    snapshot.state[operation.capability] = {};
  }
  const capability = snapshot.state[operation.capability];
  if (retained.elementExisted) {
    capability[operation.elementId] = retained.value;
  } else if (capability) {
    delete capability[operation.elementId];
    if (!retained.capabilityExisted)
      delete snapshot.state[operation.capability];
  }
};

const createElementWorkingSnapshot = (
  snapshot: MutableSnapshot,
  operation: Operation,
  retained: RetainedElement,
): MutableSnapshot => {
  let state: MutableSnapshot["state"] = {};
  if (retained.elementExisted) {
    const value = retained.value;
    if (value === undefined) {
      throw new OperationError("Existing element has no value");
    }
    state = {
      [operation.capability]: {
        [operation.elementId]: copyElementForOperation(
          value,
          snapshot.arrays,
          operation,
        ),
      },
    };
  }
  return {
    state,
    arrays: snapshot.arrays,
    lastMutationIds: snapshot.lastMutationIds,
  };
};

/**
 * Applies one operation to an owned snapshot without replacing room-sized maps.
 * The touched element is replaced atomically; callers must not mutate snapshots
 * while an apply is in progress.
 *
 * Shared by the client store and room server.
 */
export const applyOperationInPlace = (
  snapshot: RoomSnapshot,
  operation: Operation,
  options?: ApplyOperationOptions,
): ApplyOperationResult => {
  const mutable = snapshot as MutableSnapshot;
  const validate = options?.validate ?? false;
  let retained: RetainedElement | undefined;
  try {
    if (validate) {
      const initialIntegrity = checkSnapshotIntegrity(snapshot);
      if (!initialIntegrity.ok) {
        throw new OperationError(
          `Invalid snapshot: ${initialIntegrity.message}`,
        );
      }
    }

    retained = retainElement(mutable, operation);
    if (operation.type === "delete-element") {
      // The element is removed from the room itself: there is no replacement
      // value to build in a working copy first.
      applyDeleteElement(mutable, operation);
      if (validate) {
        const finalIntegrity = checkSnapshotIntegrity(snapshot);
        if (!finalIntegrity.ok) {
          throw new OperationError(
            `Operation broke snapshot integrity: ${finalIntegrity.message}`,
          );
        }
      }
      return { ok: true, snapshot };
    }
    const working = createElementWorkingSnapshot(mutable, operation, retained);
    applyMutableOperation(working, operation);
    const value = working.state[operation.capability]?.[operation.elementId];
    if (value === undefined) {
      throw new OperationError("Operation did not produce an element value");
    }
    if (!mutable.state[operation.capability]) {
      mutable.state[operation.capability] = {};
    }
    mutable.state[operation.capability][operation.elementId] = value;

    if (validate) {
      const finalIntegrity = checkSnapshotIntegrity(snapshot);
      if (!finalIntegrity.ok) {
        throw new OperationError(
          `Operation broke snapshot integrity: ${finalIntegrity.message}`,
        );
      }
    }
    return { ok: true, snapshot };
  } catch (error) {
    if (retained) restoreElement(mutable, operation, retained);
    return {
      ok: false,
      code: "invalid-operation",
      message:
        error instanceof Error
          ? error.message
          : "Operation could not be applied",
    };
  }
};

/**
 * Replaces one element in an owned snapshot from another complete snapshot.
 * The value is shared, which is safe because element values are never edited
 * in place. The array identity lists are copied.
 *
 * Shared by the client store and room server.
 */
export const replaceSnapshotElementInPlace = (
  target: RoomSnapshot,
  source: RoomSnapshot,
  capabilityName: string,
  elementId: string,
): void => {
  const mutable = target as MutableSnapshot;
  for (let index = mutable.arrays.length - 1; index >= 0; index -= 1) {
    const identity = mutable.arrays[index];
    if (
      identity.capability === capabilityName &&
      identity.elementId === elementId
    ) {
      mutable.arrays.splice(index, 1);
    }
  }
  source.arrays.forEach((identity, index) => {
    if (
      identity.capability === capabilityName &&
      identity.elementId === elementId
    ) {
      mutable.arrays.splice(index, 0, {
        ...identity,
        path: structuredClone(identity.path),
        itemIds: [...identity.itemIds],
      });
    }
  });

  const sourceCapability = source.state[capabilityName];
  const sourceValue = sourceCapability?.[elementId];
  if (sourceValue === undefined) {
    const targetCapability = mutable.state[capabilityName];
    if (!targetCapability) return;
    delete targetCapability[elementId];
    for (const remainingElementId in targetCapability) {
      if (remainingElementId !== elementId) return;
    }
    delete mutable.state[capabilityName];
    return;
  }
  if (!mutable.state[capabilityName]) mutable.state[capabilityName] = {};
  mutable.state[capabilityName][elementId] = sourceValue;
};

/** Applies one operation without mutating either the input snapshot or operation. */
export const applyOperation = (
  snapshot: RoomSnapshot,
  operation: Operation,
  options?: ApplyOperationOptions,
): ApplyOperationResult => {
  const validate = options?.validate ?? false;
  try {
    if (validate) {
      const initialIntegrity = checkSnapshotIntegrity(snapshot);
      if (!initialIntegrity.ok) {
        throw new OperationError(
          `Invalid snapshot: ${initialIntegrity.message}`,
        );
      }
    }
    const next = cloneSnapshotForOperation(snapshot, operation);
    applyMutableOperation(next, operation);
    const finalIntegrity = validate
      ? checkSnapshotIntegrity(next)
      : ({ ok: true } as const);
    if (!finalIntegrity.ok) {
      throw new OperationError(
        `Operation broke snapshot integrity: ${finalIntegrity.message}`,
      );
    }
    return { ok: true, snapshot: next };
  } catch (error) {
    return {
      ok: false,
      code: "invalid-operation",
      message:
        error instanceof Error
          ? error.message
          : "Operation could not be applied",
    };
  }
};
