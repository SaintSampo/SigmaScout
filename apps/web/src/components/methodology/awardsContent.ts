/**
 * Text for `/methodology/awards`. Every string the page renders is here.
 *
 * Voice, for exported strings: no dash characters (ranges in words), short
 * factual sentences, results before explanation.
 *
 * The predictability numbers are a fixed record of one walk forward run that
 * nothing recomputes; do not edit them by hand. The district award figures come
 * from `pnpm measure:award-slate` and the `AWARD_SLATE_TABLES` literal. The
 * section id `district-award-base-rates` is kept so its anchor stays stable.
 */
import type { Bar, BarGroup, FlowStep } from "./methodologyGraphics.js";

export const AWARDS_PAGE_TITLE = "Predicting awards";

export const AWARDS_LEAD =
  "SigmaScout tested whether FRC awards can be predicted. Award predictions appear only on the Locks pages.";

export const AWARDS_SECTION_IDS = ["our-results", "the-test", "district-award-base-rates"] as const;
export type AwardsSectionId = (typeof AWARDS_SECTION_IDS)[number];

export const AWARDS_SUBSECTION_IDS = [
  "past-winners-win-again",
  "spr-only-helped-on-autonomous",
  "team-age",
  "one-winner-or-a-short-list",
] as const;
export type AwardsSubsectionId = (typeof AWARDS_SUBSECTION_IDS)[number];

export interface AwardsTable {
  readonly caption?: string;
  readonly head: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export interface AwardsChart {
  readonly caption: string;
  /** The value a full width bar stands for, in percent. */
  readonly max: number;
  readonly groups: readonly BarGroup[];
}

export interface AwardsSubsection {
  readonly id: AwardsSubsectionId;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly chart: AwardsChart;
}

export interface AwardsSection {
  readonly id: AwardsSectionId;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly subsections?: readonly AwardsSubsection[];
}

/** A bar whose length is read from its printed figure, so the two cannot disagree. */
function bar(label: string, display: string, lead = false): Bar {
  return { label, display, value: Number.parseFloat(display.replace("about ", "")), lead };
}

/** One award with its two methods; the first is the one the reader looks at. */
function pair(heading: string, first: readonly [string, string], second: readonly [string, string]): BarGroup {
  return { heading, bars: [bar(first[0], first[1], true), bar(second[0], second[1])] };
}

/** Every top pick chart shares this scale so bars compare across charts. */
const TOP_PICK_MAX = 30;

export const AWARDS_SECTIONS: readonly AwardsSection[] = [
  {
    id: "our-results",
    heading: "Our results",
    paragraphs: [
      "Two methods picked a winner for each award. The simple rule picks the team at the event with the most awards in earlier seasons. The fitted model weighs each team's past awards and its SPR rating.",
    ],
    subsections: [
      {
        id: "past-winners-win-again",
        heading: "Past winners win again",
        paragraphs: ["61.4% of Impact wins went to a team that had won Impact before."],
        chart: {
          caption: "How often the top pick won",
          max: TOP_PICK_MAX,
          groups: [
            pair("Impact", ["Simple rule", "24.5%"], ["Model", "22.1%"]),
            pair("Engineering Inspiration", ["Simple rule", "12.1%"], ["Model", "9.6%"]),
            pair("Safety", ["Simple rule", "28.2%"], ["Model", "22.8%"]),
            pair("Excellence in Engineering", ["Simple rule", "12.1%"], ["Model", "14.3%"]),
            pair("Autonomous", ["Simple rule", "14.3%"], ["Model", "18.9%"]),
          ],
        },
      },
      {
        id: "spr-only-helped-on-autonomous",
        heading: "SPR only helped on the Autonomous Award",
        paragraphs: ["Teams were also ranked by SPR alone, with no award history."],
        chart: {
          caption: "How often the top pick won, best five awards for SPR",
          max: TOP_PICK_MAX,
          groups: [
            pair("Autonomous", ["SPR alone", "17.7%"], ["Simple rule", "14.3%"]),
            pair("Excellence in Engineering", ["SPR alone", "13.1%"], ["Simple rule", "12.1%"]),
            pair("Innovation in Control", ["SPR alone", "9.7%"], ["Simple rule", "11.8%"]),
            pair("Industrial Design", ["SPR alone", "8.9%"], ["Simple rule", "10.7%"]),
            pair("Quality", ["SPR alone", "8.7%"], ["Simple rule", "9.3%"]),
          ],
        },
      },
      {
        id: "team-age",
        heading: "Team age: no real difference",
        paragraphs: ["Adding team age to the model made no real difference on 19 of the 24 judged awards."],
        chart: {
          caption: "Impact, how often the top pick won",
          max: TOP_PICK_MAX,
          groups: [{ bars: [bar("Without team age", "22.1%"), bar("With team age", "21.6%")] }],
        },
      },
      {
        id: "one-winner-or-a-short-list",
        heading: "Predicting just one winner is much harder than predicting a short list",
        paragraphs: ["The typical Impact winner was ranked third out of about 39 teams."],
        chart: {
          caption: "Impact, how often the list held the winner",
          max: 100,
          groups: [
            pair("Top pick", ["Simple rule", "24.5%"], ["Random", "about 3%"]),
            pair("Top 3", ["Simple rule", "51.1%"], ["Random", "9.1%"]),
            pair("Top 10", ["Simple rule", "84.9%"], ["Random", "28.5%"]),
          ],
        },
      },
    ],
  },
  {
    id: "the-test",
    heading: "The test",
    paragraphs: [
      "The test used 41,869 award results from TBA, 2016 to 2026. Each season was predicted using only the seasons before it. A typical event has about 40 teams, so a random guess is right about 3% of the time.",
    ],
  },
  {
    id: "district-award-base-rates",
    heading: "How district awards are predicted",
    paragraphs: ["The District Locks ledger and the Champ Locks tab price a team's award points with one model."],
  },
];

/** The four steps of the district award model, drawn as a flow. */
export const AWARDS_DISTRICT_STEPS: readonly FlowStep[] = [
  {
    title: "Count the awards",
    body: "An event is expected to give as many of each award as events gave on average the season before.",
  },
  {
    title: "Find who can win",
    body: "Each award is shared among the teams that can win it. A team that won Impact, Engineering Inspiration or Rookie All Star at an earlier district event that season cannot win it again.",
  },
  {
    title: "Weigh the award record",
    body: "A team's share is set by a weight for teams with the same record of earlier awards. A weight of 1 is an average team, and a weight of 2 wins twice as often.",
  },
  {
    title: "One award per team",
    body: "The prediction gives a team at most one award at an event, its highest.",
  },
];

export const AWARDS_SLOTS_TABLE: AwardsTable = {
  caption: "Award slots, and how many a district event was expected to give in 2026. The Rookie All Star number is for an event with a rookie.",
  head: ["Award", "Points", "Who can win", "Per event"],
  rows: [
    ["Impact", "10", "Every team", "0.97"],
    ["Engineering Inspiration", "8", "Veterans only", "0.98"],
    ["Rookie All Star", "8", "Rookies only", "0.91"],
    ["Other team awards", "5", "Every team", "11.71"],
  ],
};

export const AWARDS_WEIGHTS_TABLE: AwardsTable = {
  caption: "Weights for 2026 district events, measured on 2019 to 2025",
  head: ["Award", "Earlier awards", "Weight", "Team events"],
  rows: [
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
  ],
};

/** Shown after the tables, so the guarantee is the last thing a reader sees. */
export const AWARDS_DISTRICT_NOTES: readonly string[] = [
  "A team's award record counts every team award that pays district points, won at any event in an earlier season. Dean's List, Woodie Flowers, Volunteer of the Year, Wildcard and Impact Finalist do not count.",
  "A District Championship uses the same model with its own numbers, measured on earlier championships. There, Impact, Engineering Inspiration and Rookie All Star go only to teams that won the same award at a district event that season.",
  "No award prediction moves a team's status. A Locked verdict stays a guarantee.",
];
