/**
 * Content coverage for `awardsContent.ts`.
 *
 * Structure is pinned by equality against hand typed literals, never by
 * iterating the exported constant, which would silently absorb a new entry.
 *
 * Voice is asserted over the exported string values, not grepped from source,
 * because comments may use dashes. Failures name the string.
 *
 * Every figure was measured by committed code (see the content module's
 * header). Pinning them means a rewrite cannot drop or drift one. If a script
 * is rerun and a number changes, update the page and this file together.
 */
import { describe, expect, it } from "vitest";
import {
  AWARDS_DISTRICT_NOTES,
  AWARDS_DISTRICT_STEPS,
  AWARDS_LEAD,
  AWARDS_PAGE_TITLE,
  AWARDS_SECTION_IDS,
  AWARDS_SECTIONS,
  AWARDS_SLOTS_TABLE,
  AWARDS_SUBSECTION_IDS,
  AWARDS_WEIGHTS_TABLE,
  type AwardsTable,
} from "./awardsContent.js";

const HYPHEN_MINUS = "-";
const EN_DASH = "–";
const EM_DASH = "—";

/** The three section ids, hand typed. Changing `AWARDS_SECTIONS` without this is the failure caught here. */
const EXPECTED_SECTION_IDS = ["our-results", "the-test", "district-award-base-rates"];

/** The four result subsection ids under `our-results`, hand typed for the same reason. */
const EXPECTED_SUBSECTION_IDS = [
  "past-winners-win-again",
  "spr-only-helped-on-autonomous",
  "team-age",
  "one-winner-or-a-short-list",
];

/** Figures stated in prose. The chart and table figures are pinned by equality below. */
const REQUIRED_FIGURES = ["41,869", "about 3%", "about 40 teams", "61.4%", "19 of the 24", "third out of about 39", "measured on 2019 to 2025"];

/**
 * The top pick results, by equality: [award or list, first bar, second bar].
 * A fixed record of one walk forward run.
 */
const EXPECTED_CHARTS: Record<string, (string | undefined)[][]> = {
  "past-winners-win-again": [
    ["Impact", "Simple rule 24.5%", "Model 22.1%"],
    ["Engineering Inspiration", "Simple rule 12.1%", "Model 9.6%"],
    ["Safety", "Simple rule 28.2%", "Model 22.8%"],
    ["Excellence in Engineering", "Simple rule 12.1%", "Model 14.3%"],
    ["Autonomous", "Simple rule 14.3%", "Model 18.9%"],
  ],
  "spr-only-helped-on-autonomous": [
    ["Autonomous", "SPR alone 17.7%", "Simple rule 14.3%"],
    ["Excellence in Engineering", "SPR alone 13.1%", "Simple rule 12.1%"],
    ["Innovation in Control", "SPR alone 9.7%", "Simple rule 11.8%"],
    ["Industrial Design", "SPR alone 8.9%", "Simple rule 10.7%"],
    ["Quality", "SPR alone 8.7%", "Simple rule 9.3%"],
  ],
  "team-age": [[undefined, "Without team age 22.1%", "With team age 21.6%"]],
  "one-winner-or-a-short-list": [
    ["Top pick", "Simple rule 24.5%", "Random about 3%"],
    ["Top 3", "Simple rule 51.1%", "Random 9.1%"],
    ["Top 10", "Simple rule 84.9%", "Random 28.5%"],
  ],
};

/**
 * The award slots with their 2026 expected counts, by equality: [award,
 * points, who can win, per event]. The counts are the 2026 district block of
 * `pnpm measure:award-slate` rounded to two places: Impact 0.9709, Engineering
 * Inspiration 0.9806, Rookie All Star 0.9091 (over events with a rookie),
 * other team awards 11.7087.
 */
const EXPECTED_SLOT_ROWS = [
  ["Impact", "10", "Every team", "0.97"],
  ["Engineering Inspiration", "8", "Veterans only", "0.98"],
  ["Rookie All Star", "8", "Rookies only", "0.91"],
  ["Other team awards", "5", "Every team", "11.71"],
];

/**
 * The 2026 district class weights, by equality: [award, earlier awards,
 * weight, team events]. Each weight is the same block's lift by cell rounded
 * to two places, and each count is that cell's n.
 */
const EXPECTED_WEIGHT_ROWS = [
  ["Impact", "No Impact win, no other award", "0.01", "4,301"],
  ["Impact", "No Impact win, one or two other awards", "0.12", "4,542"],
  ["Impact", "No Impact win, three or more other awards", "0.69", "6,172"],
  ["Impact", "One or two Impact wins, three or more awards", "4.01", "1,331"],
  ["Impact", "Three or more Impact wins", "7.53", "897"],
  ["Engineering Inspiration", "None", "0.02", "3,107"],
  ["Engineering Inspiration", "One or two", "0.29", "4,529"],
  ["Engineering Inspiration", "Three or more", "1.76", "7,985"],
  ["Rookie All Star", "Every rookie", "1.00", "1,013"],
  ["Other team awards", "None, rookie", "0.31", "579"],
  ["Other team awards", "None, veteran", "0.35", "3,069"],
  ["Other team awards", "One or two", "0.59", "4,503"],
  ["Other team awards", "Three or more", "1.54", "7,690"],
];

type Tagged = { where: string; text: string };

function tableStrings(where: string, table: AwardsTable): Tagged[] {
  const out: Tagged[] = [];
  if (table.caption !== undefined) out.push({ where: `${where}.caption`, text: table.caption });
  table.head.forEach((text, i) => out.push({ where: `${where}.head[${i}]`, text }));
  table.rows.forEach((row, r) => row.forEach((text, c) => out.push({ where: `${where}.rows[${r}][${c}]`, text })));
  return out;
}

const SUBSECTIONS = AWARDS_SECTIONS.flatMap((section) => section.subsections ?? []);

function districtStrings(): Tagged[] {
  return [
    ...AWARDS_DISTRICT_STEPS.map((step, i) => ({ where: `AWARDS_DISTRICT_STEPS[${i}]`, text: `${step.title} ${step.body}` })),
    ...tableStrings("AWARDS_SLOTS_TABLE", AWARDS_SLOTS_TABLE),
    ...tableStrings("AWARDS_WEIGHTS_TABLE", AWARDS_WEIGHTS_TABLE),
    ...AWARDS_DISTRICT_NOTES.map((text, i) => ({ where: `AWARDS_DISTRICT_NOTES[${i}]`, text })),
  ];
}

function allStrings(): Tagged[] {
  const out: Tagged[] = [
    { where: "AWARDS_PAGE_TITLE", text: AWARDS_PAGE_TITLE },
    { where: "AWARDS_LEAD", text: AWARDS_LEAD },
  ];
  for (const block of [...AWARDS_SECTIONS, ...SUBSECTIONS]) {
    out.push({ where: `${block.id}.heading`, text: block.heading });
    block.paragraphs.forEach((text, i) => out.push({ where: `${block.id}.paragraphs[${i}]`, text }));
  }
  for (const subsection of SUBSECTIONS) {
    out.push({ where: `${subsection.id}.chart.caption`, text: subsection.chart.caption });
    for (const group of subsection.chart.groups) {
      if (group.heading !== undefined) out.push({ where: `${subsection.id}.chart group`, text: group.heading });
      for (const bar of group.bars) out.push({ where: `${subsection.id}.chart bar`, text: `${bar.label} ${bar.display}` });
    }
  }
  return [...out, ...districtStrings()];
}

describe("awardsContent structure", () => {
  it("exports the three section ids in order, by equality", () => {
    expect([...AWARDS_SECTION_IDS]).toEqual(EXPECTED_SECTION_IDS);
  });

  it("renders the sections in exactly the declared id order, by equality", () => {
    expect(AWARDS_SECTIONS.map((section) => section.id)).toEqual(EXPECTED_SECTION_IDS);
  });

  it("exports and renders the four result subsections in order, by equality, all under our-results", () => {
    expect([...AWARDS_SUBSECTION_IDS]).toEqual(EXPECTED_SUBSECTION_IDS);
    const results = AWARDS_SECTIONS.find((section) => section.id === "our-results");
    expect(results?.subsections?.map((subsection) => subsection.id)).toEqual(EXPECTED_SUBSECTION_IDS);
    const others = AWARDS_SECTIONS.filter((section) => section.id !== "our-results");
    expect(others.every((section) => section.subsections === undefined)).toBe(true);
  });

  it("gives every section and subsection a non blank heading and at least one non blank paragraph", () => {
    for (const block of [...AWARDS_SECTIONS, ...SUBSECTIONS]) {
      expect(block.heading.trim().length, `${block.id} has a blank heading`).toBeGreaterThan(0);
      expect(block.paragraphs.length, `${block.id} has no paragraphs`).toBeGreaterThan(0);
      for (const paragraph of block.paragraphs) {
        expect(paragraph.trim().length, `${block.id} has a blank paragraph`).toBeGreaterThan(0);
      }
    }
  });

  it("carries no regular expression metacharacter in the title, because the hub test builds a RegExp from card titles", () => {
    expect(AWARDS_PAGE_TITLE).not.toMatch(/[.*+?^${}()|[\]\\]/);
  });
});

describe("awardsContent voice", () => {
  it("contains no hyphen minus, en dash or em dash in any exported string", () => {
    for (const { where, text } of allStrings()) {
      expect(text, `${where} contains a hyphen minus`).not.toContain(HYPHEN_MINUS);
      expect(text, `${where} contains an en dash`).not.toContain(EN_DASH);
      expect(text, `${where} contains an em dash`).not.toContain(EM_DASH);
    }
  });

  it("uses the public rating name SPR and never the retired internal name BPR", () => {
    for (const { where, text } of allStrings()) {
      expect(text, `${where} names BPR`).not.toMatch(/\bBPR\b/);
    }
  });

  it("never states a chance of 100%", () => {
    for (const { where, text } of allStrings()) {
      expect(text, `${where} states 100%`).not.toMatch(/\b100(\.0+)?%/);
    }
  });
});

describe("awardsContent figures", () => {
  it("states every measured figure the prose carries", () => {
    const pageText = allStrings()
      .map((entry) => entry.text)
      .join("\n");
    for (const figure of REQUIRED_FIGURES) {
      expect(pageText, `the page no longer states ${figure}`).toContain(figure);
    }
  });

  it("pairs each chart figure with its award and method, by equality", () => {
    const charts = Object.fromEntries(
      SUBSECTIONS.map((subsection) => [
        subsection.id,
        subsection.chart.groups.map((group) => [group.heading, ...group.bars.map((bar) => `${bar.label} ${bar.display}`)]),
      ]),
    );
    expect(charts).toEqual(EXPECTED_CHARTS);
  });

  it("draws every bar at the length of its printed figure, inside its chart's scale, with at most one lead bar per group", () => {
    for (const subsection of SUBSECTIONS) {
      for (const group of subsection.chart.groups) {
        expect(group.bars.filter((bar) => bar.lead === true).length, `${subsection.id} lead bars`).toBeLessThanOrEqual(1);
        for (const bar of group.bars) {
          expect([`${bar.value}%`, `about ${bar.value}%`], `${subsection.id} "${bar.label}" draws a different number than it prints`).toContain(bar.display);
          expect(bar.value).toBeGreaterThan(0);
          expect(bar.value).toBeLessThanOrEqual(subsection.chart.max);
        }
      }
    }
  });

  it("says award predictions appear only on the Locks pages", () => {
    expect(AWARDS_LEAD).toContain("Award predictions appear only on the Locks pages.");
  });

  it("describes the one award model: the four steps, the slots and the weights", () => {
    const section = AWARDS_SECTIONS.find((entry) => entry.id === "district-award-base-rates")!;
    expect(section.heading).toBe("How district awards are predicted");
    expect(AWARDS_DISTRICT_STEPS.map((step) => step.title)).toEqual(["Count the awards", "Find who can win", "Weigh the award record", "One award per team"]);
    expect(AWARDS_SLOTS_TABLE.head).toEqual(["Award", "Points", "Who can win", "Per event"]);
    expect(AWARDS_SLOTS_TABLE.rows).toEqual(EXPECTED_SLOT_ROWS);
    // The counts are expectations for one season, and the rookie count is conditional.
    expect(AWARDS_SLOTS_TABLE.caption).toContain("a district event was expected to give in 2026");
    expect(AWARDS_SLOTS_TABLE.caption).toContain("The Rookie All Star number is for an event with a rookie.");
    expect(AWARDS_WEIGHTS_TABLE.caption).toBe("Weights for 2026 district events, measured on 2019 to 2025");
    expect(AWARDS_WEIGHTS_TABLE.head).toEqual(["Award", "Earlier awards", "Weight", "Team events"]);
    expect(AWARDS_WEIGHTS_TABLE.rows).toEqual(EXPECTED_WEIGHT_ROWS);
  });

  it("says a District Championship uses the same model, and ends on the guarantee", () => {
    const text = AWARDS_DISTRICT_NOTES.join("\n");
    expect(text).toContain("A District Championship uses the same model with its own numbers, measured on earlier championships.");
    expect(text).toContain("Impact, Engineering Inspiration and Rookie All Star go only to teams that won the same award at a district event that season.");
    expect(AWARDS_DISTRICT_NOTES[AWARDS_DISTRICT_NOTES.length - 1]).toBe("No award prediction moves a team's status. A Locked verdict stays a guarantee.");
  });

  it("names no part of the retired per team award model in the district section", () => {
    const section = AWARDS_SECTIONS.find((entry) => entry.id === "district-award-base-rates")!;
    const text = [section.heading, ...section.paragraphs, ...districtStrings().map((entry) => entry.text)].join("\n");
    expect(text).not.toMatch(/base rate/i);
    expect(text).not.toMatch(/judged award/i);
    expect(text).not.toMatch(/ordering|order of/i);
    expect(text).not.toContain("26.1%");
    expect(text).not.toContain("38.1%");
  });
});
