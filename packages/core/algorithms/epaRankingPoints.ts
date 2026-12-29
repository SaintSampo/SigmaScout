/**
 * EPA's ranking point odds, by Statbotics' method: each team has a rating per bonus, the alliance
 * sum goes through `unitSigmoid`, and only qualification matches update it. See
 * `docs/models/statbotics-breakdown-reference.md` sections 12, 13 and 15.
 *
 * A team's slot is `cold` (from the league rate and scale) plus `offset` (this season's updates).
 * These slots never affect scores, winners or components. Must stay Worker importable.
 */
import type { AnalyticRpPmfResult } from "../rankingPoints/analyticPmf.js";
import { carryNormalizedRating, EPA_NORM_MEAN, EPA_NORM_SD, type EpaCarryoverPriorRatings } from "./carryover.js";
import { EPA_CARRY_RESCALE_MIN_OBS } from "./epaCarryScale.js";
import { EPA_WEEK_ONE_MIN_OBS } from "./epaWeekOne.js";
import type { Prediction } from "./types.js";

/** Statbotics' `unit_sigmoid`. */
export function unitSigmoid(x: number): number {
  return 1 / (1 + Math.exp(-4 * (x - 0.5)));
}

/** Statbotics' `inv_unit_sigmoid`. */
export function invUnitSigmoid(x: number): number {
  return 0.5 + Math.log(x / (1 - x)) / 4;
}

/** Statbotics' `EPS`, used to clamp a league rate. */
export const EPA_RP_EPS = 1e-6;

/** Statbotics' `num_teams`. */
export const EPA_RP_NUM_TEAMS = 3;

/** League rate before there is a usable one. Its pre-image is 0.5, a coin flip. */
export const EPA_RP_UNINFORMED_RATE = 0.5;

/** Alliances folded before the live season rate is used. Same floor as the carry rescale. */
export const EPA_RP_RATE_MIN_ALLIANCES = EPA_CARRY_RESCALE_MIN_OBS;

/** `get_init_epa`'s RP pre-image. */
export function epaRpPreImage(rate: number): number {
  return Math.max(-1, invUnitSigmoid(Math.max(EPA_RP_EPS, Math.min(1 - EPA_RP_EPS, rate))));
}

/** League bonus counts, season wide and week 1. `frozenRates` is set once by the week 1 seal. */
export interface EpaRpLeagueState {
  readonly alliances: number;
  readonly sums: Readonly<Record<string, number>>;
  readonly weekOneAlliances: number;
  readonly weekOneSums: Readonly<Record<string, number>>;
  readonly frozenRates: Readonly<Record<string, number>> | null;
}

export function emptyEpaRpLeague(): EpaRpLeagueState {
  return { alliances: 0, sums: {}, weekOneAlliances: 0, weekOneSums: {}, frozenRates: null };
}

/** The frozen week 1 rate, else the live season rate, else `EPA_RP_UNINFORMED_RATE`. */
export function epaRpLeagueRate(league: EpaRpLeagueState, bonusName: string): number {
  const frozen = league.frozenRates?.[bonusName];
  if (frozen !== undefined) return frozen;
  if (league.alliances >= EPA_RP_RATE_MIN_ALLIANCES) return (league.sums[bonusName] ?? 0) / league.alliances;
  return EPA_RP_UNINFORMED_RATE;
}

/**
 * A team's starting slot. Keeps Statbotics' quirk: at a rate under about 12% the pre-image is
 * negative, so a stronger team starts lower.
 */
export function epaRpColdSlot(preImage: number, sdFrac: number | null, zFloor: number, z: number): number {
  if (sdFrac === null) return preImage / EPA_RP_NUM_TEAMS;
  return preImage / EPA_RP_NUM_TEAMS + preImage * sdFrac * Math.max(zFloor, z);
}

/** The team's carried strength as a z score. No history means the rookie baseline. */
export function epaRpTeamZ(priorSeasonRatings: EpaCarryoverPriorRatings, team: string): number {
  const normalized = carryNormalizedRating(
    priorSeasonRatings.lastSeason.get(team) ?? null,
    priorSeasonRatings.yearBefore.get(team) ?? null
  );
  return (normalized - EPA_NORM_MEAN) / EPA_NORM_SD;
}

/** Maps to `Prediction`'s RP fields in the same shape SPR publishes. */
export function rpPredictionFieldsFrom(result: AnalyticRpPmfResult): Partial<Prediction> {
  const decomposition: Partial<Prediction> =
    result.outcome !== undefined && result.redBonusPmf !== undefined && result.blueBonusPmf !== undefined
      ? {
          matchOutcomePmf: [result.outcome.pRedWin, result.outcome.pTie, result.outcome.pBlueWin],
          redOutcomeRp: [result.outcome.winRp, result.outcome.tieRp, 0],
          blueOutcomeRp: [0, result.outcome.tieRp, result.outcome.winRp],
          redBonusRpPmf: result.redBonusPmf,
          blueBonusRpPmf: result.blueBonusPmf,
        }
      : {};
  return {
    redRpPmf: result.redPmf,
    blueRpPmf: result.bluePmf,
    ...(result.redBonusProbabilities !== undefined ? { redBonusRp: result.redBonusProbabilities } : {}),
    ...(result.blueBonusProbabilities !== undefined ? { blueBonusRp: result.blueBonusProbabilities } : {}),
    ...decomposition,
  };
}

/** The season counts always move; the week 1 counts only when `inWeekOne` (and not sealed). */
export function foldEpaRpLeague(
  league: EpaRpLeagueState,
  bonusNames: readonly string[],
  flags: Readonly<Record<string, boolean>>,
  inWeekOne: boolean
): EpaRpLeagueState {
  const sums: Record<string, number> = { ...league.sums };
  for (const name of bonusNames) sums[name] = (sums[name] ?? 0) + (flags[name] === true ? 1 : 0);
  if (!inWeekOne) return { ...league, alliances: league.alliances + 1, sums };
  const weekOneSums: Record<string, number> = { ...league.weekOneSums };
  for (const name of bonusNames) weekOneSums[name] = (weekOneSums[name] ?? 0) + (flags[name] === true ? 1 : 0);
  return { ...league, alliances: league.alliances + 1, sums, weekOneAlliances: league.weekOneAlliances + 1, weekOneSums };
}

/** Freezes week 1 rates once. With too little week 1 data, nothing is frozen. */
export function freezeEpaRpLeague(league: EpaRpLeagueState): EpaRpLeagueState {
  if (league.frozenRates !== null) return league;
  if (league.weekOneAlliances < EPA_WEEK_ONE_MIN_OBS) return league;
  const frozenRates: Record<string, number> = {};
  for (const [name, sum] of Object.entries(league.weekOneSums)) frozenRates[name] = sum / league.weekOneAlliances;
  return { ...league, frozenRates };
}

/** Each team moves by `percent * (flag - p) / teams.length`. Does not mutate the input. */
export function applyEpaRpSlotUpdate(
  offsets: ReadonlyMap<string, Readonly<Record<string, number>>>,
  teams: readonly string[],
  bonusNames: readonly string[],
  flags: Readonly<Record<string, boolean>>,
  probabilities: readonly number[],
  percentFor: (team: string) => number
): ReadonlyMap<string, Readonly<Record<string, number>>> {
  if (teams.length === 0) return offsets;
  const next = new Map(offsets);
  for (const team of teams) {
    const percent = percentFor(team);
    const current = offsets.get(team) ?? {};
    const updated: Record<string, number> = { ...current };
    bonusNames.forEach((name, index) => {
      const err = Number(flags[name] === true) - probabilities[index]!;
      updated[name] = (current[name] ?? 0) + (percent * err) / teams.length;
    });
    next.set(team, updated);
  }
  return next;
}
