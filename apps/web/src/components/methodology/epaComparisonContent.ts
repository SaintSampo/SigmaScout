/**
 * Text for `/methodology/epa-vs-statbotics`. Every string the page renders is
 * here.
 *
 * Voice: no dash characters, flat short sentences, no hedging, neutral between
 * the two sites.
 *
 * Facts come from `docs/models/epa-statbotics-gap.md`,
 * `docs/models/epa-divergences.md` and the EPA code. The only accuracy figures
 * allowed here are the three 2024 score piece figures (73.5, 74.0, 75.2).
 */

export const EPA_COMPARISON_PAGE_TITLE = "SigmaScout EPA vs Statbotics EPA";

export const EPA_COMPARISON_LEAD =
  "Statbotics publishes EPA (Expected Points Added), a rating of how many points an FRC team adds to its alliance's score. SigmaScout reimplements EPA for the purpose of comparison. Most of the calculations are the same on both sites, but there are minor differences. This page lists where the two differ and how much the differences change match predictions.";

/** Section headings in page order. */
export const EPA_HEAD_TO_HEAD_SECTION_HEADING = "How much it matters";
export const EPA_SAME_SECTION_HEADING = "Same on both sites";
export const EPA_DIFFERENCE_SECTION_HEADING = "Where they differ";

export const EPA_HEAD_TO_HEAD_INTRO =
  "How often each site's EPA picked the match winner, and its Brier score. Lower Brier is better.";

/** What both sites do alike, one topic per row. */
export const EPA_SAME_ROWS: readonly { readonly topic: string; readonly fact: string }[] = [
  { topic: "Rating update", fact: "Both sites update ratings with the same formula." },
  { topic: "Elimination matches", fact: "They count one third as much as qualification matches." },
  { topic: "Win chance", fact: "Both sites use the same logistic win probability curve." },
  { topic: "Fouls", fact: "Fouls are added back the same way." },
  { topic: "New season", fact: "A team starts from 70 percent of last season and 30 percent of the season before, pulled 40 percent of the way back toward average." },
  { topic: "Uncertainty", fact: "Neither site shows a ± range on EPA." },
  { topic: "Bonus ranking points", fact: "Every team carries a rating for each one. The alliance adds its ratings and a curve turns the sum into a chance. Elimination matches leave those ratings alone." },
];

/** The same facts as one string, for the fact gate in the test. */
export const EPA_SAME_PARAGRAPH = EPA_SAME_ROWS.map((row) => row.fact).join(" ");
  "Both sites update ratings with the same formula, count elimination matches one third as much as qualification matches, use the same logistic win probability curve, and add fouls back the same way. A new season starts from the same blend: 70 percent of last season, 30 percent of the season before, pulled 40 percent of the way back toward average. Neither site shows a ± range on EPA. Both sites also predict each bonus ranking point the same way. Every team carries a rating for it, the alliance adds its ratings, a curve turns the sum into a chance, and elimination matches leave those ratings alone.";

/** The topic column has no header. */
export const EPA_DIFFERENCE_STATBOTICS_LABEL = "Statbotics";
export const EPA_DIFFERENCE_SIGMASCOUT_LABEL = "SigmaScout";
export const EPA_DIFFERENCE_NOTE_LABEL = "Note";

/** Row ids in page order, pinned by a test. */
export const EPA_DIFFERENCE_ROW_IDS = [
  "week-one-numbers",
  "score-pieces",
  "new-season-start",
  "score-data-cleanup",
  "season-adjustments",
] as const;
export type EpaDifferenceRowId = (typeof EPA_DIFFERENCE_ROW_IDS)[number];

export interface EpaDifferenceRow {
  readonly id: EpaDifferenceRowId;
  readonly topic: string;
  readonly statbotics: string;
  readonly sigmascout: string;
  readonly note: string;
}

/** Fouls have no row of their own: only the week 1 rate differs, covered by `week-one-numbers`. */
export const EPA_DIFFERENCE_ROWS: readonly EpaDifferenceRow[] = [
  {
    id: "week-one-numbers",
    topic: "Week 1 numbers",
    statbotics: "Score spread, foul rate and bonus ranking point rates come from all of week 1 and apply to every match, week 1 included",
    sigmascout: "Same numbers from week 2 on. Running estimates during week 1",
    note: "Changes week 1 confidence. It never changes a winner pick",
  },
  {
    id: "score-pieces",
    topic: "Score pieces",
    statbotics: "About 18 overlapping numbers. Most seasons predict from one total",
    sigmascout: "Pieces that do not overlap, added up",
    note: "On 2024, three pieces picked 75.2 percent of winners, one total 74.0 percent, eleven pieces 73.5 percent",
  },
  {
    id: "new-season-start",
    topic: "New season start",
    statbotics: "Splits a rating by week 1 piece values. Converts to the new point scale right away",
    sigmascout: "Splits evenly. Converts after 250 alliance scores",
    note: "Nobody knows a new game's scale before it is played",
  },
  {
    id: "score-data-cleanup",
    topic: "Score data cleanup",
    statbotics: "Corrects FIRST's score data in 2016, 2017, 2019, 2022, 2023 and 2025",
    sigmascout: "Official values as reported. These corrections have not been adopted yet",
    note: "Identical score data only in 2024",
  },
  {
    id: "season-adjustments",
    topic: "Season adjustments",
    statbotics: "Adjusts predictions in 2018, 2023 and 2025",
    sigmascout: "None",
    note: "A deliberate choice that keeps every season identical",
  },
];

/** UTC, so a calendar date does not shift across timezones. */
const PULLED_DATE = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

function formatPulledDate(isoDate: string): string {
  const parsed = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? isoDate : PULLED_DATE.format(parsed);
}

/**
 * When the Statbotics column was pulled, from the artifact so it cannot go
 * stale. Oldest and newest if seasons differ; empty input renders nothing.
 */
export function statboticsPulledSentence(capturedDates: readonly string[]): string {
  const days = [...new Set(capturedDates.map((date) => date.slice(0, 10)))].sort();
  if (days.length === 0) return "";
  const oldest = formatPulledDate(days[0] as string);
  if (days.length === 1) {
    return `Statbotics numbers were last pulled from the Statbotics API on ${oldest}.`;
  }
  const newest = formatPulledDate(days[days.length - 1] as string);
  return `Statbotics numbers were last pulled from the Statbotics API between ${oldest} and ${newest}.`;
}

/** Which EPA version made the SigmaScout column, and when. */
export function sigmascoutMeasuredSentence(epaVersion: string, measuredAt: string): string {
  return `SigmaScout EPA measured with EPA ${epaVersion} on ${formatPulledDate(measuredAt)}.`;
}
