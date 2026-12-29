/**
 * Roster-only seasons (listed for events and rosters before the game is out) and
 * the copy they show. Copy rule: very plain words, short sentences, no hyphens
 * or dashes.
 */
export { isRosterOnlySeason } from "../../../../packages/harness/rosterOnlySeason.js";

export function gameNotOutHeading(season: number): string {
  return `The ${season} game is not out yet`;
}

export const GAME_NOT_OUT_SIMULATION_BODY = "Simulations start after the game comes out in January.";

export const GAME_NOT_OUT_MATCHES_BODY = "Match predictions start after the game comes out in January.";

export const GAME_NOT_OUT_LOCKS_BODY = "District and championship locks start after the game comes out in January.";

/** For a season list with no teams in it yet. */
export function gameNotOutTeamsBody(season: number): string {
  return `No teams are signed up for a ${season} event yet. Check back later.`;
}

/**
 * The one line every roster-only page shows above its ratings. `ratingsSeason`
 * is the file's own field; a file without it carries no ratings.
 */
export function rosterRatingsNote(season: number, ratingsSeason: number | undefined): string {
  if (ratingsSeason === undefined) {
    return `The ${season} game is not out yet, so these teams have no ratings. This list shows the teams signed up so far.`;
  }
  return `The ${season} game is not out yet. Ratings are from the end of ${ratingsSeason}. New teams have none.`;
}

/** Rating column header that names the season the numbers come from, such as "2026 SPR". */
export function rosterRatingHeader(algorithmLabel: string, ratingsSeason: number): string {
  return `${ratingsSeason} ${algorithmLabel}`;
}

export function rosterRatingBasis(ratingsSeason: number): string {
  return `Rating at end of ${ratingsSeason}`;
}

export function signedUpEventsHeading(season: number): string {
  return `${season} events signed up for`;
}

export function notSignedUpHeading(teamNumber: number, season: number): string {
  return `Team ${teamNumber} is not signed up for any ${season} event yet`;
}

export const NOT_SIGNED_UP_BODY = "Teams show up here once they sign up for an event. Check back later.";

export const NO_TEAMS_SIGNED_UP_HEADING = "No teams signed up yet";

export function noTeamsSignedUpBody(eventName: string): string {
  return `No teams have signed up for ${eventName} yet. Check back later.`;
}
