/**
 * Statbotics' week 1 averages, frozen once week 1 ends.
 *
 *  - Statbotics' week 1 is `week === 0` here: TBA weeks start at 0. Getting this wrong fails
 *    silently.
 *  - `week: null` (championship, preseason, offseason) is neither week 1 nor after it.
 *  - The first match with a week above 0 seals. That match was predicted before the seal, from the
 *    live estimate. Week 1 matches arriving after the seal are ignored.
 *
 * Must stay Worker importable.
 */
import {
  emptyExpandingStats,
  foldObservation,
  standardDeviation,
  type ExpandingStats,
} from "../scoring/expandingStats.js";

/** Statbotics' week 1 as `UpcomingMatch.week`. 0 is correct; do not change it to 1. */
export const STATBOTICS_WEEK_ONE_CORPUS_WEEK = 0;

export function isStatboticsWeekOne(week: number | null): boolean {
  return week === STATBOTICS_WEEK_ONE_CORPUS_WEEK;
}

/** Statbotics' `year.score_mean` and `year.score_sd`. */
export interface EpaWeekOneAggregate {
  readonly mean: number;
  readonly sd: number;
}

/** Statbotics' `get_foul_rate()` and `year.no_foul_mean`, frozen by the same seal. */
export interface EpaWeekOneFoulAggregate {
  /** `foul_mean / no_foul_mean` (`get_foul_rate()`). */
  readonly rate: number;
  /** Week 1 mean of `score - foulPoints - adjustPoints`. */
  readonly noFoulMean: number;
}

/** League level state: it goes in the LEAGUE row, not on a team. */
export interface EpaWeekOneState {
  /** Week 1 alliance scores only. */
  readonly stats: ExpandingStats;
  /** `null` while week 1 runs, or if the seal found too little data. */
  readonly frozen: EpaWeekOneAggregate | null;
  /** Week 1 `score - foulPoints - adjustPoints` per alliance. */
  readonly noFoulStats: ExpandingStats;
  /**
   * Week 1 `foulPoints + adjustPoints`, the complement of the above, so
   * `(1 + rate) * noFoulMean` equals the raw score mean.
   */
  readonly foulStats: ExpandingStats;
  readonly frozenFoul: EpaWeekOneFoulAggregate | null;
  /** True once the freeze was tried, even if nothing froze. It is never retried. */
  readonly sealed: boolean;
}

/** Below 2 there is no variance. */
export const EPA_WEEK_ONE_MIN_OBS = 2;

/** A mean needs only 1. */
export const EPA_WEEK_ONE_MIN_FOUL_OBS = 1;

/** 0 means publish the plain no-foul total. */
export const EPA_FALLBACK_FOUL_RATE = 0;

const EMPTY_WEEK_ONE_STATE: EpaWeekOneState = {
  stats: emptyExpandingStats(),
  frozen: null,
  noFoulStats: emptyExpandingStats(),
  foulStats: emptyExpandingStats(),
  frozenFoul: null,
  sealed: false,
};

export function emptyEpaWeekOneState(): EpaWeekOneState {
  return EMPTY_WEEK_ONE_STATE;
}

/** Folds a week 1 score until sealed. Non finite scores are dropped, since one NaN poisons all. */
export function foldWeekOneAllianceScore(state: EpaWeekOneState, week: number | null, score: number): EpaWeekOneState {
  if (state.sealed) return state;
  if (!isStatboticsWeekOne(week)) return state;
  if (!Number.isFinite(score)) return state;
  return { ...state, stats: foldObservation(state.stats, score) };
}

/**
 * Both halves fold together or not at all, to keep `noFoulMean + foulMean` equal to the score mean.
 * The caller excludes ruling zeros and unparsed breakdowns.
 */
export function foldWeekOneFoulSplit(
  state: EpaWeekOneState,
  week: number | null,
  noFoul: number,
  foul: number
): EpaWeekOneState {
  if (state.sealed) return state;
  if (!isStatboticsWeekOne(week)) return state;
  if (!Number.isFinite(noFoul) || !Number.isFinite(foul)) return state;
  return {
    ...state,
    noFoulStats: foldObservation(state.noFoulStats, noFoul),
    foulStats: foldObservation(state.foulStats, foul),
  };
}

/**
 * `foulMean / noFoulMean`, or `null` if unusable: non finite, no-foul mean not positive, or
 * negative foul mean. 0 is a real answer. The seal and the live read in `epa.ts` share this.
 */
export function foulRateFrom(noFoulMean: number, foulMean: number): number | null {
  if (!Number.isFinite(noFoulMean) || !Number.isFinite(foulMean)) return null;
  if (noFoulMean <= 0) return null;
  if (foulMean < 0) return null;
  const rate = foulMean / noFoulMean;
  if (!Number.isFinite(rate) || rate < 0) return null;
  return rate;
}

/**
 * Seals on the first match past week 1. A zero sd would make the logistic scale infinite, so it
 * freezes nothing. The score and foul records are gated separately.
 */
export function sealWeekOneIfPast(state: EpaWeekOneState, week: number | null): EpaWeekOneState {
  if (state.sealed) return state;
  if (week === null || !Number.isFinite(week) || week <= STATBOTICS_WEEK_ONE_CORPUS_WEEK) return state;

  const frozenFoul = sealFoulRecord(state);

  if (state.stats.count < EPA_WEEK_ONE_MIN_OBS) return { ...state, frozenFoul, sealed: true };
  const mean = state.stats.mean;
  const sd = standardDeviation(state.stats, Number.NaN);
  if (!Number.isFinite(mean) || !Number.isFinite(sd) || sd <= 0) return { ...state, frozenFoul, sealed: true };
  return { ...state, frozen: { mean, sd }, frozenFoul, sealed: true };
}

function sealFoulRecord(state: EpaWeekOneState): EpaWeekOneFoulAggregate | null {
  if (state.noFoulStats.count < EPA_WEEK_ONE_MIN_FOUL_OBS) return null;
  if (state.foulStats.count < EPA_WEEK_ONE_MIN_FOUL_OBS) return null;
  const noFoulMean = state.noFoulStats.mean;
  const rate = foulRateFrom(noFoulMean, state.foulStats.mean);
  if (rate === null) return null;
  return { rate, noFoulMean };
}
