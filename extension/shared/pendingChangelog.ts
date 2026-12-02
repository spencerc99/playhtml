// ABOUTME: Resolves "Beta [FEATURE_ID]:" changelog bullets against each feature's production stage.
// ABOUTME: Shared by the changelog PR check and the release-prep workflow.

import {
  FEATURE_CATALOG,
  FEATURE_IDS,
  isFeatureId,
  isFeatureStage,
  type FeatureId,
  type FeatureStage,
} from "./featureCatalog";

export type FeatureStages = Record<FeatureId, FeatureStage>;

export type PendingChangelogResult = {
  /** The bullets as they should read in CHANGELOG.md. */
  text: string;
  /** Bullets that cannot be released as written. */
  problems: string[];
  /** Features whose Beta bullets lost the label because they are released. */
  released: FeatureId[];
};

// "- Beta [SCRAPS]: ..." or a bare "- Beta: ...". The id is what lets the label
// follow the feature's stage.
const BETA_BULLET = /^(\s*[-*]\s+)beta\b\s*(?:\[([^\]]*)\])?\s*:\s*(.*)$/i;

export function catalogStages(): FeatureStages {
  return Object.fromEntries(
    FEATURE_IDS.map((id) => [id, FEATURE_CATALOG[id].defaultStage]),
  ) as FeatureStages;
}

/**
 * Reads the Worker's GET /feature-stages body. Features it leaves out keep the
 * catalog's default; returns null when the body is not a stages object at all.
 */
export function parseFeatureStages(body: unknown): FeatureStages | null {
  if (typeof body !== "object" || body === null) return null;
  const raw = (body as { stages?: unknown }).stages;
  if (typeof raw !== "object" || raw === null) return null;
  const stages = catalogStages();
  for (const [id, stage] of Object.entries(raw)) {
    if (isFeatureId(id) && typeof stage === "string" && isFeatureStage(stage)) {
      stages[id] = stage;
    }
  }
  return stages;
}

/** Features whose catalog default no longer matches production. */
export function catalogDrift(
  stages: FeatureStages,
): { id: FeatureId; catalog: FeatureStage; production: FeatureStage }[] {
  return FEATURE_IDS.filter(
    (id) => FEATURE_CATALOG[id].defaultStage !== stages[id],
  ).map((id) => ({
    id,
    catalog: FEATURE_CATALOG[id].defaultStage,
    production: stages[id],
  }));
}

export function resolvePendingChangelog(
  markdown: string,
  stages: FeatureStages = catalogStages(),
): PendingChangelogResult {
  const problems: string[] = [];
  const released: FeatureId[] = [];
  let inComment = false;

  const lines = markdown.split("\n").map((line) => {
    if (inComment || line.includes("<!--")) {
      inComment = !line.includes("-->");
      return line;
    }

    const match = BETA_BULLET.exec(line);
    if (!match) return line;
    const [, bullet, rawId, rest] = match;
    const id = rawId?.trim();

    if (!id) {
      problems.push(
        `"${line.trim()}" needs the feature it belongs to, like "- Beta [COMMUTE]: ...".`,
      );
      return line;
    }
    if (!isFeatureId(id)) {
      problems.push(
        `"${id}" is not a feature in extension/shared/featureCatalog.ts.`,
      );
      return line;
    }

    const stage = stages[id];
    if (stage === "beta") return `${bullet}Beta: ${rest}`;
    if (stage === "released") {
      released.push(id);
      return `${bullet}${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
    }
    problems.push(
      `${id} is internal, so nobody outside the team can use it yet. Leave it out of the changelog.`,
    );
    return line;
  });

  return { text: lines.join("\n"), problems, released };
}
