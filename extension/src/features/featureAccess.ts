// ABOUTME: Resolves extension features from server policy and local opt-out choices.
// ABOUTME: Persists the last valid entitlement snapshot so access survives transient Worker failures.

import browser from "webextension-polyfill";
import { WORKER_URL } from "@movement/config";
import {
  FEATURE_IDS,
  isFeatureId,
  resolveFeatureState,
  type FeatureAccessSnapshot,
  type FeatureId,
  type FeatureOverrides,
  type FeaturePolicy,
  type FeatureState,
} from "../flags";
import { FEATURE_CATALOG, isFeatureStage } from "../../shared/featureCatalog";
import { getStoredPlayerIdentity } from "../storage/playerIdentity";
import {
  featureAccessHeaders,
  signFeatureAccessRequest,
} from "../utils/featureAccessRequest";

export const FEATURE_ACCESS_STORAGE_KEY = "wwoFeatureAccess";
export const FEATURE_OVERRIDES_STORAGE_KEY = "wwoFeatureOverrides";

function defaultFeatureAccess(availableToInternal: boolean): FeatureAccessSnapshot {
  return {
    features: Object.fromEntries(
      FEATURE_IDS.map((feature) => {
        const stage: FeaturePolicy["stage"] = FEATURE_CATALOG[feature].defaultStage;
        return [
          feature,
          {
            stage,
            available: availableToInternal || stage === "released",
          },
        ];
      }),
    ) as Record<FeatureId, FeaturePolicy>,
    internal: availableToInternal,
    checkedAt: 0,
  };
}

export function parseFeatureAccess(value: unknown): FeatureAccessSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const rawFeatures = record.features;
  if (!rawFeatures || typeof rawFeatures !== "object" || Array.isArray(rawFeatures)) {
    return null;
  }
  const features = defaultFeatureAccess(false).features;
  for (const [feature, policy] of Object.entries(rawFeatures)) {
    if (!isFeatureId(feature) || !policy || typeof policy !== "object" || Array.isArray(policy)) {
      continue;
    }
    const rawPolicy = policy as Record<string, unknown>;
    if (typeof rawPolicy.stage === "string" && isFeatureStage(rawPolicy.stage) &&
        typeof rawPolicy.available === "boolean") {
      features[feature] = {
        stage: rawPolicy.stage,
        available: rawPolicy.available,
      };
    }
  }
  return {
    features,
    // Snapshots stored before the Worker reported this stay non-internal until
    // the next access refresh.
    internal: record.internal === true,
    checkedAt: typeof record.checkedAt === "number" ? record.checkedAt : 0,
  };
}

export function parseFeatureOverrides(value: unknown): FeatureOverrides {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};

  const overrides: FeatureOverrides = {};
  for (const [feature, enabled] of Object.entries(value)) {
    if (isFeatureId(feature) && typeof enabled === "boolean") {
      overrides[feature] = enabled;
    }
  }
  return overrides;
}

export async function getFeatureAccess(): Promise<FeatureAccessSnapshot> {
  if (import.meta.env.MODE === "development") return defaultFeatureAccess(true);
  try {
    const stored = await browser.storage.local.get(FEATURE_ACCESS_STORAGE_KEY);
    return parseFeatureAccess(stored?.[FEATURE_ACCESS_STORAGE_KEY]) ?? defaultFeatureAccess(false);
  } catch {
    return defaultFeatureAccess(false);
  }
}

export async function hasExperimentAccess(): Promise<boolean> {
  const access = await getFeatureAccess();
  return FEATURE_IDS.some((feature) =>
    access.features[feature].stage !== "released" && access.features[feature].available,
  );
}

export async function hasInternalAccess(): Promise<boolean> {
  return (await getFeatureAccess()).internal;
}

export async function hasPrivateExperimentAccess(): Promise<boolean> {
  const access = await getFeatureAccess();
  return FEATURE_IDS.some((feature) => {
    const policy = access.features[feature];
    return policy.available && (policy.stage === "internal" || policy.stage === "beta");
  });
}

export async function getFeatureOverrides(): Promise<FeatureOverrides> {
  try {
    const stored = await browser.storage.local.get(FEATURE_OVERRIDES_STORAGE_KEY);
    return parseFeatureOverrides(stored?.[FEATURE_OVERRIDES_STORAGE_KEY]);
  } catch {
    return {};
  }
}

export async function getFeatureState(feature: FeatureId): Promise<FeatureState> {
  const [access, overrides] = await Promise.all([
    getFeatureAccess(),
    getFeatureOverrides(),
  ]);
  return resolveFeatureState(feature, { access, overrides });
}

export async function isFeatureEnabled(feature: FeatureId): Promise<boolean> {
  return (await getFeatureState(feature)).enabled;
}

export async function getAllFeatureStates(): Promise<Record<FeatureId, FeatureState>> {
  const [access, overrides] = await Promise.all([
    getFeatureAccess(),
    getFeatureOverrides(),
  ]);
  return Object.fromEntries(
    FEATURE_IDS.map((feature) => [
      feature,
      resolveFeatureState(feature, { access, overrides }),
    ]),
  ) as Record<FeatureId, FeatureState>;
}

export async function setFeatureOverride(
  feature: FeatureId,
  enabled: boolean,
): Promise<void> {
  const overrides = await getFeatureOverrides();
  await browser.storage.local.set({
    [FEATURE_OVERRIDES_STORAGE_KEY]: { ...overrides, [feature]: enabled },
  });
}

export async function clearFeatureOverrides(): Promise<void> {
  await browser.storage.local.remove(FEATURE_OVERRIDES_STORAGE_KEY);
}

/**
 * Takes on choices made in another browser. Where both browsers have a choice
 * for the same feature, `prefer` says whose is used.
 */
export async function importFeatureOverrides(
  value: unknown,
  prefer: "file" | "here",
): Promise<void> {
  const file = parseFeatureOverrides(value);
  if (Object.keys(file).length === 0) return;
  const here = await getFeatureOverrides();
  await browser.storage.local.set({
    [FEATURE_OVERRIDES_STORAGE_KEY]:
      prefer === "file" ? { ...here, ...file } : { ...file, ...here },
  });
}

/**
 * Reads this participant's feature access from the Worker, signed with the
 * stored identity key so nobody else can look up the same id. Throws when no
 * stored identity holds the key for `publicId`.
 */
export async function refreshFeatureAccess(publicId: string): Promise<FeatureAccessSnapshot> {
  const identity = await getStoredPlayerIdentity();
  if (!identity) {
    throw new Error("Feature access check needs a stored identity");
  }
  if (identity.public.publicKey !== publicId) {
    throw new Error("Feature access check is for a different identity than the stored one");
  }
  const signed = await signFeatureAccessRequest(identity.privateKey, {
    publicId,
    signedAt: Date.now(),
  });
  const response = await fetch(
    `${WORKER_URL}/feature-access/${encodeURIComponent(publicId)}`,
    { headers: featureAccessHeaders(signed), cache: "no-store" },
  );
  if (!response.ok) {
    throw new Error(`Feature access check failed with ${response.status}`);
  }

  const result = parseFeatureAccess(await response.json());
  if (!result) {
    throw new Error("Feature access check returned an invalid response");
  }

  // Local choices are kept even when access is revoked: an override for an
  // unavailable feature is inert because resolveFeatureState checks
  // availability first, and keeping it means an opt-out still holds if access
  // is granted again.
  const snapshot = { ...result, checkedAt: Date.now() };
  await browser.storage.local.set({ [FEATURE_ACCESS_STORAGE_KEY]: snapshot });
  return snapshot;
}
