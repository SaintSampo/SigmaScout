/**
 * The offline as-of capture: builds one season's INDEX, LOG and season objects
 * from a replay's own folds, through the same `applyAsOfFold` the Worker uses.
 *
 * Two hooks because the replay folds in two passes: SPR's state moves in
 * `onMatchComplete`, Sigma and RP later in `foldLayer`. The publisher and
 * `scripts/verifyAsOfOracle.ts` both drive this class. It never mutates what it
 * reads.
 */
import type { MatchResult } from "../core/algorithms/types.js";
import type { SprState } from "../core/algorithms/spr.js";
import type { RpPopulationState, RpTeamBeliefs } from "../core/rankingPoints/empiricalMoments.js";
import type { RpMeanShiftState } from "../core/rankingPoints/meanShift.js";
import type { SigmaBelief, SigmaPopulation } from "../wire/sigmaScore.js";
import {
  applyAsOfFold,
  asOfTupleKeys,
  asOfTupleParts,
  createAsOfSeason,
  createAsOfStart,
  readAsOfLeagueTuple,
  readAsOfRpPart,
  readAsOfSigmaPart,
  readAsOfSprPart,
  readAsOfTeamTuple,
  type AsOfFoldTeam,
  type AsOfIndex,
  type AsOfLog,
  type AsOfRpSource,
  type AsOfSeason,
  type AsOfSigmaSource,
  type AsOfSprPart,
  type AsOfStamp,
  type AsOfStart,
  type AsOfTeamTuple,
} from "../wire/asOfState.js";

/** The read-only slice of `SigmaScoutLayer` the capture reads. */
export interface AsOfCaptureLayer {
  sigmaBeliefFor(teamKey: string): SigmaBelief | undefined;
  sigmaPopulation(): SigmaPopulation | undefined;
  rpBeliefsFor(teamKey: string): RpTeamBeliefs | undefined;
  rpPopulationState(): RpPopulationState | undefined;
  rpMeanShiftState(): RpMeanShiftState | undefined;
  /** Read once, for the season start object's keys. */
  sigmaBeliefs(): ReadonlyMap<string, SigmaBelief>;
  /** Read once, for the season start object's keys. */
  rpVariableBeliefs(): ReadonlyMap<string, RpTeamBeliefs>;
}

export interface AsOfSeasonCaptureOptions {
  readonly season: number;
  /** The rule module's threshold variable names in order (`[]` without one). */
  readonly vars: readonly string[];
  /** SPR's state before the first match: carried, or `initState`. */
  readonly initialState: SprState;
  readonly stamp: AsOfStamp;
  /** Every folded match must have a sort_time. */
  readonly sortTimeOf: (matchKey: string) => number | undefined;
}

/** Saved by `onMatchComplete` until the match's layer fold. */
interface PendingMatch {
  readonly matchKey: string;
  readonly keys: readonly string[];
  readonly sprBefore: readonly (AsOfSprPart | null)[];
  readonly sprAfter: readonly (AsOfSprPart | null)[];
  readonly logTau: number;
  readonly scale: number;
  /** SPR's league pair before the match. */
  readonly logTauBefore: number;
  readonly scaleBefore: number;
}

export interface AsOfSeasonCaptureResult {
  readonly season: AsOfSeason;
  /** Read when the layer was attached. */
  readonly start: AsOfStart;
  /** By event key, in first fold order. */
  readonly indexes: ReadonlyMap<string, AsOfIndex>;
  readonly logs: ReadonlyMap<string, AsOfLog>;
}

export class AsOfCaptureError extends Error {
  constructor(message: string) {
    super(`asOfCapture: ${message}`);
    this.name = "AsOfCaptureError";
  }
}

export class AsOfSeasonCapture {
  readonly #options: AsOfSeasonCaptureOptions;
  #previous: SprState;
  readonly #pending: PendingMatch[] = [];
  #consumed = 0;
  #layer: AsOfCaptureLayer | undefined;
  #season: AsOfSeason | undefined;
  #start: AsOfStart | undefined;
  readonly #indexes = new Map<string, AsOfIndex>();
  readonly #logs = new Map<string, AsOfLog>();

  constructor(options: AsOfSeasonCaptureOptions) {
    this.#options = options;
    this.#previous = options.initialState;
  }

  /** Call after SPR's `update` for every match, in stream order, with the returned state. */
  onMatchComplete(match: MatchResult, state: SprState): void {
    const keys = asOfTupleKeys(match.redTeams, match.blueTeams);
    const before = this.#previous;
    this.#pending.push({
      matchKey: match.matchKey,
      keys,
      sprBefore: keys.map((key) => (asOfTupleParts(key).spr ? readAsOfSprPart(before, key) : null)),
      sprAfter: keys.map((key) => (asOfTupleParts(key).spr ? readAsOfSprPart(state, key) : null)),
      logTau: state.logTau,
      scale: state.scale,
      logTauBefore: before.logTau,
      scaleBefore: before.scale,
    });
    this.#previous = state;
  }

  /** Call before the layer's first fold: `L0` is read here. */
  attachLayer(layer: AsOfCaptureLayer): void {
    if (this.#layer !== undefined) throw new AsOfCaptureError(`season ${this.#options.season} already has a layer`);
    this.#layer = layer;
    this.#season = createAsOfSeason({
      season: this.#options.season,
      vars: this.#options.vars,
      L0: readAsOfLeagueTuple({ spr: this.#options.initialState, ...this.#leagueSources(layer) }),
      stamp: this.#options.stamp,
    });
    const { sigma, rp } = this.#teamSources(layer);
    const sources = { spr: this.#options.initialState, sigma, rp, vars: this.#options.vars };
    const keys = new Set([...this.#options.initialState.teams.keys(), ...layer.sigmaBeliefs().keys(), ...layer.rpVariableBeliefs().keys()]);
    const teams = new Map<string, AsOfTeamTuple>();
    for (const key of keys) teams.set(key, readAsOfTeamTuple(key, sources));
    this.#start = createAsOfStart({ season: this.#options.season, vars: this.#options.vars, teams, stamp: this.#options.stamp });
  }

  /**
   * Wraps the layer's fold of one record. Order must match `onMatchComplete`;
   * a mismatch throws rather than misfiling a row.
   */
  foldLayer<T>(match: MatchResult, fold: () => T): T {
    const layer = this.#layer;
    if (layer === undefined) throw new AsOfCaptureError(`season ${this.#options.season}: foldLayer before attachLayer`);
    const pending = this.#pending[this.#consumed];
    if (pending === undefined || pending.matchKey !== match.matchKey) {
      throw new AsOfCaptureError(`layer fold of ${match.matchKey} does not follow the replay's order (expected ${pending?.matchKey ?? "no further match"})`);
    }
    this.#pending[this.#consumed] = undefined as unknown as PendingMatch;
    this.#consumed += 1;
    const t = this.#options.sortTimeOf(match.matchKey);
    if (t === undefined) throw new AsOfCaptureError(`no sort_time for ${match.matchKey}`);

    const { sigma, rp } = this.#teamSources(layer);
    const vars = this.#options.vars;
    const level2 = pending.keys.map((key) => asOfTupleParts(key).level2);
    const sigmaBefore = pending.keys.map((key, j) => (level2[j] ? readAsOfSigmaPart(sigma, key) : null));
    const rpBefore = pending.keys.map((key, j) => (level2[j] ? readAsOfRpPart(rp, key, vars) : null));
    // `lb`, if this match opens an INDEX: SPR's pair as its `update` saw it, the layer's before its fold.
    const Lb = readAsOfLeagueTuple({ spr: { logTau: pending.logTauBefore, scale: pending.scaleBefore }, ...this.#leagueSources(layer) });

    const result = fold();

    const teams: AsOfFoldTeam[] = pending.keys.map((teamKey, j) => {
      const before: AsOfTeamTuple = [pending.sprBefore[j]!, sigmaBefore[j]!, rpBefore[j]!];
      const after: AsOfTeamTuple = [pending.sprAfter[j]!, level2[j] ? readAsOfSigmaPart(sigma, teamKey) : null, level2[j] ? readAsOfRpPart(rp, teamKey, vars) : null];
      return { teamKey, before, after };
    });
    const L = readAsOfLeagueTuple({ spr: { logTau: pending.logTau, scale: pending.scale }, ...this.#leagueSources(layer) });
    const folded = applyAsOfFold(
      { index: this.#indexes.get(match.eventKey), log: this.#logs.get(match.eventKey), season: this.#season! },
      { eventKey: match.eventKey, matchKey: match.matchKey, t, compLevel: match.compLevel, L, Lb, teams },
      this.#options.stamp
    );
    this.#indexes.set(match.eventKey, folded.index);
    this.#logs.set(match.eventKey, folded.log);
    return result;
  }

  /** Throws when a replayed match never reached the layer fold. */
  finish(): AsOfSeasonCaptureResult {
    if (this.#consumed !== this.#pending.length) {
      throw new AsOfCaptureError(`season ${this.#options.season}: ${this.#pending.length - this.#consumed} replayed match(es) never reached the layer fold`);
    }
    const season = this.#season;
    if (season === undefined || this.#start === undefined) throw new AsOfCaptureError(`season ${this.#options.season}: finish before attachLayer`);
    return { season, start: this.#start, indexes: this.#indexes, logs: this.#logs };
  }

  #teamSources(layer: AsOfCaptureLayer): { sigma: AsOfSigmaSource; rp: AsOfRpSource } {
    return {
      sigma: { beliefFor: (teamKey) => layer.sigmaBeliefFor(teamKey), population: () => layer.sigmaPopulation() },
      rp: { beliefsFor: (teamKey) => layer.rpBeliefsFor(teamKey), populationState: () => layer.rpPopulationState() },
    };
  }

  #leagueSources(layer: AsOfCaptureLayer): Omit<Parameters<typeof readAsOfLeagueTuple>[0], "spr"> {
    const { sigma, rp } = this.#teamSources(layer);
    return { sigma, rp, meanShift: { toState: () => layer.rpMeanShiftState() }, vars: this.#options.vars };
  }
}
