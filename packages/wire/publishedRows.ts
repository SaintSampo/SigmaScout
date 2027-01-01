/**
 * Match row assembly shared by the offline publisher and the live Worker, so a live row and the
 * offline row for the same match are equal by construction.
 *
 * Worker safe: never import `publish.ts` here, not even a type, and never `rules.ts` or a season RP
 * file. A rule module arrives as a parameter.
 */
import type { CompLevel, MatchResult, Prediction, UpcomingMatch } from "../core/algorithms/types.js";
import { isBonusRpCompLevel, isRpEligibleEventType, type RpRuleModule } from "../core/rankingPoints/constants.js";
import { roundMetric, roundPmf, roundProbability, roundTo, ROUNDING_RULE } from "./rounding.js";

/**
 * SQLite does not enforce integer RP columns, and one non integer would fail the schema parse and
 * abort the publish, so it becomes `null`.
 */
export function toIntegerRpOrNull(value: number | null): number | null {
  return value !== null && Number.isInteger(value) ? value : null;
}

/** One match's actual per-bonus outcome, positionally aligned to the season's `RpRuleModule.bonusNames`. */
export interface ActualBonusFlags {
  readonly red: readonly boolean[];
  readonly blue: readonly boolean[];
}

/** Already parsed per side `bonusFlags`; a side whose parse threw is `undefined`. */
export interface ParsedBonusSides {
  readonly red: Readonly<Record<string, boolean>> | undefined;
  readonly blue: Readonly<Record<string, boolean>> | undefined;
}

/** The match fields the actual-bonus rule reads. */
type BonusFlagMatch = Pick<MatchResult, "compLevel" | "eventType" | "hasScoreBreakdown" | "scoreBreakdownRaw">;

/**
 * One match's actual per bonus outcome, in the rule module's `bonusNames` order. `undefined` for a
 * playoff match (it has no bonus RP). `null` when it could have but cannot be derived, including a
 * breakdown that fails to parse, so one bad match cannot abort a publish or a tick. `parsedSides`
 * saves the Worker a second parse.
 */
export function actualBonusFlagsForMatch(
  match: BonusFlagMatch,
  ruleModule: RpRuleModule | undefined,
  parsedSides?: ParsedBonusSides
): ActualBonusFlags | null | undefined {
  if (ruleModule === undefined) return undefined;
  if (!isBonusRpCompLevel(match.compLevel)) return undefined;
  if (!isRpEligibleEventType(match.eventType) || !match.hasScoreBreakdown || match.scoreBreakdownRaw === null) return null;

  if (parsedSides !== undefined) {
    const { red, blue } = parsedSides;
    if (red === undefined || blue === undefined) return null;
    return bonusFlagArrays(ruleModule, red, blue);
  }

  try {
    const rawJson: unknown = JSON.parse(match.scoreBreakdownRaw);
    const redParsed = ruleModule.parse(rawJson, "red", match.eventType);
    const blueParsed = ruleModule.parse(rawJson, "blue", match.eventType);
    return bonusFlagArrays(ruleModule, redParsed.bonusFlags, blueParsed.bonusFlags);
  } catch {
    return null;
  }
}

function bonusFlagArrays(
  ruleModule: RpRuleModule,
  red: Readonly<Record<string, boolean>>,
  blue: Readonly<Record<string, boolean>>
): ActualBonusFlags {
  return {
    red: ruleModule.bonusNames.map((name) => red[name] ?? false),
    blue: ruleModule.bonusNames.map((name) => blue[name] ?? false),
  };
}

/** The schedule fields every row reads off a match; played and upcoming matches both carry them. */
type RowMatch = Pick<UpcomingMatch, "matchKey" | "eventKey" | "compLevel" | "setNumber" | "matchNumber" | "redTeams" | "blueTeams">;

/** One match with its prediction and band. Declared here so this module never imports the CLI. */
export interface PublishedRowRecord {
  readonly match: RowMatch;
  readonly prediction: Prediction;
  readonly matchBand?: { red?: number; blue?: number };
}

/** The row's display band; a side with no band has no key. */
export function matchBandFields(matchBand: { red?: number; blue?: number } | undefined): {
  redMatchBandVariance?: number;
  blueMatchBandVariance?: number;
} {
  return {
    ...(matchBand?.red !== undefined ? { redMatchBandVariance: roundTo(matchBand.red, ROUNDING_RULE.variance) } : {}),
    ...(matchBand?.blue !== undefined ? { blueMatchBandVariance: roundTo(matchBand.blue, ROUNDING_RULE.variance) } : {}),
  };
}

/**
 * The per bonus RP fields of an event row, gated on a bonus eligible level. `null` flags stay `null`,
 * never all false. An upcoming row passes `undefined`.
 */
export function eventMatchBonusRpFields(
  compLevel: CompLevel,
  prediction: { readonly redBonusRp?: readonly number[]; readonly blueBonusRp?: readonly number[] },
  flags: { readonly red: readonly boolean[]; readonly blue: readonly boolean[] } | null | undefined
): Partial<{ redBonusRp: number[]; blueBonusRp: number[]; actualRedBonusRp: boolean[] | null; actualBlueBonusRp: boolean[] | null }> {
  return {
    ...(isBonusRpCompLevel(compLevel) && prediction.redBonusRp ? { redBonusRp: prediction.redBonusRp.map((p) => roundProbability(p)) } : {}),
    ...(isBonusRpCompLevel(compLevel) && prediction.blueBonusRp ? { blueBonusRp: prediction.blueBonusRp.map((p) => roundProbability(p)) } : {}),
    ...(isBonusRpCompLevel(compLevel) && flags !== undefined
      ? { actualRedBonusRp: flags === null ? null : [...flags.red], actualBlueBonusRp: flags === null ? null : [...flags.blue] }
      : {}),
  };
}

/** A played match's record. `coldStart` is present only when `true`; the Worker never sets it. */
export interface PublishedPlayedRowRecord extends PublishedRowRecord {
  readonly match: RowMatch & Pick<MatchResult, "winner" | "redScore" | "blueScore" | "redRpEarned" | "blueRpEarned">;
  readonly coldStart?: true;
}

/** Per match lookups; `undefined` leaves the key absent. */
export interface PlayedRowLookups {
  readonly sortTime: number | undefined;
  readonly video: string | undefined;
  readonly actualBonusFlags: ActualBonusFlags | null | undefined;
}

/** One `EventArtifact.matches` row, before schema parse. */
export function eventPlayedRow(record: PublishedPlayedRowRecord, lookups: PlayedRowLookups) {
  const { match, prediction, matchBand, coldStart } = record;
  return {
    matchKey: match.matchKey,
    compLevel: match.compLevel,
    setNumber: match.setNumber,
    matchNumber: match.matchNumber,
    sortTime: lookups.sortTime,
    redTeams: [...match.redTeams],
    blueTeams: [...match.blueTeams],
    predictedWinner: prediction.winner,
    pRedWin: roundProbability(prediction.pRedWin),
    predictedRedScore: roundMetric(prediction.redScore),
    predictedBlueScore: roundMetric(prediction.blueScore),
    // `predict`'s own per alliance variance, never recomputed; undefined for OPR and EPA.
    redScoreVarianceOwn:
      prediction.redScoreVarianceOwn !== undefined ? roundTo(prediction.redScoreVarianceOwn, ROUNDING_RULE.variance) : undefined,
    blueScoreVarianceOwn:
      prediction.blueScoreVarianceOwn !== undefined ? roundTo(prediction.blueScoreVarianceOwn, ROUNDING_RULE.variance) : undefined,
    ...matchBandFields(matchBand),
    // RP pmfs are not gated on competition level.
    redRpPmf: prediction.redRpPmf ? roundPmf(prediction.redRpPmf) : undefined,
    blueRpPmf: prediction.blueRpPmf ? roundPmf(prediction.blueRpPmf) : undefined,
    matchOutcomePmf: prediction.matchOutcomePmf ? roundPmf(prediction.matchOutcomePmf) : undefined,
    redBonusRpPmf: prediction.redBonusRpPmf ? roundPmf(prediction.redBonusRpPmf) : undefined,
    blueBonusRpPmf: prediction.blueBonusRpPmf ? roundPmf(prediction.blueBonusRpPmf) : undefined,
    ...eventMatchBonusRpFields(match.compLevel, prediction, lookups.actualBonusFlags),
    actualWinner: match.winner,
    actualRedScore: match.redScore,
    actualBlueScore: match.blueScore,
    ...(coldStart === true ? { coldStart: true as const } : {}),
    // A `null` RP never becomes `0`: `0` is a claim about standing that gets summed.
    actualRedRp: toIntegerRpOrNull(match.redRpEarned),
    actualBlueRp: toIntegerRpOrNull(match.blueRpEarned),
    ...(lookups.video !== undefined ? { video: lookups.video } : {}),
  };
}

/** One played `TeamSeasonArtifact` match row. */
export function teamSeasonPlayedRow(
  record: PublishedPlayedRowRecord,
  stamps: TeamSeasonRowStamps,
  actualBonusFlags: ActualBonusFlags | null | undefined
) {
  const { match, coldStart } = record;
  return {
    ...teamSeasonMatchRow(record, stamps),
    actualWinner: match.winner,
    actualRedScore: match.redScore,
    actualBlueScore: match.blueScore,
    ...(coldStart === true ? { coldStart: true as const } : {}),
    actualRedRp: toIntegerRpOrNull(match.redRpEarned),
    actualBlueRp: toIntegerRpOrNull(match.blueRpEarned),
    // Arrays are copied, and gated on comp level.
    ...(isBonusRpCompLevel(match.compLevel) && actualBonusFlags !== undefined
      ? { actualRedBonusRp: actualBonusFlags === null ? null : [...actualBonusFlags.red], actualBlueBonusRp: actualBonusFlags === null ? null : [...actualBonusFlags.blue] }
      : {}),
  };
}

/** One `EventArtifact.upcoming` row, before schema parse. */
export function eventUpcomingRow(record: PublishedRowRecord, sortTime: number | undefined) {
  const { match, prediction, matchBand } = record;
  return {
    matchKey: match.matchKey,
    compLevel: match.compLevel,
    setNumber: match.setNumber,
    matchNumber: match.matchNumber,
    sortTime,
    redTeams: [...match.redTeams],
    blueTeams: [...match.blueTeams],
    predictedWinner: prediction.winner,
    pRedWin: roundProbability(prediction.pRedWin),
    predictedRedScore: roundMetric(prediction.redScore),
    predictedBlueScore: roundMetric(prediction.blueScore),
    redScoreVarianceOwn:
      prediction.redScoreVarianceOwn !== undefined ? roundTo(prediction.redScoreVarianceOwn, ROUNDING_RULE.variance) : undefined,
    blueScoreVarianceOwn:
      prediction.blueScoreVarianceOwn !== undefined ? roundTo(prediction.blueScoreVarianceOwn, ROUNDING_RULE.variance) : undefined,
    ...matchBandFields(matchBand),
    redRpPmf: prediction.redRpPmf ? roundPmf(prediction.redRpPmf) : undefined,
    blueRpPmf: prediction.blueRpPmf ? roundPmf(prediction.blueRpPmf) : undefined,
    matchOutcomePmf: prediction.matchOutcomePmf ? roundPmf(prediction.matchOutcomePmf) : undefined,
    redBonusRpPmf: prediction.redBonusRpPmf ? roundPmf(prediction.redBonusRpPmf) : undefined,
    blueBonusRpPmf: prediction.blueBonusRpPmf ? roundPmf(prediction.blueBonusRpPmf) : undefined,
    ...eventMatchBonusRpFields(match.compLevel, prediction, undefined),
  };
}

/** Stamps and lookups a team season row carries. */
export interface TeamSeasonRowStamps {
  readonly season: number;
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  /** `undefined` leaves the key absent. */
  readonly sortTime: number | undefined;
  /** YouTube video key; spread only when defined. */
  readonly video: string | undefined;
}

/** The fields every team season match row carries, played or upcoming. */
export function teamSeasonMatchRow(record: PublishedRowRecord, stamps: TeamSeasonRowStamps) {
  const { match, prediction } = record;
  const sortTime = stamps.sortTime;
  return {
    matchKey: match.matchKey,
    season: stamps.season,
    eventKey: match.eventKey,
    compLevel: match.compLevel,
    algorithmId: stamps.algorithmId,
    algorithmVersion: stamps.algorithmVersion,
    predictedWinner: prediction.winner,
    pRedWin: roundProbability(prediction.pRedWin),
    predictedRedScore: roundMetric(prediction.redScore),
    predictedBlueScore: roundMetric(prediction.blueScore),
    variance: prediction.variance !== undefined ? roundTo(prediction.variance, ROUNDING_RULE.variance) : undefined,
    redScoreVarianceOwn:
      prediction.redScoreVarianceOwn !== undefined ? roundTo(prediction.redScoreVarianceOwn, ROUNDING_RULE.variance) : undefined,
    blueScoreVarianceOwn:
      prediction.blueScoreVarianceOwn !== undefined ? roundTo(prediction.blueScoreVarianceOwn, ROUNDING_RULE.variance) : undefined,
    ...matchBandFields(record.matchBand),
    redRpPmf: prediction.redRpPmf ? roundPmf(prediction.redRpPmf) : undefined,
    blueRpPmf: prediction.blueRpPmf ? roundPmf(prediction.blueRpPmf) : undefined,
    // Published so the client need not parse the matchKey.
    setNumber: match.setNumber,
    matchNumber: match.matchNumber,
    sortTime,
    redTeams: [...match.redTeams],
    blueTeams: [...match.blueTeams],
    // Per bonus marginals are independent, so round each, never `roundPmf`. A playoff row gets neither.
    ...(isBonusRpCompLevel(match.compLevel) && prediction.redBonusRp
      ? { redBonusRp: prediction.redBonusRp.map((p) => roundProbability(p)) }
      : {}),
    ...(isBonusRpCompLevel(match.compLevel) && prediction.blueBonusRp
      ? { blueBonusRp: prediction.blueBonusRp.map((p) => roundProbability(p)) }
      : {}),
    ...(stamps.video !== undefined ? { video: stamps.video } : {}),
  };
}
