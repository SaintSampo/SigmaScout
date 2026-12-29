/**
 * The tick's half of the as-of state (`packages/harness/asOfCapture.ts` is the publisher's). Both
 * use the same `asOfState.ts` readers and the same reducer, `applyAsOfFold`, so live and republished
 * objects agree. SPR only, since the wire format describes `SprState`.
 *
 *   - Phase A (`AsOfTickCapture`) reads each tuple and the league before and after each fold.
 *   - Phase B (`writeAsOfFolds`) runs best effort after state has advanced. It writes LOG first and
 *     the season object last, so no reader meets an INDEX row its LOG lacks, or a tail its INDEX
 *     lacks. A season object created here has `L0: null`.
 *
 * The season object is shared by every event, so its put is conditional on the etag read. On a
 * conflict the tick re-reads, lays its tails over, and tries once more.
 *
 * Known limits. A republish rewrites every as-of object and heals them all. Until then:
 *   - Concurrent events fold in tick order, so a league row can differ from the replay's.
 *   - A lost season write leaves tails behind their INDEX. A next fold at the same event repairs it
 *     from the INDEX, and `resolveAsOf` lets an INDEX win over the tail. Without that INDEX a lookup
 *     reads an older state, never a later one.
 *   - Except: if the team's next fold is at another event, that segment takes the stale tail as `p`.
 *     A lookup without the earlier event's INDEX, at a cut between `p` and the true previous match,
 *     reads state from after the cut.
 *   - A failed write is not retried, since those matches are already folded. A rewind anchored on
 *     one reads as unavailable. Orphan LOG rows are cut next tick (`withoutOrphanRows`).
 */
import { spr, type SprState } from "../../../packages/core/algorithms/spr.js";
import type { AlgorithmModule, MatchResult } from "../../../packages/core/algorithms/types.js";
import type { RpRuleModule } from "../../../packages/core/rankingPoints/constants.js";
import { layerPricesRankingPoints } from "../../../packages/harness/sigmaScore.js";
import {
  applyAsOfFold,
  AsOfIndexSchema,
  AsOfLogSchema,
  AsOfSeasonSchema,
  asOfTupleKeys,
  compareAsOfPositions,
  createAsOfSeason,
  readAsOfLeagueTuple,
  readAsOfTeamTuple,
  type AsOfEventState,
  type AsOfFold,
  type AsOfIndex,
  type AsOfLeagueTuple,
  type AsOfLog,
  type AsOfMeanShiftSource,
  type AsOfPointer,
  type AsOfRpSource,
  type AsOfSeason,
  type AsOfSigmaSource,
  type AsOfStamp,
  type AsOfTeamTuple,
} from "../../../packages/harness/asOfState.js";
import { asOfIndexKey, asOfLogKey, asOfSeasonKey } from "../../../packages/harness/pageArtifacts.js";
import { readArtifactObject, readArtifactObjectWithEtag, writeAsOfObject } from "./artifactWriter.js";
import type { Env } from "./env.js";
import type { SubrequestCounter } from "./subrequestCounter.js";

/** Whether the tick captures as-of state, by the same test as `publishSeasonsWith`. */
export function capturesAsOf(algorithm: AlgorithmModule<any>): boolean {
  return layerPricesRankingPoints(algorithm.id) && algorithm.predict === spr.predict && algorithm.update === spr.update;
}

/** The model objects at one instant. `update` reassigns `state`, so read this fresh each time. */
export interface AsOfModelView {
  readonly state: SprState;
  readonly sigma: AsOfSigmaSource | undefined;
  readonly rp: AsOfRpSource | undefined;
  readonly meanShift: AsOfMeanShiftSource | undefined;
}

/** One match's tuples read before its fold. */
export interface AsOfBefore {
  readonly matchKey: string;
  readonly keys: readonly string[];
  readonly tuples: readonly AsOfTeamTuple[];
  /** The league tuple before the match, recorded as `lb` by an INDEX this match opens. */
  readonly league: AsOfLeagueTuple;
}

/**
 * Phase A's capture for one algorithm, in fold order. It never throws into the fold, whose catch
 * would fail the whole event: an error is kept in `error`, and Phase B logs it and writes nothing.
 */
export class AsOfTickCapture {
  readonly folds: AsOfFold[] = [];
  #error: unknown;

  /** `vars` is the season rule module's threshold variable names, in order. */
  constructor(readonly vars: readonly string[]) {}

  /** The first error a read raised, or `undefined`. */
  get error(): unknown {
    return this.#error;
  }

  /** Call before any of the match's fold steps. */
  before(result: MatchResult, view: AsOfModelView): AsOfBefore | undefined {
    if (this.#error !== undefined) return undefined;
    try {
      const keys = asOfTupleKeys(result.redTeams, result.blueTeams);
      const sources = { spr: view.state, sigma: view.sigma, rp: view.rp, vars: this.vars };
      return {
        matchKey: result.matchKey,
        keys,
        tuples: keys.map((key) => readAsOfTeamTuple(key, sources)),
        league: readAsOfLeagueTuple({ spr: view.state, sigma: view.sigma, rp: view.rp, meanShift: view.meanShift, vars: this.vars }),
      };
    } catch (error) {
      this.#error = error;
      return undefined;
    }
  }

  /** Call after the match's last fold step. `t` is the match's `sort_time`. */
  after(result: MatchResult, t: number | undefined, before: AsOfBefore | undefined, view: AsOfModelView): void {
    if (this.#error !== undefined || before === undefined) return;
    try {
      if (before.matchKey !== result.matchKey) throw new Error(`AsOfTickCapture: after(${result.matchKey}) does not follow before(${before.matchKey})`);
      if (t === undefined) throw new Error(`AsOfTickCapture: no sort_time for ${result.matchKey}`);
      const sources = { spr: view.state, sigma: view.sigma, rp: view.rp, vars: this.vars };
      this.folds.push({
        eventKey: result.eventKey,
        matchKey: result.matchKey,
        t,
        compLevel: result.compLevel,
        L: readAsOfLeagueTuple({ spr: view.state, sigma: view.sigma, rp: view.rp, meanShift: view.meanShift, vars: this.vars }),
        Lb: before.league,
        teams: before.keys.map((teamKey, j) => ({ teamKey, before: before.tuples[j]!, after: readAsOfTeamTuple(teamKey, sources) })),
      });
    } catch (error) {
      this.#error = error;
    }
  }
}

/** The `vars` every as-of object carries. */
export function asOfVarsOf(ruleModule: RpRuleModule | undefined): string[] {
  return ruleModule?.thresholdVariables.map((v) => v.name) ?? [];
}

export interface WriteAsOfFoldsParams {
  readonly eventKey: string;
  readonly season: number;
  readonly vars: readonly string[];
  readonly folds: readonly AsOfFold[];
  readonly stamp: AsOfStamp;
}

export class AsOfLiveWriteError extends Error {
  constructor(message: string) {
    super(`writeAsOfFolds: ${message}`);
    this.name = "AsOfLiveWriteError";
  }
}

function sameVars(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((name, v) => name === b[v]);
}

async function readParsed<T>(env: Env, counter: SubrequestCounter, key: string, schema: { parse(input: unknown): T }): Promise<T | undefined> {
  const text = await readArtifactObject(env, counter, key);
  return text === undefined ? undefined : schema.parse(JSON.parse(text));
}

/**
 * Cuts the LOG back to its INDEX's rows. The LOG is put first, so a failed INDEX put leaves rows no
 * INDEX names, and the reducer refuses a LOG longer than its INDEX. Without this the event would
 * stop capturing for good. Any other mismatch throws.
 */
export function withoutOrphanRows(eventKey: string, index: AsOfIndex | undefined, log: AsOfLog | undefined): AsOfLog | undefined {
  const indexed = index?.m.length ?? 0;
  if (log === undefined || log.rows.length <= indexed) return log;
  for (let i = 0; i < indexed; i++) {
    if (log.rows[i]!.k !== index!.m[i]![0]) throw new AsOfLiveWriteError(`${eventKey}: LOG row ${i} is ${log.rows[i]!.k}, its INDEX names ${index!.m[i]![0]}`);
  }
  return { ...log, rows: log.rows.slice(0, indexed) };
}

/** The season object as read, with the etag for its put back. */
interface SeasonRead {
  readonly season: AsOfSeason;
  readonly etag: string | undefined;
}

async function readSeason(env: Env, counter: SubrequestCounter, key: string): Promise<SeasonRead | undefined> {
  const read = await readArtifactObjectWithEtag(env, counter, key);
  return read === undefined ? undefined : { season: AsOfSeasonSchema.parse(JSON.parse(read.text)), etag: read.etag };
}

/** The put condition: the same etag, or still absent (`*`). Unconditional only for a test fake. */
function seasonCondition(read: SeasonRead | undefined): R2Conditional | undefined {
  if (read === undefined) return { etagDoesNotMatch: "*" };
  return read.etag === undefined ? undefined : { etagMatches: read.etag };
}

/**
 * Lays this tick's moved tails over a season object another invocation wrote. Where both moved a
 * tail, the later position wins.
 */
export function mergeAsOfSeasonTails(fresh: AsOfSeason, moved: ReadonlyMap<string, AsOfPointer>, stamp: AsOfStamp): AsOfSeason {
  const tails = { ...fresh.tails };
  for (const [teamKey, ours] of moved) {
    const theirs = tails[teamKey];
    if (theirs === undefined || compareAsOfPositions(ours[0], [ours[1], ours[2]], theirs[0], [theirs[1], theirs[2]]) > 0) tails[teamKey] = ours;
  }
  return { ...fresh, ...stamp, tails };
}

/**
 * Phase B: folds into the event's INDEX and LOG and the season object. Throws rather than corrupt an
 * object, and never replaces a corrupt one with a fresh one, which would drop earlier rows.
 */
export async function writeAsOfFolds(env: Env, counter: SubrequestCounter, params: WriteAsOfFoldsParams): Promise<void> {
  if (params.folds.length === 0) return;
  const keyParams = { algorithmId: params.stamp.algorithmId, version: params.stamp.algorithmVersion };
  const indexKey = asOfIndexKey({ eventKey: params.eventKey, ...keyParams });
  const logKey = asOfLogKey({ eventKey: params.eventKey, ...keyParams });
  const seasonKey = asOfSeasonKey({ season: params.season, ...keyParams });

  const index = await readParsed(env, counter, indexKey, AsOfIndexSchema);
  const log = await readParsed(env, counter, logKey, AsOfLogSchema);
  const seasonRead = await readSeason(env, counter, seasonKey);
  const season = seasonRead?.season ?? createAsOfSeason({ season: params.season, vars: params.vars, L0: null, stamp: params.stamp });
  const checkVars = (label: string, vars: readonly string[] | undefined): void => {
    if (vars !== undefined && !sameVars(vars, params.vars)) {
      throw new AsOfLiveWriteError(`${params.eventKey}: the ${label}'s vars [${vars.join(", ")}] are not the season rule module's [${params.vars.join(", ")}]`);
    }
  };
  checkVars("season object", season.vars);
  checkVars("INDEX", index?.vars);
  checkVars("LOG", log?.vars);

  const tailsBefore = { ...season.tails };
  let state: AsOfEventState = { index, log: withoutOrphanRows(params.eventKey, index, log), season };
  for (const fold of params.folds) {
    if (fold.eventKey !== params.eventKey) throw new AsOfLiveWriteError(`${fold.matchKey} is not a ${params.eventKey} match`);
    state = applyAsOfFold(state, fold, params.stamp);
  }

  await writeAsOfObject(env, counter, "asof-log", logKey, state.log);
  await writeAsOfObject(env, counter, "asof", indexKey, state.index);
  if (await writeAsOfObject(env, counter, "asof-season", seasonKey, state.season, seasonCondition(seasonRead))) return;

  // Another invocation wrote the season object. Retry once with this tick's tails laid over it.
  const moved = new Map<string, AsOfPointer>();
  for (const [teamKey, tail] of Object.entries(state.season.tails)) if (tailsBefore[teamKey] !== tail) moved.set(teamKey, tail);
  const freshRead = await readSeason(env, counter, seasonKey);
  if (freshRead !== undefined) checkVars("season object", freshRead.season.vars);
  const fresh = freshRead?.season ?? createAsOfSeason({ season: params.season, vars: params.vars, L0: null, stamp: params.stamp });
  if (await writeAsOfObject(env, counter, "asof-season", seasonKey, mergeAsOfSeasonTails(fresh, moved, params.stamp), seasonCondition(freshRead))) return;
  throw new AsOfLiveWriteError(`${params.eventKey}: the season object changed under this tick twice; ${moved.size} tails were not written`);
}
