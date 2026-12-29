/**
 * TBA's "Off-Season Demo Team" keys, `frc9970` to `frc9999`, are real robots with fake identities.
 *
 * A match with a fully demo alliance is dropped from rating updates. A demo robot beside real
 * teams did add to the score, so it is not deleted: deleting it would push its points onto its
 * partners. It is remapped to one shared pseudo team, which is never published. Two demo robots
 * on one alliance keep two pseudo slots, for the same reason. Do not deduplicate them.
 */

const DEMO_TEAM_NUMBER_MIN = 9970;
const DEMO_TEAM_NUMBER_MAX = 9999;

/** All 30 demo keys. */
export const DEMO_TEAM_KEYS: ReadonlySet<string> = new Set(
  Array.from(
    { length: DEMO_TEAM_NUMBER_MAX - DEMO_TEAM_NUMBER_MIN + 1 },
    (_, i) => `frc${DEMO_TEAM_NUMBER_MIN + i}`
  )
);

/** The shared identity for demo keys. Deliberately not `frc\d+`, so it cannot pass as a real team. */
export const DEMO_PSEUDO_TEAM_KEY = "demo-pseudo-unregistered";

/**
 * A TBA roster key that names no team: `frc`, `frc0`, or an illegal character (`frc58 /`). A letter
 * suffix (`frc1678B`) is a real second robot. The pseudo key is not a placeholder.
 */
export function isPlaceholderTeamKey(teamKey: string): boolean {
  if (teamKey === DEMO_PSEUDO_TEAM_KEY || !teamKey.startsWith("frc")) return false;
  const rest = teamKey.slice(3);
  return /^0*$/.test(rest) || /[^0-9A-Za-z]/.test(rest);
}

/** Demo keys and placeholder keys. Both are treated the same: no page, no state row. */
export function isDemoTeamKey(teamKey: string): boolean {
  return DEMO_TEAM_KEYS.has(teamKey) || isPlaceholderTeamKey(teamKey);
}

/** Replaces demo keys with the pseudo key, keeping length, order and duplicates. */
export function remapDemoTeams(teams: readonly string[]): string[] {
  return teams.map((team) => (isDemoTeamKey(team) ? DEMO_PSEUDO_TEAM_KEY : team));
}

/** True when every team is a demo team. An empty array is false. */
export function isFullyDemoAlliance(teams: readonly string[]): boolean {
  return teams.length > 0 && teams.every(isDemoTeamKey);
}
