/**
 * Text for `/methodology/alliance-picks`, the weighted pick draft. Every string
 * the page renders is here.
 *
 * Voice: no dash characters (ranges in words), third person, short sentences,
 * at most three per paragraph, no verdicts beyond the measurement.
 *
 * The pick table is read from `PICK_POSITION_COUNTS`, never pasted. The scores
 * are written in from `scripts/measureRandomPickDraft.ts --stability`, 2023 to
 * 2026. Keep the page brief.
 */
import { PICK_POSITION_COUNTS, type PickPositionCounts } from "../../../../../packages/core/districts/pickPositionTables.js";

export const ALLIANCE_PICKS_PAGE_TITLE = "Predicting alliance picks";

export const ALLIANCE_PICKS_LEAD =
  "At each pick the Locks simulation lines up the teams not yet on an alliance by SPR, best first. It draws the pick from a table of where real picks sat in that line, a method called the weighted draft. The chance depends only on which pick it is, first or second, and the team's place in the line.";

export const ALLIANCE_PICKS_SECTION_IDS = ["the-pick-table", "how-it-scores", "what-it-leaves-out"] as const;
export type AlliancePicksSectionId = (typeof ALLIANCE_PICKS_SECTION_IDS)[number];

export const SAID_VERSUS_HAPPENED_ID = "said-versus-happened";

export interface AlliancePicksTable {
  readonly caption: string;
  readonly head: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export type PickRound = "first" | "second";

/** The newest season's table, used to predict the next season. */
export const PICK_TABLE_SEASON: number = Math.max(...Object.keys(PICK_POSITION_COUNTS).map(Number));

export const PICK_TABLE: PickPositionCounts = PICK_POSITION_COUNTS[PICK_TABLE_SEASON]!;

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

export const PICK_TABLE_TURNS: Readonly<Record<PickRound, number>> = {
  first: sum(PICK_TABLE.firstPick),
  second: sum(PICK_TABLE.secondPick),
};

export function pickCounts(round: PickRound): readonly number[] {
  return round === "first" ? PICK_TABLE.firstPick : PICK_TABLE.secondPick;
}

/**
 * Chances cut to `teamsLeft` positions and rescaled, as the simulation does at
 * a pick turn. With no mass left, position 1 gets it all.
 */
export function pickChances(counts: readonly number[], teamsLeft: number): number[] {
  const line = Array.from({ length: teamsLeft }, (_, index) => counts[index] ?? 0);
  const total = sum(line);
  if (total <= 0) return line.map((_, index) => (index === 0 ? 1 : 0));
  return line.map((count) => count / total);
}

/** Whole percent from 10%, one decimal below, "<0.1%" for a sliver. */
export function formatChance(fraction: number): string {
  const percent = fraction * 100;
  if (percent === 0) return "0%";
  if (percent >= 9.95) return `${percent.toFixed(0)}%`;
  if (percent >= 0.05) return `${percent.toFixed(1)}%`;
  return "<0.1%";
}

export function ordinal(n: number): string {
  const suffixes = ["th", "st", "nd", "rd"];
  const lastTwo = n % 100;
  return `${n}${suffixes[(lastTwo - 20) % 10] ?? suffixes[lastTwo] ?? suffixes[0]}`;
}

export const PICK_ROUND_LABELS: Readonly<Record<PickRound, string>> = {
  first: "First pick",
  second: "Second pick",
};

export const PICK_CHART_LABELS = {
  roundGroup: "Which pick",
  teamsLeft: "Teams left",
  bestTeam: "best team left",
  bestThree: "one of the best 3",
  xAxis: "Place in line, best SPR first",
  showTable: "Show as a table",
  tableHead: ["Place in line", "Chance"],
} as const;

export const TEAMS_LEFT_MIN = 2;
export const TEAMS_LEFT_MAX = 40;
export const TEAMS_LEFT_DEFAULT = 29;

export function pickBarTooltip(position: number, fraction: number): string {
  return `${ordinal(position)} best team left: ${formatChance(fraction)}`;
}

function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

export const PICK_TABLE_CAPTION = `Built from ${formatCount(PICK_TABLE_TURNS.first)} first picks and ${formatCount(PICK_TABLE_TURNS.second)} second picks at district events from ${PICK_TABLE.seasonsFrom} to ${PICK_TABLE.seasonsTo}, the table the ${PICK_TABLE_SEASON} season is predicted with. Each season is predicted from a table of earlier seasons only.`;

// Measured scores

export const RESULTS_TABLE: AlliancePicksTable = {
  caption: "485 district events from 2023 to 2026, 17,412 teams. Calls right reads a chance of 50% or more as a yes. Log loss holds each chance between 1% and 99%.",
  head: ["How picks are made", "Brier", "Log loss", "Calls right"],
  rows: [
    ["Best SPR left, every time", "0.1327", "0.6197", "86.73%"],
    ["Weighted draft", "0.0917", "0.2886", "86.95%"],
    ["Best qualification rank left, every time", "0.1865", "0.8672", "81.35%"],
  ],
};

/** Said and happened are percents, not fractions. */
export interface CalibrationPoint {
  readonly said: number;
  readonly happened: number;
  readonly teams: number;
}

/** Best SPR left every time: only says 0% or 100%. */
export const CALIBRATION_FIXED_ORDER: readonly CalibrationPoint[] = [
  { said: 0, happened: 20.0, teams: 5772 },
  { said: 100, happened: 90.1, teams: 11640 },
];

/** The weighted draft: exactly 0, ten bins of a tenth, exactly 100 (captains). */
export const CALIBRATION_WEIGHTED_DRAFT: readonly CalibrationPoint[] = [
  { said: 0, happened: 1.8, teams: 55 },
  { said: 4.5, happened: 6.6, teams: 2005 },
  { said: 15.0, happened: 16.0, teams: 1187 },
  { said: 24.9, happened: 24.9, teams: 897 },
  { said: 35.8, happened: 32.4, teams: 796 },
  { said: 44.9, happened: 39.9, teams: 832 },
  { said: 55.5, happened: 51.9, teams: 707 },
  { said: 64.9, happened: 65.2, teams: 817 },
  { said: 75.3, happened: 74.2, teams: 1006 },
  { said: 85.3, happened: 85.6, teams: 1209 },
  { said: 96.4, happened: 97.7, teams: 3352 },
  { said: 100, happened: 100, teams: 4549 },
];

export const CALIBRATION_LABELS = {
  fixedOrder: "Best SPR left",
  weightedDraft: "Weighted draft",
  perfect: "Perfect",
  xAxis: "Chance of being on an alliance",
  yAxis: "Share on an alliance",
  fixedZeroNote: "1 in 5 picked",
  fixedHundredNote: "1 in 10 not picked",
  showTable: "Show as a table",
  tableHead: ["How picks are made", "Said", "Happened", "Teams"],
} as const;

function formatPercent(value: number): string {
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`;
}

export function calibrationTooltip(model: string, point: CalibrationPoint): string {
  return `${model}: said ${formatPercent(point.said)}, happened ${formatPercent(point.happened)}, ${formatCount(point.teams)} teams`;
}

export function calibrationRow(model: string, point: CalibrationPoint): readonly string[] {
  return [model, formatPercent(point.said), formatPercent(point.happened), formatCount(point.teams)];
}

export interface LeftOutItem {
  readonly label: string;
  readonly detail: string;
}

export const PICK_TABLE_SECTION = {
  id: "the-pick-table",
  heading: "The pick table",
  paragraphs: [
    "Each bar is the chance the captain takes the team at that place in line. Choose the pick and the number of teams left, and the table is cut to that line and scaled back up to 100%.",
  ],
} as const;

export const HOW_IT_SCORES_SECTION = {
  id: "how-it-scores",
  heading: "How it scores",
  paragraphs: [
    "Three ways of making picks were scored at the end of qualification on every district event with eight alliances from 2023 to 2026. Each one gives every team a chance of being on an alliance. Each season was scored with a table built only from the seasons before it.",
  ],
  afterTable: [
    "The weighted draft scored better than best SPR left on all three measures in every season from 2023 to 2026. Lower Brier and log loss mean the chances sit closer to what happened.",
  ],
} as const;

export const SAID_VERSUS_HAPPENED_SUBSECTION = {
  id: SAID_VERSUS_HAPPENED_ID,
  heading: "Said versus happened",
  paragraphs: [
    "Each filled point is a group of teams the weighted draft gave a similar chance. Best SPR left only ever says 0% or 100%. Of the 5,772 teams it gave 0%, 1 in 5 were picked, and 1 in 10 of the 11,640 it gave 100% were not.",
  ],
} as const;

export const WHAT_IT_LEAVES_OUT_SECTION = {
  id: "what-it-leaves-out",
  heading: "What it leaves out",
  items: [
    { label: "The SPR gap.", detail: "A team far ahead of the rest gets the same share as a team barely ahead." },
    { label: "Captains and events.", detail: "One table serves every captain at every event." },
    { label: "Declines.", detail: "A team never turns down a pick in the simulation." },
    { label: "Backup robots.", detail: "A backup robot does not count as being on an alliance." },
  ] satisfies readonly LeftOutItem[],
} as const;
