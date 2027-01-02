/** Content coverage for `ratingFactsContent.ts`, the "What is OPR?" and "What is EPA?" pages. */
import { describe, expect, it } from "vitest";
import { EPA_ELIM_WEIGHT } from "../../../../../packages/core/algorithms/epa.js";
import { publishesRankingPoints, usesSigmaScore } from "../../../../../packages/wire/sigmaScore.js";
import { EPA_CONTENT, EPA_PAGE_TITLE, OPR_CONTENT, OPR_PAGE_TITLE, type RatingFactsContent } from "./ratingFactsContent.js";

const PAGES: readonly [string, string, RatingFactsContent][] = [
  ["opr", OPR_PAGE_TITLE, OPR_CONTENT],
  ["epa", EPA_PAGE_TITLE, EPA_CONTENT],
];

function strings(title: string, content: RatingFactsContent): string[] {
  return [title, content.lead, content.role, ...content.facts.flatMap((row) => [row.label, row.fact]), ...content.links.map((link) => link.label)];
}

describe.each(PAGES)("the %s page", (id, title, content) => {
  it("answers the same five questions, in order", () => {
    expect(content.facts.map((row) => row.label)).toEqual(["What it measures", "What data it uses", "How it is worked out", "When it updates", "What it does not do"]);
  });

  it("carries no hyphen minus, en dash or em dash, and never says I or we", () => {
    for (const text of strings(title, content)) {
      expect(text).not.toContain("-");
      expect(text).not.toContain("–");
      expect(text).not.toContain("—");
      expect(text).not.toMatch(/\b(I|we|We|our|Our)\b/);
    }
  });

  it("stays under 150 words", () => {
    expect(strings(title, content).join(" ").split(/\s+/).length).toBeLessThan(150);
  });

  it("prints no accuracy figure and links to the accuracy page first", () => {
    expect(strings(title, content).join(" ")).not.toMatch(/\d+(\.\d+)?%/);
    expect(content.links[0]?.to).toBe("/methodology/compare");
  });

  it("says it has no ±, which is true of the code", () => {
    expect(usesSigmaScore(id)).toBe(false);
    expect(content.facts.at(-1)?.fact).toContain("no ±");
    expect(content.role).toContain("SPR is the site's main rating.");
  });
});

describe("facts that restate the code", () => {
  it("OPR gives no bonus point chances and EPA counts a playoff match one third", () => {
    expect(publishesRankingPoints("opr")).toBe(false);
    expect(OPR_CONTENT.facts.at(-1)?.fact).toContain("no bonus point chances");
    expect(EPA_ELIM_WEIGHT).toBeCloseTo(1 / 3, 12);
    expect(EPA_CONTENT.facts[1]?.fact).toContain("one third");
  });

  it("the EPA page links to the comparison with Statbotics", () => {
    expect(EPA_CONTENT.links.map((link) => link.to)).toContain("/methodology/epa-vs-statbotics");
  });
});
