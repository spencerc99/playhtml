// ABOUTME: Carries setup choices (what is collected, shared and kept out) in a data export.
// ABOUTME: Lets setup in a new browser finish from an import instead of asking for them again.

import browser from "webextension-polyfill";
import { getValidEventTypes } from "@playhtml/extension-types";
import {
  collectionModeStorageKey,
  isCollectionMode,
  normalizeCollectionMode,
  type CollectionMode,
} from "../collectors/modes";
import { NEWTAB_TAKEOVER_KEY } from "../features/newtab/takeover";
import {
  SITE_SETTINGS_KEY,
  parseSiteSettings,
  type SiteSettings,
} from "../storage/siteSettings";
import {
  isFirefoxExtensionPageUrl,
  isSafariExtensionPageUrl,
} from "./extensionPage";
import { LEGIBILITY_KEY, parseLegibility } from "./keyboardRedaction";

const FILTER_SUBSTRINGS_KEY = "collection_keyboard_filter_substrings";

export interface ExportedSetup {
  modes: Record<string, CollectionMode>;
  legibility: number;
  /** Words never recorded from typing. */
  filteredWords: string[];
  /** Sites with their own level, so none starts sharing after a move. */
  sites: SiteSettings;
  /** Only from browsers where the extension can take over the new tab. */
  newTab?: boolean;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** This browser's choices, or null when setup was never finished here. */
export async function readSetupForExport(): Promise<ExportedSetup | null> {
  const types = getValidEventTypes();
  const stored = await browser.storage.local.get([
    ...types.map(collectionModeStorageKey),
    "onboarding_complete",
    LEGIBILITY_KEY,
    FILTER_SUBSTRINGS_KEY,
    SITE_SETTINGS_KEY,
    NEWTAB_TAKEOVER_KEY,
  ]);
  if (
    stored.onboarding_complete !== "true" &&
    stored.onboarding_complete !== true
  )
    return null;
  const page = window.location.href;
  const newTab = stored[NEWTAB_TAKEOVER_KEY];
  return {
    modes: Object.fromEntries(
      types.map((type) => [
        type,
        normalizeCollectionMode(type, stored[collectionModeStorageKey(type)]),
      ]),
    ),
    legibility: parseLegibility(stored[LEGIBILITY_KEY]),
    filteredWords: strings(stored[FILTER_SUBSTRINGS_KEY]),
    sites: parseSiteSettings(stored[SITE_SETTINGS_KEY]),
    ...(typeof newTab === "boolean" &&
    !isFirefoxExtensionPageUrl(page) &&
    !isSafariExtensionPageUrl(page)
      ? { newTab }
      : {}),
  };
}

/**
 * The choices in a file, or null if they can't be trusted to be complete:
 * setup then asks, rather than guessing what someone agreed to share. A
 * collector the file doesn't know stays on this device.
 */
export function parseExportedSetup(value: unknown): ExportedSetup | null {
  if (!value || typeof value !== "object") return null;
  const setup = value as Record<string, unknown>;
  const modes = setup.modes as Record<string, unknown> | undefined;
  if (!modes || typeof modes !== "object") return null;
  if (!Object.values(modes).some(isCollectionMode)) return null;
  if (typeof setup.legibility !== "number") return null;
  if (!Array.isArray(setup.filteredWords)) return null;
  if (!setup.sites || typeof setup.sites !== "object") return null;
  return {
    modes: Object.fromEntries(
      getValidEventTypes().map((type) => [
        type,
        normalizeCollectionMode(type, modes[type]),
      ]),
    ),
    legibility: parseLegibility(setup.legibility),
    filteredWords: strings(setup.filteredWords),
    sites: parseSiteSettings(setup.sites),
    ...(typeof setup.newTab === "boolean" ? { newTab: setup.newTab } : {}),
  };
}

/** The storage entries that put these choices in place, besides the new tab. */
export function setupStorageEntries(
  setup: ExportedSetup,
): Record<string, unknown> {
  return {
    ...Object.fromEntries(
      Object.entries(setup.modes).map(([type, mode]) => [
        collectionModeStorageKey(type),
        mode,
      ]),
    ),
    [LEGIBILITY_KEY]: setup.legibility,
    [FILTER_SUBSTRINGS_KEY]: setup.filteredWords,
    [SITE_SETTINGS_KEY]: setup.sites,
  };
}
