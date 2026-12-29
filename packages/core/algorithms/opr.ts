/**
 * OPR baseline, as TBA defines it: one event, qualification matches only, minimum norm least
 * squares with no ridge (a ridge would shrink too much on about 12 matches per team).
 *
 * State is kept per event, never reset on a new `eventKey`: concurrent events interleave in one
 * stream.
 */
import { Matrix, SingularValueDecomposition } from "ml-matrix";
import { TOTAL_METRIC_KEY, type AlgorithmModule, type MatchResult, type Prediction, type TeamMetrics, type UpcomingMatch } from "./types.js";
import { foldsIntoRatings } from "./eventTypes.js";
import { assertValidPRedWin } from "../scoring/predictionValidity.js";
import { isFullyDemoAlliance, remapDemoTeams } from "./demoTeams.js";
import { isFullyDqZeroScoreAlliance } from "./dq.js";
import {
  emptyExpandingStats,
  foldObservation,
  standardDeviation,
  type ExpandingStats,
} from "../scoring/expandingStats.js";

/**
 * Divides this season's alliance score SD to get the logistic scale for `pRedWin`. See
 * `docs/models/opr-baseline-change.md`. A margin of exactly 0 (no ratings yet) stays at 0.5.
 */
export const OPR_SCALE_DIVISOR_K = 1.1;

/**
 * SD used until 2 scores exist. Must equal `EPA_FALLBACK_SCORE_SD` (a test checks). Not imported,
 * to avoid a module cycle.
 */
export const OPR_FALLBACK_SCORE_SD = 25;

/** One design matrix row: the teams, and the score with any surrogate share removed. */
export interface OprObservation {
  readonly teams: readonly string[];
  readonly allianceScore: number;
}

interface PerEventOprState {
  readonly observations: readonly OprObservation[];
  readonly ratings: ReadonlyMap<string, number>;
}

/**
 * `lastEventByTeam` is tracked because map order records a team's first event, not its latest.
 * `allianceScoreStats` is season wide on purpose: it sets the logistic scale, not a rating.
 */
export interface OprState {
  readonly perEvent: ReadonlyMap<string, PerEventOprState>;
  readonly lastEventByTeam: ReadonlyMap<string, string>;
  readonly allianceScoreStats: ExpandingStats;
}

/**
 * Listed teams minus surrogates, with demo keys remapped. Disqualified teams stay: they played, so
 * removing them would give their points to their partners. A whole alliance DQ is handled in
 * `update()`.
 */
export function ratingEligibleTeams(
  teams: readonly string[],
  surrogates: readonly string[]
): string[] {
  const remappedTeams = remapDemoTeams(teams);
  if (surrogates.length === 0) return remappedTeams;
  const surrogateSet = new Set(remapDemoTeams(surrogates));
  return remappedTeams.filter((team) => !surrogateSet.has(team));
}

/**
 * One alliance's row. A surrogate gets no column, but its rating at this event (or the event's mean
 * share) is subtracted from the score so partners do not absorb its points.
 */
export function allianceObservation(
  teams: readonly string[],
  surrogates: readonly string[],
  allianceScore: number,
  ratings: ReadonlyMap<string, number>,
  leagueMeanPerTeamShare: number
): OprObservation {
  const eligibleTeams = ratingEligibleTeams(teams, surrogates);
  // `ratings` is keyed by the remapped identity, so remap surrogates too.
  const remappedSurrogates = remapDemoTeams(surrogates);
  const surrogateOffset = remappedSurrogates.reduce(
    (sum, team) => sum + (ratings.get(team) ?? leagueMeanPerTeamShare),
    0
  );
  return { teams: eligibleTeams, allianceScore: allianceScore - surrogateOffset };
}

/** This event only, to avoid leaking season wide information. */
function currentLeagueMeanPerTeamShare(
  observations: readonly OprObservation[],
  fallbackAllianceScore: number
): number {
  let totalScore = 0;
  let totalSlots = 0;
  for (const obs of observations) {
    totalScore += obs.allianceScore;
    totalSlots += obs.teams.length;
  }
  return totalSlots === 0 ? fallbackAllianceScore / 3 /* 3 teams per FRC alliance */ : totalScore / totalSlots;
}

function buildTeamIndex(observations: readonly OprObservation[]): Map<string, number> {
  const teamIndex = new Map<string, number>();
  for (const obs of observations) {
    for (const team of obs.teams) {
      if (!teamIndex.has(team)) teamIndex.set(team, teamIndex.size);
    }
  }
  return teamIndex;
}

/**
 * Solves the normal equations `M^T M x = M^T s` by SVD, as TBA does. Do not switch to an SVD of `M`:
 * that would not be TBA's computation. A team key can repeat in a row (two demo robots), so the
 * cell is added to, never set to 1.
 */
export function solveEventOpr(
  observations: readonly OprObservation[],
  teamIndex: ReadonlyMap<string, number>
): Map<string, number> {
  const ratings = new Map<string, number>();
  const n = teamIndex.size;
  if (n === 0 || observations.length === 0) return ratings;

  const M = Matrix.zeros(observations.length, n);
  const s = Matrix.columnVector(observations.map((o) => o.allianceScore));
  observations.forEach((obs, row) => {
    for (const team of obs.teams) {
      const idx = teamIndex.get(team);
      if (idx !== undefined) M.set(row, idx, M.get(row, idx) + 1);
    }
  });

  const MtM = M.transpose().mmul(M);
  const Mts = M.transpose().mmul(s);
  const x = new SingularValueDecomposition(MtM).solve(Mts);

  for (const [team, idx] of teamIndex) {
    ratings.set(team, x.get(idx, 0));
  }
  return ratings;
}

function logisticWinProbability(scoreMargin: number, scale: number): number {
  return 1 / (1 + Math.exp(-scoreMargin / scale));
}

export const opr: AlgorithmModule<OprState> = {
  id: "opr",
  // Changed published numbers need a new version.
  version: "6.0.0+baseline",

  initState(): OprState {
    return { perEvent: new Map(), lastEventByTeam: new Map(), allianceScoreStats: emptyExpandingStats() };
  },

  // Every comp level is predicted.
  predict(state: OprState, match: UpcomingMatch): Prediction {
    const eventRatings = state.perEvent.get(match.eventKey)?.ratings;
    const redTeams = ratingEligibleTeams(match.redTeams, match.redSurrogates);
    const blueTeams = ratingEligibleTeams(match.blueTeams, match.blueSurrogates);
    // A team with no matches at this event counts as 0.
    const redScore = redTeams.reduce((sum, team) => sum + (eventRatings?.get(team) ?? 0), 0);
    const blueScore = blueTeams.reduce((sum, team) => sum + (eventRatings?.get(team) ?? 0), 0);
    const scale = standardDeviation(state.allianceScoreStats, OPR_FALLBACK_SCORE_SD) / OPR_SCALE_DIVISOR_K;
    const pRedWin = logisticWinProbability(redScore - blueScore, scale);
    assertValidPRedWin(pRedWin, `opr.predict (${match.matchKey})`);
    return {
      winner: pRedWin >= 0.5 ? "red" : "blue",
      pRedWin,
      redScore,
      blueScore,
    };
  },

  // Only quals feed the fit: playoff alliances are picked, not random.
  update(state: OprState, result: MatchResult): OprState {
    // Preseason is predicted, never folded.
    if (!foldsIntoRatings(result.eventType)) return state;
    if (result.compLevel !== "qm") return state;
    // A fully demo alliance is not a contest, so the whole match is skipped. Checked before remap.
    if (isFullyDemoAlliance(result.redTeams) || isFullyDemoAlliance(result.blueTeams)) return state;

    const eventKey = result.eventKey;
    const eventState: PerEventOprState = state.perEvent.get(eventKey) ?? { observations: [], ratings: new Map() };
    const fallbackAllianceScore = (result.redScore + result.blueScore) / 2;
    const meanShare = currentLeagueMeanPerTeamShare(eventState.observations, fallbackAllianceScore);
    const redObservation = allianceObservation(result.redTeams, result.redSurrogates, result.redScore, eventState.ratings, meanShare);
    const blueObservation = allianceObservation(result.blueTeams, result.blueSurrogates, result.blueScore, eventState.ratings, meanShare);

    // A whole alliance DQ zero adds no row, judged on the raw score, not the adjusted one. The
    // other alliance still counts.
    const redIsDqZero = isFullyDqZeroScoreAlliance(redObservation.teams, result.redDqs, result.redScore);
    const blueIsDqZero = isFullyDqZeroScoreAlliance(blueObservation.teams, result.blueDqs, result.blueScore);
    const redRow = redIsDqZero ? { teams: [], allianceScore: 0 } : redObservation;
    const blueRow = blueIsDqZero ? { teams: [], allianceScore: 0 } : blueObservation;

    // A DQ zero is a ruling, so it stays out of the scale too. This fold must stay above the early
    // return below: an all surrogate alliance makes no row but its score still counts.
    let allianceScoreStats = state.allianceScoreStats;
    if (!redIsDqZero) allianceScoreStats = foldObservation(allianceScoreStats, result.redScore);
    if (!blueIsDqZero) allianceScoreStats = foldObservation(allianceScoreStats, result.blueScore);

    const newRows = [redRow, blueRow].filter((obs) => obs.teams.length > 0);
    if (newRows.length === 0) return { ...state, allianceScoreStats };

    const observations = [...eventState.observations, ...newRows];
    const teamIndex = buildTeamIndex(observations);
    const ratings = solveEventOpr(observations, teamIndex);

    // Throw rather than carry a corrupt rating into later predictions.
    for (const [team, rating] of ratings) {
      if (!Number.isFinite(rating)) {
        throw new Error(
          `opr: solveEventOpr produced a non-finite rating for team ${team} at event ${eventKey} ` +
            `(${observations.length} accumulated observations) — the run aborts rather than propagating ` +
            `a corrupt rating through the rest of this event.`
        );
      }
    }

    const nextPerEvent = new Map(state.perEvent);
    nextPerEvent.set(eventKey, { observations, ratings });

    // Map order would give a team's first event, so set it explicitly.
    const touchedTeams = newRows.flatMap((obs) => obs.teams);
    let nextLastEventByTeam = state.lastEventByTeam;
    if (touchedTeams.length > 0) {
      const next = new Map(nextLastEventByTeam);
      for (const team of touchedTeams) next.set(team, eventKey);
      nextLastEventByTeam = next;
    }
    return { perEvent: nextPerEvent, lastEventByTeam: nextLastEventByTeam, allianceScoreStats };
  },

  // One value per team, from its most recent event.
  teamMetrics(state: OprState, teams?: readonly string[]): TeamMetrics {
    const requestedTeams = teams ?? [...state.lastEventByTeam.keys()];
    const result: TeamMetrics = {};
    for (const team of requestedTeams) {
      const eventKey = state.lastEventByTeam.get(team);
      if (eventKey === undefined) continue;
      const rating = state.perEvent.get(eventKey)?.ratings.get(team);
      if (rating === undefined) continue;
      result[team] = { [TOTAL_METRIC_KEY]: { value: rating } };
    }
    return result;
  },
};
