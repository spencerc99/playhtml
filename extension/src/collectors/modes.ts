// ABOUTME: Collection mode vocabulary and per-collector mode capabilities.
// ABOUTME: Owns the storage key shape and normalizes stored values to modes a collector supports.

import browser from "webextension-polyfill";

export type CollectionMode = "off" | "local" | "shared";

export const ALL_COLLECTION_MODES: readonly CollectionMode[] = [
  "off",
  "local",
  "shared",
] as const;

/**
 * Modes without sharing. Scraps (the "element" collector) capture image and icon
 * content from pages, which can carry private browsing content, so they are never
 * offered as shareable.
 */
const LOCAL_ONLY_MODES: readonly CollectionMode[] = ["off", "local"] as const;

const COLLECTOR_MODES: Record<string, readonly CollectionMode[]> = {
  element: LOCAL_ONLY_MODES,
};

export function collectionModesFor(
  type: string,
): readonly CollectionMode[] {
  return COLLECTOR_MODES[type] ?? ALL_COLLECTION_MODES;
}

export function supportsSharedCollection(type: string): boolean {
  return collectionModesFor(type).includes("shared");
}

export function isCollectionMode(value: unknown): value is CollectionMode {
  return ALL_COLLECTION_MODES.includes(value as CollectionMode);
}

export function collectionModeStorageKey(type: string): string {
  return `collection_mode_${type}`;
}

/**
 * Turn a stored value into a mode the collector actually supports. Unknown values
 * and modes a collector has dropped (e.g. an "element" mode stored as "shared"
 * before sharing was removed) fall back to "local".
 */
export function normalizeCollectionMode(
  type: string,
  value: unknown,
): CollectionMode {
  const supported = collectionModesFor(type);
  return supported.includes(value as CollectionMode)
    ? (value as CollectionMode)
    : "local";
}

/** Older on/off switches per collector, kept for people who never chose a mode. */
export const ENABLED_COLLECTORS_KEY = "collection_enabled_collectors";

/**
 * The mode each collector is in. One without a saved mode is off until the
 * person has finished setup, because they have not agreed to anything yet.
 */
export async function readCollectionModes(
  types: readonly string[],
): Promise<Record<string, CollectionMode>> {
  return (await readModes(types)).modes;
}

/** Reads the modes, and saves the ones that were missing or unsupported. */
export async function settleCollectionModes(
  types: readonly string[],
): Promise<Record<string, CollectionMode>> {
  const { stored, modes } = await readModes(types);
  const settled = types.filter(
    (type) =>
      modes[type] !== "off" &&
      stored[collectionModeStorageKey(type)] !== modes[type],
  );
  if (settled.length > 0) {
    await browser.storage.local.set(
      Object.fromEntries(
        settled.map((type) => [collectionModeStorageKey(type), modes[type]]),
      ),
    );
  }
  return modes;
}

async function readModes(types: readonly string[]) {
  const stored: Record<string, unknown> = await browser.storage.local.get([
    ...types.map(collectionModeStorageKey),
    ENABLED_COLLECTORS_KEY,
    "onboarding_complete",
  ]);
  const setUp =
    stored.onboarding_complete === "true" ||
    stored.onboarding_complete === true;
  const switches = (stored[ENABLED_COLLECTORS_KEY] ?? {}) as Record<
    string,
    boolean | undefined
  >;
  const modes: Record<string, CollectionMode> = Object.fromEntries(
    types.map((type) => {
      const mode = stored[collectionModeStorageKey(type)];
      const on = isCollectionMode(mode) || (switches[type] ?? setUp);
      return [type, on ? normalizeCollectionMode(type, mode) : "off"];
    }),
  );
  return { stored, modes };
}
