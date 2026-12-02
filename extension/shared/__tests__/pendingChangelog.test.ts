// ABOUTME: Covers how Beta changelog bullets follow their feature's stage.
// ABOUTME: Also checks the real PENDING.md so a stale Beta label fails the PR that adds it.

import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import {
  catalogStages,
  resolvePendingChangelog,
  type FeatureStages,
} from "../pendingChangelog";

const stages: FeatureStages = {
  ...catalogStages(),
  SCRAPS: "released",
  COMMUTE: "beta",
  EMOTES: "internal",
};

describe("resolvePendingChangelog", () => {
  it("writes a plain Beta label for a feature still in beta", () => {
    const result = resolvePendingChangelog(
      "- Beta [COMMUTE]: ride the train",
      stages,
    );
    expect(result).toEqual({
      text: "- Beta: ride the train",
      problems: [],
      released: [],
    });
  });

  it("drops the label once the feature is released", () => {
    const result = resolvePendingChangelog(
      "- Beta [SCRAPS]: group your scraps",
      stages,
    );
    expect(result).toEqual({
      text: "- Group your scraps",
      problems: [],
      released: ["SCRAPS"],
    });
  });

  it("leaves ordinary bullets alone", () => {
    const text = "- Collage saving fixes\n- Better trails (#12)";
    expect(resolvePendingChangelog(text, stages)).toEqual({
      text,
      problems: [],
      released: [],
    });
  });

  it("asks a bare Beta bullet to name its feature", () => {
    const result = resolvePendingChangelog("- Beta: something new", stages);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain("Beta [COMMUTE]");
  });

  it("rejects unknown and internal features", () => {
    const result = resolvePendingChangelog(
      "- Beta [NOPE]: a\n- Beta [EMOTES]: b",
      stages,
    );
    expect(result.problems).toHaveLength(2);
    expect(result.problems[0]).toContain("NOPE");
    expect(result.problems[1]).toContain("EMOTES is internal");
  });

  it("ignores examples inside the header comment", () => {
    const text = "<!--\n- Beta: an example\n-->\n- Beta [COMMUTE]: real";
    expect(resolvePendingChangelog(text, stages).text).toBe(
      "<!--\n- Beta: an example\n-->\n- Beta: real",
    );
  });
});

describe("extension/PENDING.md", () => {
  it("labels Beta bullets with features that are still in beta", () => {
    const pending = readFileSync(
      resolve(__dirname, "../../PENDING.md"),
      "utf8",
    );
    const result = resolvePendingChangelog(pending);
    const released = result.released.map(
      (id) => `${id} is released, so its bullet should not start with Beta.`,
    );
    expect([...result.problems, ...released]).toEqual([]);
  });
});
