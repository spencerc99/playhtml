// ABOUTME: Reads pending changelog bullets on stdin and prints them as CHANGELOG.md should show them.
// ABOUTME: Run by the release-prep workflow with Bun; exits non-zero if a bullet can't ship as written.

import { readFileSync } from "fs";
import { resolvePendingChangelog } from "../shared/pendingChangelog";

const input = readFileSync(0, "utf8");
const { text, problems, released } = resolvePendingChangelog(input);

if (problems.length > 0) {
  for (const problem of problems) console.error(`PENDING.md: ${problem}`);
  process.exit(1);
}
for (const id of released) {
  console.error(
    `PENDING.md: ${id} is released now, so its bullet ships without "Beta:".`,
  );
}
process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
