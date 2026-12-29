/**
 * Walk forward replay. `WalkForwardSimulator` holds the only reference to the match list, and every
 * `predict` gets `toLeakProofUpcoming`, a Proxy that throws on reading an outcome key and omits
 * outcome keys from enumeration. That stays legal only while `MatchResult` objects are not frozen.
 *
 * The guard lives in `core/algorithms/leakProof.ts` because this file imports `better-sqlite3`, which
 * the Worker cannot.
 */
import type { AlgorithmModule, MatchResult, Prediction } from "../core/algorithms/types.js";
import { toLeakProofUpcoming } from "../core/algorithms/leakProof.js";
import { isOfficialEventType } from "../core/algorithms/eventTypes.js";
import { applyColdStartTie, NO_COLD_START_INDEX } from "../core/scoring/coldStart.js";
import { selectEventAlliancesForSeason, selectMatchesChronological, type Corpus } from "../corpus/db.js";

export { toLeakProofUpcoming, OUTCOME_KEYS } from "../core/algorithms/leakProof.js";

export interface PredictionRecord {
  match: MatchResult;
  prediction: Prediction;
  /**
   * The published display band per alliance, from its Sigma Scores, walk forward. Sigma algorithms
   * only. Never the win odds variance. Attached after the replay by the SigmaScout layer. Event and
   * team artifacts read this one object, so their bands match.
   */
  matchBand?: { red?: number; blue?: number };
  /**
   * Present only when `true`: all six robots are on their first ever match and `pRedWin` was forced
   * to 0.5. Consumers read this stamp rather than re-deriving it.
   */
  coldStart?: true;
}

/** One (match, algorithm) prediction from a shared stream run. */
export interface MultiAlgorithmPredictionRecord {
  match: MatchResult;
  algorithmId: string;
  prediction: Prediction;
  /** See `PredictionRecord.coldStart`. */
  coldStart?: true;
}

export interface SeasonStreamOptions {
  /**
   * Replay offseason events (default off). Scoring always excludes them. The Worker needs them
   * replayable for its live freshness test.
   */
  includeOffseason?: boolean;
}

/**
 * One chronological match list for a whole season. Events that run at the same time interleave by
 * time played; replaying event by event would leak results that had not happened yet. Ordering comes
 * only from `selectMatchesChronological`.
 */
export function buildSeasonStream(
  corpus: Corpus,
  season: number,
  options: SeasonStreamOptions = {}
): MatchResult[] {
  const matches = selectMatchesChronological(corpus, {
    year: season,
    excludeOffseason: !options.includeOffseason,
  });
  return withAlliancePicks(matches, selectEventAlliancesForSeason(corpus, season));
}

/**
 * Sets `alliancePicks` on playoff matches after the event's last qualification match. A few events
 * timestamp a playoff match before that, when picks did not exist yet. Mutates and returns `matches`.
 */
export function withAlliancePicks(
  matches: MatchResult[],
  alliancesByEvent: ReadonlyMap<string, readonly { readonly picks: readonly string[] }[]>
): MatchResult[] {
  const lastQual = new Map<string, number>();
  matches.forEach((match, index) => {
    if (match.compLevel === "qm") lastQual.set(match.eventKey, index);
  });
  const picksByEvent = new Map<string, readonly (readonly string[])[]>();
  matches.forEach((match, index) => {
    if (match.compLevel === "qm" || index < (lastQual.get(match.eventKey) ?? -1)) return;
    let picks = picksByEvent.get(match.eventKey);
    if (picks === undefined) {
      const alliances = alliancesByEvent.get(match.eventKey);
      if (alliances === undefined) return;
      picks = alliances.map((alliance) => alliance.picks);
      picksByEvent.set(match.eventKey, picks);
    }
    match.alliancePicks = picks;
  });
  return matches;
}

export class WalkForwardSimulator {
  readonly #matches: readonly MatchResult[];
  readonly #coldStartIndex: ReadonlySet<string>;

  /**
   * `coldStartIndex` must come from the whole corpus (`corpusColdStartIndex`). The simulator only
   * holds one stream, so it cannot derive it.
   */
  constructor(chronologicalMatches: readonly MatchResult[], coldStartIndex: ReadonlySet<string> = NO_COLD_START_INDEX) {
    this.#matches = chronologicalMatches;
    this.#coldStartIndex = coldStartIndex;
  }

  /** Predicts, then updates, for each match in order. Never reorder those two calls. */
  run<S>(algorithm: AlgorithmModule<S>, teams: readonly string[]): PredictionRecord[] {
    let state = algorithm.initState([...teams]);
    const predictions: PredictionRecord[] = [];
    for (const result of this.#matches) {
      const rawPrediction = algorithm.predict(state, toLeakProofUpcoming(result));
      const isColdStart = this.#coldStartIndex.has(result.matchKey);
      const prediction = isColdStart ? applyColdStartTie(rawPrediction) : rawPrediction;
      predictions.push({ match: result, prediction, ...(isColdStart ? { coldStart: true as const } : {}) });
      // A cold start match still updates the algorithm; it is just not scored.
      state = algorithm.update(state, result);
    }
    return predictions;
  }

  /**
   * Runs every algorithm over one shared stream; all of them get the identical upcoming object per
   * match. `initialStates` carries state in across a season boundary. `onMatchComplete` runs after
   * each `update`.
   *
   * The returned array also carries two state maps, which are not interchangeable:
   * - `finalStates`: state after the last replayed match of any kind. Use it for telemetry, the
   *   Worker seed and comparisons with external references.
   * - `carryStates`: what to hand `carrySeason`. For an algorithm with
   *   `carryFrom: "last-official-match"` it is the state after the last official match, so exhibition
   *   play cannot seed the next season. With no official match it falls back to the final state.
   */
  runAll(
    algorithms: readonly AlgorithmModule<any>[],
    teams: readonly string[],
    initialStates?: ReadonlyMap<string, unknown>,
    onMatchComplete?: (match: MatchResult, algorithmId: string, state: unknown) => void
  ): MultiAlgorithmPredictionRecord[] & {
    finalStates: ReadonlyMap<string, unknown>;
    carryStates: ReadonlyMap<string, unknown>;
  } {
    const states = new Map<string, unknown>(
      algorithms.map((algorithm) => [algorithm.id, initialStates?.get(algorithm.id) ?? algorithm.initState([...teams])])
    );
    const records: MultiAlgorithmPredictionRecord[] = [];
    // State after the latest official match, for algorithms that ask for it.
    const lastOfficialStates = new Map<string, unknown>();
    const wantsLastOfficial = algorithms.some((algorithm) => algorithm.carryFrom === "last-official-match");

    for (const result of this.#matches) {
      const upcoming = toLeakProofUpcoming(result);
      const isOfficial = wantsLastOfficial && isOfficialEventType(result.eventType);
      const isColdStart = this.#coldStartIndex.has(result.matchKey);
      for (const algorithm of algorithms) {
        const state = states.get(algorithm.id);
        const rawPrediction = algorithm.predict(state, upcoming);
        const prediction = isColdStart ? applyColdStartTie(rawPrediction) : rawPrediction;
        records.push({
          match: result,
          algorithmId: algorithm.id,
          prediction,
          ...(isColdStart ? { coldStart: true as const } : {}),
        });
        const nextState = algorithm.update(state, result);
        states.set(algorithm.id, nextState);
        if (isOfficial && algorithm.carryFrom === "last-official-match") {
          lastOfficialStates.set(algorithm.id, nextState);
        }
        onMatchComplete?.(result, algorithm.id, nextState);
      }
    }

    const carryStates = new Map<string, unknown>(states);
    for (const [algorithmId, officialState] of lastOfficialStates) {
      carryStates.set(algorithmId, officialState);
    }

    return Object.assign(records, { finalStates: states, carryStates });
  }
}
