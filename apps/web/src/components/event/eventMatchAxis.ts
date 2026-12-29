import { padAxisDomain, type AxisDomain } from "../team/matchAxis.js";
import type { EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/**
 * Pure helpers shared by the event's match tabs: the merged row type, the merge
 * of `matches[]` and `upcoming[]`, the ordering and the axis domain.
 */

export type EventMatch = EventArtifact["matches"][number];
/** A not yet played row, always fully priced. */
export type EventUpcomingMatch = EventArtifact["upcoming"][number];
export type EventCompLevel = EventMatch["compLevel"];

/**
 * One match row from either source. `played` comes from which array it was in,
 * never from whether a score exists. Never default `sortTime`.
 */
export interface EventMatchRow {
  matchKey: string;
  compLevel: EventCompLevel;
  setNumber: number;
  matchNumber: number;
  redTeams: readonly string[];
  blueTeams: readonly string[];
  /**
   * Read these through `rowPrediction`. Optional only so the table can show "No
   * prediction" instead of NaN if a schema change drops one.
   */
  predictedWinner?: "red" | "blue";
  pRedWin?: number;
  predictedRedScore?: number;
  predictedBlueScore?: number;
  /** Match Band variance: robot count times the sum of squared Sigma Scores. SPR only. Display only, never the win odds variance. */
  redMatchBandVariance?: number;
  blueMatchBandVariance?: number;
  sortTime?: number;
  played: boolean;
  actualWinner?: "red" | "blue" | "tie";
  actualRedScore?: number;
  actualBlueScore?: number;
  /** Every robot in the match was making its first appearance. Played rows only. */
  coldStart?: true;
  /** Bonus RP fields as published. Absent ones make the dots read `unknown`. */
  redBonusRp?: readonly number[];
  blueBonusRp?: readonly number[];
  actualRedBonusRp?: readonly boolean[] | null;
  actualBlueBonusRp?: readonly boolean[] | null;
  /** Raw video key. Played rows only. */
  video?: string;
}

/** Must mirror `COMP_LEVEL_RANK` in `packages/harness/publish.ts`. */
export const EVENT_COMP_LEVEL_RANK: Record<EventCompLevel, number> = { qm: 0, ef: 1, qf: 2, sf: 3, f: 4 };

export function isQualCompLevel(compLevel: EventCompLevel): boolean {
  return compLevel === "qm";
}

/** A closed list, not "not `qm`", so a new level is not silently a playoff match. */
export function isElimCompLevel(compLevel: EventCompLevel): boolean {
  return compLevel === "ef" || compLevel === "qf" || compLevel === "sf" || compLevel === "f";
}

/**
 * Time first, then comp level, set, match number and key. Rows with a time sort
 * before rows without one. That presence check must come first: comparing times
 * only when both rows have one is not transitive, and V8 would then return an
 * order that depends on input order. The bracket chain stays because many
 * playoff matches share a time. Never put a stand in value into `sortTime`,
 * since these rows are rendered.
 */
export function compareEventMatchRows(a: EventMatchRow, b: EventMatchRow): number {
  const aHasTime = a.sortTime !== undefined;
  const bHasTime = b.sortTime !== undefined;

  if (aHasTime !== bHasTime) {
    return aHasTime ? -1 : 1;
  }

  if (aHasTime && bHasTime && a.sortTime !== b.sortTime) {
    return a.sortTime! - b.sortTime!;
  }

  const aRank = EVENT_COMP_LEVEL_RANK[a.compLevel];
  const bRank = EVENT_COMP_LEVEL_RANK[b.compLevel];
  if (aRank !== bRank) return aRank - bRank;
  if (a.setNumber !== b.setNumber) return a.setNumber - b.setNumber;
  if (a.matchNumber !== b.matchNumber) return a.matchNumber - b.matchNumber;
  return a.matchKey.localeCompare(b.matchKey);
}

function toRow(match: EventMatch, played: true): EventMatchRow;
function toRow(match: EventUpcomingMatch, played: false): EventMatchRow;
function toRow(match: EventMatch | EventUpcomingMatch, played: boolean): EventMatchRow {
  const priced = match;
  const row: EventMatchRow = {
    matchKey: priced.matchKey,
    compLevel: priced.compLevel,
    setNumber: priced.setNumber,
    matchNumber: priced.matchNumber,
    redTeams: priced.redTeams,
    blueTeams: priced.blueTeams,
    predictedWinner: priced.predictedWinner,
    pRedWin: priced.pRedWin,
    predictedRedScore: priced.predictedRedScore,
    predictedBlueScore: priced.predictedBlueScore,
    redMatchBandVariance: priced.redMatchBandVariance,
    blueMatchBandVariance: priced.blueMatchBandVariance,
    sortTime: priced.sortTime,
    redBonusRp: priced.redBonusRp,
    blueBonusRp: priced.blueBonusRp,
    played,
  };
  if (played) {
    const playedMatch = match as EventMatch;
    row.actualWinner = playedMatch.actualWinner;
    row.actualRedScore = playedMatch.actualRedScore;
    row.actualBlueScore = playedMatch.actualBlueScore;
    row.actualRedBonusRp = playedMatch.actualRedBonusRp;
    row.actualBlueBonusRp = playedMatch.actualBlueBonusRp;
    row.coldStart = playedMatch.coldStart;
    // `upcoming` has no `video` key.
    row.video = playedMatch.video;
  }
  return row;
}

/**
 * The merged, sorted rows for the included comp levels. A match in both arrays
 * takes the played row. Mutates neither input. The wire arrays stay split
 * because the rank simulation reads `upcoming[]` as is.
 */
export function mergeEventMatches(
  matches: readonly EventMatch[],
  upcoming: readonly EventUpcomingMatch[],
  includeCompLevel: (compLevel: EventCompLevel) => boolean
): EventMatchRow[] {
  const byMatchKey = new Map<string, EventMatchRow>();

  for (const match of upcoming) {
    if (!includeCompLevel(match.compLevel)) continue;
    byMatchKey.set(match.matchKey, toRow(match, false));
  }
  // Played rows second, so they win.
  for (const match of matches) {
    if (!includeCompLevel(match.compLevel)) continue;
    byMatchKey.set(match.matchKey, toRow(match, true));
  }

  // The band is read as published, never derived, so it is the same on the event
  // and team pages. Stale artifacts with only old band keys show no band.
  return [...byMatchKey.values()].sort(compareEventMatchRows);
}

export interface RowPrediction {
  predictedWinner: "red" | "blue";
  pRedWin: number;
  predictedRedScore: number;
  predictedBlueScore: number;
}

/** The prediction when all four fields are present. Tests presence, not truthiness: 0 is a real value. */
export function rowPrediction(row: Pick<EventMatchRow, "predictedWinner" | "pRedWin" | "predictedRedScore" | "predictedBlueScore">): RowPrediction | undefined {
  if (row.predictedWinner === undefined || row.pRedWin === undefined || row.predictedRedScore === undefined || row.predictedBlueScore === undefined) {
    return undefined;
  }
  return { predictedWinner: row.predictedWinner, pRedWin: row.pRedWin, predictedRedScore: row.predictedRedScore, predictedBlueScore: row.predictedBlueScore };
}

/** The tab's score range: predictions, band ends (clamped later by padding) and actual scores. */
export function computeEventAxisDomain(rows: readonly EventMatchRow[]): AxisDomain {
  let min: number | undefined;
  let max: number | undefined;

  const consider = (value: number): void => {
    if (min === undefined || value < min) min = value;
    if (max === undefined || value > max) max = value;
  };

  for (const row of rows) {
    // An unpriced row adds no predicted score.
    const prediction = rowPrediction(row);
    if (prediction !== undefined) {
      consider(prediction.predictedRedScore);
      consider(prediction.predictedBlueScore);

      const redSd = row.redMatchBandVariance !== undefined ? Math.sqrt(Math.max(0, row.redMatchBandVariance)) : 0;
      const blueSd = row.blueMatchBandVariance !== undefined ? Math.sqrt(Math.max(0, row.blueMatchBandVariance)) : 0;
      consider(prediction.predictedRedScore - redSd);
      consider(prediction.predictedRedScore + redSd);
      consider(prediction.predictedBlueScore - blueSd);
      consider(prediction.predictedBlueScore + blueSd);
    }

    if (row.actualRedScore !== undefined) consider(row.actualRedScore);
    if (row.actualBlueScore !== undefined) consider(row.actualBlueScore);
  }

  // `undefined` becomes NaN, which `padAxisDomain` treats as no data.
  return padAxisDomain(min as number, max as number);
}
