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

export function gameNotOutTeamsBody(season: number): string {
  return `Team ratings start after the first ${season} matches.`;
}

export function rosterOnlyTeamsBanner(season: number): string {
  return `The ${season} game is not out yet, so these teams have no ratings. This list shows the teams signed up so far.`;
}

export const NO_TEAMS_SIGNED_UP_HEADING = "No teams signed up yet";

export function noTeamsSignedUpBody(eventName: string): string {
  return `No teams have signed up for ${eventName} yet. Check back later.`;
}
