/**
 * The seasons in the year dropdown. Everything but `CURRENT_SEASON` comes from
 * `packages/wire/seasons.ts`. Publish a new season to R2 and verify it on the live origin
 * BEFORE `CURRENT_SEASON` covers it, or its pages 404.
 */
import { GAME_SEASONS, PUBLISHED_SEASONS } from "../../../../packages/wire/seasons.js";
import { NEWEST_GAME_SEASON } from "../../../../packages/wire/rosterOnlySeason.js";

export const FIRST_SEASON: number = GAME_SEASONS[0]!;

/** The newest listed season, which may be roster only. Pages open on `DEFAULT_SEASON`. */
export const CURRENT_SEASON = 2027;

/** The season pages open on. Never a roster-only season. */
export const DEFAULT_SEASON: number = NEWEST_GAME_SEASON;

/** Newest first. */
export const SEASONS: readonly number[] = PUBLISHED_SEASONS.filter((season) => season <= CURRENT_SEASON).reverse();

/** Years inside the range with no season. 2021 is permanent: do not describe it as not yet ingested. */
export const EXCLUDED_SEASONS: readonly number[] = Array.from({ length: CURRENT_SEASON - FIRST_SEASON + 1 }, (_, index) => FIRST_SEASON + index).filter(
  (season) => !SEASONS.includes(season)
);
