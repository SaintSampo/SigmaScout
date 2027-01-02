/**
 * Which seasons exist, derived from the rule registries so a new season is declared once, in
 * its component map. The one number set by hand is `NEWEST_LISTED_SEASON`.
 *
 * Node free: the web bundle imports it.
 */
import { BREAKDOWN_REGISTERED_SEASONS } from "../core/algorithms/breakdown/index.js";
import { DISTRICT_REGISTERED_SEASONS } from "../core/districts/pointModel.js";
import { NEWEST_GAME_SEASON } from "./rosterOnlySeason.js";

/**
 * The newest season the publisher lists. Raise it to publish next season's rosters before its
 * game is known. The site reveals a season separately (`CURRENT_SEASON` in the web app), only
 * after the publish is verified live, so this may lead that by one.
 */
export const NEWEST_LISTED_SEASON = 2027;

/** Seasons with game rules, ascending. 2021 is absent for good: the remote season had no 3v3 matches. */
export const GAME_SEASONS: readonly number[] = BREAKDOWN_REGISTERED_SEASONS;

/** Listed for their events and rosters only, ascending. Empty once the newest season's rules are registered. */
export const ROSTER_ONLY_SEASONS: readonly number[] = Array.from({ length: Math.max(0, NEWEST_LISTED_SEASON - NEWEST_GAME_SEASON) }, (_, index) => NEWEST_GAME_SEASON + 1 + index);

/** Everything a full publish covers, ascending. */
export const PUBLISHED_SEASONS: readonly number[] = [...GAME_SEASONS, ...ROSTER_ONLY_SEASONS];

/** Game seasons with a declared district point ceiling: what the district publish covers. */
export const DISTRICT_PUBLISHED_SEASONS: readonly number[] = GAME_SEASONS.filter((season) => DISTRICT_REGISTERED_SEASONS.includes(season));
