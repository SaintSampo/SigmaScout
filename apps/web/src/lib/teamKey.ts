/** The only place in the web app that knows the `frc` key prefix. URLs carry the plain team number. */
import { isRealPublishedTeamKey } from "../../../../packages/harness/teamRanks.js";

export const TEAM_KEY_PREFIX = "frc";

const TEAM_KEY_PATTERN = /^frc(\d+)$/;

export class InvalidTeamKeyError extends Error {
  constructor(teamKey: string) {
    super(`teamNumberFromKey: "${teamKey}" does not match the expected "${TEAM_KEY_PREFIX}{number}" shape`);
    this.name = "InvalidTeamKeyError";
  }
}

export function toTeamKey(teamNumber: number): string {
  return `frc${teamNumber}`;
}

/**
 * False for keys that are not real teams: `frc0` and letter suffixed second
 * robots such as `frc5199B`. Used on model derived lists and ranks, not on
 * event pages, which show whoever played. Shared with the publisher.
 */
export const isRealTeamKey = isRealPublishedTeamKey;

export function teamNumberFromKey(teamKey: string): number {
  const match = TEAM_KEY_PATTERN.exec(teamKey);
  if (match === null) {
    throw new InvalidTeamKeyError(teamKey);
  }
  return Number.parseInt(match[1]!, 10);
}
