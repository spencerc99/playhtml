// ABOUTME: Small helpers for element setup: shared-store snapshots and hash ids.
// ABOUTME: Kept dependency-light so index.ts and page-data.ts can share them.
import { clonePlain } from "@playhtml/common";
import { getYjsValue } from "@syncedstore/core";
import * as Y from "yjs";

// Reading each key through the proxy invokes several traps per field. Walk
// ordinary maps directly, falling back to the proxy for boxed or special values.
function snapshotMap(map: Y.Map<unknown>): Record<string, unknown> | undefined {
  const result: Record<string, unknown> = {};
  let supported = true;
  map.forEach((value, key) => {
    if (!supported) return;
    if (key === "__proto__") {
      supported = false;
    } else if (value instanceof Y.Map) {
      const nested = snapshotMap(value);
      if (nested) result[key] = nested;
      else supported = false;
    } else if (value instanceof Y.Array) {
      // SyncedStore arrays already serialize via Y.Array.toJSON. Keep the
      // round trip to detach embedded values and preserve JSON semantics.
      result[key] = JSON.parse(JSON.stringify(value));
    } else if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0))
    ) {
      result[key] = value;
    } else {
      supported = false;
    }
  });
  return supported ? result : undefined;
}

export function cloneStoreValue<T>(value: T): T {
  const shared = getYjsValue(value);
  if (shared === undefined) return clonePlain(value);
  if (shared instanceof Y.Map) {
    const snapshot = snapshotMap(shared);
    if (snapshot) return snapshot as T;
  }
  return JSON.parse(JSON.stringify(value));
}

const warnedHashedElements = new WeakSet<Element>();

/** Warns, once per element, that its data is keyed by a hash of its markup and
 * is orphaned by any change to that HTML. Callers gate it on development mode.
 * An element with a non-empty `data-source` reads and writes the source
 * element's data (the same check getIdForElement uses), so its hashed id keys
 * nothing and it gets no warning. */
export function warnHashedElementId(tag: string, element: Element): void {
  if (element.getAttribute("data-source")) return;
  if (warnedHashedElements.has(element)) return;
  warnedHashedElements.add(element);
  console.warn(
    `[playhtml] A ${tag} element has no id, so its data is saved under a hash of its HTML. Any change to its markup will lose that data. Please add an id (or a selector-id for many-of-a-kind elements).`,
    element,
  );
}

export function hashElement(tag: string, element: Element): Promise<string> {
  return hashHtml(tag, element.outerHTML);
}

export async function hashHtml(tag: string, html: string): Promise<string> {
  // The input string (stray "}" included) is frozen: changing it would re-key
  // the saved data of every element that uses a hashed id.
  const msgUint8 = new TextEncoder().encode(`${tag}-${html}}`);
  const hashBuffer = await crypto.subtle.digest("SHA-1", msgUint8);

  const hashArray = Array.from(new Uint8Array(hashBuffer)); // convert buffer to byte array
  const hashHex = hashArray
    .map((b) => b.toString(16).padStart(2, "0"))
    .join(""); // convert bytes to hex string
  return hashHex;
}
