/**
 * Shape checks for as-of state sent to a Worker, shared by the Locks and
 * Simulation protocols. Written by hand with no imports: a schema library must
 * stay out of the Live district Worker chunk and the main bundle.
 */

/** Cap on `vars.length`; a season has only a handful. */
export const MAX_AS_OF_VARS = 16;

/** Alliance size cap: three, or four in rare old surrogate shapes. */
const MAX_AS_OF_ALLIANCE = 4;

/** A copy of `asOfState.ts`'s `asOfLeagueLength`, to avoid importing its schemas. A test keeps them equal. */
export function asOfLeagueTupleLength(varCount: number): number {
  return 5 + 5 * varCount;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isFiniteTuple(value: unknown, length: number): boolean {
  return Array.isArray(value) && value.length === length && value.every(isFiniteNumber);
}

/** `AsOfTeamTupleSchema`'s shape. */
export function isAsOfTeamTuple(value: unknown, varCount: number): boolean {
  if (!Array.isArray(value) || value.length !== 3) return false;
  const [sprPart, sigmaPart, varsPart] = value as unknown[];
  if (sprPart !== null && !isFiniteTuple(sprPart, 4)) return false;
  if (sigmaPart !== null && !isFiniteTuple(sigmaPart, 5)) return false;
  if (varsPart === null) return true;
  if (!Array.isArray(varsPart) || varsPart.length > varCount) return false;
  return varsPart.every((part) => part === null || isFiniteTuple(part, 4));
}

function isTeamList(value: unknown): boolean {
  return Array.isArray(value) && value.length <= MAX_AS_OF_ALLIANCE && value.every((teamKey) => typeof teamKey === "string" && teamKey.length > 0);
}

/** One remaining qualification row (`UpcomingMatch`). */
export function isAsOfRow(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  if (typeof row.matchKey !== "string" || row.matchKey.length === 0) return false;
  if (typeof row.eventKey !== "string" || row.eventKey.length === 0) return false;
  if (row.compLevel !== "qm") return false;
  if (!Number.isInteger(row.setNumber) || !Number.isInteger(row.matchNumber) || !Number.isInteger(row.eventType)) return false;
  if (row.week !== null && !Number.isInteger(row.week)) return false;
  return isTeamList(row.redTeams) && isTeamList(row.blueTeams) && isTeamList(row.redSurrogates) && isTeamList(row.blueSurrogates);
}

/** The part every as-of block shares. `buildAsOfPricer` checks numbers beyond finiteness. */
export function isAsOfModelBlock(block: Record<string, unknown>, maxTeams: number): boolean {
  if (!Number.isInteger(block.season)) return false;
  if (!Array.isArray(block.vars) || block.vars.length > MAX_AS_OF_VARS || !block.vars.every((name) => typeof name === "string")) return false;
  if (!Array.isArray(block.league) || block.league.length !== asOfLeagueTupleLength(block.vars.length) || !block.league.every(isFiniteNumber)) return false;
  if (!Array.isArray(block.teams) || block.teams.length > maxTeams) return false;
  for (const entry of block.teams) {
    if (!Array.isArray(entry) || entry.length !== 2) return false;
    if (typeof entry[0] !== "string" || entry[0].length === 0) return false;
    if (!isAsOfTeamTuple(entry[1], block.vars.length)) return false;
  }
  return true;
}
