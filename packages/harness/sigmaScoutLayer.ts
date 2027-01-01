/**
 * The SigmaScout layer: features computed from predicted and actual scores on
 * top of an algorithm (Sigma Score, Match Band, ranking point odds). No
 * algorithm may import them. EPA prices its own RP and this layer passes that
 * through.
 *
 * Keep all per match math for these here: a second write path in a caller can
 * drop a field. Predict before update: `foldPlayed` reads the band and pmf
 * first, then folds. Use one instance per algorithm, fed in time order.
 */

import type { CompLevel, MatchResult, Prediction, UpcomingMatch } from "../core/algorithms/types.js";
import { foldsIntoRatings, isOfficialEventType } from "../core/algorithms/eventTypes.js";
import { acrossSigmaBoundary, seasonOwnPopulation, ZERO_SIGMA_POPULATION, type SigmaSeasonCarry } from "../wire/sigmaCarry.js";
import type { PredictionRecord } from "./replay.js";
import type { RpRuleModule } from "../core/rankingPoints/constants.js";
import { isRpEligibleEventType } from "../core/rankingPoints/constants.js";
import { RpMomentsAccumulator, type RpPopulationState, type RpTeamBeliefs } from "../core/rankingPoints/empiricalMoments.js";
import { RpMeanShiftAccumulator, rosterIsFullyWarm, type RpMeanShiftState } from "../core/rankingPoints/meanShift.js";
import {
  analyticRpPmf,
  emptyMarginalResolutionTally,
  type MarginalResolutionTally,
} from "../core/rankingPoints/analyticPmf.js";
import {
  allianceSigmaBandVariance,
  layerPricesRankingPoints,
  SigmaScoreAccumulator,
  sigmaMatchBandVariance,
  usesSigmaScore,
  type SigmaBelief,
  type SigmaPopulation,
} from "../wire/sigmaScore.js";

/**
 * A scheduled match with its layer fields. Same shape as publish.ts's
 * `UpcomingPredictionRecord`, declared here to avoid depending on the CLI.
 */
export interface UpcomingLayerRecord {
  readonly match: UpcomingMatch;
  readonly prediction: Prediction;
  /** The display band, never the win odds variance. */
  readonly matchBand?: { red?: number; blue?: number };
}

/** `rpColdPrior` defaults on. `sigmaCarry` does nothing when absent. */
export interface SigmaScoutLayerOptions {
  /**
   * The Sigma carry (`sigmaCarry.ts`). When present, Sigma starts from `from`
   * (`undefined` for a cold start) and `sigmaCarryOut()` gives the next season
   * its start. Only a season loop holds the previous carry, so it is opt in here.
   */
  readonly sigmaCarry?: { readonly from: SigmaSeasonCarry | undefined };
  /**
   * RP cold team prior: a team with no belief is priced from the season's league
   * summary. On unless `false`, which exists for comparison measurements. See
   * `docs/models/rp-cold-prior-prereg.md`.
   */
  readonly rpColdPrior?: boolean;
}

/** One algorithm's layer state for one season. Drive it with `foldPlayed` in time order. */
export class SigmaScoutLayer {
  /** Only for Sigma algorithms. */
  readonly #sigma: SigmaScoreAccumulator | undefined;
  /** Carry is on and this layer has Sigma. */
  readonly #sigmaCarryOn: boolean;
  /** Population this season started from, subtracted to find its own folds. */
  readonly #sigmaCarriedInPopulation: SigmaPopulation;
  #sawOfficialMatch = false;
  /** No non official fold since the last official match. */
  #liveAtLastOfficial = false;
  /** Carry snapshot taken before the first non official fold after an official match. */
  #officialCheckpoint: SigmaSeasonCarry | undefined;
  readonly #rp: RpMomentsAccumulator | undefined;
  readonly #ruleModule: RpRuleModule | undefined;
  /** How often an RP marginal fit fell back from its declared family. In memory only. */
  readonly #rpMarginalResolutionTally: MarginalResolutionTally = emptyMarginalResolutionTally();
  readonly #rpMeanShift: RpMeanShiftAccumulator | undefined;

  /**
   * `ruleModule` is `undefined` for a season without RP rules (bands still
   * work). `algorithmId` turns features on; with none the layer produces nothing.
   */
  constructor(ruleModule: RpRuleModule | undefined, algorithmId?: string, options?: SigmaScoutLayerOptions) {
    const rankingPoints = algorithmId !== undefined && layerPricesRankingPoints(algorithmId);
    this.#ruleModule = rankingPoints ? ruleModule : undefined;
    this.#rp =
      rankingPoints && ruleModule !== undefined
        ? options?.rpColdPrior === false
          ? new RpMomentsAccumulator(ruleModule)
          : new RpMomentsAccumulator(ruleModule, { rpColdPrior: true })
        : undefined;
    this.#rpMeanShift = rankingPoints && ruleModule !== undefined ? new RpMeanShiftAccumulator(ruleModule) : undefined;
    const sigma = algorithmId !== undefined && usesSigmaScore(algorithmId);
    const carryFrom = options?.sigmaCarry?.from;
    // Resume through `fromBeliefs`, so a seed is read the same way a live tick reads it.
    this.#sigma = !sigma
      ? undefined
      : carryFrom !== undefined
        ? SigmaScoreAccumulator.fromBeliefs(carryFrom.beliefs, carryFrom.population)
        : new SigmaScoreAccumulator();
    this.#sigmaCarryOn = sigma && options?.sigmaCarry !== undefined;
    this.#sigmaCarriedInPopulation = carryFrom?.population ?? ZERO_SIGMA_POPULATION;
  }

  /**
   * The Sigma carry into the next season, as of the last official match (or the
   * end of the stream if there was none). `undefined` when the carry is off.
   */
  sigmaCarryOut(): SigmaSeasonCarry | undefined {
    if (!this.#sigmaCarryOn) return undefined;
    if (this.#liveAtLastOfficial || !this.#sawOfficialMatch) return this.#takeSigmaCarry();
    return this.#officialCheckpoint;
  }

  #takeSigmaCarry(): SigmaSeasonCarry {
    const sigma = this.#sigma!;
    return {
      beliefs: acrossSigmaBoundary(sigma.beliefsByTeam()),
      population: seasonOwnPopulation(sigma.population(), this.#sigmaCarriedInPopulation),
    };
  }

  /** `SigmaScoreAccumulator.priorSigmaAtTalent`, or `undefined` for a non Sigma layer. */
  sigmaPriorAtTalent(talent: number): number | undefined {
    return this.#sigma?.priorSigmaAtTalent(talent);
  }

  /** A snapshot of the mean shift state, or `undefined` without ranking points. */
  rpMeanShiftState(): RpMeanShiftState | undefined {
    return this.#rpMeanShift?.toState();
  }

  /** A snapshot of the cold prior's population summary for the league row, or `undefined`. */
  rpPopulationState(): RpPopulationState | undefined {
    return this.#rp?.populationState();
  }

  /** A copy of the fallback tally. */
  get rpMarginalResolutionTally(): MarginalResolutionTally {
    return { ...this.#rpMarginalResolutionTally };
  }

  get usesSigma(): boolean {
    return this.#sigma !== undefined;
  }

  /** Scores every team, so never call it per match. */
  sigmaScoreByTeam(): ReadonlyMap<string, number> {
    if (this.#sigma === undefined) return new Map();
    return this.#sigma.scoreByTeam();
  }

  /**
   * One team's Sigma Score, read only: creating a belief would make results
   * depend on read order. After `foldPlayed` it is the "after this match" figure.
   */
  sigmaFor(teamKey: string): number | undefined {
    return this.#sigma?.sigmaFor(teamKey);
  }

  /** `sigmaScoreByTeam()` for the listed teams only. Unseen teams are absent. */
  sigmaScoresFor(teamKeys: Iterable<string>): ReadonlyMap<string, number> {
    return this.#sigma?.scoreFor(teamKeys) ?? new Map();
  }

  /** Win odds variance from history so far. */
  #bandVarianceFor(roster: readonly string[]): number | undefined {
    return this.#sigma?.bandVarianceFor(roster);
  }

  /**
   * Raw RP state for the Worker's D1 seed. Keep every team, even with one
   * observation, or its first live match differs from the offline publisher.
   */
  rpVariableBeliefs(): ReadonlyMap<string, RpTeamBeliefs> {
    return this.#rp?.beliefsByTeam() ?? new Map();
  }

  /**
   * Raw Sigma state for the Worker's D1 seed, so live bands continue the
   * season's history instead of restarting from one event.
   */
  sigmaBeliefs(): ReadonlyMap<string, SigmaBelief> {
    return this.#sigma?.beliefsByTeam() ?? new Map();
  }

  /** A copy of one team's raw Sigma state, or `undefined`. */
  sigmaBeliefFor(teamKey: string): SigmaBelief | undefined {
    return this.#sigma?.beliefFor(teamKey);
  }

  /** A copy of one team's raw RP state, or `undefined`. */
  rpBeliefsFor(teamKey: string): RpTeamBeliefs | undefined {
    return this.#rp?.beliefsFor(teamKey);
  }

  /**
   * Population statistics for the league row. `undefined`, not zeros, for a non
   * Sigma algorithm, so no seed claims a population it never folded.
   */
  sigmaPopulation(): SigmaPopulation | undefined {
    return this.#sigma?.population();
  }

  get rpAccumulator(): RpMomentsAccumulator | undefined {
    return this.#rp;
  }

  get ruleModule(): RpRuleModule | undefined {
    return this.#ruleModule;
  }

  /**
   * Attaches this match's layer fields, then folds it. Call once per played
   * match, in order. Event and team pages read the same record.
   */
  foldPlayed(
    match: MatchResult,
    prediction: Prediction,
    talentAfterMatch?: ReadonlyMap<string, number>
  ): PredictionRecord {
    const redBandVariance = this.#bandVarianceFor(match.redTeams);
    const blueBandVariance = this.#bandVarianceFor(match.blueTeams);
    // Week 0 is priced but never folded. `foldMatch` checks this itself; the
    // talent, mean shift and threshold folds below do not, so gate them here.
    const folds = foldsIntoRatings(match.eventType);
    // The next season carries from the state at the last official match. Snapshot
    // it before an offseason match moves it.
    const official = isOfficialEventType(match.eventType);
    if (this.#sigmaCarryOn && folds && !official && this.#liveAtLastOfficial) {
      this.#officialCheckpoint = this.#takeSigmaCarry();
      this.#liveAtLastOfficial = false;
    }
    this.#sigma?.foldMatch(match, prediction);
    // Talent comes from post match state, so apply it after the fold.
    if (folds && talentAfterMatch !== undefined && this.#sigma !== undefined) {
      for (const [teamKey, talent] of talentAfterMatch) this.#sigma.observeTalent(teamKey, talent);
    }
    if (this.#sigmaCarryOn && official) {
      this.#sawOfficialMatch = true;
      this.#liveAtLastOfficial = true;
      this.#officialCheckpoint = undefined;
    }

    // Win odds use the uncorrected variance.
    const derivedRp = this.#rpFieldsFor(match, prediction, redBandVariance, blueBandVariance);
    // Observe after this match's RP is read and before its thresholds fold, so
    // the residual is against the mean it was priced from.
    if (folds && this.#rp !== undefined) this.#rpMeanShift?.observeMatch(this.#rp, match);
    if (folds) this.#foldObservedThresholds(match);

    return {
      match,
      // An algorithm's own RP wins; the layer only fills the gap.
      prediction: prediction.redRpPmf !== undefined ? prediction : { ...prediction, ...derivedRp },
      ...this.#matchBandFields(match, redBandVariance, blueBandVariance),
    };
  }

  /** Display band from the two win odds variances. No `matchBand` key for a non Sigma layer. */
  #matchBandFields(
    match: { redTeams: readonly string[]; blueTeams: readonly string[] },
    redWinOddsVariance: number | undefined,
    blueWinOddsVariance: number | undefined
  ): { matchBand?: { red?: number; blue?: number } } {
    if (this.#sigma === undefined) return {};
    const red = sigmaMatchBandVariance(match.redTeams.length, redWinOddsVariance);
    const blue = sigmaMatchBandVariance(match.blueTeams.length, blueWinOddsVariance);
    if (red === undefined && blue === undefined) return {};
    return { matchBand: { ...(red !== undefined ? { red } : {}), ...(blue !== undefined ? { blue } : {}) } };
  }

  /** Attaches layer fields to an unplayed match without folding anything. */
  enrichUpcoming(match: UpcomingMatch, prediction: Prediction): UpcomingLayerRecord {
    const sigmaScoreByTeam = this.sigmaScoreByTeam();
    const red = allianceSigmaBandVariance(match.redTeams, sigmaScoreByTeam);
    const blue = allianceSigmaBandVariance(match.blueTeams, sigmaScoreByTeam);
    const upcomingRp =
      prediction.redRpPmf === undefined ? this.#rpFieldsFor(match, prediction, red, blue) : {};

    return {
      match,
      prediction: { ...prediction, ...upcomingRp },
      ...this.#matchBandFields(match, red, blue),
    };
  }

  /**
   * RP fields for one match, using the win odds variance (never the display
   * band). Empty when RP does not apply or a variance is missing.
   */
  #rpFieldsFor(
    match: { redTeams: readonly string[]; blueTeams: readonly string[]; eventType: number; matchKey: string; compLevel: CompLevel },
    prediction: Prediction,
    redBandVariance: number | undefined,
    blueBandVariance: number | undefined
  ): Partial<Prediction> {
    if (this.#rp === undefined || this.#ruleModule === undefined || this.#rpMeanShift === undefined) return {};
    if (!isRpEligibleEventType(match.eventType)) return {};
    if (redBandVariance === undefined || blueBandVariance === undefined) return {};

    const rp = this.#rp;
    const shift = this.#rpMeanShift;
    const red = rp.momentsFor(match.redTeams, prediction.redScore, redBandVariance);
    const blue = rp.momentsFor(match.blueTeams, prediction.blueScore, blueBandVariance);
    const pmf = analyticRpPmf({
      // Only a fully warm roster is shifted.
      red: shift.apply(red, rosterIsFullyWarm(rp, match.redTeams)),
      blue: shift.apply(blue, rosterIsFullyWarm(rp, match.blueTeams)),
      ruleModule: this.#ruleModule,
      eventType: match.eventType,
      compLevel: match.compLevel,
      tally: this.#rpMarginalResolutionTally,
      // The outcome split uses the published win probability.
      pRedWin: prediction.pRedWin,
    });

    // What the rank simulation's coupled draw needs. winRp and tieRp come from
    // the rule module. Absent as a set outside qualification.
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

  /** Folds this match's observed threshold variables into each alliance's teams. */
  #foldObservedThresholds(match: MatchResult): void {
    if (this.#rp === undefined || this.#ruleModule === undefined) return;
    if (!isRpEligibleEventType(match.eventType)) return;
    if (!match.hasScoreBreakdown || match.scoreBreakdownRaw === null) return;

    for (const side of ["red", "blue"] as const) {
      try {
        const parsed = this.#ruleModule.parse(JSON.parse(match.scoreBreakdownRaw), side, match.eventType);
        this.#rp.fold(side === "red" ? match.redTeams : match.blueTeams, parsed.thresholdVariables);
      } catch {
        // An unparseable breakdown contributes nothing rather than stopping the publish.
      }
    }
  }
}
