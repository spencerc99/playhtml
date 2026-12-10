// ABOUTME: Labels pending changelog bullets from each feature's production stage, read from the Worker.
// ABOUTME: Release prep prints the bullets as CHANGELOG.md should show them; --check fails a PR on a stale label.

import { readFileSync, writeFileSync } from "fs";
import {
  catalogDrift,
  catalogStages,
  parseFeatureStages,
  resolvePendingChangelog,
  type FeatureStages,
} from "../shared/pendingChangelog";

// Usage: bun extension/scripts/resolvePendingChangelog.ts [--check]
//   [--stages-url <url>] [--drift-out <file>] < PENDING.md
const args = process.argv.slice(2);
const check = args.includes("--check");
const stagesUrl = valueOf("--stages-url");
const driftOut = valueOf("--drift-out");

function valueOf(flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

async function productionStages(): Promise<FeatureStages> {
  if (!stagesUrl) return catalogStages();
  try {
    const response = await fetch(stagesUrl, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const stages = parseFeatureStages(await response.json());
    if (!stages) throw new Error("no stages in the response");
    return stages;
  } catch (error) {
    // Better a label from the catalog than no release; the drift note and the
    // PR check still flag a catalog that lags.
    console.error(
      `::warning::Could not read production feature stages from ${stagesUrl} (${String(error)}); using the catalog defaults.`,
    );
    return catalogStages();
  }
}

const stages = await productionStages();
const input = readFileSync(0, "utf8");
const { text, problems, released } = resolvePendingChangelog(input, stages);

if (driftOut) {
  const lines = catalogDrift(stages).map(
    ({ id, catalog, production }) =>
      `- \`${id}\`: production is \`${production}\`, the catalog default is \`${catalog}\``,
  );
  writeFileSync(driftOut, lines.length > 0 ? `${lines.join("\n")}\n` : "");
}

if (check) {
  const stale = released.map(
    (id) =>
      `${id} is released, so its bullet should not start with "Beta". Drop the "Beta [${id}]: " prefix.`,
  );
  const all = [...problems, ...stale];
  for (const problem of all)
    console.error(`::error file=extension/PENDING.md::${problem}`);
  if (all.length > 0) process.exit(1);
  console.error("PENDING.md: Beta labels match production stages.");
  process.exit(0);
}

if (problems.length > 0) {
  for (const problem of problems)
    console.error(`::error file=extension/PENDING.md::${problem}`);
  process.exit(1);
}
for (const id of released) {
  console.error(
    `PENDING.md: ${id} is released now, so its bullet ships without "Beta:".`,
  );
}
process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
