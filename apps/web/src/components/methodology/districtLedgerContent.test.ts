/**
 * The district points page's text and figures. The page is short on purpose,
 * so these tests guard its voice, its measured numbers and its shape, not its
 * wording.
 */
import { describe, expect, it } from "vitest";
import * as content from "./districtLedgerContent.js";
import {
  BRACKET_CHART,
  CUTOFF_COVERAGE_CHART,
  CUTOFF_MISS_CHARTS,
  DISTRICT_LEDGER_HEADINGS,
  DISTRICT_LEDGER_LIMITS,
  DISTRICT_LEDGER_PAGE_TITLE,
  DISTRICT_LEDGER_SECTION_IDS,
  PAYOUT_AXIS_MAX,
  PAYOUT_CARDS,
  SELECTION_CHART,
  STATUS_ROWS,
  STATUS_STRIP,
  type ContentChart,
} from "./districtLedgerContent.js";

/** Every figure the page states, with the committed source that produces it. */
const EXPECTED_FIGURES = [
  // pointFormulas.reconciliation.test.ts
  "29,796 rows, 0 mismatches",
  "20,209 rows, 0 mismatches",
  "491 brackets and 10,547 rows, 0 mismatches",
  "29,871 rows, 0 mismatches",

  // selectionModel.reconciliation.test.ts and pnpm measure:selection-agreement
  "485 events",
  "99.97%", // 3,879 of 3,880 captain slots
  "3.75%",
  "1,128 turns",
  "44.86%",
  "3.95%",
  "22.96%",
  "7.85%",
  "62.63% of 2,256 turns",
  "2026milac",
  "1 slot of 3,880",

  // pnpm measure:alliance-win-probability
  "23,153",
  "0.0516",
  "4.22%",
  "0.1436",
  "0.1417",
  "0.2494",
  "0.2078",

  // districtBake.test.ts
  "4,000 draws",

  // SIMULATION_DRAWS in simulationProtocol.ts
  "1,000 runs",

  // pnpm measure:champ-cutoff
  "17.6",
  "39.0",
  "69 district seasons",
  "48 of 69, 70%",

  // pnpm measure:district-cutoff
  "48 district seasons",
  "205 positions",
  "1.2",
  "2.2",
  "184 of 205, 90%",
];

const EXPECTED_LIMITS = ["Declines.", "Awards and the field.", "New awards.", "Small events.", "Events not yet played.", "Teams with no result yet.", "Late awards."];

/** Retired names and vocabulary must never reach a public page. */
const RETIRED_VOCABULARY: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: "the retired internal rating name BPR", pattern: /\bBPR\b/ },
  { label: "the retired internal rating name VPR", pattern: /\bVPR\b/ },
  { label: "the retired internal rating name Sigma1", pattern: /\bSigma1\b/ },
  { label: "the deleted Swing vocabulary", pattern: /\bSwing\b/i },
  { label: "a spread, which must never render", pattern: /\bspread\b/i },
];

/** Every string the module exports, however deeply nested, except ids and route paths. */
function allStrings(): { where: string; text: string }[] {
  const out: { where: string; text: string }[] = [];
  const walk = (where: string, value: unknown): void => {
    if (typeof value === "string") out.push({ where, text: value });
    else if (Array.isArray(value)) value.forEach((item, index) => walk(`${where}[${index}]`, item));
    else if (value !== null && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (key === "kind" || key === "to") continue;
        walk(`${where}.${key}`, item);
      }
    }
  };
  for (const [name, value] of Object.entries(content)) {
    if (name === "DISTRICT_LEDGER_SECTION_IDS") continue;
    // The headings record is keyed by section id; only its values are copy.
    walk(name, name === "DISTRICT_LEDGER_HEADINGS" ? Object.values(value as object) : value);
  }
  return out;
}

function charts(): { name: string; chart: ContentChart }[] {
  return [
    ...CUTOFF_MISS_CHARTS.map((chart, index) => ({ name: `CUTOFF_MISS_CHARTS[${index}]`, chart })),
    { name: "CUTOFF_COVERAGE_CHART", chart: CUTOFF_COVERAGE_CHART },
    { name: "SELECTION_CHART", chart: SELECTION_CHART },
    { name: "BRACKET_CHART", chart: BRACKET_CHART },
  ];
}

/** Counts periods followed by space or end, so decimals do not count. */
function sentenceCount(text: string): number {
  return (text.match(/\.(\s|$)/g) ?? []).length;
}

describe("districtLedgerContent structure", () => {
  it("gives every section id a heading", () => {
    expect(Object.keys(DISTRICT_LEDGER_HEADINGS)).toEqual([...DISTRICT_LEDGER_SECTION_IDS]);
    for (const heading of Object.values(DISTRICT_LEDGER_HEADINGS)) expect(heading.trim().length).toBeGreaterThan(0);
  });

  it("carries no regular expression metacharacter in the title, because the hub test builds a RegExp from card titles", () => {
    expect(DISTRICT_LEDGER_PAGE_TITLE).not.toMatch(/[.*+?^${}()|[\]\\]/);
  });

  it("states exactly the recorded limits, so none can be dropped silently", () => {
    expect(DISTRICT_LEDGER_LIMITS.map((limit) => limit.label)).toEqual(EXPECTED_LIMITS);
  });

  it("names the four statuses in ledger order and marks only the two guarantees", () => {
    expect(STATUS_ROWS.map((row) => row.label)).toEqual(["Locked", "In range", "Out of range", "Locked out"]);
    expect(STATUS_ROWS.filter((row) => row.guarantee).map((row) => row.kind)).toEqual(["locked", "lockedOut"]);
    expect(STATUS_STRIP.map((segment) => segment.kind)).toEqual(STATUS_ROWS.map((row) => row.kind));
  });
});

describe("districtLedgerContent graphics", () => {
  it("draws every bar inside its chart's scale, with the printed number matching the bar", () => {
    for (const { name, chart } of charts()) {
      for (const group of chart.groups) {
        for (const bar of group.bars) {
          expect(bar.value, `${name}: ${bar.label}`).toBeGreaterThan(0);
          expect(bar.value, `${name}: ${bar.label}`).toBeLessThanOrEqual(chart.max);
          // The last number printed is the one the bar draws.
          const printed = Number((bar.display.match(/[\d.]+(?=%?$)/) ?? [])[0]);
          expect(printed, `${name}: ${bar.label} prints ${bar.display}`).toBeCloseTo(bar.value, 6);
        }
        expect(group.bars.filter((bar) => bar.lead === true).length, `${name}: one lead bar at most`).toBeLessThanOrEqual(1);
      }
    }
  });

  it("draws the payouts the point formulas give, on one scale", () => {
    const bars = Object.fromEntries(PAYOUT_CARDS.map((card) => [card.title, (card.bars ?? []).map((bar) => bar.value)]));
    expect(bars).toEqual({
      Qualification: [],
      // 17 minus the alliance number for a captain or first pick, the alliance number for a second pick.
      "Alliance selection": [17 - 1, 17 - 8, 8, 1],
      Playoffs: [30, 20, 13, 7],
      Awards: [10, 8, 5],
    });
    for (const card of PAYOUT_CARDS) {
      for (const bar of card.bars ?? []) {
        expect(bar.value).toBeLessThanOrEqual(PAYOUT_AXIS_MAX);
        expect(bar.display).toBe(String(bar.value));
      }
    }
  });
});

describe("districtLedgerContent voice", () => {
  it("contains no hyphen minus, en dash, em dash or plus minus in any exported string", () => {
    for (const { where, text } of allStrings()) {
      for (const banned of ["-", "–", "—", "±"]) expect(text, `${where} contains "${banned}"`).not.toContain(banned);
    }
  });

  it("names no retired rating and no retired vocabulary", () => {
    for (const { where, text } of allStrings()) {
      for (const { label, pattern } of RETIRED_VOCABULARY) expect(text, `${where} names ${label}`).not.toMatch(pattern);
    }
  });

  it("uses no first person", () => {
    for (const { where, text } of allStrings()) {
      for (const pattern of [/\bI\b/, /\bmy\b/i, /\bwe\b/i, /\bour\b/i]) expect(text, `${where} matches ${String(pattern)}`).not.toMatch(pattern);
    }
  });

  it("keeps every string to at most three sentences", () => {
    for (const { where, text } of allStrings()) expect(sentenceCount(text), `${where} runs to ${sentenceCount(text)} sentences`).toBeLessThanOrEqual(3);
  });

  it("never prints a chance of 100 percent", () => {
    for (const { where, text } of allStrings()) expect(text, where).not.toMatch(/\b100(\.0+)?%/);
  });

  it("stays short: under 1,000 words, counting every chart label and number", () => {
    const words = allStrings().reduce((sum, { text }) => sum + text.split(/\s+/).filter(Boolean).length, 0);
    expect(words).toBeLessThan(1000);
  });
});

describe("districtLedgerContent figures", () => {
  it("states every measured figure its committed sources produced", () => {
    const text = allStrings()
      .map((entry) => entry.text)
      .join("\n");
    for (const figure of EXPECTED_FIGURES) expect(text, `the page no longer states ${figure}`).toContain(figure);
  });
});
