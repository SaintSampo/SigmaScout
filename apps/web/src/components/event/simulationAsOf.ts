/**
 * The Simulation tab's SPR rewind. Stored predictions after the start match
 * already know results the run pretends have not happened, so this rebuilds
 * the model as it stood just before the start match, from the published as-of
 * objects. The Worker prices the rows from that state (`simulationAsOfJob.ts`).
 *
 * The cut (`asOfCutBeforeMatch`):
 * - start at event row `i > 0`: the cut is row `i - 1`. Other events' rows
 *   between the two are left out, because no published object can rebuild that
 *   later instant.
 * - start at the first row: everything before it in the season stream. The
 *   league is the INDEX's `lb`; an INDEX without `lb` falls back.
 * - start not in the INDEX: nothing to rebuild at, so fall back.
 *
 * Remaining rows and baseline RP use `asOfQualSplit`, the same split the Locks
 * tabs use.
 *
 * Fall back to the stored rows when an as-of object is unpublished, the
 * artifact has no event type, a walk cannot finish, or copies are still out of
 * step after one fresh refetch. A failed fetch throws and shows the error state.
 */
import { asOfCutBeforeMatch, AsOfResolveError, resolveAsOf } from "../../../../../packages/harness/asOfLookup.js";
import type { AsOfCut, AsOfIndex, AsOfLog, AsOfSeason } from "../../../../../packages/harness/asOfState.js";
import type { SimTeamBaseline } from "../../../../../packages/core/algorithms/simulation/rankSimulation.js";
import type { EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import type { SimulationAsOfBlock } from "../../workers/simulationAsOfJob.js";
import { asOfCutId, AsOfObjectSet, asOfQualSplit, asOfSeasonIsPriceable, asOfStaleObjectIds, type AsOfFetchers } from "../districts/asOfRewind.js";

/** The only algorithm whose as-of state is published. */
export const SIMULATION_AS_OF_ALGORITHM_ID = "spr";

/** True for an SPR rewind. EPA, OPR and forward starts never take the as-of path. */
export function usesSimulationAsOf(algorithmId: string, isRewindStart: boolean): boolean {
  return algorithmId === SIMULATION_AS_OF_ALGORITHM_ID && isRewindStart;
}

export interface SimulationAsOfReady {
  readonly status: "ready";
  /** `asOfRewind.ts` `asOfCutId` of the cut. */
  readonly cutId: string;
  readonly block: SimulationAsOfBlock;
  readonly baselines: readonly SimTeamBaseline[];
  /** Teams with a played row at or before the cut whose actual RP is not recorded, sorted. */
  readonly incompleteBaselineTeamKeys: readonly string[];
}

export type SimulationAsOfPlan = SimulationAsOfReady | { readonly status: "fallback"; readonly reason: string };

/** Upper bound on fetch rounds. Each round fetches all that the last resolve named. */
const MAX_RESOLVE_ROUNDS = 32;

/** Teams in played quals at or before the cut with no numeric actual RP: their baselines are incomplete. */
function incompleteAtCut(artifact: EventArtifact, index: AsOfIndex, cut: AsOfCut): string[] {
  const rowByKey = new Map<string, number>();
  index.m.forEach(([matchKey], i) => rowByKey.set(matchKey, i));
  const out = new Set<string>();
  for (const match of artifact.matches) {
    if (match.compLevel !== "qm") continue;
    const i = rowByKey.get(match.matchKey);
    if (i === undefined || i > cut.i) continue;
    if (typeof match.actualRedRp !== "number") for (const teamKey of match.redTeams) out.add(teamKey);
    if (typeof match.actualBlueRp !== "number") for (const teamKey of match.blueTeams) out.add(teamKey);
  }
  return [...out].sort();
}

/**
 * The as-of plan for a rewind at `startMatchKey`. Fetches the INDEX, LOG and
 * season object, then whatever `resolveAsOf` asks for, until every team and
 * the league resolve.
 */
export async function loadSimulationAsOf(params: { readonly artifact: EventArtifact; readonly startMatchKey: string }, fetchers: AsOfFetchers): Promise<SimulationAsOfPlan> {
  const { artifact, startMatchKey } = params;
  const eventKey = artifact.eventKey;
  if (artifact.eventType === undefined) return { status: "fallback", reason: `${eventKey}'s artifact names no event type` };
  // The Worker would throw on an unregistered season, so fall back before fetching.
  if (!asOfSeasonIsPriceable(artifact.season)) return { status: "fallback", reason: `season ${String(artifact.season)} has no registered RP rule module` };

  const [cachedIndex, log, season] = await Promise.all([fetchers.index(eventKey), fetchers.log(eventKey), fetchers.season()]);
  let index = cachedIndex;
  if (index === null) return { status: "fallback", reason: `${eventKey} has no published INDEX` };
  if (season === null) return { status: "fallback", reason: "the season object is not published" };
  let cut = asOfCutBeforeMatch(index, startMatchKey);
  if (cut === undefined) {
    // This INDEX copy may be older than the artifact: refetch it once.
    index = await fetchers.index(eventKey, { fresh: true });
    if (index === null) return { status: "fallback", reason: `${eventKey} has no published INDEX` };
    cut = asOfCutBeforeMatch(index, startMatchKey);
  }
  if (cut === undefined) return { status: "fallback", reason: `${startMatchKey} is not in ${eventKey}'s INDEX` };
  if (cut.i === -1 && index.lb === undefined) return { status: "fallback", reason: `${eventKey}'s INDEX carries no league row before its first match` };

  return resolveSimulationAsOfAtCut({ artifact, index, log, season, cut }, fetchers);
}

/** The plan at an explicit cut. Separate so a test can name a cut directly. */
export async function resolveSimulationAsOfAtCut(
  params: { readonly artifact: EventArtifact; readonly index: AsOfIndex; readonly log: AsOfLog | null; readonly season: AsOfSeason; readonly cut: AsOfCut },
  fetchers: AsOfFetchers
): Promise<SimulationAsOfPlan> {
  const { artifact, index, log, season, cut } = params;
  const eventKey = artifact.eventKey;
  if (artifact.eventType === undefined) return { status: "fallback", reason: `${eventKey}'s artifact names no event type` };
  // `tier` only matters when the artifact has no event type, refused above.
  const split = asOfQualSplit({ eventKey, tier: "district", eventArtifact: artifact, index, cut, week: artifact.week ?? null });
  const roster = split.baselines.map((baseline) => baseline.teamKey);

  const objects = new AsOfObjectSet(season, fetchers);
  objects.indexes.set(eventKey, index);
  objects.logs.set(eventKey, log);
  for (let round = 0; round < MAX_RESOLVE_ROUNDS; round++) {
    let result: ReturnType<typeof resolveAsOf>;
    try {
      result = resolveAsOf({
        cut,
        teams: roster.map((teamKey) => ({ teamKey, knownEventKeys: [eventKey] })),
        season: objects.season,
        indexes: objects.indexes,
        logs: objects.logs,
        start: objects.start,
      });
    } catch (error) {
      if (!(error instanceof AsOfResolveError)) throw error;
      return { status: "fallback", reason: error.message };
    }
    // Refetch out of step copies once; still out of step, fall back.
    const stale = asOfStaleObjectIds(result);
    if (stale.length > 0 && objects.refreshable(stale).length === 0) return { status: "fallback", reason: `the as-of objects are out of step (${stale.join(", ")})` };
    const nothingMissing = result.missingIndexes.length === 0 && result.missingLogs.length === 0 && !result.missingStart;
    if (nothingMissing && stale.length === 0) {
      if (result.league === undefined) return { status: "fallback", reason: "no league row at the cut" };
      const teams = [...result.states].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return {
        status: "ready",
        cutId: asOfCutId(cut),
        block: { season: objects.season.season, vars: objects.season.vars, league: result.league, teams, rows: split.rows },
        baselines: split.baselines,
        incompleteBaselineTeamKeys: incompleteAtCut(artifact, index, cut),
      };
    }
    if (!(await objects.load({ missingIndexes: result.missingIndexes, missingLogs: result.missingLogs, missingStart: result.missingStart, stale }))) {
      return { status: "fallback", reason: "the season object is not published" };
    }
  }
  return { status: "fallback", reason: "the as-of walk did not finish" };
}
