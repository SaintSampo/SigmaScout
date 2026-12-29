/**
 * The seasons in the year dropdown. Publish a new season to R2 and verify it on
 * the live origin BEFORE `CURRENT_SEASON` covers it, or its pages 404.
 * `metricKeys.test.ts` checks this list against the component map registry.
 */

export const FIRST_SEASON = 2016;

/** The newest listed season, which may be roster only. Pages open on `DEFAULT_SEASON`. */
export const CURRENT_SEASON = 2027;

/** The season pages open on. Never a roster-only season. */
export const DEFAULT_SEASON = 2026;

/** 2021 is permanent: the remote season had no 3v3 matches. Do not describe it as not yet ingested. */
export const EXCLUDED_SEASONS: readonly number[] = [2021];

/** Newest first. */
export const SEASONS: readonly number[] = Array.from({ length: CURRENT_SEASON - FIRST_SEASON + 1 }, (_, index) => CURRENT_SEASON - index).filter(
  (season) => !EXCLUDED_SEASONS.includes(season)
);
