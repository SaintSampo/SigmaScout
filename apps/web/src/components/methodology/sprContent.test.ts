/**
 * Content coverage for `sprContent.ts`, the "What is SPR?" page.
 *
 * Structure is pinned by equality against a hand typed array, never by
 * iterating the exported constant, which would silently absorb a changed entry.
 *
 * Voice and facts are asserted over the exported string values, never grepped
 * from source, because comments may use dashes and name retired figures.
 *
 * The derivation gate recomputes the rank weights from `SPR_PARAMS` directly.
 * Importing the module's own derived constants would let a broken formula pass
 * against itself.
 */
import { describe, expect, it } from "vitest";
import { SPR_PARAMS } from "../../../../../packages/core/algorithms/spr.js";
import {
  SPR_LEAD,
  SPR_MATCH_BANDS,
  SPR_PAGE_TITLE,
  SPR_RANGE_EXAMPLE,
  SPR_RANGE_LABEL,
  SPR_SECTION_IDS,
  SPR_SECTIONS,
  SPR_WEIGHT_CHART,
} from "./sprContent.js";

/**
 * The four section ids, hand-typed. Changing `SPR_SECTIONS` without changing
 * this array is the failure this file exists to catch.
 */
const EXPECTED_SECTION_IDS = [
  "what-the-number-is",
  "the-strongest-robot-counts-most",
  "the-plus-or-minus",
  "the-bars-on-a-match-row",
];

const HYPHEN_MINUS = "-";
const EN_DASH = "–";
const EM_DASH = "—";

/** The retired 78.05% figure this page must never transcribe. */
const RETIRED_78_05_FIGURE = "78.05";
/** The retired display label this page must never render. */
const RETIRED_DISPLAY_LABEL = "BPR";

interface StringRecord {
  readonly where: string;
  readonly text: string;
}

/** Every prose string this module exports, tagged with where it came from. */
function collectStrings(): StringRecord[] {
  const records: StringRecord[] = [
    { where: "SPR_PAGE_TITLE", text: SPR_PAGE_TITLE },
    { where: "SPR_LEAD", text: SPR_LEAD },
  ];
  for (const section of SPR_SECTIONS) {
    records.push({ where: `section "${section.id}" heading`, text: section.heading });
    for (const [index, paragraph] of section.paragraphs.entries()) {
      records.push({ where: `section "${section.id}" paragraph ${index}`, text: paragraph });
    }
  }
  records.push({ where: "SPR_WEIGHT_CHART caption", text: SPR_WEIGHT_CHART.caption });
  for (const bar of SPR_WEIGHT_CHART.bars) records.push({ where: "SPR_WEIGHT_CHART bar", text: `${bar.label} ${bar.display}` });
  records.push({ where: "SPR_RANGE_LABEL", text: SPR_RANGE_LABEL });
  for (const [key, text] of Object.entries(SPR_MATCH_BANDS)) records.push({ where: `SPR_MATCH_BANDS.${key}`, text });
  return records;
}

function joinedProse(): string {
  return collectStrings()
    .map((record) => record.text)
    .join(" ");
}

describe("SPR_SECTIONS structure", () => {
  it("exports exactly the four locked section ids, in order, by equality", () => {
    expect(SPR_SECTIONS.map((section) => section.id)).toEqual(EXPECTED_SECTION_IDS);
  });

  it("SPR_SECTION_IDS matches that same hand-typed array", () => {
    expect([...SPR_SECTION_IDS]).toEqual(EXPECTED_SECTION_IDS);
  });

  it("every section carries a non-blank heading and at least one non-blank paragraph", () => {
    for (const section of SPR_SECTIONS) {
      expect(section.heading.trim().length, `section "${section.id}" has a blank heading`).toBeGreaterThan(0);
      expect(section.paragraphs.length, `section "${section.id}" has no paragraphs`).toBeGreaterThan(0);
      for (const paragraph of section.paragraphs) {
        expect(paragraph.trim().length, `section "${section.id}" has a blank paragraph`).toBeGreaterThan(0);
      }
    }
  });

  it("titles the page as the question it answers", () => {
    expect(SPR_PAGE_TITLE).toBe("What is SPR?");
  });
});

describe("voice gate over every exported string value", () => {
  it("carries no hyphen minus, en dash or em dash anywhere", () => {
    for (const { where, text } of collectStrings()) {
      expect(text, `${where} contains a hyphen minus`).not.toContain(HYPHEN_MINUS);
      expect(text, `${where} contains an en dash`).not.toContain(EN_DASH);
      expect(text, `${where} contains an em dash`).not.toContain(EM_DASH);
    }
  });

  it("starts every paragraph with a capital letter", () => {
    for (const section of SPR_SECTIONS) {
      for (const paragraph of section.paragraphs) {
        expect(paragraph.charAt(0), `section "${section.id}" opens lowercase`).toBe(paragraph.charAt(0).toUpperCase());
      }
    }
  });
});

describe("fact gate over the joined prose", () => {
  const requiredPhrases = [
    "Sigma Power Rating",
    "points per match",
    "foul points removed",
    "do not add up",
    "OPR",
    "called Sigma",
    "two matches out of three",
    "7 in 10",
    "win probability is worked out separately",
  ];

  it.each(requiredPhrases)("states the phrase %j somewhere", (phrase) => {
    expect(joinedProse(), `the page never states "${phrase}"`).toContain(phrase);
  });
});

describe("liability gate over every exported string value", () => {
  it("never transcribes the retired 78.05% figure", () => {
    for (const { where, text } of collectStrings()) {
      expect(text, `${where} states the retired 78.05% figure`).not.toContain(RETIRED_78_05_FIGURE);
    }
  });

  it("never renders the retired display label", () => {
    for (const { where, text } of collectStrings()) {
      expect(text, `${where} renders the retired display label`).not.toContain(RETIRED_DISPLAY_LABEL);
    }
  });
});

describe("derivation gate", () => {
  it("the page states the weights recomputed independently from SPR_PARAMS", () => {
    // Recomputed here, from SPR_PARAMS directly, never by importing
    // sprContent.ts's own derived constants back into this test.
    const base = [1, SPR_PARAMS.w2, SPR_PARAMS.w3];
    const sum = base.reduce((total, weight) => total + weight, 0);
    const norm = sum > 0 ? 3 / sum : 1;
    const [w1, w2, w3] = base.map((weight) => weight * norm);

    const prose = joinedProse();
    expect(prose, "the strongest-robot weight is missing or stale").toContain((w1 as number).toFixed(2));
    expect(prose, "the middle-robot weight is missing or stale").toContain((w2 as number).toFixed(2));
    expect(prose, "the weakest-robot weight is missing or stale").toContain((w3 as number).toFixed(2));
  });

  it("draws each weight bar at the weight it prints, strongest first and leading, inside the chart's scale", () => {
    const base = [1, SPR_PARAMS.w2, SPR_PARAMS.w3];
    const norm = 3 / base.reduce((total, weight) => total + weight, 0);
    expect(SPR_WEIGHT_CHART.bars.map((bar) => bar.label)).toEqual(["Strongest robot", "Middle robot", "Last robot"]);
    expect(SPR_WEIGHT_CHART.bars.map((bar) => bar.display)).toEqual(base.map((weight) => (weight * norm).toFixed(2)));
    expect(SPR_WEIGHT_CHART.bars.map((bar) => bar.lead)).toEqual([true, false, false]);
    for (const bar of SPR_WEIGHT_CHART.bars) {
      expect(bar.value.toFixed(2)).toBe(bar.display);
      expect(bar.value).toBeLessThanOrEqual(SPR_WEIGHT_CHART.max);
    }
  });

  it("writes the ± example in whole numbers, and draws the same band it describes", () => {
    expect(SPR_RANGE_EXAMPLE).toEqual({ rating: 60, sigma: 8 });
    expect(joinedProse()).toContain("A team shown as 60 ± 8 lands within 8 points of its usual level");
    expect(SPR_RANGE_LABEL).toBe("A band from 52 to 68 points with a line at 60");
  });
});
