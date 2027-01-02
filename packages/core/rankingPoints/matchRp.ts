/**
 * One match's ranking point pricing and fold, shared by the offline replay
 * (`SigmaScoutLayer`) and the live Worker so the two cannot drift.
 */
import type { CompLevel, MatchResult, Prediction } from "../algorithms/types.js";
import { analyticRpPmf, type MarginalResolutionTally } from "./analyticPmf.js";
import { isRpEligibleEventType, type RpRuleModule } from "./constants.js";
import type { RpMomentsAccumulator } from "./empiricalMoments.js";
import { rosterIsFullyWarm, type RpMeanShiftAccumulator } from "./meanShift.js";

export interface MatchRpModel {
  readonly rp: RpMomentsAccumulator;
  readonly ruleModule: RpRuleModule;
  readonly meanShift: RpMeanShiftAccumulator;
  /** Counts marginal fits that fell back from their declared family. The replay keeps one; the Worker does not. */
  readonly tally?: MarginalResolutionTally;
}

export interface MatchRpView {
  readonly redTeams: readonly string[];
  readonly blueTeams: readonly string[];
  readonly eventType: number;
  readonly compLevel: CompLevel;
}

/**
 * RP fields for one match, from the win odds variances (never the display band). Empty when RP
 * does not apply or a variance is missing.
 */
export function matchRpFields(
  model: MatchRpModel,
  match: MatchRpView,
  prediction: Prediction,
  redBandVariance: number | undefined,
  blueBandVariance: number | undefined
): Partial<Prediction> {
  if (!isRpEligibleEventType(match.eventType)) return {};
  if (redBandVariance === undefined || blueBandVariance === undefined) return {};

  const { rp, meanShift } = model;
  const pmf = analyticRpPmf({
    // Only a fully warm roster is shifted.
    red: meanShift.apply(rp.momentsFor(match.redTeams, prediction.redScore, redBandVariance), rosterIsFullyWarm(rp, match.redTeams)),
    blue: meanShift.apply(rp.momentsFor(match.blueTeams, prediction.blueScore, blueBandVariance), rosterIsFullyWarm(rp, match.blueTeams)),
    ruleModule: model.ruleModule,
    eventType: match.eventType,
    compLevel: match.compLevel,
    ...(model.tally !== undefined ? { tally: model.tally } : {}),
    // The outcome split uses the published win probability.
    pRedWin: prediction.pRedWin,
  });

  // What the rank simulation's coupled draw needs. winRp and tieRp come from the rule module.
  // Absent as a set outside qualification.
  const decomposition: Partial<Prediction> =
    pmf.outcome !== undefined && pmf.redBonusPmf !== undefined && pmf.blueBonusPmf !== undefined
      ? {
          matchOutcomePmf: [pmf.outcome.pRedWin, pmf.outcome.pTie, pmf.outcome.pBlueWin],
          redOutcomeRp: [pmf.outcome.winRp, pmf.outcome.tieRp, 0],
          blueOutcomeRp: [0, pmf.outcome.tieRp, pmf.outcome.winRp],
          redBonusRpPmf: pmf.redBonusPmf,
          blueBonusRpPmf: pmf.blueBonusPmf,
        }
      : {};

  return {
    redRpPmf: pmf.redPmf,
    blueRpPmf: pmf.bluePmf,
    ...(pmf.redBonusProbabilities !== undefined ? { redBonusRp: pmf.redBonusProbabilities } : {}),
    ...(pmf.blueBonusProbabilities !== undefined ? { blueBonusRp: pmf.blueBonusProbabilities } : {}),
    ...decomposition,
  };
}

/** Each side's parsed bonus flags; a side whose breakdown would not parse is `undefined`. */
export interface ObservedBonusFlags {
  readonly red: Readonly<Record<string, boolean>> | undefined;
  readonly blue: Readonly<Record<string, boolean>> | undefined;
}

/**
 * Reads a played match's breakdown and, when `folds`, folds its threshold variables into each
 * alliance's teams. Returns the bonus flags, or `undefined` when the match has nothing to read.
 * An unparseable side contributes nothing and stops nothing.
 */
export function foldObservedRp(rp: RpMomentsAccumulator, ruleModule: RpRuleModule, match: MatchResult, folds: boolean): ObservedBonusFlags | undefined {
  if (!isRpEligibleEventType(match.eventType)) return undefined;
  if (!match.hasScoreBreakdown || match.scoreBreakdownRaw === null) return undefined;
  let red: Readonly<Record<string, boolean>> | undefined;
  let blue: Readonly<Record<string, boolean>> | undefined;
  for (const side of ["red", "blue"] as const) {
    try {
      const parsed = ruleModule.parse(JSON.parse(match.scoreBreakdownRaw), side, match.eventType);
      // Flags first, so a throwing fold cannot lose them. They publish even for a match that does not fold.
      if (side === "red") red = parsed.bonusFlags;
      else blue = parsed.bonusFlags;
      if (folds) rp.fold(side === "red" ? match.redTeams : match.blueTeams, parsed.thresholdVariables);
    } catch {
      // Skipped, not fatal.
    }
  }
  return { red, blue };
}
