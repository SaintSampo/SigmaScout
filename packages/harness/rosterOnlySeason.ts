/**
 * A roster only season is listed for its events, rosters and signed up teams before its game rules
 * exist, with ratings borrowed from the last game season (`rosterSeasonPages.ts`). It has no
 * component map, RP rules or matches, so it gets no replay, carry, presim, as-of object, compare
 * file or D1 seed. The registries still throw for it; call sites use this predicate to
 * avoid reaching them.
 *
 * It lifts itself once the season's component map is registered. From then on a rebaseline must seed
 * the season into D1 before any live windows manifest lists its windows.
 *
 * Node free on purpose: the web bundle imports it.
 */
import { BREAKDOWN_REGISTERED_SEASONS } from "../core/algorithms/breakdown/index.js";

/** The newest season with a registered component map, the last season the publisher can replay. */
export const NEWEST_GAME_SEASON: number = BREAKDOWN_REGISTERED_SEASONS[BREAKDOWN_REGISTERED_SEASONS.length - 1]!;

/**
 * True for a season newer than every registered game season. Gaps inside the registered range
 * (2021) are not roster only and still throw.
 */
export function isRosterOnlySeason(season: number): boolean {
  return Number.isInteger(season) && season > NEWEST_GAME_SEASON;
}

/** The roster-only seasons of `seasons`, in their given order. */
export function selectRosterOnlySeasons(seasons: readonly number[]): number[] {
  return seasons.filter(isRosterOnlySeason);
}
