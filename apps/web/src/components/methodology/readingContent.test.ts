/**
 * Content coverage for `readingContent.ts`, the "Reading the site" page.
 *
 * The card ids are URL hashes other pages link to, so they are pinned by
 * equality against a hand typed array. Facts that restate a constant of the
 * code are recomputed here from that constant.
 */
import { describe, expect, it } from "vitest";
import { publishedTierForPercentile } from "../../../../../packages/wire/pageArtifacts.js";
import { publishesRankingPoints, usesSigmaScore } from "../../../../../packages/wire/sigmaScore.js";
import { bonusDotTier, bonusRpForSeason } from "@/lib/bonusRp";
import { predictionPercent } from "@/lib/predictionPercent";
import { DISTRICT_LEDGER_STATUS_LABELS } from "../districts/districtLedgerCopy.js";
import {
  READING_BONUS_EXAMPLE,
  READING_BONUS_ROWS,
  READING_CALL_EXAMPLE,
  READING_CALL_ROWS,
  READING_CARD_IDS,
  READING_CARDS,
  READING_LEAD,
  READING_LOCKS_ROWS,
  READING_MATCH_EXAMPLE,
  READING_OFFICIAL_LABEL,
  READING_PAGE_TITLE,
  READING_RANK_EXAMPLE,
  READING_TIER_ROWS,
} from "./readingContent.js";

const EXPECTED_CARD_IDS = ["rating", "tiers", "match-row", "the-call", "bonus-points", "official-rating", "rank-simulation", "locks-status"];

function collectStrings(): string[] {
  const strings = [READING_PAGE_TITLE, READING_LEAD, READING_OFFICIAL_LABEL, READING_MATCH_EXAMPLE.label, READING_RANK_EXAMPLE.label, READING_BONUS_EXAMPLE.afterLabel, READING_BONUS_EXAMPLE.beforeLabel];
  strings.push(READING_CALL_EXAMPLE.said, READING_CALL_EXAMPLE.side);
  for (const card of READING_CARDS) {
    strings.push(card.title, ...card.sentences);
    for (const row of card.rows ?? []) strings.push(row.term, row.meaning);
  }
  for (const row of [...READING_CALL_ROWS, ...READING_BONUS_ROWS, ...READING_LOCKS_ROWS]) strings.push(row.term, row.meaning);
  for (const row of READING_TIER_ROWS) strings.push(row.name, row.key, row.share);
  return strings;
}

describe("reading cards", () => {
  it("keeps the card ids other pages link to, in order", () => {
    expect(READING_CARDS.map((card) => card.id)).toEqual(EXPECTED_CARD_IDS);
    expect([...READING_CARD_IDS]).toEqual(EXPECTED_CARD_IDS);
  });

  it("gives every card a title and at least one sentence", () => {
    for (const card of READING_CARDS) {
      expect(card.title.trim().length).toBeGreaterThan(0);
      expect(card.sentences.length).toBeGreaterThan(0);
    }
  });

  it("carries no hyphen minus, en dash or em dash anywhere", () => {
    for (const text of collectStrings()) {
      expect(text).not.toContain("-");
      expect(text).not.toContain("–");
      expect(text).not.toContain("—");
    }
  });

  it("never says I or we, apart from the product's own We said and We say", () => {
    for (const text of collectStrings()) {
      expect(text.replace(/We sa(id|y)/g, "")).not.toMatch(/\b(I|we|We|our|Our)\b/);
    }
  });
});

describe("facts that restate the code", () => {
  it("gives each tier the share its cut points give", () => {
    expect(READING_TIER_ROWS.map((row) => [row.tier, row.key, row.share])).toEqual([
      ["legendary", "Top 5%", "The best 5% of teams"],
      ["epic", "Top 25%", "The next 20%"],
      ["rare", "Top 50%", "The next 25%"],
      ["common", "Plain outline", "The other 50%"],
    ]);
    expect([94.9, 95, 74.9, 75, 49.9, 50].map(publishedTierForPercentile)).toEqual(["epic", "legendary", "rare", "epic", undefined, "rare"]);
  });

  it("says which ratings show a ± and which show bonus chances", () => {
    expect(["spr", "epa", "opr"].map(usesSigmaScore)).toEqual([true, false, false]);
    expect(["spr", "epa", "opr"].map(publishesRankingPoints)).toEqual([true, true, false]);
    const prose = collectStrings().join(" ");
    expect(prose).toContain("Only SPR shows a ±. OPR and EPA show the rating alone.");
    expect(prose).toContain("OPR shows no bonus chances.");
  });

  it("states the bonus shade cut points and draws one circle of each shade", () => {
    expect(collectStrings().join(" ")).toContain("Likely is a chance over 2 in 3. Unlikely is a chance under 1 in 3.");
    expect(READING_BONUS_EXAMPLE.chances.map(bonusDotTier)).toEqual(["likely", "tossup", "unlikely"]);
    expect(bonusRpForSeason(READING_BONUS_EXAMPLE.season)).toHaveLength(READING_BONUS_EXAMPLE.chances.length);
    expect(READING_BONUS_EXAMPLE.earned).toHaveLength(READING_BONUS_EXAMPLE.chances.length);
  });

  it("caps a call at 99%", () => {
    expect(predictionPercent(1)).toBe(99);
    expect(collectStrings().join(" ")).toContain("A call never reads above 99%. No chance on the site reads 100%.");
  });

  it("uses the Locks tab's own status words, and says only Locked is a guarantee", () => {
    expect(READING_LOCKS_ROWS.map((row) => row.term)).toEqual([
      DISTRICT_LEDGER_STATUS_LABELS.locked,
      DISTRICT_LEDGER_STATUS_LABELS.inRange,
      DISTRICT_LEDGER_STATUS_LABELS.outOfRange,
      DISTRICT_LEDGER_STATUS_LABELS.lockedOut,
    ]);
    const card = READING_CARDS.find((entry) => entry.id === "locks-status");
    expect(card?.sentences.join(" ")).toContain("Only Locked is a guarantee.");
  });

  it("never calls the overlap of two bars the win chance", () => {
    const card = READING_CARDS.find((entry) => entry.id === "match-row");
    expect(card?.sentences).toContain("The overlap is not the win chance. The win chance is worked out separately.");
  });

  it("draws a rank example whose shaded part holds the middle line", () => {
    const { histogram, teamCount, p10, p90, median } = READING_RANK_EXAMPLE;
    expect(histogram).toHaveLength(teamCount);
    expect(histogram.reduce((sum, count) => sum + count, 0)).toBe(1000);
    expect(p10).toBeLessThan(median);
    expect(median).toBeLessThan(p90);
  });
});
