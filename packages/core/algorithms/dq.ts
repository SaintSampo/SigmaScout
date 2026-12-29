/**
 * A disqualified alliance's 0 is a ruling, not robots scoring zero, so ratings must not learn from
 * it. Scorekeepers record this two ways: DQ flags, or a negative `adjustPoints` with no flags.
 * Only that alliance's observation is dropped, and only when the whole alliance is zeroed. See
 * `docs/records/exclude-whole-alliance-dq-zero-scores.md`.
 */

/**
 * Every team disqualified and the score exactly 0. `teams` is the caller's rating eligible list,
 * after surrogate filtering and demo remap.
 */
export function isFullyDqZeroScoreAlliance(
  teams: readonly string[],
  dqs: readonly string[],
  allianceScore: number
): boolean {
  if (teams.length === 0) return false;
  if (allianceScore !== 0) return false;
  const dqSet = new Set(dqs);
  return teams.every((team) => dqSet.has(team));
}

/**
 * Score exactly 0 and a negative adjust. Pass the parsed breakdown value only, never the fallback
 * split, which is derived from the score itself.
 */
export function isAdjustZeroedAlliance(
  teams: readonly string[],
  allianceScore: number,
  parsedAdjustPoints: number | undefined
): boolean {
  if (teams.length === 0) return false;
  if (allianceScore !== 0) return false;
  if (typeof parsedAdjustPoints !== "number") return false;
  return parsedAdjustPoints < 0;
}
