// ABOUTME: Shared interface for "social experiments" — page-level collective mechanics (bottles, tape, …).
// ABOUTME: Each experiment is self-contained and toggled by a flag so we can try them together or graduate one at a time.

import type { PageDataChannel, PresenceAPI } from "@playhtml/common";
import type { InventoryAPI } from "../inventory/types";
import type { FeatureId } from "../../flags";

export interface GlobalFeatureDeps {
  createPageData: <T>(name: string, defaultValue: T) => PageDataChannel<T>;
  /** The room `createPageData` reads and writes. Can change with the page. */
  getRoomId: () => string;
  presence: PresenceAPI;
  playerColor: string;
  playerPid: string;
  /** Subscribe to the page changing address without loading. */
  onPageChange: (callback: () => void) => () => void;
  inventory: InventoryAPI;
}

export interface SocialExperiment {
  /** Stable id, e.g. "bottles", "quarantine-tape". */
  id: string;
  /** Catalog feature that gates this experiment. */
  flag: FeatureId;
  /** Initialize on the current page. Returns a cleanup function. */
  init(deps: GlobalFeatureDeps): Promise<() => void> | (() => void);
}
