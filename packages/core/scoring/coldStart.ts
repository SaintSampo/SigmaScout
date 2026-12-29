/**
 * Cold start: all six robots are making their first played appearance anywhere
 * in the corpus, judged walk forward. Every algorithm uses this one predicate
 * (through `WalkForwardSimulator`) so they all exclude the same matches. Do not
 * judge it from an algorithm's own state (OPR is per event) or per season.
 *
 * A leaf with no Node imports, so the Worker can import it.
 */

/** Structural, so this stays a leaf. */
export interface ColdStartCandidateMatch {
  readonly matchKey: string;
  readonly redTeams: readonly string[];
  readonly blueTeams: readonly string[];
}

/**
 * The set of cold start match keys. The caller supplies played matches from the
 * whole corpus in `selectMatchesChronological` order.
 */
export function buildColdStartIndex(chronologicalMatches: readonly ColdStartCandidateMatch[]): ReadonlySet<string> {
  const seenTeams = new Set<string>();
  const coldStartMatchKeys = new Set<string>();

  for (const match of chronologicalMatches) {
    const teams = [...match.redTeams, ...match.blueTeams];
    const anyTeamAlreadySeen = teams.some((team) => seenTeams.has(team));
    if (!anyTeamAlreadySeen) {
      coldStartMatchKeys.add(match.matchKey);
    }
    for (const team of teams) seenTeams.add(team);
  }

  return coldStartMatchKeys;
}

/**
 * An empty set that throws on mutation. `Object.freeze` alone does not stop
 * `Set.prototype.add`, so the methods are overridden.
 */
function buildFrozenEmptyColdStartIndex(): ReadonlySet<string> {
  const set = new Set<string>();
  const refuseMutation = (): never => {
    throw new TypeError(
      "NO_COLD_START_INDEX is the shared empty sentinel for 'no corpus-global view available' — it must never be mutated. Build a real index via buildColdStartIndex instead."
    );
  };
  Object.defineProperty(set, "add", { value: refuseMutation, writable: false, configurable: false });
  Object.defineProperty(set, "delete", { value: refuseMutation, writable: false, configurable: false });
  Object.defineProperty(set, "clear", { value: refuseMutation, writable: false, configurable: false });
  return Object.freeze(set);
}

/** For a caller with no corpus wide view: no match is flagged cold start. */
export const NO_COLD_START_INDEX: ReadonlySet<string> = buildFrozenEmptyColdStartIndex();

/** Cold start predictions carry exactly this. */
export const COLD_START_TIE_PROBABILITY = 0.5 as const;

/** A copy with `pRedWin` forced to 0.5. `winner` is left as is, as OPR does for dead even matches. */
export function applyColdStartTie<T extends { pRedWin: number }>(prediction: T): T {
  return { ...prediction, pRedWin: COLD_START_TIE_PROBABILITY };
}
