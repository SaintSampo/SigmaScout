/**
 * For each played match, the published `total` and `sigma` per team that a visitor
 * would have seen just before it. One module, so there is one walk forward ordering
 * to get right. It replays with the same machinery as `packages/harness/publish.ts`.
 * Offline: no network, no environment. The caller owns the corpus handle.
 */
import { buildSeasonStream, WalkForwardSimulator } from "../packages/harness/replay.js";
import type { MultiAlgorithmPredictionRecord } from "../packages/harness/replay.js";
import { corpusColdStartIndex } from "../packages/harness/corpusColdStart.js";
import { resolvePublishAlgorithms } from "../packages/harness/publish.js";
import { seasonBoundaryFor } from "../packages/harness/seasonBoundary.js";
import { SigmaScoutLayer } from "../packages/harness/sigmaScoutLayer.js";
import { usesSigmaScore } from "../packages/harness/sigmaScore.js";
import { RP_RULE_MODULES } from "../packages/core/rankingPoints/rules.js";
import { TOTAL_METRIC_KEY } from "../packages/core/algorithms/types.js";
import type { AlgorithmModule, MatchResult, Prediction } from "../packages/core/algorithms/types.js";
import type { AllianceMemberRating } from "../packages/core/algorithms/simulation/allianceWinProbability.js";
import type { Corpus } from "../packages/corpus/db.js";

/** One team's two published numbers at some point in the replay. Either may be absent. */
export interface PublishedTeamSnapshot {
  readonly total: number | undefined;
  readonly sigma: number | undefined;
}

export interface SnapshotState {
  readonly total: Map<string, number>;
  readonly sigma: Map<string, number>;
}

export function emptySnapshotState(): SnapshotState {
  return { total: new Map(), sigma: new Map() };
}

export function snapshotForTeams(
  state: SnapshotState,
  teams: readonly string[]
): ReadonlyMap<string, PublishedTeamSnapshot> {
  const snapshot = new Map<string, PublishedTeamSnapshot>();
  for (const teamKey of teams) {
    snapshot.set(teamKey, { total: state.total.get(teamKey), sigma: state.sigma.get(teamKey) });
  }
  return snapshot;
}

/**
 * Reads the before-match snapshot, and only then writes the after values. This
 * order is the walk forward guarantee. A team with no earlier match reads as
 * `undefined` in both fields.
 */
export function beforeMatchSnapshot(
  state: SnapshotState,
  teams: readonly string[],
  afterTotals: ReadonlyMap<string, number> | undefined,
  afterSigmas: ReadonlyMap<string, number> | undefined
): ReadonlyMap<string, PublishedTeamSnapshot> {
  const before = snapshotForTeams(state, teams);
  if (afterTotals !== undefined) {
    for (const [teamKey, total] of afterTotals) {
      if (Number.isFinite(total)) state.total.set(teamKey, total);
    }
  }
  if (afterSigmas !== undefined) {
    for (const [teamKey, sigma] of afterSigmas) {
      if (Number.isFinite(sigma)) state.sigma.set(teamKey, sigma);
    }
  }
  return before;
}

export interface PublishedSprSnapshotRow {
  readonly season: number;
  readonly algorithmId: string;
  readonly match: MatchResult;
  readonly prediction: Prediction;
  /** Present only when true: `pRedWin` was forced to 0.5 and is not a real prediction. */
  readonly coldStart?: true;
  /** Each team's numbers from its last played match before this one. */
  readonly before: ReadonlyMap<string, PublishedTeamSnapshot>;
  /**
   * Each team's numbers after this match, for consumers that carry them forward to
   * a later decision. Pairing `after` with this match's own outcome would leak.
   */
  readonly after: ReadonlyMap<string, PublishedTeamSnapshot>;
}

/** A roster's before-match snapshot as the alliance pricer's input. */
export function ratingsFromSnapshot(
  roster: readonly string[],
  before: ReadonlyMap<string, PublishedTeamSnapshot>
): AllianceMemberRating[] {
  return roster.map((teamKey) => {
    const snapshot = before.get(teamKey);
    return { teamKey, total: snapshot?.total, sigma: snapshot?.sigma };
  });
}

export interface PublishedSprSnapshotOptions {
  /** Seasons whose rows are emitted. */
  readonly seasons: readonly number[];
  /** Replayed from here without emitting, so the first reported season is not scored cold. */
  readonly warmupFrom?: number;
  /** Default true, matching `publish:seasons`. */
  readonly includeOffseason?: boolean;
  /** Default `"spr"`. Filtered to Sigma algorithms; a non-Sigma id yields no rows. */
  readonly algorithms?: string;
}

export interface PublishedSprSnapshotSummary {
  readonly replayedSeasons: number[];
  readonly warmupSeasons: number[];
  readonly emittedRows: number;
  readonly algorithmIds: string[];
}

/**
 * The seasons to replay, in order. Seasons with no matches are dropped later, so
 * a gapped corpus (no 2021) still carries across the gap.
 */
export function replaySeasons(reported: readonly number[], warmupFrom: number | undefined): number[] {
  if (reported.length === 0) return [];
  const sorted = [...reported].sort((a, b) => a - b);
  const first = warmupFrom === undefined ? sorted[0]! : Math.min(warmupFrom, sorted[0]!);
  const last = sorted[sorted.length - 1]!;
  const out: number[] = [];
  for (let s = first; s <= last; s++) out.push(s);
  return out;
}

/** Hands every emitted row to `onRow` in time order. The caller owns `db`. */
export function replayPublishedSprSnapshots(
  db: Corpus,
  options: PublishedSprSnapshotOptions,
  onRow: (row: PublishedSprSnapshotRow) => void
): PublishedSprSnapshotSummary {
  const includeOffseason = options.includeOffseason ?? true;
  const reportedSet = new Set(options.seasons);
  const seasons = replaySeasons(options.seasons, options.warmupFrom);
  const algorithms = resolvePublishAlgorithms(options.algorithms ?? "spr").filter((a) => usesSigmaScore(a.id)) as AlgorithmModule<
    unknown
  >[];

  const replayedSeasons: number[] = [];
  const warmupSeasons: number[] = [];
  const algorithmIds = algorithms.map((a) => a.id);
  let emittedRows = 0;
  if (algorithms.length === 0) return { replayedSeasons, warmupSeasons, emittedRows, algorithmIds };

  const coldStartIndex = corpusColdStartIndex(db);
  const snapshotByAlgorithm = new Map<string, SnapshotState>();
  for (const algorithm of algorithms) snapshotByAlgorithm.set(algorithm.id, emptySnapshotState());

  const replayed: number[] = [];
  let carryStates: ReadonlyMap<string, unknown> | undefined;

  for (const season of seasons) {
    const stream = buildSeasonStream(db, season, { includeOffseason });
    if (stream.length === 0) continue;
    replayed.push(season);
    replayedSeasons.push(season);
    const counted = reportedSet.has(season);
    if (!counted) warmupSeasons.push(season);

    const boundary = seasonBoundaryFor(replayed, replayed.length - 1);
    let initialStates: ReadonlyMap<string, unknown> | undefined;
    if (!boundary.isColdStart && carryStates !== undefined) {
      const carried = new Map<string, unknown>();
      for (const algorithm of algorithms) {
        const prior = carryStates.get(algorithm.id);
        if (algorithm.carrySeason && prior !== undefined) carried.set(algorithm.id, algorithm.carrySeason(prior, boundary));
      }
      initialStates = carried;
    }

    const byId = new Map(algorithms.map((a) => [a.id, a]));
    const talentAfterMatch = new Map<string, Map<string, Map<string, number>>>();
    for (const algorithm of algorithms) talentAfterMatch.set(algorithm.id, new Map());
    const onMatchComplete = (match: MatchResult, algorithmId: string, state: unknown): void => {
      const algorithm = byId.get(algorithmId);
      if (!algorithm || !usesSigmaScore(algorithmId)) return;
      const involvedTeams = [...match.redTeams, ...match.blueTeams];
      const metrics = algorithm.teamMetrics(state, involvedTeams);
      const talent = new Map<string, number>();
      for (const teamKey of involvedTeams) {
        const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
        if (total !== undefined) talent.set(teamKey, total);
      }
      talentAfterMatch.get(algorithmId)!.set(match.matchKey, talent);
    };

    const teams = [...new Set(stream.flatMap((m) => [...m.redTeams, ...m.blueTeams]))];
    const records = new WalkForwardSimulator(stream, coldStartIndex).runAll(algorithms, teams, initialStates, onMatchComplete);
    carryStates = records.carryStates;

    for (const algorithm of algorithms) {
      const layer = new SigmaScoutLayer(RP_RULE_MODULES[season], algorithm.id);
      const state = snapshotByAlgorithm.get(algorithm.id)!;
      const algoRecords: MultiAlgorithmPredictionRecord[] = records.filter((r) => r.algorithmId === algorithm.id);
      const talentMap = talentAfterMatch.get(algorithm.id)!;

      for (const record of algoRecords) {
        const match = record.match;
        const involvedTeams = [...match.redTeams, ...match.blueTeams];

        // `foldPlayed` only computes the after values here. It does not touch `state`,
        // so `beforeMatchSnapshot` still reads the pre-match maps.
        layer.foldPlayed(match, record.prediction, talentMap.get(match.matchKey));
        const afterSigmas = new Map<string, number>();
        for (const teamKey of involvedTeams) {
          const sigma = layer.sigmaFor(teamKey);
          if (sigma !== undefined) afterSigmas.set(teamKey, sigma);
        }
        const before = beforeMatchSnapshot(state, involvedTeams, talentMap.get(match.matchKey), afterSigmas);
        const after = snapshotForTeams(state, involvedTeams);

        if (!counted) continue;
        emittedRows++;
        onRow({
          season,
          algorithmId: algorithm.id,
          match,
          prediction: record.prediction,
          ...(record.coldStart ? { coldStart: true as const } : {}),
          before,
          after,
        });
      }
    }
  }

  return { replayedSeasons, warmupSeasons, emittedRows, algorithmIds };
}
