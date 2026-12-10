// ABOUTME: Covers how Beta changelog bullets follow their feature's stage.
// ABOUTME: Also covers reading production stages and spotting catalog defaults that lag them.

import { describe, expect, it } from "vitest";
import {
  catalogDrift,
  catalogStages,
  parseFeatureStages,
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

describe("parseFeatureStages", () => {
  it("takes production stages and keeps catalog defaults for the rest", () => {
    const parsed = parseFeatureStages({
      stages: {
        SCRAPS: "beta",
        COMMUTE: "released",
        NOPE: "beta",
        EMOTES: "labs",
      },
    });
    expect(parsed?.SCRAPS).toBe("beta");
    expect(parsed?.COMMUTE).toBe("released");
    expect(parsed?.EMOTES).toBe(catalogStages().EMOTES);
    expect(parsed).not.toHaveProperty("NOPE");
  });

  it("rejects a body without stages", () => {
    expect(parseFeatureStages(null)).toBeNull();
    expect(parseFeatureStages({ error: "Not found" })).toBeNull();
  });
});

describe("catalogDrift", () => {
  it("lists features whose catalog default lags production", () => {
    const production = { ...catalogStages(), COMMUTE: "released" as const };
    expect(catalogDrift(production)).toEqual([
      { id: "COMMUTE", catalog: "beta", production: "released" },
    ]);
    expect(catalogDrift(catalogStages())).toEqual([]);
  });
});
