// ABOUTME: Shared catalog and access contract for WWO extension experiments.
// ABOUTME: Keeps the extension, Worker, and admin dashboard aligned on known feature identifiers.

export const FEATURE_STAGES = ["internal", "beta", "released"] as const;

export type FeatureStage = (typeof FEATURE_STAGES)[number];

type FeatureDefinition = {
  name: string;
  description: string;
  /**
   * Used until the admin dashboard sets a stage, and by the extension before
   * it has fetched feature access. The extension release PR lists any that lag
   * production.
   */
  defaultStage: FeatureStage;
  requiresReload: boolean;
  /**
   * Turned on and off where it is used rather than in the settings list, for
   * a choice that belongs next to the thing it changes.
   */
  chosenWhereUsed?: boolean;
};

const FEATURE_DEFINITIONS = {
  COPRESENCE: {
    name: "People here",
    description: "Show shared cursors and the number of people on a page.",
    defaultStage: "internal",
    requiresReload: true,
  },
  BOTTLES: {
    name: "Message bottles",
    description: "Find and leave messages with other people across the web.",
    defaultStage: "internal",
    requiresReload: true,
  },
  QUARANTINE_TAPE: {
    name: "Quarantine tape",
    description: "Mark pages with shared caution tape.",
    defaultStage: "internal",
    requiresReload: true,
  },
  INVENTORY: {
    name: "Satchel",
    description: "Collect and carry objects found on PlayHTML pages.",
    defaultStage: "internal",
    requiresReload: true,
  },
  SCRAPS: {
    name: "Internet scraps",
    description: "Collect a local collage of distinctive things you encounter.",
    defaultStage: "released",
    requiresReload: true,
  },
  SCRAP_COLLAGES: {
    name: "Scrap collages",
    description: "Arrange your collected scraps into saved collages.",
    defaultStage: "internal",
    requiresReload: false,
  },
  SCRAP_MEANING_SEARCH: {
    name: "Search scraps by meaning",
    description:
      'Download a picture-reading model to find scraps by what\'s in them, like "eye" or "mask". It runs on this computer.',
    defaultStage: "beta",
    requiresReload: false,
  },
  COLLAGE_SHARE_LINKS: {
    name: "Collage share links",
    description: "Share a scrap collage as a view-only link anyone can open.",
    defaultStage: "internal",
    requiresReload: false,
  },
  BAG_SETTINGS: {
    name: "Bag settings",
    description: "Show controls for unfinished PlayHTML Bag features.",
    defaultStage: "internal",
    requiresReload: false,
  },
  COMMUTE: {
    name: "Internet Commute",
    description: "Ride a slow train through pages people found recently.",
    defaultStage: "beta",
    requiresReload: false,
  },
  PAGE_COLLECTION: {
    name: "Page collection",
    description: "Discover sites and collect elements marked with can-collect.",
    defaultStage: "internal",
    requiresReload: true,
  },
  EMOTES: {
    name: "Emotes",
    description: "Use experimental on-page social reactions.",
    defaultStage: "internal",
    requiresReload: true,
  },
  ATMOSPHERE_ACCOUNT: {
    name: "Atmosphere account",
    description:
      "Link a Bluesky or other Atmosphere account to this browser's we were online identity.",
    defaultStage: "internal",
    requiresReload: false,
  },
  EVERYONE_TRAILS: {
    name: "Everyone's trails",
    description:
      "Show everyone's cursor trails, not just yours, in the page portrait overlay.",
    defaultStage: "internal",
    requiresReload: false,
    // Picked from the overlay's own mine/everyone switch.
    chosenWhereUsed: true,
  },
} as const satisfies Record<string, FeatureDefinition>;

export type FeatureId = keyof typeof FEATURE_DEFINITIONS;

export const FEATURE_CATALOG: Record<FeatureId, FeatureDefinition> =
  FEATURE_DEFINITIONS;

export const FEATURE_IDS = Object.keys(FEATURE_CATALOG) as FeatureId[];

export type FeaturePolicy = {
  stage: FeatureStage;
  available: boolean;
};

export type FeatureAccessSnapshot = {
  features: Record<FeatureId, FeaturePolicy>;
  // True for members of a cohort that receives every unreleased feature.
  internal: boolean;
  checkedAt: number;
};

export function isFeatureId(value: string): value is FeatureId {
  return Object.prototype.hasOwnProperty.call(FEATURE_CATALOG, value);
}

export function isFeatureStage(value: string): value is FeatureStage {
  return FEATURE_STAGES.includes(value as FeatureStage);
}
