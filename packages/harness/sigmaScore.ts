/**
 * Sigma Score: how widely a robot's contribution may vary in its next match.
 * A Bayesian estimate with a talent scaled prior. SPR only.
 *
 * Two half lives on purpose. `meanHalfLife` (the team's level) is slow and
 * `varHalfLife` (volatility) is fast. With one shared half life, a robot that
 * breaks has its new level absorbed by the mean and never reads as volatile.
 *
 * Inverse gamma prior on the variance, so two near identical results do not
 * read as perfect consistency:
 *
 *     prior      sigma^2 ~ InvGamma(a0, b0),  a0 = priorObs/2,
 *                                             b0 = (a0 - 1) * priorSigma^2
 *     posterior  a = a0 + W/2,   b = b0 + S/2
 *     report     Sigma = sqrt( b / (a - 1) )
 *
 * `W` is the recency weighted observation count and `S` the recency weighted
 * sum of squared residuals about the mean. `b/(a-1)` is the posterior
 * predictive variance. It needs `a > 1`, hence `priorObs > 2`.
 *
 * Stronger robots have more points to vary by, so the prior scales with talent:
 * `priorSigma = priorK * max(talent, TALENT_FLOOR)`, where
 * `priorK = sqrt(sum residual^2 / sum talent^2)` over the population so far.
 * The floor exists because OPR can be zero or negative.
 */

/** The metric key Sigma Score is published under. The web shows Sigma exactly when a row has it. */
export const SIGMA_METRIC_KEY = "sigma";

/** The algorithms that publish Sigma Score. SPR only: it does worse on EPA. */
export const SIGMA_SCORE_ALGORITHM_IDS: ReadonlySet<string> = new Set(["spr"]);

export function usesSigmaScore(algorithmId: string): boolean {
  return SIGMA_SCORE_ALGORITHM_IDS.has(algorithmId);
}

/**
 * Who prices each algorithm's ranking point odds. `"sigma-layer"`: the
 * SigmaScout layer, from scores and per robot variance. `"algorithm"`: its own
 * `predict`. Absent from the map: no odds (OPR).
 */
export const RANKING_POINT_SOURCES: Readonly<Record<string, "sigma-layer" | "algorithm">> = {
  spr: "sigma-layer",
  epa: "algorithm",
};

/** Whether this algorithm publishes ranking point odds at all, whoever prices them. */
export function publishesRankingPoints(algorithmId: string): boolean {
  return Object.prototype.hasOwnProperty.call(RANKING_POINT_SOURCES, algorithmId);
}

/** Whether the SigmaScout layer prices this algorithm's ranking point odds. Gate the layer's RP machinery on this. */
export function layerPricesRankingPoints(algorithmId: string): boolean {
  return RANKING_POINT_SOURCES[algorithmId] === "sigma-layer";
}

/**
 * One alliance's score variance: the sum of its roster's squared Sigma Scores.
 * `undefined` if any member is missing, because a partial sum gives a band that
 * is too narrow yet looks confident. `bandVarianceFor` differs: it uses priors.
 */
export function allianceSigmaBandVariance(
  roster: readonly string[],
  sigmaByTeam: ReadonlyMap<string, number>
): number | undefined {
  if (roster.length === 0) return undefined;
  let variance = 0;
  for (const teamKey of roster) {
    const sigma = sigmaByTeam.get(teamKey);
    if (sigma === undefined) return undefined;
    variance += sigma * sigma;
  }
  return variance;
}

/**
 * The published Match Band variance for one alliance, shared by the offline
 * publisher, the Worker and the methodology page.
 *
 * Sigma folds each robot's even share of the miss, so the summed variance is
 * about `Var(alliance) / rosterSize`. Multiplying by `rosterSize` undoes that.
 *
 * Display only. Win and tie odds keep the uncorrected variance: red and blue
 * misses are correlated, so widening it worsens Brier.
 */
export function sigmaMatchBandVariance(rosterSize: number, winOddsVariance: number | undefined): number | undefined {
  if (winOddsVariance === undefined) return undefined;
  if (!Number.isFinite(rosterSize) || !Number.isFinite(winOddsVariance)) return undefined;
  if (rosterSize < 1) return undefined;
  return rosterSize * winOddsVariance;
}

import { isFullyDemoAlliance } from "../core/algorithms/demoTeams.js";
import { foldsIntoRatings } from "../core/algorithms/eventTypes.js";
import { isFullyDqZeroScoreAlliance } from "../core/algorithms/dq.js";

/** Floor on a team's talent before it scales the prior. OPR can be <= 0. */
export const TALENT_FLOOR = 1;

/** `priorK` before any evidence exists. Deliberately not fitted. */
export const INITIAL_PRIOR_K = 0.5;

/**
 * The part of a match that `foldMatch` needs. The DQ fields are required so a
 * caller cannot silently fold a carded zero (see `dq.ts`).
 */
export interface SigmaFoldMatch {
  readonly redTeams: readonly string[];
  readonly redScore: number;
  readonly redDqs: readonly string[];
  readonly blueTeams: readonly string[];
  readonly blueScore: number;
  readonly blueDqs: readonly string[];
  /** TBA `event_type`. Week 0 never folds. Required, so no caller can omit it. */
  readonly eventType: number;
}

/** Bounds on the talent scaled prior, as multiples of the population's RMS residual. */
export const PRIOR_SIGMA_MIN_RATIO = 0.25;
export const PRIOR_SIGMA_MAX_RATIO = 4;

/** Population observations needed before the prior scales with talent. */
export const MIN_POPULATION_FOR_TALENT_PRIOR = 200;

export interface SigmaScoreOptions {
  /** Half life, in the team's own matches, of the mean that residuals are taken about. Slow. */
  readonly meanHalfLife: number;
  /** Half life of the volatility evidence. Fast. */
  readonly varHalfLife: number;
  /** Prior strength in pseudo observations. Must exceed 2. */
  readonly priorObs: number;
}

export const DEFAULT_SIGMA_SCORE_OPTIONS: SigmaScoreOptions = {
  meanHalfLife: 18,
  varHalfLife: 6,
  priorObs: 4,
};

/** Read for an unseen team. Frozen, so writing to it fails loudly. */
const UNSEEN_BELIEF: SigmaBelief = Object.freeze({
  meanWeight: 0,
  mean: 0,
  varWeight: 0,
  sumSquares: 0,
  talent: TALENT_FLOOR,
});

/** Population statistics behind the talent prior. Persisted so a resumed accumulator computes the same prior. */
export interface SigmaPopulation {
  sumSquares: number;
  talentSquares: number;
  count: number;
}

/** One team's running state. */
export interface SigmaBelief {
  /** Recency weighted observation count for the mean. */
  meanWeight: number;
  /** Recency weighted mean deviation (the bias term). */
  mean: number;
  /** Recency weighted observation count for volatility. */
  varWeight: number;
  /** Recency weighted sum of squared residuals about `mean`. */
  sumSquares: number;
  /** Latest talent reading, used for the prior. */
  talent: number;
}

function decayFor(halfLife: number): number {
  return 0.5 ** (1 / halfLife);
}

/**
 * Walk forward accumulator. Per match, in time order: `observeTalent`, read
 * `sigmaFor`, and only then fold.
 */
export class SigmaScoreAccumulator {
  readonly #options: SigmaScoreOptions;
  readonly #meanDecay: number;
  readonly #varDecay: number;
  readonly #beliefs = new Map<string, SigmaBelief>();

  /** Population sums behind `priorK`, from folded matches only. */
  #populationSumSquares = 0;
  #populationTalentSquares = 0;
  #populationCount = 0;

  constructor(options: Partial<SigmaScoreOptions> = {}) {
    const merged = { ...DEFAULT_SIGMA_SCORE_OPTIONS, ...options };
    if (!(merged.priorObs > 2)) {
      throw new Error(
        `SigmaScoreAccumulator: priorObs must exceed 2 so the posterior predictive variance exists, got ${merged.priorObs}`
      );
    }
    if (!(merged.meanHalfLife > 0) || !(merged.varHalfLife > 0)) {
      throw new Error(
        `SigmaScoreAccumulator: half-lives must be positive, got mean=${merged.meanHalfLife} var=${merged.varHalfLife}`
      );
    }
    this.#options = merged;
    this.#meanDecay = decayFor(merged.meanHalfLife);
    this.#varDecay = decayFor(merged.varHalfLife);
  }

  /**
   * A belief without creating one. A read that inserts would make results depend
   * on read order, since `scoreByTeam()` iterates the stored keys.
   */
  #readBelief(teamKey: string): SigmaBelief {
    return this.#beliefs.get(teamKey) ?? UNSEEN_BELIEF;
  }

  /** Creates the belief if absent. Write paths only. */
  #mutableBelief(teamKey: string): SigmaBelief {
    let belief = this.#beliefs.get(teamKey);
    if (belief === undefined) {
      belief = { meanWeight: 0, mean: 0, varWeight: 0, sumSquares: 0, talent: TALENT_FLOOR };
      this.#beliefs.set(teamKey, belief);
    }
    return belief;
  }

  /**
   * Call before folding the match the talent was read from. A non finite value
   * is ignored so NaN never reaches later priors.
   */
  observeTalent(teamKey: string, talent: number): void {
    if (!Number.isFinite(talent)) return;
    this.#mutableBelief(teamKey).talent = talent;
  }

  /** The population's residual to talent ratio. */
  priorK(): number {
    if (this.#populationCount === 0 || this.#populationTalentSquares <= 0) return INITIAL_PRIOR_K;
    return Math.sqrt(this.#populationSumSquares / this.#populationTalentSquares);
  }

  /** The population's RMS residual. */
  populationSigma(): number {
    if (this.#populationCount === 0) return INITIAL_PRIOR_K;
    return Math.sqrt(this.#populationSumSquares / this.#populationCount);
  }

  /** The prior spread for one team. */
  priorSigmaFor(teamKey: string): number {
    return this.priorSigmaAtTalent(this.#readBelief(teamKey).talent);
  }

  /** The prior spread for this talent. With no evidence, `sigmaFor` returns exactly this. */
  priorSigmaAtTalent(rawTalent: number): number {
    const populationSigma = this.populationSigma();

    // Both `priorK` and the clamp need enough population to mean anything.
    if (this.#populationCount < MIN_POPULATION_FOR_TALENT_PRIOR) return populationSigma;

    const talent = Math.max(rawTalent, TALENT_FLOOR);
    const scaled = this.priorK() * talent;

    // Clamp: early on ratings are near zero while residuals are full sized, so
    // `priorK` spikes and an early OPR rating could claim a huge spread.
    return Math.min(Math.max(scaled, PRIOR_SIGMA_MIN_RATIO * populationSigma), PRIOR_SIGMA_MAX_RATIO * populationSigma);
  }

  /** Sigma Score from everything folded so far. An unseen team gets its prior, so every match can carry a band. */
  sigmaFor(teamKey: string): number {
    const belief = this.#readBelief(teamKey);
    const priorSigma = this.priorSigmaFor(teamKey);
    const alpha0 = this.#options.priorObs / 2;

    // (alpha0 - 1), not alpha0: the prior only reading is then exactly
    // priorSigma, so `priorObs` sets shrinkage without moving the level.
    const beta0 = (alpha0 - 1) * priorSigma * priorSigma;

    const alpha = alpha0 + belief.varWeight / 2;
    const beta = beta0 + belief.sumSquares / 2;
    // alpha > 1 because priorObs > 2.
    return Math.sqrt(beta / (alpha - 1));
  }

  /** This team's bias term. */
  biasFor(teamKey: string): number {
    return this.#readBelief(teamKey).mean;
  }

  /**
   * Resumes from persisted beliefs (copied). The Worker must continue the
   * season long state. Without `population` the prior is flat, so the same
   * beliefs would give different numbers.
   */
  static fromBeliefs(
    beliefs: ReadonlyMap<string, SigmaBelief>,
    population: SigmaPopulation | undefined,
    options: Partial<SigmaScoreOptions> = {}
  ): SigmaScoreAccumulator {
    const accumulator = new SigmaScoreAccumulator(options);
    for (const [teamKey, belief] of beliefs) accumulator.#beliefs.set(teamKey, { ...belief });
    if (population !== undefined) {
      accumulator.#populationSumSquares = population.sumSquares;
      accumulator.#populationTalentSquares = population.talentSquares;
      accumulator.#populationCount = population.count;
    }
    return accumulator;
  }

  /** Every team's raw running state, for persistence. */
  beliefsByTeam(): ReadonlyMap<string, SigmaBelief> {
    return new Map([...this.#beliefs].map(([teamKey, belief]) => [teamKey, { ...belief }]));
  }

  /** A copy of one team's raw state, or `undefined`. Never creates a belief. */
  beliefFor(teamKey: string): SigmaBelief | undefined {
    const belief = this.#beliefs.get(teamKey);
    return belief === undefined ? undefined : { ...belief };
  }

  /** The population statistics, for persistence in the league row. */
  population(): SigmaPopulation {
    return {
      sumSquares: this.#populationSumSquares,
      talentSquares: this.#populationTalentSquares,
      count: this.#populationCount,
    };
  }

  /** Every team this accumulator has seen, with its current Sigma Score. */
  scoreByTeam(): ReadonlyMap<string, number> {
    const scores = new Map<string, number>();
    for (const teamKey of this.#beliefs.keys()) scores.set(teamKey, this.sigmaFor(teamKey));
    return scores;
  }

  /** `scoreByTeam()` restricted to `teamKeys`. A team with no belief is absent. */
  scoreFor(teamKeys: Iterable<string>): ReadonlyMap<string, number> {
    const scores = new Map<string, number>();
    for (const teamKey of teamKeys) {
      if (this.#beliefs.has(teamKey)) scores.set(teamKey, this.sigmaFor(teamKey));
    }
    return scores;
  }

  /**
   * One alliance's win odds variance. Undefined only for an empty roster: a
   * member with no history contributes its prior.
   */
  bandVarianceFor(roster: readonly string[]): number | undefined {
    if (roster.length === 0) return undefined;
    let variance = 0;
    for (const teamKey of roster) {
      const sigma = this.sigmaFor(teamKey);
      variance += sigma * sigma;
    }
    return variance;
  }

  /**
   * Folds a whole match. A fully demo alliance means nothing folds. A fully
   * DQ'd alliance that scored zero skips its own fold only (a card says nothing
   * about the robots). The rules live here so offline and live cannot drift.
   */
  foldMatch(match: SigmaFoldMatch, prediction: { readonly redScore: number; readonly blueScore: number }): void {
    // Week 0 is predicted, never folded.
    if (!foldsIntoRatings(match.eventType)) return;
    if (isFullyDemoAlliance(match.redTeams) || isFullyDemoAlliance(match.blueTeams)) return;
    if (!isFullyDqZeroScoreAlliance(match.redTeams, match.redDqs, match.redScore)) {
      this.foldAlliance(match.redTeams, match.redScore, prediction.redScore);
    }
    if (!isFullyDqZeroScoreAlliance(match.blueTeams, match.blueDqs, match.blueScore)) {
      this.foldAlliance(match.blueTeams, match.blueScore, prediction.blueScore);
    }
  }

  /** Folds one alliance's even split deviation into each of its teams. */
  foldAlliance(roster: readonly string[], actualScore: number, predictedScore: number): void {
    if (roster.length === 0) return;
    if (!Number.isFinite(actualScore) || !Number.isFinite(predictedScore)) return;
    const deviation = (actualScore - predictedScore) / roster.length;
    for (const teamKey of roster) this.fold(teamKey, deviation);
  }

  /**
   * The residual is taken before the mean absorbs this observation, so a robot
   * that just broke registers against where it used to be.
   */
  fold(teamKey: string, deviation: number): void {
    if (!Number.isFinite(deviation)) return;
    const belief = this.#mutableBelief(teamKey);

    const residual = deviation - belief.mean;

    // Volatility: decay, then add.
    belief.varWeight = this.#varDecay * belief.varWeight + 1;
    belief.sumSquares = this.#varDecay * belief.sumSquares + residual * residual;

    // The mean moves on its own slower clock.
    belief.meanWeight = this.#meanDecay * belief.meanWeight + 1;
    belief.mean = belief.mean + (deviation - belief.mean) / belief.meanWeight;

    // Population evidence for the prior, from the same residual.
    const talent = Math.max(belief.talent, TALENT_FLOOR);
    this.#populationSumSquares += residual * residual;
    this.#populationTalentSquares += talent * talent;
    this.#populationCount += 1;
  }
}
