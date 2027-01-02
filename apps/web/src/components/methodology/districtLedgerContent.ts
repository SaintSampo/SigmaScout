/**
 * Text and figures for `/methodology/district-points`, how the Locks pages
 * predict district points. The tabs' own labels are in `districtLedgerCopy.ts`.
 *
 * Voice: no dash characters (ranges in words), flat third person, short
 * sentences, never a plus minus sign. The page is short on purpose: one fact
 * per sentence, and a graphic wherever numbers are compared.
 *
 * Every measured number must trace to one of these; write no other figure:
 * - `pnpm measure:alliance-win-probability`
 * - `pnpm measure:selection-agreement`
 * - `pointFormulas.reconciliation.test.ts`
 * - `selectionModel.reconciliation.test.ts`
 * - `SIMULATION_DRAWS` in `simulationProtocol.ts`
 * - `districtBake.test.ts` (draws per event)
 * - `pnpm measure:champ-cutoff` (Champ Locks; its range covers less than the
 *   target and is quoted as measured)
 * - `pnpm measure:district-cutoff` (District Locks; its range covers more than
 *   the target and is quoted as measured)
 *
 * The payout figures are the point formulas themselves, not measurements.
 */

import { DISTRICT_LEDGER_STATUS_LABELS } from "../districts/districtLedgerCopy.js";

export const DISTRICT_LEDGER_PAGE_TITLE = "Predicting district points";

export const DISTRICT_LEDGER_LEAD =
  "The Locks pages predict how many district points each team will finish with, and who makes the District Championship and the FIRST Championship.";

/** The sections in render order. Each id is the section's anchor. */
export const DISTRICT_LEDGER_SECTION_IDS = [
  "where-points-come-from",
  "how-a-prediction-is-made",
  "what-each-status-means",
  "the-predicted-cutoff",
  "how-close-the-parts-are",
  "what-it-leaves-out",
] as const;
export type DistrictLedgerSectionId = (typeof DISTRICT_LEDGER_SECTION_IDS)[number];

export const DISTRICT_LEDGER_HEADINGS: Readonly<Record<DistrictLedgerSectionId, string>> = {
  "where-points-come-from": "Where points come from",
  "how-a-prediction-is-made": "How a prediction is made",
  "what-each-status-means": "What each status means",
  "the-predicted-cutoff": "The predicted cutoff",
  "how-close-the-parts-are": "How accurate each part is",
  "what-it-leaves-out": "What it leaves out",
};

export interface ContentBar {
  readonly label: string;
  readonly value: number;
  readonly display: string;
  readonly lead?: boolean;
}

export interface ContentBarGroup {
  readonly heading?: string;
  readonly bars: readonly ContentBar[];
}

export interface ContentChart {
  readonly max: number;
  readonly groups: readonly ContentBarGroup[];
  readonly caption?: string;
}

// ---------------------------------------------------------------------------
// Where points come from
// ---------------------------------------------------------------------------

export const POINTS_INTRO =
  "A team earns points in four categories at each district event. Its season total is the sum of its events. A District Championship pays three times as much.";

export interface PayoutCard {
  readonly title: string;
  readonly rule: string;
  /** What the formula was checked against: The Blue Alliance's own values. */
  readonly checked: string;
  /** Points at one district event. Absent where the payout is a formula of two inputs. */
  readonly bars?: readonly ContentBar[];
}

export const PAYOUT_CARDS: readonly PayoutCard[] = [
  {
    title: "Qualification",
    rule: "Set by a team's qualification rank and the size of the field, from the game manual's formula.",
    checked: "Checked on 29,796 rows, 0 mismatches",
  },
  {
    title: "Alliance selection",
    rule: "A captain or first pick earns 17 minus the alliance number. A second pick earns the alliance number.",
    checked: "Checked on 20,209 rows, 0 mismatches",
    bars: [
      { label: "Captain or first pick, alliance 1", value: 16, display: "16" },
      { label: "Captain or first pick, alliance 8", value: 9, display: "9" },
      { label: "Second pick, alliance 8", value: 8, display: "8" },
      { label: "Second pick, alliance 1", value: 1, display: "1" },
    ],
  },
  {
    title: "Playoffs",
    rule: "Final placement only. Fifth through eighth earn nothing.",
    checked: "Checked on 491 brackets and 10,547 rows, 0 mismatches",
    bars: [
      { label: "First", value: 30, display: "30" },
      { label: "Second", value: 20, display: "20" },
      { label: "Third", value: 13, display: "13" },
      { label: "Fourth", value: 7, display: "7" },
    ],
  },
  {
    title: "Awards",
    rule: "Each team award won at the event pays once.",
    checked: "Checked on 29,871 rows, 0 mismatches",
    bars: [
      { label: "Impact", value: 10, display: "10" },
      { label: "Engineering Inspiration or Rookie All Star", value: 8, display: "8" },
      { label: "Any other team award that pays points", value: 5, display: "5" },
    ],
  },
];

export const POINTS_NOTE =
  "Every formula matches the value The Blue Alliance reports, checked row by row across ten seasons. A rookie gets 10 more points on its season total, and a second year team gets 5.";

// ---------------------------------------------------------------------------
// How a prediction is made
// ---------------------------------------------------------------------------

export const PREDICTION_INTRO =
  "Every event still to finish is played out many times. One run decides all four categories together, so a team's numbers in a run belong to the same weekend.";

export const PREDICTION_STEPS: readonly { readonly title: string; readonly body: string }[] = [
  { title: "Ranking", body: "The matches left are played out from the ratings, and the teams are ranked." },
  { title: "Alliance selection", body: "The best ranked team left captains. Each pick is drawn from where real picks sat among the teams left." },
  { title: "Playoffs", body: "The eight alliance double elimination bracket is played out. A match already played is kept." },
  { title: "Awards", body: "Each award is shared among the teams that can win it, by how teams with the same award record won before." },
];

export const PREDICTION_NOTES: readonly string[] = [
  "A cell shows the middle run and the range 8 in 10 runs land in. A category whose points are posted shows the points earned, not a prediction.",
  "A team's chance of qualifying is the share of 1,000 runs where its season total lands inside the places. No chance is ever printed as 100 percent.",
];

export const PREDICTION_LINKS: readonly { readonly to: "/methodology/alliance-picks" | "/methodology/awards"; readonly label: string }[] = [
  { to: "/methodology/alliance-picks", label: "Predicting alliance picks" },
  { to: "/methodology/awards", label: "Predicting awards" },
];

// ---------------------------------------------------------------------------
// What each status means
// ---------------------------------------------------------------------------

export type StatusKind = "locked" | "inRange" | "outOfRange" | "lockedOut";

export const STATUS_ROWS: readonly { readonly kind: StatusKind; readonly label: string; readonly body: string; readonly guarantee: boolean }[] = [
  { kind: "locked", label: DISTRICT_LEDGER_STATUS_LABELS.locked, body: "In, whatever happens. Too few rivals can still pass the team or take its place.", guarantee: true },
  { kind: "inRange", label: DISTRICT_LEDGER_STATUS_LABELS.inRange, body: "The team's predicted total is at or above the predicted cutoff.", guarantee: false },
  { kind: "outOfRange", label: DISTRICT_LEDGER_STATUS_LABELS.outOfRange, body: "The team's predicted total is below the predicted cutoff.", guarantee: false },
  { kind: "lockedOut", label: DISTRICT_LEDGER_STATUS_LABELS.lockedOut, body: "Out on points. The team can still get in if teams ahead of it decline.", guarantee: false },
];

/** The schematic strip: a district sorted by points, best first. */
export const STATUS_STRIP: readonly { readonly kind: StatusKind; readonly teams: number }[] = [
  { kind: "locked", teams: 5 },
  { kind: "inRange", teams: 3 },
  { kind: "outOfRange", teams: 3 },
  { kind: "lockedOut", teams: 5 },
];

export const STATUS_STRIP_LABEL = "A district sorted by points, best first. The dashed line is the predicted cutoff.";

export const STATUS_NOTES: readonly string[] = [
  `Only ${DISTRICT_LEDGER_STATUS_LABELS.locked} is a guarantee. ${DISTRICT_LEDGER_STATUS_LABELS.lockedOut} means out on points: teams ahead can still decline. No prediction ever moves either status.`,
  "A place an award can still claim is held back until that award is posted, so a team is never Locked on it.",
  "FIRST tiebreakers split teams level on points once none can earn more.",
];

// ---------------------------------------------------------------------------
// The predicted cutoff
// ---------------------------------------------------------------------------

export const CUTOFF_INTRO: readonly string[] = [
  "In each run the cutoff is the season total of the last team inside the places. The predicted cutoff is the middle of those cutoffs, and its likely range holds 8 in 10 of them.",
  "Once every team has finished, the cutoff is the midpoint between the last team in and the first team out. That is the midpoint rule.",
];

export const CUTOFF_MISS_HEADING = "Average miss, in points. Lower is better.";

export const CUTOFF_MISS_CHARTS: readonly ContentChart[] = [
  {
    max: 3,
    groups: [
      {
        heading: "District Locks, 205 positions across 48 district seasons, 2023 to 2026",
        bars: [
          { label: "Simulated line", value: 1.2, display: "1.2", lead: true },
          { label: "Midpoint rule", value: 2.2, display: "2.2" },
        ],
      },
    ],
  },
  {
    max: 40,
    groups: [
      {
        heading: "Champ Locks, 69 district seasons",
        bars: [
          { label: "Simulated line", value: 17.6, display: "17.6", lead: true },
          { label: "Midpoint rule", value: 39.0, display: "39.0" },
        ],
      },
    ],
  },
];

export const CUTOFF_COVERAGE_CHART: ContentChart = {
  max: 100,
  groups: [
    {
      heading: "How often the likely range held the real cutoff",
      bars: [
        { label: "District Locks", value: 90, display: "184 of 205, 90%" },
        { label: "Champ Locks", value: 70, display: "48 of 69, 70%" },
        { label: "What a range this wide should hold", value: 80, display: "about 80%" },
      ],
    },
  ],
  caption:
    "District Locks was scored at the season start and after each competition week, from the matches played by then, against the cutoff this page settles on. Champ Locks was scored at the end of each district season, from earlier seasons only, against the published line.",
};

// ---------------------------------------------------------------------------
// How close the parts are
// ---------------------------------------------------------------------------

export const SELECTION_CHART: ContentChart = {
  max: 100,
  groups: [
    {
      heading: "Captains named correctly, 485 events, 2023 to 2026",
      bars: [
        { label: "The model", value: 99.97, display: "99.97%", lead: true },
        { label: "No information", value: 3.75, display: "3.75%" },
      ],
    },
    {
      heading: "First picks named exactly, 1,128 turns in 2026",
      bars: [
        { label: "The model", value: 44.86, display: "44.86%", lead: true },
        { label: "No information", value: 3.95, display: "3.95%" },
      ],
    },
    {
      heading: "Second picks named exactly, 1,128 turns in 2026",
      bars: [
        { label: "The model", value: 22.96, display: "22.96%", lead: true },
        { label: "No information", value: 7.85, display: "7.85%" },
      ],
    },
  ],
  caption: "The real pick was inside the model's top 3 on 62.63% of 2,256 turns. The one captain missed was at 2026milac, 1 slot of 3,880.",
};

export const BRACKET_INTRO =
  "The browser prices playoff matches itself, from each team's rating and its own uncertainty. That is close to the win chance the site publishes, and not the same calculation.";

export const BRACKET_CHART: ContentChart = {
  max: 0.25,
  groups: [
    {
      heading: "Brier score over 23,153 played matches in 2026. Lower is better.",
      bars: [
        { label: "The number the site publishes", value: 0.1417, display: "0.1417", lead: true },
        { label: "The number the browser computes", value: 0.1436, display: "0.1436" },
        { label: "The better rated alliance always wins", value: 0.2078, display: "0.2078" },
        { label: "A coin", value: 0.2494, display: "0.2494" },
      ],
    },
  ],
  caption: "The browser's win chance sits 0.0516 from the published one on average, and the two pick different winners in 4.22% of matches.",
};

// ---------------------------------------------------------------------------
// What it leaves out
// ---------------------------------------------------------------------------

export const DISTRICT_LEDGER_LIMITS: readonly { readonly label: string; readonly detail: string }[] = [
  { label: "Declines.", detail: "A team never turns down a pick in the simulation." },
  { label: "Awards and the field.", detail: "A team's award chances read only its earlier awards and whether it is a rookie." },
  { label: "New awards.", detail: "An award in its first season is priced like the other awards worth the same points." },
  { label: "Small events.", detail: "Under 24 teams, whole alliances are seated from the top seed down and the rest forfeit." },
  { label: "Events not yet played.", detail: "They are priced from each team's current rating over generated schedules, with 4,000 draws per event." },
  { label: "Teams with no result yet.", detail: "They are rated as SPR rates a team it has not seen." },
  { label: "Late awards.", detail: "A Locked waits until an event's Impact award is listed and its award list has been unchanged for an hour." },
];
