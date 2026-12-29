/**
 * Scores predictions by algorithm, season and comp level view. Every excluded match is counted, so
 * the scored population is never narrowed silently.
 */
import type { CompLevel } from "../core/algorithms/types.js";
import { scoreSet, type MatchOutcome, type ScoredPrediction } from "../core/scoring/brier.js";
import { calibrationBins, type CalibrationBin } from "../core/scoring/calibration.js";
import { isValidPRedWin } from "../core/scoring/predictionValidity.js";

/** Distinct earlier seasons a season needs, within the run's own season set, to carry a headline claim. */
export const MIN_PRIOR_SEASONS_FOR_HEADLINE = 2;

/**
 * Whether `season` has enough distinct priors in `corpusSeasons`. Throws when `season` is not in
 * that set, so a typo gets no answer.
 */
export function isHeadlineEligible(season: number, corpusSeasons: readonly number[]): boolean {
  if (!corpusSeasons.includes(season)) {
    throw new Error(
      `isHeadlineEligible: season ${season} is not present in the declared corpusSeasons (${corpusSeasons.join(", ") || "none"}) — a caller must declare the full season set it is scoring against, never ask about an undeclared season.`
    );
  }
  const distinctPriors = new Set(corpusSeasons.filter((s) => s < season));
  return distinctPriors.size >= MIN_PRIOR_SEASONS_FOR_HEADLINE;
}

/** For callers that do not read `headlineEligible`: forces it to `false`. */
export const ELIGIBILITY_NOT_CLAIMED = "eligibility-not-claimed" as const;

/** How `aggregateScores` answers `headlineEligible`. */
export type HeadlineEligibility = "from-corpus-seasons" | typeof ELIGIBILITY_NOT_CLAIMED;

/** Every season is reported three ways. */
export type CompLevelView = "qualification" | "elimination" | "combined";

const COMP_LEVEL_VIEWS: readonly CompLevelView[] = ["qualification", "elimination", "combined"];

function matchesView(compLevel: CompLevel, view: CompLevelView): boolean {
  if (view === "combined") return true;
  if (view === "qualification") return compLevel === "qm";
  return compLevel !== "qm"; // elimination: ef, qf, sf, f
}

/** Reasons a candidate match is excluded from scoring entirely (never reaches `scoreSet`). */
export interface ExclusionCounts {
  /** Offseason matches. */
  offseason: number;
  /** A surrogate slot: the prediction is not a genuine rating. */
  surrogateAffected: number;
  /** No recorded outcome for this match. */
  missingResult: number;
  /** `pRedWin` fails `isValidPRedWin`. Bounded by the quarantine limits below. */
  quarantined: number;
  /**
   * All six robots are on their first ever match, so there was nothing to predict from. Unlike an
   * ordinary 0.5 (a no call, counted as a miss), these are excluded. Keyed on the flag, never the
   * probability.
   */
  coldStart: number;
}

/**
 * Without a bound, quarantine could drop the hard cases and publish a flattering Brier score. The run
 * throws past the absolute limit, or past the share limit once a slice reaches the population floor
 * (an elimination view is small enough that the absolute limit alone is too loose).
 */
export const QUARANTINE_ABSOLUTE_LIMIT = 25;
export const QUARANTINE_SHARE_LIMIT = 0.005;
export const QUARANTINE_SHARE_MIN_POPULATION = 200;

/** One prediction fed into aggregation. */
export interface HarnessPredictionInput {
  matchKey: string;
  season: number;
  /** Events are the resampling block for intervals (`eventBootstrap.ts`). Not read here. */
  eventKey: string;
  compLevel: CompLevel;
  algorithmId: string;
  pRedWin: number;
  predictedRedScore: number;
  predictedBlueScore: number;
  actualWinner: MatchOutcome | null;
  isOffseason: boolean;
  isSurrogateAffected: boolean;
  /** Stamped by `WalkForwardSimulator`. Required, so no producer can silently skip it. */
  isColdStart: boolean;
}

export interface ScoreSlice {
  algorithmId: string;
  season: number;
  /** See `isHeadlineEligible`. */
  headlineEligible: boolean;
  compLevelView: CompLevelView;
  brierScore: number | null;
  winnerAccuracy: number | null;
  /** The Brier population (includes ties and no calls). */
  scoredCount: number;
  tieCount: number;
  noCallCount: number;
  exclusionCounts: ExclusionCounts;
  /** `scoredCount` plus all exclusions. */
  candidateCount: number;
  calibrationBins: CalibrationBin[];
}

/** Exported so `score.test.ts` can pin the exact key set. */
export const EMPTY_EXCLUSIONS: ExclusionCounts = {
  offseason: 0,
  surrogateAffected: 0,
  missingResult: 0,
  quarantined: 0,
  coldStart: 0,
};

/**
 * `corpusSeasons` and `eligibility` are required on purpose. A caller that narrowed `predictions` to
 * one season would otherwise silently make every slice ineligible, or claim eligibility by omission.
 */
export interface AggregateScoresOptions {
  /** Every season this run has in play. */
  readonly corpusSeasons: readonly number[];
  readonly eligibility: HeadlineEligibility;
  readonly binCount?: number;
}

/** One slice per algorithm, season and comp level view. */
export function aggregateScores(
  predictions: readonly HarnessPredictionInput[],
  options: AggregateScoresOptions
): ScoreSlice[] {
  const { corpusSeasons, eligibility, binCount } = options;
  const algorithmIds = Array.from(new Set(predictions.map((p) => p.algorithmId))).sort();
  const seasons = Array.from(new Set(predictions.map((p) => p.season))).sort((a, b) => a - b);

  // Scoring an undeclared season must be loud.
  const corpusSeasonSet = new Set(corpusSeasons);
  const undeclaredSeasons = seasons.filter((s) => !corpusSeasonSet.has(s));
  if (undeclaredSeasons.length > 0) {
    throw new Error(
      `aggregateScores: predictions include season(s) ${undeclaredSeasons.join(", ")} not present in the declared ` +
        `corpusSeasons (${[...corpusSeasonSet].sort((a, b) => a - b).join(", ") || "none"}) — a caller must declare ` +
        `the full season set it is scoring against, never narrow it silently.`
    );
  }

  const slices: ScoreSlice[] = [];

  for (const algorithmId of algorithmIds) {
    const algorithmPredictions = predictions.filter((p) => p.algorithmId === algorithmId);

    for (const season of seasons) {
      const seasonPredictions = algorithmPredictions.filter((p) => p.season === season);
      if (seasonPredictions.length === 0) continue;

      for (const view of COMP_LEVEL_VIEWS) {
        const candidates = seasonPredictions.filter((p) => matchesView(p.compLevel, view));
        const exclusionCounts: ExclusionCounts = { ...EMPTY_EXCLUSIONS };
        const scorable: ScoredPrediction[] = [];

        for (const candidate of candidates) {
          if (candidate.isOffseason) {
            exclusionCounts.offseason += 1;
            continue;
          }
          if (candidate.isSurrogateAffected) {
            exclusionCounts.surrogateAffected += 1;
            continue;
          }
          // Order matters: an offseason or surrogate match is counted there, not here.
          if (candidate.isColdStart) {
            exclusionCounts.coldStart += 1;
            continue;
          }
          if (candidate.actualWinner === null) {
            exclusionCounts.missingResult += 1;
            continue;
          }
          if (!isValidPRedWin(candidate.pRedWin)) {
            exclusionCounts.quarantined += 1;
            continue;
          }
          scorable.push({ pRedWin: candidate.pRedWin, actualWinner: candidate.actualWinner });
        }

        // Never catch this: the run is meant to fail.
        const candidateCount = candidates.length;
        const quarantinedCount = exclusionCounts.quarantined;
        const exceedsAbsoluteLimit = quarantinedCount >= QUARANTINE_ABSOLUTE_LIMIT;
        const exceedsShareLimit =
          candidateCount >= QUARANTINE_SHARE_MIN_POPULATION &&
          quarantinedCount / candidateCount > QUARANTINE_SHARE_LIMIT;
        if (exceedsAbsoluteLimit || exceedsShareLimit) {
          const boundCrossed = exceedsAbsoluteLimit ? "QUARANTINE_ABSOLUTE_LIMIT" : "QUARANTINE_SHARE_LIMIT";
          throw new Error(
            `score: algorithm "${algorithmId}" season ${season} (${view}) quarantined ${quarantinedCount} of ${candidateCount} candidates, crossing ${boundCrossed} — refusing to publish a Brier score computed on a materially narrowed population`
          );
        }

        const result = scoreSet(scorable);
        slices.push({
          algorithmId,
          season,
          headlineEligible: eligibility === ELIGIBILITY_NOT_CLAIMED ? false : isHeadlineEligible(season, corpusSeasons),
          compLevelView: view,
          brierScore: result.brierScore,
          winnerAccuracy: result.winnerAccuracy,
          scoredCount: result.count,
          tieCount: result.tieCount,
          noCallCount: result.noCallCount,
          exclusionCounts,
          candidateCount: candidates.length,
          calibrationBins: calibrationBins(scorable, binCount),
        });
      }
    }
  }

  return slices;
}
