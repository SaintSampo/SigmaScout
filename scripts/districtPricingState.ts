/**
 * Replays the warmup seasons and then the target season, each cut at an as-of
 * instant by each match's own timestamp, and returns the SPR state, layer and
 * pricing closures the district bake needs. It follows the publisher's season
 * replay. Reads the corpus read-only; no network and no credentials.
 *
 * The district artifact is not scoped to one algorithm but the baked pmfs are,
 * so the baked block records its own algorithm id and version.
 */
import { openCorpusReadOnly, type Corpus } from "../packages/corpus/db.js";
import { TOTAL_METRIC_KEY, type AlgorithmModule, type MatchResult, type Prediction, type UpcomingMatch } from "../packages/core/algorithms/types.js";
import type { AllianceMemberRating } from "../packages/core/algorithms/simulation/allianceWinProbability.js";
import { RP_RULE_MODULES } from "../packages/core/rankingPoints/rules.js";
import { RpMeanShiftAccumulator } from "../packages/core/rankingPoints/meanShift.js";
import { corpusColdStartIndex } from "../packages/harness/corpusColdStart.js";
import { BASE_PUBLISH_ALGORITHMS, makeRankingPointFiller, teamsWithoutSigmaScore } from "../packages/harness/publish.js";
import { buildSeasonStream, WalkForwardSimulator } from "../packages/harness/replay.js";
import { seasonBoundaryFor } from "../packages/harness/seasonBoundary.js";
import { SigmaScoutLayer } from "../packages/harness/sigmaScoutLayer.js";
import { usesSigmaScore } from "../packages/harness/sigmaScore.js";
import { candidateRosterRatings, candidateSigmaMap, type SigmaSeasonCarry } from "../packages/harness/sigmaCarry.js";

/** The default corpus path, the same literal every other script in this directory uses. */
export const CORPUS_PATH = "data/corpus.sqlite";

/** Raised for a state this module refuses to hand back half-built. */
export class DistrictPricingStateError extends Error {
  constructor(message: string) {
    super(`districtPricingState: ${message}`);
    this.name = "DistrictPricingStateError";
  }
}

interface EventStartRow {
  event_key: string;
  start_date: string | null;
}

/** `asOf` as epoch milliseconds, or a typed refusal. */
function parseAsOf(asOf: string): number {
  const instant = Date.parse(asOf);
  if (Number.isNaN(instant)) throw new DistrictPricingStateError(`as-of instant "${asOf}" is not a parseable date`);
  return instant;
}

/**
 * Events of `season` whose start date is strictly before `asOf`. A null start
 * date counts as started. That is the opposite of `eventStillAhead`, on
 * purpose: an event with real rows must not lose its evidence.
 */
export function startedEventKeysAsOf(db: Corpus, season: number, asOf: string): ReadonlySet<string> {
  const rows = db.prepare(`SELECT event_key, start_date FROM events WHERE year = ?`).all(season) as EventStartRow[];
  const instant = parseAsOf(asOf);
  const started = new Set<string>();
  for (const row of rows) {
    if (row.start_date === null) {
      started.add(row.event_key);
      continue;
    }
    const start = Date.parse(row.start_date);
    if (Number.isNaN(start) || start < instant) started.add(row.event_key);
  }
  return started;
}

/**
 * The walk forward cut: every played match of `season` stamped at or after
 * `asOf`. Keyed on each match's own time, not the event's start date, so an
 * instant inside an event does not leak that event's later matches.
 * `sort_time` is epoch ms (`matchSortTime`). For a match with no TBA time it is
 * a composite of the event's start date and play order, so the cut is only
 * approximate there. At the run's own clock the set is empty.
 */
export function playedMatchKeysAtOrAfter(db: Corpus, season: number, asOf: string): ReadonlySet<string> {
  const instant = parseAsOf(asOf);
  const rows = db
    .prepare(
      `SELECT m.match_key AS match_key FROM matches m JOIN events e ON e.event_key = m.event_key
       WHERE e.year = ? AND m.winner IS NOT NULL AND m.sort_time >= ?`
    )
    .all(season, instant) as { match_key: string }[];
  return new Set(rows.map((row) => row.match_key));
}

/**
 * Events underway at `asOf`: at least one match played strictly before it.
 * District points at an event count as earned only for these. An event with no
 * played match in the corpus falls back to its start date.
 */
export function underwayEventKeysAsOf(db: Corpus, season: number, asOf: string): ReadonlySet<string> {
  const instant = parseAsOf(asOf);
  const rows = db
    .prepare(
      `SELECT e.event_key AS event_key, MIN(m.sort_time) AS first_played
       FROM events e LEFT JOIN matches m ON m.event_key = e.event_key AND m.winner IS NOT NULL
       WHERE e.year = ? GROUP BY e.event_key`
    )
    .all(season) as { event_key: string; first_played: number | null }[];
  const started = startedEventKeysAsOf(db, season, asOf);
  const underway = new Set<string>();
  for (const row of rows) {
    const isUnderway = row.first_played === null ? started.has(row.event_key) : row.first_played < instant;
    if (isUnderway) underway.add(row.event_key);
  }
  return underway;
}

/**
 * Events of `season` finished by `asOf`: every played match is strictly before
 * it. An event with no played match counts as finished once its start date has
 * passed. Used to tell whether a DCMP field was knowable at the instant.
 */
export function finishedEventKeysAsOf(db: Corpus, season: number, asOf: string): ReadonlySet<string> {
  const instant = parseAsOf(asOf);
  const rows = db
    .prepare(
      `SELECT e.event_key AS event_key, MAX(m.sort_time) AS last_played
       FROM events e LEFT JOIN matches m ON m.event_key = e.event_key AND m.winner IS NOT NULL
       WHERE e.year = ? GROUP BY e.event_key`
    )
    .all(season) as { event_key: string; last_played: number | null }[];
  const started = startedEventKeysAsOf(db, season, asOf);
  const finished = new Set<string>();
  for (const row of rows) {
    const isFinished = row.last_played === null ? started.has(row.event_key) : row.last_played < instant;
    if (isFinished) finished.add(row.event_key);
  }
  return finished;
}

export interface BuildDistrictPricingStateOptions {
  /** The season whose events are to be priced. */
  readonly season: number;
  /** Seasons replayed before the target one. `[]` replays the target season cold. */
  readonly warmupSeasons: readonly number[];
  /** Only played matches stamped strictly before this instant are replayed. */
  readonly asOf: string;
  /** The resolved SPR algorithm, or a test's own module. */
  readonly algorithm: AlgorithmModule<any>;
  /**
   * Sigma carry between seasons (`packages/harness/sigmaCarry.ts`). On unless
   * `false`. `false` is for verification only (`publishDistricts --no-sigma-carry`,
   * dry run only).
   */
  readonly sigmaCarry?: boolean;
  /**
   * RP cold team prior (`docs/models/rp-cold-prior-prereg.md`). On unless
   * `false`, which is for verification only (`publishDistricts
   * --no-rp-cold-prior`, dry run only).
   */
  readonly rpColdPrior?: boolean;
}

export interface DistrictPricingState {
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  /** Always `"current-state"`: an unstarted event's state is the current state. */
  readonly pricedFrom: "current-state";
  readonly asOf: string;
  /** Every season actually replayed, ascending, warmup first. */
  readonly replayedSeasons: readonly number[];
  /** Matches replayed across all seasons. */
  readonly matchesReplayed: number;
  /** Played matches the as-of cut dropped. Zero at the run's own clock. */
  readonly matchesTruncated: number;
  /** `finalStates`: the state after the last replayed match. */
  readonly endState: unknown;
  /** The target season's layer, folded over the truncated played stream. */
  readonly layer: SigmaScoutLayer;
  /** Total and Sigma per roster team. A team the replay never rated is absent. */
  readonly ratingsFor: (roster: readonly string[]) => ReadonlyMap<string, AllianceMemberRating>;
  /** A bound `predict`, or `undefined` when the all or nothing roster rule rejects the roster. */
  readonly predictFor: (roster: readonly string[]) => ((match: UpcomingMatch) => Prediction) | undefined;
  /** The roster teams that caused `predictFor` to refuse. */
  readonly teamsWithoutSigmaFor: (roster: readonly string[]) => string[];
  /** Whether the Sigma carry priced this state. */
  readonly sigmaCarry: boolean;
}

/**
 * The SPR algorithm the district bake prices from, or `null`. Every skipped
 * algorithm is logged, so a publish never changes its pricing model silently.
 */
export function resolveDistrictPricingAlgorithm(): AlgorithmModule<any> | null {
  const resolved: AlgorithmModule<any>[] = [];
  for (const [id, algorithm] of Object.entries(BASE_PUBLISH_ALGORITHMS)) {
    if (!usesSigmaScore(id)) {
      console.log(`districtPricingState: skipping algorithm "${id}" — it publishes no Sigma Score, so it cannot price an alliance`);
      continue;
    }
    resolved.push(algorithm);
  }
  if (resolved.length === 0) return null;
  if (resolved.length > 1) {
    console.log(
      `districtPricingState: ${resolved.length} Sigma-Score algorithms resolved (${resolved.map((a) => a.id).join(", ")}) — pricing from "${resolved[0]!.id}"`
    );
  }
  return resolved[0]!;
}

/**
 * Replays `warmupSeasons` then `season`, cut at `asOf`, and returns what a
 * district bake prices from. The boundary is per match, so it is only as exact
 * as `sort_time`. Returns `null` when nothing was replayed.
 */
export function buildDistrictPricingState(db: Corpus, options: BuildDistrictPricingStateOptions): DistrictPricingState | null {
  const { season, asOf, algorithm } = options;
  const sigmaCarryOn = options.sigmaCarry !== false;
  const rpColdPriorOn = options.rpColdPrior !== false;
  const seasons =[...options.warmupSeasons].filter((s) => s < season).sort((a, b) => a - b);
  seasons.push(season);

  const coldStartIndex = corpusColdStartIndex(db);

  let carriedState: unknown;
  let endState: unknown;
  let layer: SigmaScoutLayer | undefined;
  let matchesReplayed = 0;
  let matchesTruncated = 0;
  /** Carry into the next replayed season. Never set when the carry is off. */
  let sigmaCarry: SigmaSeasonCarry | undefined;

  for (const [seasonIdx, s] of seasons.entries()) {
    const fullStream = buildSeasonStream(db, s, { includeOffseason: true });
    // Warmup seasons are cut too: `asOf` can fall inside one.
    const cut = playedMatchKeysAtOrAfter(db, s, asOf);
    const stream = cut.size === 0 ? fullStream : fullStream.filter((m) => !cut.has(m.matchKey));
    matchesTruncated += fullStream.length - stream.length;
    matchesReplayed += stream.length;

    const teams = [...new Set(stream.flatMap((m) => [...m.redTeams, ...m.blueTeams]))];
    const boundary = seasonBoundaryFor(seasons, seasonIdx);
    let initialStates: ReadonlyMap<string, unknown> | undefined;
    if (!boundary.isColdStart && carriedState !== undefined && algorithm.carrySeason) {
      initialStates = new Map<string, unknown>([[algorithm.id, algorithm.carrySeason(carriedState, boundary)]]);
    }

    const talentAfterMatch = new Map<string, Map<string, number>>();
    const onMatchComplete = (match: MatchResult, algorithmId: string, state: unknown): void => {
      if (algorithmId !== algorithm.id) return;
      if (!usesSigmaScore(algorithmId)) return;
      const involved = [...match.redTeams, ...match.blueTeams];
      const metrics = algorithm.teamMetrics(state, involved);
      const talent = new Map<string, number>();
      for (const teamKey of involved) {
        const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
        if (total !== undefined) talent.set(teamKey, total);
      }
      talentAfterMatch.set(match.matchKey, talent);
    };

    const simulator = new WalkForwardSimulator(stream, coldStartIndex);
    const records = simulator.runAll([algorithm], teams, initialStates, onMatchComplete);
    carriedState = records.carryStates.get(algorithm.id);

    // The carry turns on by the key being present, so write it only when on.
    // `rpColdPrior` is always set, never left to the layer's default.
    const layerOptions = {
      ...(sigmaCarryOn ? { sigmaCarry: { from: boundary.isColdStart ? undefined : sigmaCarry } } : {}),
      rpColdPrior: rpColdPriorOn,
    };
    if (s === season) {
      // `finalStates` (where the replay ended), not `carryStates`, which may stop at the last official match.
      endState = records.finalStates.get(algorithm.id);
      layer = new SigmaScoutLayer(RP_RULE_MODULES[s], algorithm.id, layerOptions);
      for (const record of records) {
        if (record.algorithmId !== algorithm.id) continue;
        layer.foldPlayed(record.match, record.prediction, talentAfterMatch.get(record.match.matchKey));
      }
    } else if (sigmaCarryOn) {
      // A Sigma only layer (no rule module), just to hand the next season its carry.
      const warmupLayer = new SigmaScoutLayer(undefined, algorithm.id, layerOptions);
      for (const record of records) {
        if (record.algorithmId !== algorithm.id) continue;
        warmupLayer.foldPlayed(record.match, record.prediction, talentAfterMatch.get(record.match.matchKey));
      }
      sigmaCarry = warmupLayer.sigmaCarryOut();
    }
  }

  if (layer === undefined || matchesReplayed === 0) return null;

  const ruleModule = RP_RULE_MODULES[season];
  const sigmaByTeam = layer.sigmaScoreByTeam();
  if (ruleModule !== undefined && layer.rpAccumulator === undefined) {
    throw new DistrictPricingStateError(
      `season ${season} replayed ${matchesReplayed} match(es) but algorithm "${algorithm.id}" published no ranking-point accumulator — refusing to hand back a half-built pricing state`
    );
  }
  const resolvedLayer = layer;
  const resolvedState = endState;

  /**
   * The rookie rule's rating for every roster team. Only used with the carry on.
   */
  const rookieRatings = (roster: readonly string[]) => {
    const metrics = algorithm.teamMetrics(resolvedState, [...roster]);
    const totalByTeam = new Map<string, number>();
    for (const teamKey of roster) {
      const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
      if (total !== undefined) totalByTeam.set(teamKey, total);
    }
    return candidateRosterRatings({
      roster,
      totalByTeam,
      unseenTotal: algorithm.unseenTeamMetrics?.(resolvedState)?.[TOTAL_METRIC_KEY]?.value,
      sigmaByTeam,
      priorSigmaAtTalent: (talent) => resolvedLayer.sigmaPriorAtTalent(talent),
    });
  };

  return {
    algorithmId: algorithm.id,
    algorithmVersion: algorithm.version,
    pricedFrom: "current-state",
    asOf,
    replayedSeasons: seasons,
    matchesReplayed,
    matchesTruncated,
    endState: resolvedState,
    layer: resolvedLayer,
    sigmaCarry: sigmaCarryOn,
    ratingsFor: (roster) => {
      const ratings = new Map<string, AllianceMemberRating>();
      if (sigmaCarryOn) {
        for (const [teamKey, rating] of rookieRatings(roster)) ratings.set(teamKey, { teamKey, total: rating.total, sigma: rating.sigma });
        return ratings;
      }
      const metrics = algorithm.teamMetrics(resolvedState, [...roster]);
      for (const teamKey of roster) {
        const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
        const sigma = sigmaByTeam.get(teamKey);
        ratings.set(teamKey, { teamKey, total, sigma });
      }
      return ratings;
    },
    predictFor: (roster) => {
      const filler = makeRankingPointFiller(
        resolvedLayer.rpAccumulator,
        ruleModule,
        sigmaCarryOn ? candidateSigmaMap(rookieRatings(roster)) : sigmaByTeam,
        roster,
        ruleModule === undefined ? undefined : RpMeanShiftAccumulator.fromState(ruleModule, resolvedLayer.rpMeanShiftState())
      );
      if (filler === undefined) return undefined;
      return (match: UpcomingMatch) => filler(match, algorithm.predict(resolvedState, match));
    },
    teamsWithoutSigmaFor: (roster) => teamsWithoutSigmaScore(sigmaCarryOn ? candidateSigmaMap(rookieRatings(roster)) : sigmaByTeam, roster),
  };
}

/** Opens the corpus read-only. The caller closes the handle. */
export function openDistrictPricingCorpus(path: string = CORPUS_PATH): Corpus {
  return openCorpusReadOnly(path);
}
