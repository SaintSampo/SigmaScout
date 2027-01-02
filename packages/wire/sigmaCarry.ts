/**
 * The Sigma carry, the production model. `sigmaCarry: false` turns it off, for instruments only.
 *
 * 1. Carry. A season's Sigma accumulator starts from the previous season's, as it stood after that
 *    season's last official match. Volatility evidence and talent carry unchanged, because the
 *    accumulator ages evidence by the team's own matches, not the calendar. The bias term resets, since
 *    it measures a lag against a rating that was just re-baselined. The talent prior population starts
 *    from the previous season's own population, so residuals reach only one season forward.
 * 2. Rookie rule (`candidateRosterRatings`). Used by the presim sidecars and the district bake, never
 *    by an upcoming row, which keeps per alliance Sigma gating.
 *
 * It cannot move `pRedWin`, so winner accuracy and Brier cannot change. It stays walk forward.
 * Records: `docs/records/presim-bake-rp-filler-refuses.md`, `docs/models/rp-cold-prior-prereg.md`.
 */
import type { SigmaBelief, SigmaPopulation } from "./sigmaScore.js";

/** What one season hands the next when the carry is on. */
export interface SigmaSeasonCarry {
  readonly beliefs: ReadonlyMap<string, SigmaBelief>;
  readonly population: SigmaPopulation;
}

/** The population a season with nothing carried in starts from. */
export const ZERO_SIGMA_POPULATION: SigmaPopulation = Object.freeze({ sumSquares: 0, talentSquares: 0, count: 0 });

/** The beliefs as they cross a season boundary: bias reset, the rest unchanged. Returns copies. */
export function acrossSigmaBoundary(beliefs: ReadonlyMap<string, SigmaBelief>): Map<string, SigmaBelief> {
  const out = new Map<string, SigmaBelief>();
  for (const [teamKey, belief] of beliefs) {
    out.set(teamKey, {
      meanWeight: 0,
      mean: 0,
      varWeight: belief.varWeight,
      sumSquares: belief.sumSquares,
      talent: belief.talent,
    });
  }
  return out;
}

/**
 * The population a season folded itself: at the carry instant minus what it started with. A season
 * that folded nothing (2021) passes its carried population through, so a gap never resets the prior.
 */
export function seasonOwnPopulation(atCarry: SigmaPopulation, carriedIn: SigmaPopulation): SigmaPopulation {
  const count = atCarry.count - carriedIn.count;
  if (count <= 0) return { ...carriedIn };
  return {
    sumSquares: atCarry.sumSquares - carriedIn.sumSquares,
    talentSquares: atCarry.talentSquares - carriedIn.talentSquares,
    count,
  };
}

/** One roster team under the rookie rule. */
export interface CandidateRosterRating {
  /** The algorithm's published total, or its unseen-team total when it holds no state for this team. `undefined` only when neither exists. */
  readonly total: number | undefined;
  /** The layer's Sigma Score, or the prior-only Sigma at `total` when the layer holds no belief. `undefined` only when neither exists. */
  readonly sigma: number | undefined;
  /** True when `total` is the unseen-team total (a rookie, to the algorithm). */
  readonly unseenByAlgorithm: boolean;
  /** True when `sigma` is the prior-only reading rather than a belief. */
  readonly priorOnlySigma: boolean;
}

export interface CandidateRosterRatingsInput {
  readonly roster: readonly string[];
  /** The algorithm's published totals for the roster (`teamMetrics`); a team it holds no state for is absent. */
  readonly totalByTeam: ReadonlyMap<string, number>;
  /** `unseenTeamMetrics`' total at the same instant, or `undefined` when the algorithm exposes none. */
  readonly unseenTotal: number | undefined;
  /** The layer's Sigma Scores (`sigmaScoreByTeam()`). */
  readonly sigmaByTeam: ReadonlyMap<string, number>;
  /** The layer's prior-only Sigma at a talent (`sigmaPriorAtTalent`). */
  readonly priorSigmaAtTalent: (talent: number) => number | undefined;
}

/** The rookie rule's rating for every roster team. A non finite total counts as absent. */
export function candidateRosterRatings(input: CandidateRosterRatingsInput): ReadonlyMap<string, CandidateRosterRating> {
  const out = new Map<string, CandidateRosterRating>();
  for (const teamKey of input.roster) {
    const published = input.totalByTeam.get(teamKey);
    const hasPublished = published !== undefined && Number.isFinite(published);
    const unseen = input.unseenTotal !== undefined && Number.isFinite(input.unseenTotal) ? input.unseenTotal : undefined;
    const total = hasPublished ? published : unseen;
    const belief = input.sigmaByTeam.get(teamKey);
    let sigma: number | undefined = belief;
    let priorOnlySigma = false;
    if (belief === undefined && total !== undefined) {
      const prior = input.priorSigmaAtTalent(total);
      if (prior !== undefined && Number.isFinite(prior)) {
        sigma = prior;
        priorOnlySigma = true;
      }
    }
    out.set(teamKey, { total, sigma, unseenByAlgorithm: !hasPublished && total !== undefined, priorOnlySigma });
  }
  return out;
}

/** The Sigma map `makeRankingPointFiller` reads under the rookie rule: roster teams with a Sigma. */
export function candidateSigmaMap(ratings: ReadonlyMap<string, CandidateRosterRating>): Map<string, number> {
  const map = new Map<string, number>();
  for (const [teamKey, rating] of ratings) if (rating.sigma !== undefined) map.set(teamKey, rating.sigma);
  return map;
}
