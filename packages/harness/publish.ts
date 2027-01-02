/**
 * The offline publisher (`pnpm publish:artifacts` / `pnpm publish:seasons`).
 *
 *   pnpm publish:artifacts --seasons 2022-2026 [--algorithm opr,epa,spr] [--bucket <name>]
 *     [--concurrency 48] [--dry-run] [--skip-state] [--include-offseason] [--write-budget]
 *
 * `--write-budget` rewrites the budget block in `docs/publish-budget.md`; narrow runs omit it so they
 * do not clobber the full run record.
 *
 * There is no single event publish path: replaying one season cold loses cross season state.
 *
 * Every `build*Artifact` function is pure and parses through its Zod schema before returning, so a
 * bad value throws before any upload. This is the only place rounding happens.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { assertSafeToPublish } from "./publishGuard.js";
import { buildSearchIndex, searchIndexKey } from "../wire/searchIndex.js";
import { chunkStateRows, SEED_BUNDLE_SCHEMA_VERSION, seedChunkKey, seedIndexKey, type SeedCursor, type SeedIndex } from "../wire/seedBundle.js";
import {
  chainSeasonInputs,
  chainStart,
  PresimReuseMismatchError,
  r2PresimReuseStore,
  sampledForCheck,
  sidecarContentHash,
  type PresimReuseRecord,
  type PresimReuseStore,
  type ReusableSidecar,
} from "./presimReuse.js";
import { z } from "zod";
import type {
  AlgorithmModule,
  MatchResult,
  Prediction,
  TeamMetric,
  TeamMetrics,
  UpcomingMatch,
} from "../core/algorithms/types.js";
import { TOTAL_METRIC_KEY } from "../core/algorithms/types.js";
import { COMP_LEVEL_PLAY_ORDER } from "../ingest/normalize.js";
import { seasonBoundaryFor } from "./seasonBoundary.js";
import type { OprState } from "../core/algorithms/opr.js";
import type { EpaState } from "../core/algorithms/epa.js";
import { spr, type SprState } from "../core/algorithms/spr.js";
import { isDemoTeamKey } from "../core/algorithms/demoTeams.js";
import { isOfficialEventType, OFFSEASON_EVENT_TYPE } from "../core/algorithms/eventTypes.js";
import { isCancelledEvent } from "../core/algorithms/cancelledEvent.js";
import { RP_RULE_MODULES } from "../core/rankingPoints/rules.js";
import { isRpEligibleEventType } from "../core/rankingPoints/constants.js";
import {
  openCorpusReadOnly,
  selectCorpusSeasons,
  selectDistrictRankings,
  selectDistrictsForYear,
  selectEventAlliancesForSeason,
  selectEventRankingsForSeason,
  selectEventTeamsForEvents,
  selectScheduledMatches,
  selectTeamKeysForYear,
  selectTeamMediaForYear,
  type Corpus,
  OFFICIAL_EVENT_SQL,
} from "../ingest/db.js";
import { buildPreScheduleArtifact } from "../wire/preSchedule.js";
// Re-exported for existing importers.
export { eventScheduleIsCurrent, SCHEDULE_STALE_AFTER_MS } from "../wire/eventSchedule.js";
import { defaultMatchesPerTeam, matchesPerTeamFor, MIN_SCHEDULE_TEAMS, MAX_SCHEDULE_TEAMS } from "../wire/generatedSchedules.js";
import { buildSeasonStream, WalkForwardSimulator, OUTCOME_KEYS, type PredictionRecord } from "./replay.js";
import { corpusColdStartIndex } from "./corpusColdStart.js";
import {
  artifactKey,
  asOfIndexKey,
  asOfLogKey,
  asOfSeasonKey,
  asOfStartKey,
  CompareArtifactSchema,
  composeEventLocation,
  deriveMetricKeyOrder,
  encodeTeamsRowMetrics,
  EventArtifactSchema,
  EventsArtifactSchema,
  PAGE_ARTIFACT_SCHEMA_VERSION,
  preScheduleKey,
  PublishedPreScheduleArtifactSchema,
  publishedTierForPercentile,
  TeamsArtifactSchema,
  TeamsArtifactWireSchema,
  districtRosterKey,
  districtsIndexKey,
  DistrictsIndexArtifactSchema,
  type TeamsArtifact,
  TeamSeasonArtifactSchema,
  type CompareArtifact,
  type CompareRpCalibration,
  type EventArtifact,
  type EventsArtifact,
  type SeasonTierCuts,
  type PageKind,
  type TeamsArtifactWire,
  type TeamSeasonArtifact,
} from "../wire/pageArtifacts.js";
import { buildTeamRankScopesByTeam, deriveTeamRegions, type RankableTeamRow, type TeamRankScope } from "../wire/teamRanks.js";
import { sigmaMetricByTeam, type SigmaMetricEntry } from "./sigmaMetric.js";
import {
  allianceSigmaBandVariance,
  layerPricesRankingPoints,
  publishesRankingPoints,
  SIGMA_METRIC_KEY,
  usesSigmaScore,
} from "../wire/sigmaScore.js";
import type { RpMomentsAccumulator } from "../core/rankingPoints/empiricalMoments.js";
import { RpMeanShiftAccumulator, rosterIsFullyWarm, type RpMeanShiftState } from "../core/rankingPoints/meanShift.js";
import { analyticRpPmf } from "../core/rankingPoints/analyticPmf.js";
import type { RpRuleModule } from "../core/rankingPoints/constants.js";
// The level 2 layer: Sigma Score, the band and ranking points.
import { SigmaScoutLayer } from "./sigmaScoutLayer.js";
import { candidateRosterRatings, candidateSigmaMap, type CandidateRosterRating, type SigmaSeasonCarry } from "../wire/sigmaCarry.js";
import { roundMetric, roundTo, ROUNDING_RULE } from "../wire/rounding.js";
import {
  actualBonusFlagsForMatch,
  eventPlayedRow,
  eventUpcomingRow,
  teamSeasonMatchRow,
  teamSeasonPlayedRow,
  toIntegerRpOrNull,
  type ActualBonusFlags,
} from "../wire/publishedRows.js";
// Re-exported for existing importers.
export { toIntegerRpOrNull } from "../wire/publishedRows.js";
export type { ActualBonusFlags } from "../wire/publishedRows.js";
import {
  buildTierCutsFromPools,
  HISTORY_PERCENTILE_METRIC_KEYS,
  sortedPoolsByMetric,
  withPercentiles,
  withPoolPercentiles,
  type TeamMetricWithPercentile,
  type TeamMetricsWithPercentile,
} from "./percentiles.js";
import { buildAlgorithmsManifest, buildLiveWindowsManifest, probeWindowFor, PUBLISHED_ALGORITHM_IDS, PUBLISHED_ALGORITHM_MODULES } from "./manifests.js";
import { isRosterOnlySeason, NEWEST_GAME_SEASON, selectRosterOnlySeasons } from "../wire/rosterOnlySeason.js";
import { buildDistrictRosterArtifact, carriedMetrics, fetchPublishedTeams, priorSeasonRatingsFrom, rosterSeasonSlots, type PriorSeasonRatings } from "./rosterSeasonPages.js";
import { emitSeedSql, emitCursorSeedSql, writeSeedCommandsFile } from "./seedSql.js";
import {
  serializeState,
  withRpBeliefs,
  withRpMeanShift,
  withRpPopulation,
  withSigmaBeliefs,
  withSigmaPopulation,
  type StateRow,
  type StateStamp,
} from "../wire/stateSnapshot.js";
import { aggregateScores, type HarnessPredictionInput, type ScoreSlice } from "./score.js";
import { splitManifestVersion } from "../wire/manifestSchemas.js";
import type { MetricHistoryRow } from "../wire/metricHistorySchema.js";
import { putObject } from "./r2Client.js";
import { UploadQueue } from "./uploadQueue.js";
import {
  AS_OF_FAMILIES,
  assertWithinAsOfBudget,
  assertWithinPageBudget,
  computeSizeStats,
  PAGE_BUDGET_MAX_BYTES,
  percentileOf,
  PUBLISH_BUDGET_DOC_PATH,
  renderPublishBudgetBlock,
  replacePublishBudgetBlock,
  type AsOfFamily,
  type PageKindSizeStats,
  type PublishedObjectRecord,
} from "./publishBudget.js";
import { AsOfSeasonCapture } from "./asOfCapture.js";
import { AsOfIndexSchema, AsOfLogSchema, AsOfSeasonSchema, AsOfStartSchema } from "../wire/asOfState.js";
import { PUBLISHED_SEASONS } from "../wire/seasons.js";

const CORPUS_PATH = "data/corpus.sqlite";
const DEFAULT_BUCKET = "sigmascout-artifacts";
const DEFAULT_CONCURRENCY = 48;
const SEED_OUT_DIR = join("reports", "publish");
/** Only used to print `SEED-COMMANDS.txt`, never to run anything. */
const D1_DATABASE_NAME = "sigmascout-state";
/**
 * Fallback first season for presim sidecars when `--presim-from-season` is omitted.
 * `publish:seasons` always passes it, and a test in `publish.test.ts` guards that.
 */
const DEFAULT_PRESCHEDULE_FROM_SEASON = 2026;
/**
 * Synthetic qualification schedules per event. At 20 the sampling noise was about 10 ranks; at 1,000
 * it is about 1, below what an integer rank shows.
 */
const PRESIM_SCHEDULE_COUNT = 1000;
/**
 * Draws per schedule; pricing dominates the cost, so fewer draws buy little. It differs from the
 * client's `SIMULATION_DRAWS` on purpose: this samples all possible schedules, the client one.
 */
const PRESIM_DRAWS_PER_SCHEDULE = 50;

/** `PUBLISHED_ALGORITHM_MODULES` under the name publish callers import. */
export const BASE_PUBLISH_ALGORITHMS: Record<string, AlgorithmModule<any>> = PUBLISHED_ALGORITHM_MODULES;

/** Rounds `value` and `spread`. `percentile` was already rounded in `percentiles.ts`. */
function roundTeamMetricRecord(metrics: Record<string, TeamMetricWithPercentile>): Record<string, TeamMetricWithPercentile> {
  const result: Record<string, TeamMetricWithPercentile> = {};
  for (const [key, m] of Object.entries(metrics)) {
    result[key] = {
      value: roundMetric(m.value),
      ...(m.spread !== undefined ? { spread: roundMetric(m.spread) } : {}),
      ...(m.percentile !== undefined ? { percentile: m.percentile } : {}),
      // This rebuilds field by field, so an unnamed field is dropped.
      ...(m.tier !== undefined ? { tier: m.tier } : {}),
    };
  }
  return result;
}

/** Rounds one history row the same way. */
function roundMetricHistoryRow(row: MetricHistoryRow): MetricHistoryRow {
  return { ...row, metrics: roundTeamMetricRecord(row.metrics) };
}

/**
 * Adds percentiles to history rows, ranked against the season ranking pool the Teams list uses, so
 * both pages show the same tier. Never mutates `rows`: they are reused across teams.
 */
export function withHistoryPercentiles(rows: readonly MetricHistoryRow[], rankingPools: ReadonlyMap<string, readonly number[]>): MetricHistoryRow[] {
  return rows.map((row) => ({ ...row, metrics: withPoolPercentiles(row.metrics, rankingPools, HISTORY_PERCENTILE_METRIC_KEYS) }));
}

/**
 * Appends the per match Sigma Score to each history row, with no percentile or spread. Apply only at
 * the team season build: `metricHistoryForAlgo` rows also feed the ranking pools.
 */
export function withHistorySigma(
  rows: readonly MetricHistoryRow[],
  sigmaByMatchKey: ReadonlyMap<string, number> | undefined
): MetricHistoryRow[] {
  return rows.map((row) => {
    const sigma = sigmaByMatchKey?.get(row.matchKey);
    if (sigma === undefined) return row;
    return { ...row, metrics: { ...row.metrics, [SIGMA_METRIC_KEY]: { value: sigma } } };
  });
}

/**
 * The Teams list snapshot: each team's last official history row. Offseason only teams are omitted.
 * Matches the web's `officialSnapshotMetrics`.
 */
export function lastOfficialMetricsByTeam(
  metricHistoryByTeam: ReadonlyMap<string, MetricHistoryRow[]>,
  officialEventKeys: ReadonlySet<string>
): TeamMetrics {
  const result: TeamMetrics = {};
  for (const [teamKey, rows] of metricHistoryByTeam) {
    let lastOfficial: MetricHistoryRow | undefined;
    for (const row of rows) {
      if (officialEventKeys.has(row.eventKey)) lastOfficial = row;
    }
    if (lastOfficial !== undefined) result[teamKey] = lastOfficial.metrics;
  }
  return result;
}

/**
 * The team season `seasonStats.metrics`: the official entry when non empty, else season final ranked
 * against the same pools. The emptiness check keeps an empty object from publishing.
 */
export function seasonStatsMetricsForTeam(
  teamKey: string,
  officialWithPercentiles: TeamMetricsWithPercentile,
  seasonFinalMetrics: TeamMetrics,
  rankingPools: ReadonlyMap<string, readonly number[]>
): { metrics: Record<string, TeamMetricWithPercentile>; metricsBasis: "last-official-match" | "season-final" } {
  const official = officialWithPercentiles[teamKey];
  if (official !== undefined && Object.keys(official).length > 0) {
    return { metrics: official, metricsBasis: "last-official-match" };
  }
  return { metrics: withPoolPercentiles(seasonFinalMetrics[teamKey] ?? {}, rankingPools), metricsBasis: "season-final" };
}

/**
 * Percentiles ranked against the season ranking pool. Never rank against an event's own roster: the
 * colours look the same, so a reader could not tell. A metric with no pool gets no percentile.
 */
export function withEventPercentiles(
  metrics: Record<string, TeamMetric>,
  rankingPools: ReadonlyMap<string, readonly number[]>
): Record<string, TeamMetricWithPercentile> {
  return withPoolPercentiles(metrics, rankingPools);
}

/** `frc254` to `254`, for a team key missing from the `teams` table. */
function fallbackTeamNumber(teamKey: string): number {
  const parsed = Number.parseInt(teamKey.replace(/^frc/, ""), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

export interface UpcomingPredictionRecord {
  readonly match: UpcomingMatch;
  readonly prediction: Prediction;
  /**
   * Display band from play so far. Sigma algorithms only, never the win odds variance. Set by
   * `SigmaScoutLayer.enrichUpcoming`.
   */
  readonly matchBand?: { red?: number; blue?: number };
}

export interface EventTeamStandingInput {
  readonly teamKey: string;
  readonly teamNumber?: number;
  readonly nickname?: string;
  /**
   * Percentiles already attached by `withEventPercentiles`. For a Sigma algorithm the last key is the
   * season final Sigma Score.
   */
  readonly metrics: Record<string, TeamMetricWithPercentile>;
}

/**
 * Fields from `selectEventRankingsForSeason`. `rankingScore` is TBA's Ranking Score, published as
 * `rp`. Never write a model derived order into `rank`, which claims official provenance.
 */
export interface EventTeamRankingInput {
  readonly rank: number;
  readonly recordWins: number | null;
  readonly recordLosses: number | null;
  readonly recordTies: number | null;
  readonly rankingScore: number | null;
}

/** Mirrors `EventMetaRow`, so corpus rows pass straight through. */
export interface EventArtifactIdentityInput {
  readonly name: string | null;
  readonly startDate: string;
  readonly country: string | null;
  readonly stateProv: string | null;
  readonly week: number | null;
}

/**
 * `picks` is TBA's ordered list: entry 0 leads and a fourth is the reserve. Never truncate it.
 * `record` `undefined` and `null` both publish no key.
 */
export interface EventAllianceInput {
  readonly allianceNumber: number;
  readonly name: string | null;
  readonly picks: readonly string[];
  readonly record?: { wins: number; losses: number; ties: number } | null;
}

export interface BuildEventArtifactParams {
  readonly eventKey: string;
  readonly season: number;
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  /** Roster only seasons: the season the ratings come from. */
  readonly ratingsSeason?: number;
  readonly predictions: readonly PredictionRecord[];
  /** Defaults to `[]`. */
  readonly upcoming?: readonly UpcomingPredictionRecord[];
  readonly teams?: readonly EventTeamStandingInput[];
  /**
   * Playoff alliance members who never played at this event. Empty emits no key. The caller keeps it
   * disjoint from `teams`.
   */
  readonly allianceTeams?: readonly EventTeamStandingInput[];
  /** Identifies the publish run. */
  readonly generation: string;
  readonly computedAt?: string;
  /** A missing entry leaves `sortTime` absent, never a default. */
  readonly sortTimeByMatchKey?: ReadonlyMap<string, number>;
  /** Omitted: no `name`, `startDate`, `location` or `week` is emitted. */
  readonly eventMeta?: EventArtifactIdentityInput;
  /** Present, even `[]`, means the corpus was consulted. */
  readonly alliances?: readonly EventAllianceInput[];
  /** Official rank, record and RP by team key. A missing team publishes none of them. */
  readonly rankings?: ReadonlyMap<string, EventTeamRankingInput>;
  /** Feeds the actual bonus RP dots. */
  readonly actualBonusFlagsByMatchKey?: ReadonlyMap<string, ActualBonusFlags | null>;
  /** YouTube video keys, read only for played rows. */
  readonly videoByMatchKey?: ReadonlyMap<string, string>;
  /** TBA's `event_type`. */
  readonly eventType?: number;
  /** Rarity tier cuts, built once per (algorithm, season) from the pools the percentiles rank against. */
  readonly tierCuts?: SeasonTierCuts;
}

/**
 * One team row's `rank`, `record` and `rp`. All are TBA's reported values (they account for DQs and
 * surrogates) and each is optional on its own.
 */
function eventTeamRankingFields(
  ranking: EventTeamRankingInput | undefined
): Partial<{ rank: number; record: { wins: number; losses: number; ties: number }; rp: number }> {
  return {
    ...(ranking?.rank !== undefined ? { rank: ranking.rank } : {}),
    // All or nothing, never a zero filled record.
    ...(ranking !== undefined && ranking.recordWins !== null && ranking.recordLosses !== null && ranking.recordTies !== null
      ? { record: { wins: ranking.recordWins, losses: ranking.recordLosses, ties: ranking.recordTies } }
      : {}),
    // Not a truthiness test, so a real 0 survives.
    ...(ranking?.rankingScore !== null && ranking?.rankingScore !== undefined
      ? { rp: roundTo(ranking.rankingScore, ROUNDING_RULE.rankingPoints) }
      : {}),
  };
}

/**
 * The ranking point filler for synthetic presim matches, or `undefined` when there is nothing to add.
 * Only for layer priced RP (SPR); EPA's `predict` already carries its own. Moments and Sigma come
 * from all play so far, and `meanShift` must be read at the same instant as `accumulator`.
 *
 * `sigmaByTeam` for a presim sidecar is the rookie rule's map. Upcoming rows never come through here.
 */
export function makeRankingPointFiller(
  accumulator: RpMomentsAccumulator | undefined,
  ruleModule: RpRuleModule | undefined,
  sigmaByTeam: ReadonlyMap<string, number>,
  roster: readonly string[],
  meanShift?: RpMeanShiftAccumulator
): ((match: UpcomingMatch, prediction: Prediction) => Prediction) | undefined {
  if (accumulator === undefined || ruleModule === undefined) return undefined;

  // All or nothing per event: schedules shuffle alliances, so one team without a Sigma Score would
  // drop the pmf partway, which `buildPreScheduleArtifact` throws on.
  if (roster.some((teamKey) => !sigmaByTeam.has(teamKey))) return undefined;

  return (match, prediction) => {
    if (prediction.redRpPmf !== undefined) return prediction;
    if (!isRpEligibleEventType(match.eventType)) return prediction;
    const red = allianceSigmaBandVariance(match.redTeams, sigmaByTeam);
    const blue = allianceSigmaBandVariance(match.blueTeams, sigmaByTeam);
    if (red === undefined || blue === undefined) return prediction;
    const redMoments = accumulator.momentsFor(match.redTeams, prediction.redScore, red);
    const blueMoments = accumulator.momentsFor(match.blueTeams, prediction.blueScore, blue);
    const pmf = analyticRpPmf({
      red: meanShift === undefined ? redMoments : meanShift.apply(redMoments, rosterIsFullyWarm(accumulator, match.redTeams)),
      blue: meanShift === undefined ? blueMoments : meanShift.apply(blueMoments, rosterIsFullyWarm(accumulator, match.blueTeams)),
      ruleModule,
      eventType: match.eventType,
      compLevel: match.compLevel,
      pRedWin: prediction.pRedWin,
    });
    return {
      ...prediction,
      redRpPmf: pmf.redPmf,
      blueRpPmf: pmf.bluePmf,
      ...(pmf.redBonusProbabilities !== undefined ? { redBonusRp: pmf.redBonusProbabilities } : {}),
      ...(pmf.blueBonusProbabilities !== undefined ? { blueBonusRp: pmf.blueBonusProbabilities } : {}),
    };
  };
}

/** Roster teams with no Sigma Score, for the refusal log lines. */
export function teamsWithoutSigmaScore(sigmaByTeam: ReadonlyMap<string, number>, roster: readonly string[]): string[] {
  return roster.filter((teamKey) => !sigmaByTeam.has(teamKey));
}

/**
 * What `makeRankingPointFiller` reads from a `SigmaScoutLayer`, all at one instant, the same one as
 * the SPR state, or the pmfs would see matches the win odds never saw.
 */
export interface RankingPointFillerInputs {
  readonly accumulator: RpMomentsAccumulator | undefined;
  readonly sigmaByTeam: ReadonlyMap<string, number>;
  readonly meanShiftState: RpMeanShiftState | undefined;
  /** Present when the rookie rule was applied; `sigmaByTeam` is then its `candidateSigmaMap`. */
  readonly rosterRatings?: ReadonlyMap<string, CandidateRosterRating>;
}

/** The algorithm and state the rookie rule rates a roster from. */
export interface RookieRuleSource {
  readonly algorithm: AlgorithmModule<unknown>;
  readonly state: unknown;
}

/** `candidateRosterRatings` over `teamKeys`, read from the layer and `source.state` now. */
export function rookieRuleRatings(
  layer: SigmaScoutLayer,
  teamKeys: readonly string[],
  source: RookieRuleSource
): ReadonlyMap<string, CandidateRosterRating> {
  const metrics = source.algorithm.teamMetrics(source.state, [...teamKeys]);
  const totalByTeam = new Map<string, number>();
  for (const teamKey of teamKeys) {
    const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
    if (total !== undefined) totalByTeam.set(teamKey, total);
  }
  return candidateRosterRatings({
    roster: teamKeys,
    totalByTeam,
    unseenTotal: source.algorithm.unseenTeamMetrics?.(source.state)?.[TOTAL_METRIC_KEY]?.value,
    sigmaByTeam: layer.sigmaScoresFor(teamKeys),
    priorSigmaAtTalent: (talent) => layer.sigmaPriorAtTalent(talent),
  });
}

/**
 * Freezes the filler inputs for `teamKeys` as they stand now; later folds do not reach them. With
 * `rookieRule` the Sigma map is the rookie rule's, computed now.
 */
export function snapshotRankingPointFillerInputs(
  layer: SigmaScoutLayer,
  teamKeys: readonly string[],
  rookieRule?: RookieRuleSource
): RankingPointFillerInputs {
  if (rookieRule === undefined) {
    return {
      accumulator: layer.rpAccumulator?.snapshotFor(teamKeys),
      sigmaByTeam: layer.sigmaScoresFor(teamKeys),
      meanShiftState: layer.rpMeanShiftState(),
    };
  }
  const rosterRatings = rookieRuleRatings(layer, teamKeys, rookieRule);
  return {
    accumulator: layer.rpAccumulator?.snapshotFor(teamKeys),
    sigmaByTeam: candidateSigmaMap(rosterRatings),
    meanShiftState: layer.rpMeanShiftState(),
    rosterRatings,
  };
}

/** `makeRankingPointFiller` over frozen inputs, rebuilding the mean shift as the Worker does. */
export function rankingPointFillerFrom(
  inputs: RankingPointFillerInputs,
  ruleModule: RpRuleModule | undefined,
  roster: readonly string[]
): ((match: UpcomingMatch, prediction: Prediction) => Prediction) | undefined {
  return makeRankingPointFiller(
    inputs.accumulator,
    ruleModule,
    inputs.sigmaByTeam,
    roster,
    ruleModule === undefined ? undefined : RpMeanShiftAccumulator.fromState(ruleModule, inputs.meanShiftState)
  );
}

export function buildEventArtifact(params: BuildEventArtifactParams): EventArtifact {
  const matches = params.predictions.map((record) =>
    eventPlayedRow(record, {
      sortTime: params.sortTimeByMatchKey?.get(record.match.matchKey),
      video: params.videoByMatchKey?.get(record.match.matchKey),
      actualBonusFlags: params.actualBonusFlagsByMatchKey?.get(record.match.matchKey),
    })
  );

  const upcoming = (params.upcoming ?? []).map((record) =>
    eventUpcomingRow(record, params.sortTimeByMatchKey?.get(record.match.matchKey))
  );

  // One row shape for both `teams` and `allianceTeams`.
  const eventTeamRow = (t: EventTeamStandingInput) => ({
    teamKey: t.teamKey,
    teamNumber: t.teamNumber,
    nickname: t.nickname,
    ...eventTeamRankingFields(params.rankings?.get(t.teamKey)),
    metrics: roundTeamMetricRecord(t.metrics),
  });

  const teams = (params.teams ?? []).map(eventTeamRow);
  const allianceTeams = (params.allianceTeams ?? []).map(eventTeamRow);

  // No `eventMeta` emits none of these keys.
  const identityFields = params.eventMeta
    ? {
        // `??` would let `""` fail `.min(1)`.
        name: params.eventMeta.name !== null && params.eventMeta.name.length > 0 ? params.eventMeta.name : params.eventKey,
        // An empty value omits the key rather than publish a fake date.
        ...(params.eventMeta.startDate.length > 0 ? { startDate: params.eventMeta.startDate } : {}),
        // `null` means no recorded location.
        location: composeEventLocation(params.eventMeta.stateProv, params.eventMeta.country),
        week: params.eventMeta.week,
      }
    : {};

  // The key's presence, not its length, says the corpus was consulted.
  const alliances = params.alliances?.map((sel) => ({
    allianceNumber: sel.allianceNumber,
      // Never `""` or a made up label.
    ...(sel.name !== null && sel.name.length > 0 ? { name: sel.name } : {}),
      // Corpus order, never sorted or cut to three.
    picks: [...sel.picks],
    ...(sel.record !== null && sel.record !== undefined ? { record: sel.record } : {}),
  }));

  // Win and tie RP read off the predictions, so no season rules live here.
  const rpOutcomeRp = findRpOutcomeRp(params.predictions, params.upcoming ?? []);

  const candidate = {
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: params.generation,
    computedAt: params.computedAt ?? new Date().toISOString(),
    algorithmId: params.algorithmId,
    algorithmVersion: params.algorithmVersion,
    eventKey: params.eventKey,
    season: params.season,
    ...(params.ratingsSeason !== undefined ? { ratingsSeason: params.ratingsSeason } : {}),
    ...identityFields,
    ...(params.eventType !== undefined ? { eventType: params.eventType } : {}),
    matches,
    upcoming,
    teams,
    ...(alliances !== undefined ? { alliances } : {}),
    ...(allianceTeams.length > 0 ? { allianceTeams } : {}),
    ...(rpOutcomeRp !== undefined ? { rpOutcomeRp } : {}),
    ...(params.tierCuts !== undefined ? { tierCuts: params.tierCuts } : {}),
  };

  return EventArtifactSchema.parse(candidate);
}

/**
 * The D1 seed rows for one algorithm: `serializeState` plus every level 2 passenger. This is the one
 * passenger chain; the live Worker resumes from exactly these rows.
 *
 * Each missing passenger is a silent live/offline divergence:
 * - Sigma beliefs (team rows): else bands are priced from the flat prior.
 * - RP beliefs (team rows): else every RP belief cold starts.
 * - Sigma population (league row): else resumed beliefs use the flat talent prior.
 * - RP mean shift (league row): else live matches are priced unshifted.
 * - RP population (league row): else a cold or thin team is priced from an empty league.
 *
 * A belief with no level 1 team row gets a passenger only row, never dropped. That is every demo
 * robot, which SPR keys by a pseudo team key while the level 2 accumulators key it raw.
 */
function seedStateRows(algorithm: AlgorithmModule<unknown>, state: unknown, layer: SigmaScoutLayer, stamp: StateStamp): StateRow[] {
  let rows = withRpBeliefs(
    withSigmaBeliefs(
      serializeState(algorithm.id, algorithm.version, state as EpaState | OprState | SprState, stamp),
      layer.usesSigma ? layer.sigmaBeliefs() : new Map()
    ),
    layer.rpVariableBeliefs()
  );
  const sigmaPopulation = layer.usesSigma ? layer.sigmaPopulation() : undefined;
  if (sigmaPopulation !== undefined) rows = withSigmaPopulation(rows, sigmaPopulation);
  const rpMeanShift = layer.rpMeanShiftState();
  if (rpMeanShift !== undefined) rows = withRpMeanShift(rows, rpMeanShift);
  const rpPopulation = layer.rpPopulationState();
  if (rpPopulation !== undefined) rows = withRpPopulation(rows, rpPopulation);
  return rows;
}

/** `seedStateRows`, computed at most once. */
function memoizedSeedStateRows(algorithm: AlgorithmModule<unknown>, state: unknown, layer: SigmaScoutLayer, stamp: StateStamp): () => readonly StateRow[] {
  let rows: StateRow[] | undefined;
  return () => (rows ??= seedStateRows(algorithm, state, layer, stamp));
}

/** `{ win, tie }` from the first record with both outcome RP vectors, ordered `[winRp, tieRp, 0]`. */
function findRpOutcomeRp(
  predictions: readonly PredictionRecord[],
  upcoming: readonly UpcomingPredictionRecord[]
): { win: number; tie: number } | undefined {
  for (const record of predictions) {
    const { redOutcomeRp } = record.prediction;
    if (redOutcomeRp !== undefined && record.prediction.blueOutcomeRp !== undefined) {
      return { win: redOutcomeRp[0]!, tie: redOutcomeRp[1]! };
    }
  }
  for (const record of upcoming) {
    const { redOutcomeRp } = record.prediction;
    if (redOutcomeRp !== undefined && record.prediction.blueOutcomeRp !== undefined) {
      return { win: redOutcomeRp[0]!, tie: redOutcomeRp[1]! };
    }
  }
  return undefined;
}

export interface TeamsArtifactTeamInput {
  readonly teamKey: string;
  readonly teamNumber: number;
  readonly nickname: string;
  readonly record: { wins: number; losses: number; ties: number };
  readonly metrics: Record<string, TeamMetric>;
  readonly eventCount: number;
  readonly matchCount: number;
  /** Inferred home region; omitted when not derivable. */
  readonly country?: string;
  readonly stateProv?: string;
  readonly districtKey?: string;
}

export interface BuildTeamsArtifactParams {
  readonly season: number;
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  readonly teams: readonly TeamsArtifactTeamInput[];
  readonly generation: string;
  readonly computedAt?: string;
  /** Roster only seasons: the season the ratings come from. */
  readonly ratingsSeason?: number;
}

/**
 * Parses through the wire schema, not `TeamsArtifactSchema`: the result is uploaded, and decoding
 * the positional metrics would lose the size saving.
 */
export function buildTeamsArtifact(params: BuildTeamsArtifactParams): TeamsArtifactWire {
  const roundedTeams = params.teams.map((t) => ({
    teamKey: t.teamKey,
    teamNumber: t.teamNumber,
    nickname: t.nickname,
    record: t.record,
    metrics: roundTeamMetricRecord(t.metrics),
    eventCount: t.eventCount,
    matchCount: t.matchCount,
    ...(t.country !== undefined ? { country: t.country } : {}),
    ...(t.stateProv !== undefined ? { stateProv: t.stateProv } : {}),
    ...(t.districtKey !== undefined ? { districtKey: t.districtKey } : {}),
  }));
  // Key order for the positional `metrics` arrays, derived from the rows.
  const metricKeys = deriveMetricKeyOrder(roundedTeams.map((t) => t.metrics));
  const candidate = {
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: params.generation,
    computedAt: params.computedAt ?? new Date().toISOString(),
    algorithmId: params.algorithmId,
    algorithmVersion: params.algorithmVersion,
    season: params.season,
    ...(params.ratingsSeason !== undefined ? { ratingsSeason: params.ratingsSeason } : {}),
    metricKeys,
    teams: roundedTeams.map((t) => ({ ...t, metrics: encodeTeamsRowMetrics(t.metrics, metricKeys) })),
  };
  return TeamsArtifactWireSchema.parse(candidate);
}

/**
 * Actual per bonus outcomes for the season's matches. Same rules as `actualBonusFlagsForMatch`; a
 * playoff match gets no entry.
 */
export function actualBonusFlagsForSeason(stream: readonly MatchResult[], season: number): Map<string, ActualBonusFlags | null> {
  const result = new Map<string, ActualBonusFlags | null>();
  const ruleModule = RP_RULE_MODULES[season];
  if (ruleModule === undefined) return result;

  for (const match of stream) {
    const flags = actualBonusFlagsForMatch(match, ruleModule);
    if (flags !== undefined) result.set(match.matchKey, flags);
  }
  return result;
}

export interface TeamSeasonEventInput {
  readonly eventKey: string;
  readonly eventName: string;
  readonly startDate: string;
  /** Played or upcoming, told apart by `"winner" in match`. */
  readonly matches: readonly (PredictionRecord | UpcomingPredictionRecord)[];
  /** Omitted when the corpus has no ranking for this pair. */
  readonly rank?: number;
  readonly totalTeams?: number;
}

export interface BuildTeamSeasonArtifactParams {
  readonly teamKey: string;
  readonly teamNumber: number;
  readonly nickname: string;
  readonly season: number;
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  readonly seasonStats: {
    record: { wins: number; losses: number; ties: number };
    metrics: Record<string, TeamMetricWithPercentile>;
    /** Which basis produced `metrics`. Optional in the schema for older artifacts. */
    metricsBasis: "last-official-match" | "season-final";
  };
  readonly events: readonly TeamSeasonEventInput[];
  readonly metricHistory: readonly MetricHistoryRow[];
  readonly generation: string;
  readonly computedAt?: string;
  /** A missing entry leaves `sortTime` absent. */
  readonly sortTimeByMatchKey?: ReadonlyMap<string, number>;
  /** A missing entry leaves the actual bonus keys absent; `null` publishes `null`. */
  readonly actualBonusFlagsByMatchKey?: ReadonlyMap<string, ActualBonusFlags | null>;
  /** Omitted when there is no eligible photo. */
  readonly robotImageUrl?: string;
  /** Feeds the year dropdown. */
  readonly activeYears?: readonly number[];
  /** Omitted and empty both publish no `ranks` key. */
  readonly ranks?: readonly TeamRankScope[];
  readonly videoByMatchKey?: ReadonlyMap<string, string>;
  /**
   * The same `tierCuts` object the event artifacts get. The team page tiers live folded rows from it,
   * without fetching an event artifact.
   */
  readonly tierCuts?: SeasonTierCuts;
  /** Roster only seasons: the season the ratings come from. */
  readonly ratingsSeason?: number;
}

/** Parses through `TeamSeasonArtifactSchema`. */
export function buildTeamSeasonArtifact(params: BuildTeamSeasonArtifactParams): TeamSeasonArtifact {
  const events = params.events.map((e) => ({
    eventKey: e.eventKey,
    eventName: e.eventName,
    startDate: e.startDate,
    // Conditional spreads keep an omitted key absent, never present and undefined.
    ...(e.rank !== undefined ? { rank: e.rank } : {}),
    ...(e.totalTeams !== undefined ? { totalTeams: e.totalTeams } : {}),
    matches: e.matches.map((record) => {
      const { match } = record;
      const stamps = {
        season: params.season,
        algorithmId: params.algorithmId,
        algorithmVersion: params.algorithmVersion,
        sortTime: params.sortTimeByMatchKey?.get(match.matchKey),
        video: params.videoByMatchKey?.get(match.matchKey),
      };
      // An `UpcomingMatch` has no `winner`, so its presence is the discriminant. `record` is not
      // narrowed by it, hence the `in` check for `coldStart`.
      if ("winner" in match) {
        return teamSeasonPlayedRow(
          { ...record, match, ...("coldStart" in record && record.coldStart === true ? { coldStart: true as const } : {}) },
          stamps,
          params.actualBonusFlagsByMatchKey?.get(match.matchKey)
        );
      }
      return teamSeasonMatchRow(record, stamps);
    }),
  }));

  const candidate = {
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: params.generation,
    computedAt: params.computedAt ?? new Date().toISOString(),
    algorithmId: params.algorithmId,
    algorithmVersion: params.algorithmVersion,
    teamKey: params.teamKey,
    teamNumber: params.teamNumber,
    nickname: params.nickname,
    season: params.season,
    ...(params.ratingsSeason !== undefined ? { ratingsSeason: params.ratingsSeason } : {}),
    seasonStats: {
      record: params.seasonStats.record,
      metrics: roundTeamMetricRecord(params.seasonStats.metrics),
      metricsBasis: params.seasonStats.metricsBasis,
    },
    events,
    metricHistory: params.metricHistory.map(roundMetricHistoryRow),
    robotImageUrl: params.robotImageUrl,
    activeYears: params.activeYears ? [...params.activeYears] : undefined,
    // Never `ranks: []`.
    ranks: params.ranks && params.ranks.length > 0 ? [...params.ranks] : undefined,
    ...(params.tierCuts !== undefined ? { tierCuts: params.tierCuts } : {}),
  };
  return TeamSeasonArtifactSchema.parse(candidate);
}

export interface EventsArtifactEventInput {
  readonly eventKey: string;
  readonly name: string;
  readonly eventType: number;
  readonly isOffseason: boolean;
  readonly startDate: string;
  readonly week: number | null;
  readonly teamCount: number;
  readonly matchCount: number;
  readonly playedMatchCount: number;
  readonly country: string | null;
  readonly stateProv: string | null;
  readonly districtKey: string | null;
}

export interface BuildEventsArtifactParams {
  readonly season: number;
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  readonly events: readonly EventsArtifactEventInput[];
  readonly generation: string;
  readonly computedAt?: string;
}

/** Only counts and a week index, so nothing rounds. */
export function buildEventsArtifact(params: BuildEventsArtifactParams): EventsArtifact {
  const candidate = {
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: params.generation,
    computedAt: params.computedAt ?? new Date().toISOString(),
    algorithmId: params.algorithmId,
    algorithmVersion: params.algorithmVersion,
    season: params.season,
    events: params.events.map((e) => ({ ...e })),
  };
  return EventsArtifactSchema.parse(candidate);
}

// RP calibration measurement

/** Mirrors `CompareRpBonusSchema` in `pageArtifacts.ts`. */
const RpCalibrationBonusSchema = z.object({
  name: z.string().min(1),
  count: z.number().int().nonnegative(),
  meanPredicted: z.number(),
  observedFrequency: z.number(),
  brierScore: z.number(),
});

/** Total RP ranked probability score, per alliance side. Mirrors `CompareRpTotalSchema`. */
const RpCalibrationTotalSchema = z.object({
  count: z.number().int().nonnegative(),
  rankedProbabilityScore: z.number(),
  meanPredictedRp: z.number(),
  meanActualRp: z.number(),
  excludedNullActual: z.number().int().nonnegative(),
  excludedOutOfSupport: z.number().int().nonnegative(),
});

/** Three outcome Brier per match. Mirrors `CompareRpOutcomeSchema`. */
const RpCalibrationOutcomeSchema = z.object({
  count: z.number().int().nonnegative(),
  brierScore: z.number(),
  meanPredictedTie: z.number(),
  observedTieRate: z.number(),
});

/**
 * A copy of `CompareRpCalibrationSchema`, which is not exported. The type check below and tests guard
 * against drift. Never add `reliabilityBins` here without the wire schema.
 */
const RpCalibrationRecordSchema = z.object({
  scoredCount: z.number().int().nonnegative(),
  bonuses: z.array(RpCalibrationBonusSchema),
  totalRp: RpCalibrationTotalSchema.optional(),
  outcome: RpCalibrationOutcomeSchema.optional(),
});

export type RpCalibrationRecord = CompareRpCalibration;

/** Fails typecheck if the schema stops matching `CompareRpCalibration`. */
type _RpCalibrationSchemaMatchesWireType =
  z.infer<typeof RpCalibrationRecordSchema> extends CompareRpCalibration
    ? CompareRpCalibration extends z.infer<typeof RpCalibrationRecordSchema>
      ? true
      : false
    : false;
const _rpCalibrationSchemaMatchesWireType: _RpCalibrationSchemaMatchesWireType = true;
void _rpCalibrationSchemaMatchesWireType;

/**
 * The committed RP calibration measurement. A new measurement gets a new dated file and this path is
 * repointed; never edit a committed baseline, tests pin the old ones. It must cover the algorithms
 * that publish ranking points (spr and epa), matched by literal id.
 */
export const RP_CALIBRATION_MEASUREMENT_PATH = "data/baselines/rp-calibration-2026-10a.json";

/** Output of `scripts/measureRpCalibration.ts --emit-artifact`. */
export const RpCalibrationMeasurementSchema = z.object({
  measuredAt: z.string().min(1),
  command: z.string().min(1),
  corpusIdentity: z.string().min(1),
  offseasonIncluded: z.boolean(),
  algorithmVersions: z.record(z.string(), z.string()),
  /** A label for the measurement header; never reaches the wire. Optional for older files. */
  rpLayer: z.string().min(1).optional(),
  records: z.array(
    z.object({
      season: z.number().int(),
      algorithmId: z.string().min(1),
      calibration: RpCalibrationRecordSchema,
    })
  ),
});
export type RpCalibrationMeasurement = z.infer<typeof RpCalibrationMeasurementSchema>;

/** `undefined` only when the file is missing; a corrupt file throws. */
export function loadRpCalibrationMeasurement(path: string): RpCalibrationMeasurement | undefined {
  if (!existsSync(path)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(
      `loadRpCalibrationMeasurement: "${path}" exists but is not valid JSON — ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const parsed = RpCalibrationMeasurementSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`loadRpCalibrationMeasurement: "${path}" exists but does not match RpCalibrationMeasurementSchema — ${parsed.error.message}`);
  }
  return parsed.data;
}

/**
 * Attaches measurement records to qualification slices (bonus RP exists only there). Figures round to
 * six decimals so the wire size is stable.
 */
export function attachRpCalibration(
  slices: readonly ScoreSlice[],
  measurement: RpCalibrationMeasurement | undefined
): readonly (ScoreSlice & { rpCalibration?: CompareRpCalibration })[] {
  if (measurement === undefined) return slices;
  return slices.map((slice) => {
    if (slice.compLevelView !== "qualification") return slice;
    // OPR and EPA records never reach an artifact unless they publish ranking points.
    if (!publishesRankingPoints(slice.algorithmId)) return slice;
    const record = measurement.records.find((r) => r.season === slice.season && r.algorithmId === slice.algorithmId);
    if (record === undefined) return slice;
    const { calibration } = record;
    const rpCalibration: CompareRpCalibration = {
      scoredCount: calibration.scoredCount,
      bonuses: calibration.bonuses.map((b) => ({
        name: b.name,
        count: b.count,
        meanPredicted: roundTo(b.meanPredicted, 6),
        observedFrequency: roundTo(b.observedFrequency, 6),
        brierScore: roundTo(b.brierScore, 6),
      })),
      ...(calibration.totalRp !== undefined
        ? {
            totalRp: {
              count: calibration.totalRp.count,
              rankedProbabilityScore: roundTo(calibration.totalRp.rankedProbabilityScore, 6),
              meanPredictedRp: roundTo(calibration.totalRp.meanPredictedRp, 6),
              meanActualRp: roundTo(calibration.totalRp.meanActualRp, 6),
              excludedNullActual: calibration.totalRp.excludedNullActual,
              excludedOutOfSupport: calibration.totalRp.excludedOutOfSupport,
            },
          }
        : {}),
      ...(calibration.outcome !== undefined
        ? {
            outcome: {
              count: calibration.outcome.count,
              brierScore: roundTo(calibration.outcome.brierScore, 6),
              meanPredictedTie: roundTo(calibration.outcome.meanPredictedTie, 6),
              observedTieRate: roundTo(calibration.outcome.observedTieRate, 6),
            },
          }
        : {}),
    };
    return { ...slice, rpCalibration };
  });
}

export interface BuildCompareArtifactParams {
  readonly algorithms: readonly { id: string; version: string }[];
  readonly slices: readonly ScoreSlice[];
  readonly generation: string;
  readonly computedAt?: string;
  /** `undefined` attaches nothing. */
  readonly rpCalibration?: RpCalibrationMeasurement;
}

/** Scores ship unrounded, except `rpCalibration`. */
export function buildCompareArtifact(params: BuildCompareArtifactParams): CompareArtifact {
  const algorithms = params.algorithms.map((a) => {
    const { codeVersion, paramSetName } = splitManifestVersion(a.id, a.version);
    return { id: a.id, version: a.version, codeVersion, paramSetName };
  });
  const slices = attachRpCalibration(params.slices, params.rpCalibration);
  const candidate = {
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: params.generation,
    computedAt: params.computedAt ?? new Date().toISOString(),
    algorithms,
    slices,
  };
  return CompareArtifactSchema.parse(candidate);
}

// Re-exported for existing importers.

export { computeSizeStats, type PageKindSizeStats, type PublishedObjectRecord };

const UPLOAD_HEADERS = { contentType: "application/json", cacheControl: "public, max-age=60" } as const;
/** Read once by the Worker, under a key no later run reuses. */
const SEED_OBJECT_HEADERS = { contentType: "application/json", cacheControl: "no-store" } as const;

/**
 * Optional read only observer of every recorded artifact body, for instruments and tests. Called only
 * after the budget check, and never when absent.
 */
export type ArtifactSink = (pageKind: PageKind, key: string, body: string) => void;

/** `ArtifactSink` for a roster only season's district files. */
export type DistrictFileSink = (key: string, body: string) => void;

/** `ArtifactSink` for the as-of objects. */
export type AsOfSink = (family: AsOfFamily, key: string, body: string) => void;

/**
 * Uploads through a bounded queue. Sizes are recorded even in a dry run. Every page object is checked
 * against its ceiling before it is queued, but earlier objects may already be up when a later one
 * fails, so `--dry-run` is the complete pre flight.
 */
class BoundedUploader {
  readonly records: PublishedObjectRecord[] = [];
  /** Presim sidecars are not a `PageKind`: no ceiling, summarized separately. */
  readonly sidecarRecords: { key: string; bytes: number }[] = [];
  /** As-of objects, with their own ceilings. */
  readonly asOfRecords: { pageKind: AsOfFamily; key: string; bytes: number }[] = [];
  readonly #queue: UploadQueue;

  constructor(
    private readonly bucket: string,
    concurrency: number,
    private readonly dryRun: boolean,
    private readonly artifactSink?: ArtifactSink,
    private readonly asOfSink?: AsOfSink,
    private readonly districtSink?: DistrictFileSink
  ) {
    this.#queue = new UploadQueue({ concurrency });
  }

  #put(key: string, body: string): Promise<void> {
    return putObject(this.bucket, key, body, UPLOAD_HEADERS);
  }

  #record(pageKind: PageKind, key: string, body: string): void {
    const bytes = Buffer.byteLength(body, "utf8");
    assertWithinPageBudget(pageKind, key, bytes, PAGE_BUDGET_MAX_BYTES);
    this.records.push({ pageKind, key, bytes });
    // Last, so the sink never sees a rejected body.
    this.artifactSink?.(pageKind, key, body);
  }

  /** Resolves once the put is accepted by the queue. */
  publish(pageKind: PageKind, key: string, body: string): Promise<void> {
    this.#record(pageKind, key, body);
    if (this.dryRun) return Promise.resolve();
    return this.#queue.enqueue(() => this.#put(key, body));
  }

  /** `publish` for an as-of object. */
  publishAsOf(family: AsOfFamily, key: string, body: string): Promise<void> {
    const bytes = Buffer.byteLength(body, "utf8");
    assertWithinAsOfBudget(family, key, bytes);
    this.asOfRecords.push({ pageKind: family, key, bytes });
    this.asOfSink?.(family, key, body);
    if (this.dryRun) return Promise.resolve();
    return this.#queue.enqueue(() => this.#put(key, body));
  }

  /** One queued task, sidecar first, so the artifact never references a missing sidecar. */
  publishSidecarThenEvent(sidecarKey: string, sidecarBody: string, eventKey: string, eventBody: string): Promise<void> {
    this.#record("event", eventKey, eventBody);
    this.sidecarRecords.push({ key: sidecarKey, bytes: Buffer.byteLength(sidecarBody, "utf8") });
    if (this.dryRun) return Promise.resolve();
    return this.#queue.enqueue(async () => {
      await this.#put(sidecarKey, sidecarBody);
      await this.#put(eventKey, eventBody);
    });
  }

  /** A sidecar already in R2 from an earlier run: counted in the summary, not uploaded. */
  reuseSidecar(sidecar: ReusableSidecar): void {
    this.sidecarRecords.push({ key: sidecar.key, bytes: sidecar.bytes });
  }

  /** A small object that is not a page: no ceiling and no size record. */
  publishUnbudgeted(key: string, body: string): Promise<void> {
    if (this.dryRun) return Promise.resolve();
    return this.#queue.enqueue(() => this.#put(key, body));
  }

  /** A district file: not a `PageKind`, so no ceiling and no size record. */
  publishDistrictFile(key: string, body: string): Promise<void> {
    this.districtSink?.(key, body);
    if (this.dryRun) return Promise.resolve();
    return this.#queue.enqueue(() => this.#put(key, body));
  }

  /** Waits for every queued put; rejects with the first put failure. */
  drain(): Promise<void> {
    return this.#queue.drain();
  }

  /** The failure path: drops unstarted puts and lets in flight ones settle. */
  abandon(): Promise<void> {
    return this.#queue.abandon();
  }
}

/**
 * The presim roster: the event's teams that are on a qualification row, or all of them when there is
 * none (the web's `simulatedTeams` rule). This drops demo robots that only played playoffs.
 */
export function qualificationRosterKeys(
  eventTeamKeys: readonly string[],
  qualificationRows: readonly { readonly redTeams: readonly string[]; readonly blueTeams: readonly string[] }[]
): string[] {
  if (qualificationRows.length === 0) return [...eventTeamKeys];
  const onQualRows = new Set<string>();
  for (const row of qualificationRows) {
    for (const teamKey of row.redTeams) onQualRows.add(teamKey);
    for (const teamKey of row.blueTeams) onQualRows.add(teamKey);
  }
  return eventTeamKeys.filter((teamKey) => onQualRows.has(teamKey));
}

/** Inputs of `buildPreScheduleSidecarForEvent`. */
interface PreScheduleSidecarArgs {
  readonly eventKey: string;
  readonly season: number;
  /** TBA `event_type`. RP ineligible events are gated out early, since `eventTierFor` throws for them. */
  readonly eventType: number;
  /** TBA week (0 indexed) or `null`. */
  readonly week: number | null;
  readonly algorithm: AlgorithmModule<any>;
  /** See `qualificationRosterKeys`. */
  readonly roster: readonly string[];
  /** Played plus scheduled qualification matches. */
  readonly qualMatchCount: number;
  /** Whether a pre event state was captured. */
  readonly hasPreEventState: boolean;
  readonly preEventState: unknown;
  /** Tells a not yet started event from the cold start season's first event. */
  readonly hasCompletedMatches: boolean;
  /** The current state source for events with no schedule. */
  readonly hasSeasonFinalState: boolean;
  /**
   * The ranking point filler, read at the same instant as the chosen pricing state. `undefined` for
   * EPA, whose `predict` already carries its odds.
   */
  readonly fillRankingPointsFor?: (
    pricedFrom: "pre-event-walk-forward" | "current-state"
  ) => ((match: UpcomingMatch, prediction: Prediction) => Prediction) | undefined;
  readonly seasonFinalState: unknown;
  readonly generation: string;
  readonly computedAt: string;
}

/**
 * Builds one (event, algorithm) presim sidecar, or `undefined` on a skip.
 *
 * Once any qualification row exists the schedule has landed and pricing uses the pre event state, so
 * it is stable across republishes. Before that it uses current state. An event played without quals
 * gets no sidecar.
 *
 * The published schema drops the priced `schedules` block, most of the bytes, which the client never
 * reads.
 */
function buildPreScheduleSidecarForEvent(args: PreScheduleSidecarArgs): { key: string; body: string } | undefined {
  const label = `publish: presim skip ${args.eventKey} [${args.algorithm.id}]`;
  if (!isRpEligibleEventType(args.eventType)) {
    console.log(`${label}: event_type ${args.eventType} is not RP-eligible`);
    return undefined;
  }
  // Offseason is RP eligible but gets no sidecar: the Simulation tab there runs from the posted
  // schedule, and baking every offseason event would cost hours of publish time.
  if (args.eventType === OFFSEASON_EVENT_TYPE) {
    console.log(`${label}: offseason events get no pre schedule sidecar`);
    return undefined;
  }
  if (args.roster.length < MIN_SCHEDULE_TEAMS || args.roster.length > MAX_SCHEDULE_TEAMS) {
    console.log(
      `${label}: roster has ${args.roster.length} team(s), outside the generator's ${MIN_SCHEDULE_TEAMS}..${MAX_SCHEDULE_TEAMS}-team range`
    );
    return undefined;
  }

  let pricingState: unknown;
  let pricedFrom: "pre-event-walk-forward" | "current-state";
  if (args.qualMatchCount > 0) {
    if (!args.hasPreEventState) {
      // Nothing played, so the current state is the pre event state.
      if (!args.hasCompletedMatches && args.hasSeasonFinalState) {
        pricingState = args.seasonFinalState;
        pricedFrom = "current-state";
      } else {
        // The cold start season's first event. Never substitute a later state.
        console.log(`${label}: no pre-event walk-forward state was captured (the cold-start season's first event)`);
        return undefined;
      }
    } else {
      pricingState = args.preEventState;
      pricedFrom = "pre-event-walk-forward";
    }
  } else if (args.hasCompletedMatches) {
    // Played with no quals (a finals only parent such as Einstein). The season final state has folded
    // these matches, so current state pricing would leak them.
    console.log(`${label}: played without a qualification schedule, so there is no qualification tournament to forecast`);
    return undefined;
  } else {
    if (!args.hasSeasonFinalState) {
      console.log(`${label}: no season-final state exists for this algorithm`);
      return undefined;
    }
    pricingState = args.seasonFinalState;
    pricedFrom = "current-state";
  }

  // The real matches per team when known, else Statbotics' 12 (10 for championship divisions).
  const matchesPerTeam =
    args.qualMatchCount > 0 ? matchesPerTeamFor(args.roster.length, args.qualMatchCount) : defaultMatchesPerTeam(args.eventType);

  const fillRankingPoints = args.fillRankingPointsFor?.(pricedFrom);
  const artifact = buildPreScheduleArtifact({
    eventKey: args.eventKey,
    season: args.season,
    eventType: args.eventType,
    week: args.week,
    algorithmId: args.algorithm.id,
    algorithmVersion: args.algorithm.version,
    roster: args.roster,
    matchesPerTeam,
    pricedFrom,
    scheduleCount: PRESIM_SCHEDULE_COUNT,
    drawsPerSchedule: PRESIM_DRAWS_PER_SCHEDULE,
    generation: args.generation,
    computedAt: args.computedAt,
    // Same `predict()` path as real matches.
    predict: (match) => {
      const prediction = args.algorithm.predict(pricingState, match);
      return fillRankingPoints === undefined ? prediction : fillRankingPoints(match, prediction);
    },
  });
  if (artifact === null) return undefined; // RP-less algorithm, silent by design

  const key = preScheduleKey({ eventKey: args.eventKey, algorithmId: args.algorithm.id, version: args.algorithm.version });
  return { key, body: JSON.stringify(PublishedPreScheduleArtifactSchema.parse(artifact)) };
}

interface TeamInfo {
  readonly teamNumber: number;
  readonly nickname: string;
}

function lookupAllTeamInfo(db: Corpus): Map<string, TeamInfo> {
  const rows = db.prepare(`SELECT team_key, team_number, nickname FROM teams`).all() as {
    team_key: string;
    team_number: number;
    nickname: string | null;
  }[];
  const map = new Map<string, TeamInfo>();
  for (const row of rows) {
    map.set(row.team_key, { teamNumber: row.team_number, nickname: row.nickname ?? "" });
  }
  return map;
}

function teamInfoOrFallback(teamInfo: ReadonlyMap<string, TeamInfo>, teamKey: string): TeamInfo {
  return teamInfo.get(teamKey) ?? { teamNumber: fallbackTeamNumber(teamKey), nickname: "" };
}

/** Swaps `percentile` for the compact `tier`. Common is omitted. */
export function withPublishedTiers(metrics: Record<string, { value: number; spread?: number; percentile?: number }>): Record<string, { value: number; spread?: number; tier?: "rare" | "epic" | "legendary" }> {
  const out: Record<string, { value: number; spread?: number; tier?: "rare" | "epic" | "legendary" }> = {};
  for (const [key, metric] of Object.entries(metrics)) {
    const tier = publishedTierForPercentile(metric.percentile);
    out[key] = {
      value: metric.value,
      ...(metric.spread !== undefined ? { spread: metric.spread } : {}),
      ...(tier !== undefined ? { tier } : {}),
    };
  }
  return out;
}

/**
 * Event standings rows. `metricsByTeam` is as of the event, `rankingPools` is the season pool, and
 * the Sigma rating axis is the last official Total: three different bases. Sigma is added after
 * percentiles, as the last key. Inputs are required, since omitting one would silently render every
 * tier box dark.
 */
function buildEventTeamsStanding(
  metricsByTeam: TeamMetrics,
  teamKeys: readonly string[],
  teamInfo: ReadonlyMap<string, TeamInfo>,
  rankingPools: ReadonlyMap<string, readonly number[]>,
  sigmaByTeam: Readonly<Record<string, SigmaMetricEntry>>
): EventTeamStandingInput[] {
  return teamKeys.map((teamKey) => {
    const info = teamInfoOrFallback(teamInfo, teamKey);
    const metrics = withEventPercentiles(metricsByTeam[teamKey] ?? {}, rankingPools);
    const sigma = sigmaByTeam[teamKey];
    return {
      teamKey,
      teamNumber: info.teamNumber,
      nickname: info.nickname,
      metrics: sigma !== undefined ? { ...metrics, [SIGMA_METRIC_KEY]: sigma } : metrics,
    };
  });
}

/**
 * Metrics as of the event's last match. Season final is used only when the event has no completed
 * match; never widen that fallback. `state` is `unknown`, so test `!== undefined`, not truthiness.
 */
function metricsAsOfEvent(
  algorithm: AlgorithmModule<any>,
  stateByEventKey: ReadonlyMap<string, unknown>,
  eventKey: string,
  eventTeamKeys: readonly string[],
  seasonFinalMetrics: TeamMetrics
): TeamMetrics {
  const state = stateByEventKey.get(eventKey);
  if (state !== undefined) {
    return algorithm.teamMetrics(state, eventTeamKeys);
  }
  return seasonFinalMetrics;
}

function groupByEvent<T extends { readonly match: { readonly eventKey: string } }>(records: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const record of records) {
    const list = map.get(record.match.eventKey) ?? [];
    list.push(record);
    map.set(record.match.eventKey, list);
  }
  return map;
}

/** For re-validating the per algorithm stamps on the events list. */
const EventsArtifactStampSchema = EventsArtifactSchema.pick({ algorithmId: true, algorithmVersion: true });

/** Wall clock milliseconds per publish phase. */
class PhaseTimings {
  readonly ms: Record<string, number> = {};

  add(label: string, elapsedMs: number): void {
    this.ms[label] = (this.ms[label] ?? 0) + elapsedMs;
  }

  time<T>(label: string, fn: () => T): T {
    const start = performance.now();
    try {
      return fn();
    } finally {
      this.add(label, performance.now() - start);
    }
  }

  async timeAsync<T>(label: string, fn: () => Promise<T>): Promise<T> {
    const start = performance.now();
    try {
      return await fn();
    } finally {
      this.add(label, performance.now() - start);
    }
  }
}

// publishSeasons

export interface PublishSeasonsOptions {
  readonly seasons: readonly number[];
  readonly algorithms: readonly AlgorithmModule<any>[];
  readonly bucket: string;
  readonly concurrency?: number;
  readonly dryRun?: boolean;
  readonly skipState?: boolean;
  /** Default `false`. Earlier offseason artifacts are not deleted, so they go stale. */
  readonly includeOffseason?: boolean;
  /** First season with presim sidecars (`--presim-from-season`). */
  readonly preScheduleFromSeason?: number;
  /** Where the sidecar reuse record is kept (`presimReuse.ts`). Absent, every sidecar is built. The CLI passes the R2 store. */
  readonly presimReuse?: PresimReuseStore;
  readonly generation?: string;
  readonly computedAt?: string;
  /** For the compare artifact; the CLI loads `RP_CALIBRATION_MEASUREMENT_PATH`. */
  readonly rpCalibration?: RpCalibrationMeasurement;
  /** See `ArtifactSink`. No CLI flag. */
  readonly artifactSink?: ArtifactSink;
  /** The Sigma carry (`sigmaCarry.ts`), on unless `false`. `false` is for tests only. */
  readonly sigmaCarry?: boolean;
  /** The RP cold team prior (`docs/models/rp-cold-prior-prereg.md`), on unless `false`. For tests only. */
  readonly rpColdPrior?: boolean;
  /**
   * The as-of capture (rewind data), on unless `false`. It only reads the replay, so other objects are
   * unchanged; `false` exists for the test that proves it.
   */
  readonly asOfCapture?: boolean;
  /** See `AsOfSink`. No CLI flag. */
  readonly asOfSink?: AsOfSink;
  /** See `DistrictFileSink`. No CLI flag. */
  readonly districtSink?: DistrictFileSink;
  /**
   * Reads the last game season's published teams list, for a run that does not replay that season
   * itself. Without it (and without that season in the run) roster only pages carry no ratings.
   */
  readonly loadPriorTeams?: PriorTeamsLoader;
}

export type PriorTeamsLoader = (params: { season: number; algorithmId: string; version: string }) => Promise<TeamsArtifact>;

export interface PublishSummary {
  readonly generation: string;
  readonly computedAt: string;
  readonly objectCount: number;
  readonly totalBytes: number;
  readonly pages: Partial<Record<PageKind, PageKindSizeStats>>;
  readonly seedFiles: readonly string[];
  readonly manifestKeys: readonly string[];
  /** Wall clock milliseconds per publish phase. */
  readonly timings: Readonly<Record<string, number>>;
  /** Presim sidecar sizes; `undefined` when none were written. */
  readonly sidecars?: PageKindSizeStats;
  /** As-of object sizes per family. */
  readonly asOf: Partial<Record<AsOfFamily, PageKindSizeStats>>;
}

interface TeamSeasonStats {
  wins: number;
  losses: number;
  ties: number;
  eventKeys: Set<string>;
  matchCount: number;
}

function computeTeamSeasonStats(matches: readonly MatchResult[]): Map<string, TeamSeasonStats> {
  const stats = new Map<string, TeamSeasonStats>();
  const ensure = (team: string): TeamSeasonStats => {
    let s = stats.get(team);
    if (!s) {
      s = { wins: 0, losses: 0, ties: 0, eventKeys: new Set(), matchCount: 0 };
      stats.set(team, s);
    }
    return s;
  };
  for (const m of matches) {
    for (const team of m.redTeams) {
      const s = ensure(team);
      s.matchCount++;
      s.eventKeys.add(m.eventKey);
      if (m.winner === "red") s.wins++;
      else if (m.winner === "blue") s.losses++;
      else s.ties++;
    }
    for (const team of m.blueTeams) {
      const s = ensure(team);
      s.matchCount++;
      s.eventKeys.add(m.eventKey);
      if (m.winner === "blue") s.wins++;
      else if (m.winner === "red") s.losses++;
      else s.ties++;
    }
  }
  return stats;
}

interface EventCounts {
  teamKeys: Set<string>;
  matchCount: number;
  playedMatchCount: number;
}

function computeEventCounts(played: readonly MatchResult[], scheduled: readonly UpcomingMatch[]): Map<string, EventCounts> {
  const map = new Map<string, EventCounts>();
  const ensure = (key: string): EventCounts => {
    let e = map.get(key);
    if (!e) {
      e = { teamKeys: new Set(), matchCount: 0, playedMatchCount: 0 };
      map.set(key, e);
    }
    return e;
  };
  for (const m of played) {
    const e = ensure(m.eventKey);
    for (const t of m.redTeams) e.teamKeys.add(t);
    for (const t of m.blueTeams) e.teamKeys.add(t);
    e.matchCount++;
    e.playedMatchCount++;
  }
  for (const m of scheduled) {
    const e = ensure(m.eventKey);
    for (const t of m.redTeams) e.teamKeys.add(t);
    for (const t of m.blueTeams) e.teamKeys.add(t);
    e.matchCount++;
  }
  return map;
}

interface EventMetaRow {
  event_key: string;
  event_type: number;
  is_offseason: number;
  start_date: string;
  /** NULL until an `--events-only` refetch fills it. */
  name: string | null;
  week: number | null;
  country: string | null;
  state_prov: string | null;
  district_key: string | null;
}

/**
 * The stub artifact for a probe window event: identity and `tierCuts` with empty lists. The season
 * loop produces the same body, as does the Worker's `calendarStub.ts`; tests hold them equal.
 */
export function buildProbeStubArtifact(params: {
  readonly event: { readonly event_key: string; readonly event_type: number; readonly start_date: string; readonly name: string; readonly week: number | null; readonly country: string | null; readonly state_prov: string | null };
  readonly season: number;
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  readonly generation: string;
  readonly computedAt: string;
  readonly tierCuts: EventArtifact["tierCuts"];
}): EventArtifact {
  const e = params.event;
  return buildEventArtifact({
    eventKey: e.event_key,
    season: params.season,
    algorithmId: params.algorithmId,
    algorithmVersion: params.algorithmVersion,
    predictions: [],
    upcoming: [],
    teams: [],
    allianceTeams: [],
    generation: params.generation,
    computedAt: params.computedAt,
    eventMeta: { name: e.name, startDate: e.start_date, country: e.country, stateProv: e.state_prov, week: e.week },
    alliances: [],
    eventType: e.event_type,
    tierCuts: params.tierCuts,
  });
}

/**
 * Publishes a roster only season (`rosterOnlySeason.ts`): per algorithm a teams list, an events list,
 * a roster event page per event and a team page per signed up team, then the district rosters. Every
 * rating is the team's final one from the last game season (`rosterSeasonPages.ts`). It never touches
 * the season loop's cross season variables, so the D1 seed stays the last game season's.
 */
async function publishRosterOnlySeason(params: {
  readonly db: Corpus;
  readonly season: number;
  readonly algorithms: readonly AlgorithmModule<any>[];
  readonly uploader: BoundedUploader;
  readonly generation: string;
  readonly computedAt: string;
  readonly teamInfo: ReadonlyMap<string, TeamInfo>;
  readonly cancelledEventKeys: ReadonlySet<string>;
  /** `undefined` publishes that algorithm's pages without ratings. */
  readonly priorRatings: (algorithm: AlgorithmModule<any>) => Promise<PriorSeasonRatings | undefined>;
  /** Absent when the run is too narrow to know a team's seasons. */
  readonly activeYearsByTeam?: ReadonlyMap<string, readonly number[]>;
}): Promise<void> {
  const { db, season, algorithms, uploader, generation, computedAt, teamInfo, cancelledEventKeys } = params;
  const eventMeta = selectEventMeta(db, season).filter((e) => !cancelledEventKeys.has(e.event_key));
  // An absent key means the roster is unknown.
  const registeredTeamsByEvent = selectEventTeamsForEvents(
    db,
    eventMeta.map((e) => e.event_key)
  );
  const rosterKeysByEvent = new Map<string, string[]>();
  /** Each team's events in date order, for its team page. */
  const eventsByTeam = new Map<string, EventMetaRow[]>();
  for (const e of [...eventMeta].sort((a, b) => a.start_date.localeCompare(b.start_date) || a.event_key.localeCompare(b.event_key))) {
    const keys = (registeredTeamsByEvent.get(e.event_key) ?? []).filter((teamKey) => !isDemoTeamKey(teamKey));
    rosterKeysByEvent.set(e.event_key, keys);
    for (const teamKey of keys) {
      const list = eventsByTeam.get(teamKey) ?? [];
      list.push(e);
      eventsByTeam.set(teamKey, list);
    }
  }
  const byTeamNumber = (a: { teamNumber: number; teamKey: string }, b: { teamNumber: number; teamKey: string }): number =>
    a.teamNumber - b.teamNumber || a.teamKey.localeCompare(b.teamKey);
  const identity = (teamKey: string): { teamKey: string; teamNumber: number; nickname: string } => {
    const info = teamInfoOrFallback(teamInfo, teamKey);
    return { teamKey, teamNumber: info.teamNumber, nickname: info.nickname };
  };

  // The same row shape as the general path.
  const eventsRows: EventsArtifactEventInput[] = eventMeta.map((e) => ({
    eventKey: e.event_key,
    name: e.name ?? e.event_key,
    eventType: e.event_type,
    isOffseason: e.is_offseason === 1,
    startDate: e.start_date,
    week: e.week,
    teamCount: rosterKeysByEvent.get(e.event_key)?.length ?? 0,
    matchCount: 0,
    playedMatchCount: 0,
    country: e.country,
    stateProv: e.state_prov,
    districtKey: e.district_key,
  }));

  const priorByAlgorithm = new Map<string, PriorSeasonRatings>();
  for (const algorithm of algorithms) {
    const version = algorithm.version;
    const prior = await params.priorRatings(algorithm);
    if (prior !== undefined) priorByAlgorithm.set(algorithm.id, prior);
    const ratingsSeason = prior?.season;

    const teamsRows: TeamsArtifactTeamInput[] = [...eventsByTeam.entries()]
      .map(([teamKey, events]) => {
        const priorRow = prior?.byTeam.get(teamKey);
        return {
          ...identity(teamKey),
          record: { wins: 0, losses: 0, ties: 0 },
          metrics: carriedMetrics(priorRow),
          eventCount: events.filter((e) => e.is_offseason !== 1).length,
          matchCount: 0,
          ...(priorRow?.country !== undefined ? { country: priorRow.country } : {}),
          ...(priorRow?.stateProv !== undefined ? { stateProv: priorRow.stateProv } : {}),
          ...(priorRow?.districtKey !== undefined ? { districtKey: priorRow.districtKey } : {}),
        };
      })
      .sort(byTeamNumber);
    const teamsArtifact = buildTeamsArtifact({ season, algorithmId: algorithm.id, algorithmVersion: version, teams: teamsRows, generation, computedAt, ratingsSeason });
    await uploader.publish("teams", artifactKey({ page: "teams", year: season, algorithmId: algorithm.id, version }), JSON.stringify(teamsArtifact));
    const eventsArtifact = buildEventsArtifact({ season, algorithmId: algorithm.id, algorithmVersion: version, events: eventsRows, generation, computedAt });
    await uploader.publish("events", artifactKey({ page: "events", year: season, algorithmId: algorithm.id, version }), JSON.stringify(eventsArtifact));
    for (const e of eventMeta) {
      const eventArtifact = buildEventArtifact({
        eventKey: e.event_key,
        season,
        algorithmId: algorithm.id,
        algorithmVersion: version,
        ratingsSeason,
        predictions: [],
        upcoming: [],
        teams: (rosterKeysByEvent.get(e.event_key) ?? []).map((teamKey) => ({ ...identity(teamKey), metrics: carriedMetrics(prior?.byTeam.get(teamKey)) })).sort(byTeamNumber),
        allianceTeams: [],
        generation,
        computedAt,
        eventMeta: { name: e.name, startDate: e.start_date, country: e.country, stateProv: e.state_prov, week: e.week },
        alliances: [],
        eventType: e.event_type,
      });
      await uploader.publish("event", artifactKey({ page: "event", eventKey: e.event_key, algorithmId: algorithm.id, version }), JSON.stringify(eventArtifact));
    }
    for (const [teamKey, events] of eventsByTeam) {
      const activeYears = params.activeYearsByTeam?.get(teamKey);
      const teamArtifact = buildTeamSeasonArtifact({
        ...identity(teamKey),
        season,
        algorithmId: algorithm.id,
        algorithmVersion: version,
        ratingsSeason,
        seasonStats: { record: { wins: 0, losses: 0, ties: 0 }, metrics: carriedMetrics(prior?.byTeam.get(teamKey)), metricsBasis: "season-final" },
        events: events.map((e) => ({ eventKey: e.event_key, eventName: e.name ?? e.event_key, startDate: e.start_date, matches: [] })),
        metricHistory: [],
        generation,
        computedAt,
        ...(activeYears !== undefined ? { activeYears } : {}),
      });
      await uploader.publish("team", artifactKey({ page: "team", teamKey, year: season, algorithmId: algorithm.id, version }), JSON.stringify(teamArtifact));
    }
  }

  // District files are not algorithm scoped, so they are written once.
  const districts = selectDistrictsForYear(db, season).sort((a, b) => a.districtKey.localeCompare(b.districtKey));
  const indexRows = [];
  for (const district of districts) {
    const slots = rosterSeasonSlots(district.districtKey, district);
    const events = eventMeta.filter((e) => e.district_key === district.abbreviation && e.is_offseason !== 1);
    const teams = selectDistrictRankings(db, district.districtKey).map((row) => identity(row.teamKey));
    const roster = buildDistrictRosterArtifact({
      districtKey: district.districtKey,
      year: season,
      abbreviation: district.abbreviation,
      displayName: district.displayName,
      ...slots,
      events: events.map((e) => ({ eventKey: e.event_key, name: e.name ?? e.event_key, startDate: e.start_date, week: e.week, eventType: e.event_type })),
      teams,
      registeredTeamsByEvent: rosterKeysByEvent,
      priorByAlgorithm,
      generation,
      computedAt,
    });
    await uploader.publishDistrictFile(districtRosterKey(district.districtKey), JSON.stringify(roster));
    indexRows.push({
      districtKey: district.districtKey,
      abbreviation: district.abbreviation,
      displayName: district.displayName,
      ...slots,
      teamCount: teams.length,
      eventCount: events.length,
    });
  }
  if (districts.length > 0) {
    const index = DistrictsIndexArtifactSchema.parse({ schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION, generation, computedAt, year: season, districts: indexRows });
    await uploader.publishDistrictFile(districtsIndexKey(season), JSON.stringify(index));
  }

  const rosteredEvents = eventMeta.filter((e) => registeredTeamsByEvent.has(e.event_key)).length;
  const ratingSeasons = [...new Set([...priorByAlgorithm.values()].map((prior) => prior.season))];
  console.log(
    `publish: season ${season} is roster-only (no registered game rules): ${eventMeta.length} event(s), ${rosteredEvents} with a registered roster, ` +
      `${eventsByTeam.size} team page(s) and ${districts.length} district roster(s), ${algorithms.length} algorithm(s), ` +
      `${ratingSeasons.length > 0 ? `ratings from ${ratingSeasons.join(", ")}` : "no ratings"}; no replay, carry, sidecars, as-of, compare or seed.`
  );
}

function selectRegisteredTeamKeysForYear(db: Corpus, season: number, cancelledEventKeys: ReadonlySet<string>): string[] {
  const rows = db
    .prepare(`SELECT DISTINCT et.event_key AS event_key, et.team_key AS team_key FROM event_teams et JOIN events e ON e.event_key = et.event_key WHERE e.year = ?`)
    .all(season) as { event_key: string; team_key: string }[];
  return [...new Set(rows.filter((row) => !cancelledEventKeys.has(row.event_key) && !isDemoTeamKey(row.team_key)).map((row) => row.team_key))];
}

function selectEventMeta(db: Corpus, season: number): EventMetaRow[] {
  return db
    .prepare(
      `SELECT event_key, event_type, is_offseason, start_date, name, week, country, state_prov, district_key
       FROM events WHERE year = ? ORDER BY event_key ASC`
    )
    .all(season) as EventMetaRow[];
}

/**
 * Played matches per event (`winner IS NOT NULL`). No official or offseason clause on purpose:
 * cancellation does not depend on `--include-offseason`.
 */
function selectPlayedMatchCountsByEvent(db: Corpus, season: number): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT m.event_key AS event_key, COUNT(*) AS played
       FROM matches m JOIN events e ON e.event_key = m.event_key
       WHERE e.year = ? AND m.winner IS NOT NULL
       GROUP BY m.event_key`
    )
    .all(season) as { event_key: string; played: number }[];
  return new Map(rows.map((r) => [r.event_key, r.played]));
}

/** Events `isCancelledEvent` judges cancelled at `nowMs`. They are never listed or written. */
export function cancelledEventKeysForSeason(db: Corpus, season: number, nowMs: number): Set<string> {
  const counts = selectPlayedMatchCountsByEvent(db, season);
  const cancelled = new Set<string>();
  for (const e of selectEventMeta(db, season)) {
    if (isCancelledEvent({ startDate: e.start_date, playedMatchCount: counts.get(e.event_key) ?? 0 }, nowMs)) cancelled.add(e.event_key);
  }
  return cancelled;
}

interface MatchTimeRow {
  match_key: string;
  sort_time: number;
}

/**
 * `match_key` to `sort_time` for every match in a season. `UpcomingMatch` carries no time on purpose,
 * as it is `predict`'s leak proof input.
 */
function selectScheduledMatchTimes(db: Corpus, season: number, options: { excludeOffseason?: boolean } = {}): Map<string, number> {
  const clauses: string[] = ["e.year = @year"];
  const params: Record<string, string | number> = { year: season };
  if (options.excludeOffseason === true) {
    clauses.push(OFFICIAL_EVENT_SQL);
  }
  const rows = db
    .prepare(
      `SELECT m.match_key, m.sort_time
       FROM matches m
       JOIN events e ON e.event_key = m.event_key
       WHERE ${clauses.join(" AND ")}`
    )
    .all(params) as MatchTimeRow[];
  const map = new Map<string, number>();
  for (const row of rows) map.set(row.match_key, row.sort_time);
  return map;
}

interface MatchVideoRow {
  match_key: string;
  video_key: string | null;
}

/** `match_key` to `video_key` for matches that have a video. */
function selectMatchVideoKeys(db: Corpus, season: number, options: { excludeOffseason?: boolean } = {}): Map<string, string> {
  const clauses: string[] = ["e.year = @year"];
  const params: Record<string, string | number> = { year: season };
  if (options.excludeOffseason === true) {
    clauses.push(OFFICIAL_EVENT_SQL);
  }
  const rows = db
    .prepare(
      `SELECT m.match_key, m.video_key
       FROM matches m
       JOIN events e ON e.event_key = m.event_key
       WHERE ${clauses.join(" AND ")}`
    )
    .all(params) as MatchVideoRow[];
  const map = new Map<string, string>();
  for (const row of rows) {
    if (row.video_key !== null && row.video_key.length > 0) map.set(row.match_key, row.video_key);
  }
  return map;
}

/**
 * Sorts by time, comp level, set, match and key, the same order as `selectScheduledMatches` (keep in
 * step). A missing time sorts last.
 */
function sortTeamSeasonMatches(
  matches: readonly (PredictionRecord | UpcomingPredictionRecord)[],
  sortTimeByMatchKey: ReadonlyMap<string, number>
): (PredictionRecord | UpcomingPredictionRecord)[] {
  return [...matches].sort((a, b) => {
    const aTime = sortTimeByMatchKey.get(a.match.matchKey) ?? Number.POSITIVE_INFINITY;
    const bTime = sortTimeByMatchKey.get(b.match.matchKey) ?? Number.POSITIVE_INFINITY;
    if (aTime !== bTime) return aTime - bTime;
    const aRank = COMP_LEVEL_PLAY_ORDER[a.match.compLevel];
    const bRank = COMP_LEVEL_PLAY_ORDER[b.match.compLevel];
    if (aRank !== bRank) return aRank - bRank;
    if (a.match.setNumber !== b.match.setNumber) return a.match.setNumber - b.match.setNumber;
    if (a.match.matchNumber !== b.match.matchNumber) return a.match.matchNumber - b.match.matchNumber;
    return a.match.matchKey.localeCompare(b.match.matchKey);
  });
}

/**
 * The full offline publisher. It has its own season loop because the D1 seed needs the final live
 * states.
 */
export async function publishSeasons(db: Corpus, options: PublishSeasonsOptions): Promise<PublishSummary> {
  const uploader = new BoundedUploader(options.bucket, options.concurrency ?? DEFAULT_CONCURRENCY, options.dryRun ?? false, options.artifactSink, options.asOfSink, options.districtSink);
  try {
    return await publishSeasonsWith(db, options, uploader);
  } catch (err) {
    // Let in flight puts settle before surfacing the error.
    await uploader.abandon();
    throw err;
  }
}

async function publishSeasonsWith(db: Corpus, options: PublishSeasonsOptions, uploader: BoundedUploader): Promise<PublishSummary> {
  const generation = options.generation ?? randomUUID();
  const computedAt = options.computedAt ?? new Date().toISOString();
  const dryRun = options.dryRun ?? false;
  const includeOffseason = options.includeOffseason ?? false;
  const preScheduleFromSeason = options.preScheduleFromSeason ?? DEFAULT_PRESCHEDULE_FROM_SEASON;
  const seasonsSorted = [...options.seasons].sort((a, b) => a - b);
  const stamp: StateStamp = { generation, computedAt };
  // An all roster only run writes no manifest and no seed: its live windows manifest would list no
  // window and switch off live folding everywhere.
  const allRosterOnly = seasonsSorted.length > 0 && seasonsSorted.every(isRosterOnlySeason);
  const skipState = options.skipState === true || allRosterOnly;
  if (allRosterOnly && options.skipState !== true) {
    console.log(`publish: every season in this run (${seasonsSorted.join(", ")}) is roster-only; skipping the manifests and the D1 seed.`);
  }

  const runStart = performance.now();
  const timings = new PhaseTimings();
  const teamInfo = lookupAllTeamInfo(db);
  const seedFiles: string[] = [];
  const manifestKeys: string[] = [];

  // Cancelled events per season.
  const nowMs = Date.parse(computedAt);
  const cancelledBySeason = new Map<number, Set<string>>();
  for (const cancelledSeason of seasonsSorted) {
    const keys = cancelledEventKeysForSeason(db, cancelledSeason, nowMs);
    cancelledBySeason.set(cancelledSeason, keys);
    if (keys.size > 0) {
      const sample = [...keys].slice(0, 10).join(", ");
      console.log(
        `publish: season ${cancelledSeason}: ${keys.size} cancelled event(s) skipped (zero played matches, start_date 7+ days before ${computedAt.slice(0, 10)}): ${sample}${keys.size > 10 ? ", ..." : ""}`
      );
    }
  }

  // A roster only season with a played match is refused before any upload, so real matches are never
  // skipped silently.
  for (const rosterOnlySeason of selectRosterOnlySeasons(seasonsSorted)) {
    let played = 0;
    for (const count of selectPlayedMatchCountsByEvent(db, rosterOnlySeason).values()) played += count;
    if (played > 0) {
      throw new Error(
        `publish: season ${rosterOnlySeason} has ${played} played match(es) but no registered game rules; ` +
          `register its component map and RP rules before publishing it with matches.`
      );
    }
  }

  // A narrower run under reports activeYears, which hides years from the dropdown, so it is logged.
  const activeYearsByTeam = new Map<string, number[]>();
  for (const activeYearsSeason of seasonsSorted) {
    // A roster only season has no matches, so its teams are the ones signed up for an event.
    const teamKeysThisSeason = isRosterOnlySeason(activeYearsSeason)
      ? selectRegisteredTeamKeysForYear(db, activeYearsSeason, cancelledBySeason.get(activeYearsSeason) ?? new Set<string>())
      : selectTeamKeysForYear(db, activeYearsSeason, {
          excludeOffseason: !includeOffseason,
          excludeEventKeys: cancelledBySeason.get(activeYearsSeason),
        });
    for (const teamKey of teamKeysThisSeason) {
      const years = activeYearsByTeam.get(teamKey) ?? [];
      years.push(activeYearsSeason);
      activeYearsByTeam.set(teamKey, years);
    }
  }
  for (const years of activeYearsByTeam.values()) years.sort((a, b) => a - b);
  if (seasonsSorted.length < 5) {
    console.log(
      `publish: this run's season set (${seasonsSorted.join(", ")}) is narrower than the full published range — ` +
        `activeYears will reflect only these seasons, not a team's full competition history.`
    );
  }

  const sigmaCarryOn = options.sigmaCarry !== false;
  const rpColdPriorOn = options.rpColdPrior !== false;

  // Sidecar reuse: see `presimReuse.ts`.
  const priorPresim: PresimReuseRecord = (await options.presimReuse?.load()) ?? {};
  const nextPresim: PresimReuseRecord = {};
  let presimInputs = chainStart({
    algorithms: options.algorithms.map((a) => `${a.id}@${a.version}`),
    includeOffseason,
    sigmaCarryOn,
    rpColdPriorOn,
    scheduleCount: PRESIM_SCHEDULE_COUNT,
    drawsPerSchedule: PRESIM_DRAWS_PER_SCHEDULE,
  });
  /**
   * The algorithm the as-of capture follows: the layer priced one (SPR). The wire format describes
   * `SprState`, so a test stand in that borrows the id is skipped.
   */
  const asOfAlgorithm =
    options.asOfCapture === false
      ? undefined
      : options.algorithms.find((algorithm) => layerPricesRankingPoints(algorithm.id) && algorithm.predict === spr.predict && algorithm.update === spr.update);
  let liveStatesAcrossSeasons = new Map<string, unknown>();
  /** Carry into the next season. */
  let sigmaCarryAcrossSeasons = new Map<string, SigmaSeasonCarry>();
  /** The final season's seed row getters by algorithm id, shared with the D1 seed. */
  let finalSeasonStateRows = new Map<string, () => readonly StateRow[]>();
  /** Last folded match key per event in the final season, for the cursor seed. */
  let finalSeasonLastFoldedByEvent = new Map<string, string>();
  /** The cursor set covers this season's windows only. */
  let finalSeasonNumber: number | undefined;
  /** Each algorithm's teams list from the newest game season replayed so far, for a roster only season's ratings. */
  const lastGameSeasonTeams = new Map<string, TeamsArtifactWire>();

  for (const [seasonIdx, season] of seasonsSorted.entries()) {
    // Short path that never reaches the carry or any cross season variable. Roster only seasons are
    // always the newest, so no game season follows one.
    if (isRosterOnlySeason(season)) {
      await timings.timeAsync(`season ${season} roster`, () =>
        publishRosterOnlySeason({
          db,
          season,
          algorithms: options.algorithms,
          uploader,
          generation,
          computedAt,
          teamInfo,
          cancelledEventKeys: cancelledBySeason.get(season) ?? new Set<string>(),
          priorRatings: async (algorithm) => {
            const replayed = lastGameSeasonTeams.get(algorithm.id);
            if (replayed !== undefined) return priorSeasonRatingsFrom(TeamsArtifactSchema.parse(replayed));
            if (options.loadPriorTeams === undefined) return undefined;
            return priorSeasonRatingsFrom(await options.loadPriorTeams({ season: NEWEST_GAME_SEASON, algorithmId: algorithm.id, version: algorithm.version }));
          },
          ...(seasonsSorted.length >= 5 ? { activeYearsByTeam } : {}),
        })
      );
      continue;
    }
    const stream = buildSeasonStream(db, season, { includeOffseason });
    const cancelledEventKeys = cancelledBySeason.get(season) ?? new Set<string>();
    // Filter both the schedule and `eventMeta`, or team season sections get an empty startDate.
    const scheduled = selectScheduledMatches(db, { year: season, excludeOffseason: !includeOffseason }).filter(
      (m) => !cancelledEventKeys.has(m.eventKey)
    );
    // Demo team keys are dropped here, so no page, row or rank exists for them.
    const teamsThisSeason = Array.from(
      new Set([...stream.flatMap((m) => [...m.redTeams, ...m.blueTeams]), ...scheduled.flatMap((m) => [...m.redTeams, ...m.blueTeams])])
    ).filter((teamKey) => !isDemoTeamKey(teamKey));
    const teamsThisSeasonSet = new Set(teamsThisSeason);
    const eventMeta = selectEventMeta(db, season).filter((e) => !cancelledEventKeys.has(e.event_key));
    const offseasonEventKeys = new Set(eventMeta.filter((e) => e.is_offseason === 1).map((e) => e.event_key));
    const officialEventKeys = new Set(eventMeta.filter((e) => isOfficialEventType(e.event_type)).map((e) => e.event_key));
    // An absent key means unknown, not an empty roster.
    const registeredTeamsByEvent = selectEventTeamsForEvents(
      db,
      eventMeta.map((e) => e.event_key)
    );
    // Tells whether the schedule has landed, and feeds `matchesPerTeamFor`.
    const qualMatchCountByEvent = new Map<string, number>();
    for (const m of stream) {
      if (m.compLevel === "qm") qualMatchCountByEvent.set(m.eventKey, (qualMatchCountByEvent.get(m.eventKey) ?? 0) + 1);
    }
    for (const m of scheduled) {
      if (m.compLevel === "qm") qualMatchCountByEvent.set(m.eventKey, (qualMatchCountByEvent.get(m.eventKey) ?? 0) + 1);
    }
    presimInputs = chainSeasonInputs(presimInputs, season, { stream, scheduled, eventMeta, registered: registeredTeamsByEvent });
    const presimEnabled = season >= preScheduleFromSeason;
    const priorSeasonPresim = priorPresim[String(season)];
    /** The season's sidecars by key when they can be reused, else `undefined` and every one is built. */
    const reusableSidecars =
      presimEnabled && options.presimReuse !== undefined && priorSeasonPresim?.inputs === presimInputs
        ? new Map(priorSeasonPresim.sidecars.map((sidecar) => [sidecar.key, sidecar]))
        : undefined;
    const seasonSidecars: ReusableSidecar[] = [];
    if (reusableSidecars !== undefined) console.log(`publish: presim: season ${season} inputs are unchanged; reusing ${reusableSidecars.size} sidecars already in R2.`);
    if (!presimEnabled) {
      console.log(`publish: presim: season ${season} is below presim-from-season ${preScheduleFromSeason} — no sidecars this season.`);
    }
    const sortTimeByMatchKey = selectScheduledMatchTimes(db, season, { excludeOffseason: !includeOffseason });
    const videoByMatchKey = selectMatchVideoKeys(db, season, { excludeOffseason: !includeOffseason });
    // A missing photo stays `undefined`.
    const teamMediaForSeason = selectTeamMediaForYear(db, season);
    // A missing entry leaves both undefined, never zero.
    const eventRankingsForSeason = selectEventRankingsForSeason(db, season);
    // Missing means zero rows, since the corpus was consulted.
    const alliancesForSeason = selectEventAlliancesForSeason(db, season);
    const actualBonusFlagsByMatchKey = actualBonusFlagsForSeason(stream, season);

    // `carrySeason` reads `fromSeason` to compute the gap.
    const boundary = seasonBoundaryFor(seasonsSorted, seasonIdx);
    let initialStates: ReadonlyMap<string, unknown> | undefined;
    if (boundary.isColdStart) {
      console.log(`publish: season ${season} is the cold-start season (first season in this run) — every algorithm starts fresh.`);
    } else {
      const carried = new Map<string, unknown>();
      for (const algorithm of options.algorithms) {
        const prior = liveStatesAcrossSeasons.get(algorithm.id);
        if (algorithm.carrySeason && prior !== undefined) {
          carried.set(algorithm.id, algorithm.carrySeason(prior, boundary));
        }
      }
      initialStates = carried;
    }

    // The as-of capture only reads SPR and layer state. Its initial state is the one `runAll` starts
    // from.
    const asOfCapture =
      asOfAlgorithm === undefined
        ? undefined
        : new AsOfSeasonCapture({
            season,
            vars: RP_RULE_MODULES[season]?.thresholdVariables.map((v) => v.name) ?? [],
            initialState: (initialStates?.get(asOfAlgorithm.id) ?? asOfAlgorithm.initState([...teamsThisSeason])) as SprState,
            stamp: { generation, computedAt, algorithmId: asOfAlgorithm.id, algorithmVersion: asOfAlgorithm.version },
            sortTimeOf: (matchKey) => sortTimeByMatchKey.get(matchKey),
          });

    // Per match metric snapshots for `metricHistory`.
    const matchIndexByKey = new Map(stream.map((m, i) => [m.matchKey, i]));
    const algorithmById = new Map(options.algorithms.map((a) => [a.id, a]));
    const metricHistoryByAlgoTeam = new Map<string, Map<string, MetricHistoryRow[]>>();
    for (const algorithm of options.algorithms) metricHistoryByAlgoTeam.set(algorithm.id, new Map());
    // State after each event's last match. `update` returns a new object, so this is a real snapshot.
    const stateByAlgoEvent = new Map<string, Map<string, unknown>>();
    for (const algorithm of options.algorithms) stateByAlgoEvent.set(algorithm.id, new Map());
    // State just before each event's first match. Events overlap, so this is the global state then.
    // `preEventCaptureSeen` decides once, so a first event never gets a mid event state.
    const preEventStateByAlgoEvent = new Map<string, Map<string, unknown>>();
    const preEventCaptureSeen = new Map<string, Set<string>>();
    for (const algorithm of options.algorithms) {
      preEventStateByAlgoEvent.set(algorithm.id, new Map());
      preEventCaptureSeen.set(algorithm.id, new Set());
    }
    const lastStateByAlgo = new Map<string, unknown>();
    /** Each team's rating after a match: the Sigma talent prior input. */
    const talentAfterMatch = new Map<string, Map<string, number>>();
    const onMatchComplete = (match: MatchResult, algorithmId: string, state: unknown): void => {
      const algorithm = algorithmById.get(algorithmId);
      if (!algorithm) return;
      const seen = preEventCaptureSeen.get(algorithmId)!;
      if (!seen.has(match.eventKey)) {
        seen.add(match.eventKey);
        if (lastStateByAlgo.has(algorithmId)) {
          preEventStateByAlgoEvent.get(algorithmId)!.set(match.eventKey, lastStateByAlgo.get(algorithmId));
        } else if (initialStates !== undefined && initialStates.has(algorithmId)) {
          // The season's first match: the carried boundary state.
          preEventStateByAlgoEvent.get(algorithmId)!.set(match.eventKey, initialStates.get(algorithmId));
        }
        // Else the cold start season's first event: no entry, so no sidecar.
      }
      lastStateByAlgo.set(algorithmId, state);
      stateByAlgoEvent.get(algorithmId)!.set(match.eventKey, state);
      const involvedTeams = [...match.redTeams, ...match.blueTeams];
      const metrics = algorithm.teamMetrics(state, involvedTeams);
      // Post update state is the admissible talent for the next match; `foldPlayed` applies it after
      // folding, so a match never informs its own prior.
      if (usesSigmaScore(algorithmId)) {
        const talent = new Map<string, number>();
        for (const teamKey of involvedTeams) {
          const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
          if (total !== undefined) talent.set(teamKey, total);
        }
        talentAfterMatch.set(`${algorithmId}:${match.matchKey}`, talent);
      }
      const byTeam = metricHistoryByAlgoTeam.get(algorithmId)!;
      for (const teamKey of involvedTeams) {
        const row: MetricHistoryRow = {
          matchKey: match.matchKey,
          season,
          eventKey: match.eventKey,
          algorithmId,
          teamKey,
          matchIndex: matchIndexByKey.get(match.matchKey) ?? 0,
          metrics: metrics[teamKey] ?? {},
        };
        const list = byTeam.get(teamKey) ?? [];
        list.push(row);
        byTeam.set(teamKey, list);
      }
      if (asOfCapture !== undefined && algorithmId === asOfAlgorithm?.id) asOfCapture.onMatchComplete(match, state as SprState);
    };

    const simulator = new WalkForwardSimulator(stream, corpusColdStartIndex(db));
    const records = timings.time(`season ${season} replay`, () =>
      simulator.runAll(options.algorithms, teamsThisSeason, initialStates, onMatchComplete)
    );
    const foldStart = performance.now();

    for (const algorithm of options.algorithms) {
      const carryStatus = initialStates?.has(algorithm.id) ? "carried state in" : "started cold";
      const algoCount = records.filter((r) => r.algorithmId === algorithm.id).length;
      console.log(`publish: season ${season} [${algorithm.id}]: ${algoCount} matches replayed (${carryStatus})`);
    }

    // Group by algorithm, then by event and by team.
    const perAlgoEventMatches = new Map<string, Map<string, PredictionRecord[]>>();
    const perAlgoTeamMatches = new Map<string, Map<string, PredictionRecord[]>>();
    for (const algorithm of options.algorithms) {
      perAlgoEventMatches.set(algorithm.id, new Map());
      perAlgoTeamMatches.set(algorithm.id, new Map());
    }
    // `records` is chronological, which `foldPlayed` requires.
    const rpRuleModule = RP_RULE_MODULES[season];
    const layers = new Map<string, SigmaScoutLayer>();
    for (const algorithm of options.algorithms) {
      // The carry turns on by the presence of its key; the prior is always explicit.
      const layerOptions = {
        ...(sigmaCarryOn ? { sigmaCarry: { from: boundary.isColdStart ? undefined : sigmaCarryAcrossSeasons.get(algorithm.id) } } : {}),
        rpColdPrior: rpColdPriorOn,
      };
      layers.set(algorithm.id, new SigmaScoutLayer(rpRuleModule, algorithm.id, layerOptions));
    }
    // Before any fold: the season object's `L0` is the league row now.
    if (asOfCapture !== undefined && asOfAlgorithm !== undefined) asOfCapture.attachLayer(layers.get(asOfAlgorithm.id)!);

    /**
     * algorithm, team, match to Sigma Score after that fold. Kept out of `metricHistoryByAlgoTeam`,
     * whose rows feed the ranking pools.
     */
    const sigmaByMatchKeyForAlgoTeam = new Map<string, Map<string, Map<string, number>>>();
    for (const algorithm of options.algorithms) sigmaByMatchKeyForAlgoTeam.set(algorithm.id, new Map());

    /**
     * Filler inputs frozen just before each event's first fold, the same instant as the pre event
     * state. A pre event sidecar must use these, never the season final layer, which has folded the
     * event's own matches. SPR only; EPA reads its odds from `predict`.
     */
    const preEventFillerInputsByAlgoEvent = new Map<string, Map<string, RankingPointFillerInputs>>();
    if (presimEnabled) {
      for (const algorithm of options.algorithms) {
        if (layerPricesRankingPoints(algorithm.id)) preEventFillerInputsByAlgoEvent.set(algorithm.id, new Map());
      }
    }
    // A superset of each sidecar's roster.
    const matchTeamKeysByEvent = new Map<string, string[]>();
    if (preEventFillerInputsByAlgoEvent.size > 0) {
      const sets = new Map<string, Set<string>>();
      for (const m of [...stream, ...scheduled]) {
        const set = sets.get(m.eventKey) ?? new Set<string>();
        for (const teamKey of [...m.redTeams, ...m.blueTeams]) set.add(teamKey);
        sets.set(m.eventKey, set);
      }
      for (const [eventKey, set] of sets) matchTeamKeysByEvent.set(eventKey, [...set]);
    }

    for (const r of records) {
      // One object for both maps, so event and team pages agree. The cold start stamp is re added.
      const layer = layers.get(r.algorithmId)!;
      // Before this record folds.
      const preEventInputs = preEventFillerInputsByAlgoEvent.get(r.algorithmId);
      if (preEventInputs !== undefined && !preEventInputs.has(r.match.eventKey)) {
        // The rookie rule reads the same instant. The cold start first event has no state.
        const preEventStates = preEventStateByAlgoEvent.get(r.algorithmId);
        const rookieRule: RookieRuleSource | undefined =
          sigmaCarryOn && preEventStates !== undefined && preEventStates.has(r.match.eventKey)
            ? { algorithm: algorithmById.get(r.algorithmId)!, state: preEventStates.get(r.match.eventKey) }
            : undefined;
        preEventInputs.set(
          r.match.eventKey,
          snapshotRankingPointFillerInputs(layer, matchTeamKeysByEvent.get(r.match.eventKey) ?? [], rookieRule)
        );
      }
      const foldPlayed = (): PredictionRecord =>
        layer.foldPlayed(r.match, r.prediction, talentAfterMatch.get(`${r.algorithmId}:${r.match.matchKey}`));
      const pr: PredictionRecord = {
        ...(asOfCapture !== undefined && r.algorithmId === asOfAlgorithm?.id ? asOfCapture.foldLayer(r.match, foldPlayed) : foldPlayed()),
        ...(r.coldStart === true ? { coldStart: true as const } : {}),
      };
      // Use `sigmaFor`; `sigmaScoreByTeam()` scores every team and must not run per match.
      if (usesSigmaScore(r.algorithmId)) {
        const byTeam = sigmaByMatchKeyForAlgoTeam.get(r.algorithmId)!;
        for (const teamKey of new Set([...r.match.redTeams, ...r.match.blueTeams])) {
          const sigma = layer.sigmaFor(teamKey);
          if (sigma === undefined) continue;
          const byMatch = byTeam.get(teamKey) ?? new Map<string, number>();
          byMatch.set(r.match.matchKey, sigma);
          byTeam.set(teamKey, byMatch);
        }
      }
      const eventMap = perAlgoEventMatches.get(r.algorithmId)!;
      const eventList = eventMap.get(r.match.eventKey) ?? [];
      eventList.push(pr);
      eventMap.set(r.match.eventKey, eventList);

      const teamMap = perAlgoTeamMatches.get(r.algorithmId)!;
      for (const teamKey of new Set([...r.match.redTeams, ...r.match.blueTeams])) {
        const teamList = teamMap.get(teamKey) ?? [];
        teamList.push(pr);
        teamMap.set(teamKey, teamList);
      }
    }

    const scheduledByEvent = new Map<string, UpcomingMatch[]>();
    for (const m of scheduled) {
      const list = scheduledByEvent.get(m.eventKey) ?? [];
      list.push(m);
      scheduledByEvent.set(m.eventKey, list);
    }

    // All play feeds regions; official only feeds the published record and counts.
    const teamStatsAllPlay = computeTeamSeasonStats(stream);
    const teamStatsOfficial = computeTeamSeasonStats(stream.filter((m) => officialEventKeys.has(m.eventKey)));
    const eventCounts = computeEventCounts(stream, scheduled);

    // All play is fine here: `deriveTeamRegions` filters eligible events itself.
    const teamRegions = deriveTeamRegions({
      teamEventKeys: new Map(Array.from(teamStatsAllPlay.entries(), ([teamKey, stats]) => [teamKey, stats.eventKeys])),
      events: eventMeta.map((e) => ({
        eventKey: e.event_key,
        eventType: e.event_type,
        startDate: e.start_date,
        country: e.country,
        stateProv: e.state_prov,
        districtKey: e.district_key,
      })),
    });

    // For the compare artifact.
    const harnessPredictions: HarnessPredictionInput[] = records.map((r) => ({
      matchKey: r.match.matchKey,
      season,
      // For event blocked resampling.
      eventKey: r.match.eventKey,
      compLevel: r.match.compLevel,
      algorithmId: r.algorithmId,
      pRedWin: r.prediction.pRedWin,
      predictedRedScore: r.prediction.redScore,
      predictedBlueScore: r.prediction.blueScore,
      actualWinner: r.match.winner,
      // Unofficial, not just offseason: Week 0 (type 100) is excluded too.
      isOffseason: !isOfficialEventType(r.match.eventType),
      isSurrogateAffected: r.match.redSurrogates.length > 0 || r.match.blueSurrogates.length > 0,
      isColdStart: r.coldStart === true,
    }));

    // --- events list rows, once per season. Only the stamps differ by algorithm. ---
    const eventsRows: EventsArtifactEventInput[] = eventMeta.map((e) => {
      const counts = eventCounts.get(e.event_key);
      return {
        eventKey: e.event_key,
        // Null when the corpus never ran `--events-only`.
        name: e.name ?? e.event_key,
        eventType: e.event_type,
        isOffseason: e.is_offseason === 1,
        startDate: e.start_date,
        week: e.week,
        teamCount: counts?.teamKeys.size ?? 0,
        matchCount: counts?.matchCount ?? 0,
        playedMatchCount: counts?.playedMatchCount ?? 0,
        country: e.country,
        stateProv: e.state_prov,
        districtKey: e.district_key,
      };
    });
    const firstAlgorithm = options.algorithms[0];
    const eventsArtifactBase =
      firstAlgorithm === undefined
        ? undefined
        : buildEventsArtifact({
            season,
            algorithmId: firstAlgorithm.id,
            algorithmVersion: firstAlgorithm.version,
            events: eventsRows,
            generation,
            computedAt,
          });
    timings.add(`season ${season} fold`, performance.now() - foldStart);

    const seasonStateRows = new Map<string, () => readonly StateRow[]>();
    for (const algorithm of options.algorithms) {
      const blockStart = performance.now();
      let sidecarMs = 0;
      const state = records.finalStates.get(algorithm.id);
      const version = algorithm.version;
      // Season final metrics. Not a ranking pool: the fallback rating axis and as-of fallback.
      const metricsByTeam = state !== undefined ? algorithm.teamMetrics(state, teamsThisSeason) : {};
      const metricHistoryForAlgo = metricHistoryByAlgoTeam.get(algorithm.id)!;
      // The one season ranking pool: each team as of its last official match. Every published
      // percentile ranks against it. Offseason only teams are absent, not zero.
      const officialMetricsByTeam = lastOfficialMetricsByTeam(metricHistoryForAlgo, officialEventKeys);
      const rankingPools = sortedPoolsByMetric(officialMetricsByTeam, teamsThisSeason);
      // One object for event and team season artifacts. It never carries a `sigma` key.
      const seasonTierCuts = buildTierCutsFromPools(rankingPools);
      const officialMetricsByTeamWithPercentiles = withPercentiles(officialMetricsByTeam, teamsThisSeason, rankingPools);
      const stateByEventForAlgo = stateByAlgoEvent.get(algorithm.id)!;
      const preEventStateForAlgo = preEventStateByAlgoEvent.get(algorithm.id)!;
      const eventMatchesForAlgo = perAlgoEventMatches.get(algorithm.id)!;
      const teamMatchesForAlgo = perAlgoTeamMatches.get(algorithm.id)!;

      // One `predict` per scheduled match, shared by event and team pages.
      const scheduledPredictionsByEvent = new Map<string, UpcomingPredictionRecord[]>();
      // Priced from everything played so far.
      const layerForAlgo = layers.get(algorithm.id)!;
      // Season final Sigma Scores (empty for non Sigma algorithms).
      const sigmaByTeamForAlgo = layerForAlgo.sigmaScoreByTeam();
      // Shared with the D1 seed when this is the final season.
      const stateRowsForAlgo = state !== undefined ? memoizedSeedStateRows(algorithm, state, layerForAlgo, stamp) : undefined;
      if (stateRowsForAlgo !== undefined) seasonStateRows.set(algorithm.id, stateRowsForAlgo);
      // Computed once for both the Teams row and the team season artifact. The rank axis is the last
      // official Total the page prints; the value stays season final (see `sigmaMetric.ts`).
      const sigmaMetricForAlgo = usesSigmaScore(algorithm.id)
        ? sigmaMetricByTeam({
            valueByTeam: sigmaByTeamForAlgo,
            officialMetricsByTeam: officialMetricsByTeam,
            seasonFinalMetricsByTeam: metricsByTeam,
            teamKeys: teamsThisSeason,
            metricKey: SIGMA_METRIC_KEY,
          })
        : {};
      if (state !== undefined) {
        for (const [eventKey, matchesForEvent] of scheduledByEvent) {
          scheduledPredictionsByEvent.set(
            eventKey,
            // One record shared by both consumers.
            matchesForEvent.map((match) => layerForAlgo.enrichUpcoming(match, algorithm.predict(state, match)))
          );
        }
      }
      // A team scheduled at an unplayed event still gets a section.
      const scheduledTeamMatches = new Map<string, UpcomingPredictionRecord[]>();
      for (const eventRecords of scheduledPredictionsByEvent.values()) {
        for (const record of eventRecords) {
          for (const teamKey of new Set([...record.match.redTeams, ...record.match.blueTeams])) {
            const list = scheduledTeamMatches.get(teamKey) ?? [];
            list.push(record);
            scheduledTeamMatches.set(teamKey, list);
          }
        }
      }

      // --- teams/{year}/{algorithm}@{version}.json ---
      const teamsRows: TeamsArtifactTeamInput[] = teamsThisSeason.map((teamKey) => {
        const info = teamInfoOrFallback(teamInfo, teamKey);
        // A team with no official play gets zeros, not a missing row.
        const stats = teamStatsOfficial.get(teamKey);
        return {
          teamKey,
          teamNumber: info.teamNumber,
          nickname: info.nickname,
          record: { wins: stats?.wins ?? 0, losses: stats?.losses ?? 0, ties: stats?.ties ?? 0 },
          // Official metrics, so offseason results never move a team here. Tiers, not percentiles, to
          // save size. Sigma merges before `withPublishedTiers`, or a leftover percentile would make
          // `encodeTeamMetricEntry` throw.
          metrics: withPublishedTiers({
            ...(officialMetricsByTeamWithPercentiles[teamKey] ?? {}),
            ...(sigmaMetricForAlgo[teamKey] !== undefined ? { [SIGMA_METRIC_KEY]: sigmaMetricForAlgo[teamKey] } : {}),
          }),
          eventCount: stats?.eventKeys.size ?? 0,
          matchCount: stats?.matchCount ?? 0,
          // Spread so an underivable region field is absent.
          ...teamRegions.get(teamKey),
        };
      });
      // Ranks the published rows, so ranks agree with the client table.
      const rankableTeamRows: RankableTeamRow[] = teamsRows.map((row) => ({
        teamKey: row.teamKey,
        teamNumber: row.teamNumber,
        // Rounded as the browser sorts them, or ranks could differ by one.
        metrics: roundTeamMetricRecord(row.metrics),
        ...teamRegions.get(row.teamKey),
      }));
      const rankScopesByTeamKey = buildTeamRankScopesByTeam(rankableTeamRows);

      const teamsArtifact = buildTeamsArtifact({
        season,
        algorithmId: algorithm.id,
        algorithmVersion: version,
        teams: teamsRows,
        generation,
        computedAt,
      });
      lastGameSeasonTeams.set(algorithm.id, teamsArtifact);
      const teamsKey = artifactKey({ page: "teams", year: season, algorithmId: algorithm.id, version });
      let uploadWaitMs = 0;
      /** Books the wait as upload time, not build time. */
      const publishTimed = async (publishing: () => Promise<void>): Promise<void> => {
        const start = performance.now();
        await publishing();
        uploadWaitMs += performance.now() - start;
      };
      await publishTimed(() => uploader.publish("teams", teamsKey, JSON.stringify(teamsArtifact)));
      // The search index is the same for every algorithm, so the first one writes it.
      if (algorithm === options.algorithms[0]) {
        await publishTimed(() => uploader.publishUnbudgeted(searchIndexKey(season), JSON.stringify(buildSearchIndex({ season, generation, computedAt, teams: teamsArtifact.teams }))));
      }

      // --- events/{year}/{algorithm}@{version}.json ---
      // Re-stamped for this algorithm and re-validated.
      const eventsArtifact: EventsArtifact = {
        ...eventsArtifactBase!,
        ...EventsArtifactStampSchema.parse({ algorithmId: algorithm.id, algorithmVersion: version }),
      };
      const eventsKey = artifactKey({ page: "events", year: season, algorithmId: algorithm.id, version });
      await publishTimed(() => uploader.publish("events", eventsKey, JSON.stringify(eventsArtifact)));

      // --- event/{eventKey}/{algorithm}@{version}.json, one per event ---
      for (const e of eventMeta) {
        const predictions = eventMatchesForAlgo.get(e.event_key) ?? [];
        const scheduledForEvent = scheduledByEvent.get(e.event_key) ?? [];
        const upcoming: UpcomingPredictionRecord[] = scheduledPredictionsByEvent.get(e.event_key) ?? [];
        const matchDerivedTeamKeys = Array.from(
          new Set([...predictions.flatMap((p) => [...p.match.redTeams, ...p.match.blueTeams]), ...scheduledForEvent.flatMap((m) => [...m.redTeams, ...m.blueTeams])])
        );
        // Keep an event with predictions, upcoming matches or a registered roster.
        const registeredTeamKeys = registeredTeamsByEvent.get(e.event_key);
        // An event with nothing still gets a stub if it gets a probe window, because the Worker can
        // promote it to live folding and cannot supply a name, week or tier cuts itself.
        const hasNothing = predictions.length === 0 && upcoming.length === 0 && registeredTeamKeys === undefined;
        if (hasNothing && probeWindowFor(e.start_date, Date.parse(computedAt)) === undefined) continue; // no data for this event under this run's scope
        // The registered roster is used only when no match has teams. Sorted for determinism.
        const eventTeamKeys = matchDerivedTeamKeys.length > 0 ? matchDerivedTeamKeys : [...(registeredTeamKeys ?? [])].sort();
        // The presim ranks the qualification field only; `eventTeamKeys` is unchanged.
        const presimRosterKeys = qualificationRosterKeys(eventTeamKeys, [
          ...predictions.filter((p) => p.match.compLevel === "qm").map((p) => p.match),
          ...scheduledForEvent.filter((m) => m.compLevel === "qm"),
        ]);
        // Missing means zero rows.
        const eventAlliances = alliancesForSeason.get(e.event_key) ?? [];
        const asOfEventMetrics = metricsAsOfEvent(algorithm, stateByEventForAlgo, e.event_key, eventTeamKeys, metricsByTeam);
        const teamsStanding = buildEventTeamsStanding(asOfEventMetrics, eventTeamKeys, teamInfo, rankingPools, sigmaMetricForAlgo);
        // Alliance members who never played here, limited to teams the season saw (which also drops
        // demo keys). A separate pass because a wider key set might change the `teams` values.
        const eventTeamKeySet = new Set(eventTeamKeys);
        const allianceOnlyKeys = Array.from(new Set(eventAlliances.flatMap((alliance) => alliance.picks)))
          .filter((teamKey) => !eventTeamKeySet.has(teamKey) && teamsThisSeasonSet.has(teamKey))
          .sort();
        let allianceTeams: EventTeamStandingInput[] = [];
        if (allianceOnlyKeys.length > 0) {
          const allianceMetrics = metricsAsOfEvent(algorithm, stateByEventForAlgo, e.event_key, allianceOnlyKeys, metricsByTeam);
          // No state entry publishes nothing, never an empty row.
          const survivingAllianceKeys = allianceOnlyKeys.filter((teamKey) => Object.keys(allianceMetrics[teamKey] ?? {}).length > 0);
          allianceTeams = buildEventTeamsStanding(allianceMetrics, survivingAllianceKeys, teamInfo, rankingPools, sigmaMetricForAlgo);
        }
        const eventArtifact = buildEventArtifact({
          eventKey: e.event_key,
          season,
          algorithmId: algorithm.id,
          algorithmVersion: version,
          predictions,
          upcoming,
          teams: teamsStanding,
          allianceTeams,
          generation,
          computedAt,
          sortTimeByMatchKey,
          actualBonusFlagsByMatchKey,
          // Raw corpus columns.
          eventMeta: { name: e.name, startDate: e.start_date, country: e.country, stateProv: e.state_prov, week: e.week },
          alliances: eventAlliances,
          rankings: eventRankingsForSeason.get(e.event_key),
          videoByMatchKey,
          eventType: e.event_type,
          tierCuts: seasonTierCuts,
        });
        const key = artifactKey({ page: "event", eventKey: e.event_key, algorithmId: algorithm.id, version });
        const eventBody = JSON.stringify(eventArtifact);
        // Presim sidecars only for RP publishing algorithms. SPR uses the layer's filler; EPA uses its
        // own `predict` and borrows nothing from SPR.
        const sidecarStart = performance.now();
        const buildSidecar = (): { key: string; body: string } | undefined => presimEnabled && publishesRankingPoints(algorithm.id)
          ? buildPreScheduleSidecarForEvent({
              eventKey: e.event_key,
              season,
              eventType: e.event_type,
              week: e.week,
              algorithm,
              roster: presimRosterKeys,
              qualMatchCount: qualMatchCountByEvent.get(e.event_key) ?? 0,
              hasPreEventState: preEventStateForAlgo.has(e.event_key),
              preEventState: preEventStateForAlgo.get(e.event_key),
              hasCompletedMatches: predictions.length > 0,
              hasSeasonFinalState: state !== undefined,
              seasonFinalState: state,
              generation,
              computedAt,
              // The filler from the same instant as the pricing state. SPR only.
              fillRankingPointsFor: !layerPricesRankingPoints(algorithm.id) ? undefined : (pricedFrom) => {
                let inputs: RankingPointFillerInputs;
                if (pricedFrom === "current-state") {
                  // The rookie rule at the season final state, the instant this price reads.
                  const sigmaByTeam =
                    sigmaCarryOn && state !== undefined
                      ? candidateSigmaMap(rookieRuleRatings(layerForAlgo, presimRosterKeys, { algorithm, state }))
                      : sigmaByTeamForAlgo;
                  inputs = { accumulator: layerForAlgo.rpAccumulator, sigmaByTeam, meanShiftState: layerForAlgo.rpMeanShiftState() };
                } else {
                  const preEventInputs = preEventFillerInputsByAlgoEvent.get(algorithm.id)?.get(e.event_key);
                  // Every pre event state has a snapshot, so a miss is a bug: fail loudly.
                  if (preEventInputs === undefined) {
                    throw new Error(`publish: ${e.event_key} [${algorithm.id}] is priced pre-event but no pre-event ranking-point snapshot was taken`);
                  }
                  inputs = preEventInputs;
                }
                const filler = rankingPointFillerFrom(inputs, rpRuleModule, presimRosterKeys);
                // Nothing else says why a roster was refused, so name the teams here.
                const missing = teamsWithoutSigmaScore(inputs.sigmaByTeam, presimRosterKeys);
                if (filler === undefined && missing.length > 0) {
                  console.log(
                    `publish: presim skip ${e.event_key} [${algorithm.id}]: the all-or-nothing ranking-point filler refused this roster; ${missing.length} of ${presimRosterKeys.length} team(s) have no ${pricedFrom === "current-state" ? "current" : "pre-event"} Sigma Score: ${missing.join(", ")}`
                  );
                }
                return filler;
              },
            })
          : undefined;
        if (reusableSidecars !== undefined) {
          const sidecarKey = preScheduleKey({ eventKey: e.event_key, algorithmId: algorithm.id, version });
          const reused = reusableSidecars.get(sidecarKey);
          if (sampledForCheck(sidecarKey, generation, options.presimReuse?.checkOneIn)) {
            const rebuilt = buildSidecar();
            if ((rebuilt === undefined) !== (reused === undefined)) throw new PresimReuseMismatchError(sidecarKey, rebuilt === undefined ? "is recorded but this run builds none" : "is built by this run but not recorded");
            if (rebuilt !== undefined && sidecarContentHash(rebuilt.body) !== reused!.hash) throw new PresimReuseMismatchError(sidecarKey, "was rebuilt as a check and its content differs from the recorded one");
          }
          sidecarMs += performance.now() - sidecarStart;
          if (reused !== undefined) {
            uploader.reuseSidecar(reused);
            seasonSidecars.push(reused);
          }
          await publishTimed(() => uploader.publish("event", key, eventBody));
        } else {
          const sidecar = buildSidecar();
          sidecarMs += performance.now() - sidecarStart;
          if (sidecar !== undefined) {
            seasonSidecars.push({ key: sidecar.key, bytes: Buffer.byteLength(sidecar.body, "utf8"), hash: sidecarContentHash(sidecar.body) });
            await publishTimed(() => uploader.publishSidecarThenEvent(sidecar.key, sidecar.body, key, eventBody));
          } else {
            await publishTimed(() => uploader.publish("event", key, eventBody));
          }
        }
      }

      // --- team/{teamKey}/{year}/{algorithm}@{version}.json, one per team ---
      for (const teamKey of teamsThisSeason) {
        const info = teamInfoOrFallback(teamInfo, teamKey);
        // Scheduled only events still get a section.
        const teamMatches: (PredictionRecord | UpcomingPredictionRecord)[] = [
          ...(teamMatchesForAlgo.get(teamKey) ?? []),
          ...(scheduledTeamMatches.get(teamKey) ?? []),
        ];
        const byEvent = groupByEvent(teamMatches);
        const events: TeamSeasonEventInput[] = Array.from(byEvent.entries()).map(([eventKey, matches]) => {
          const meta = eventMeta.find((e) => e.event_key === eventKey);
          const ranking = eventRankingsForSeason.get(eventKey)?.get(teamKey);
          return {
            eventKey,
            // Key as name only when the corpus name is null.
            eventName: meta?.name ?? eventKey,
            startDate: meta?.start_date ?? "",
            rank: ranking?.rank,
            totalTeams: ranking?.totalTeams,
            matches: sortTeamSeasonMatches(matches, sortTimeByMatchKey),
          };
        });
        // Official only, like the Teams row; `events` above keeps offseason sections.
        const stats = teamStatsOfficial.get(teamKey);
        const seasonStatsMetrics = seasonStatsMetricsForTeam(teamKey, officialMetricsByTeamWithPercentiles, metricsByTeam, rankingPools);
        const teamSeasonArtifact = buildTeamSeasonArtifact({
          teamKey,
          teamNumber: info.teamNumber,
          nickname: info.nickname,
          season,
          algorithmId: algorithm.id,
          algorithmVersion: version,
          seasonStats: {
            record: { wins: stats?.wins ?? 0, losses: stats?.losses ?? 0, ties: stats?.ties ?? 0 },
            // Sigma keeps its `percentile` here; the season header derives the tier from it.
            metrics: {
              ...seasonStatsMetrics.metrics,
              ...(sigmaMetricForAlgo[teamKey] !== undefined ? { [SIGMA_METRIC_KEY]: sigmaMetricForAlgo[teamKey] } : {}),
            },
            metricsBasis: seasonStatsMetrics.metricsBasis,
          },
          events,
          // Sigma goes on after percentiles, and only here.
          metricHistory: withHistorySigma(
            withHistoryPercentiles(metricHistoryForAlgo.get(teamKey) ?? [], rankingPools),
            sigmaByMatchKeyForAlgoTeam.get(algorithm.id)?.get(teamKey)
          ),
          sortTimeByMatchKey,
          actualBonusFlagsByMatchKey,
          robotImageUrl: teamMediaForSeason.get(teamKey)?.imageUrl ?? undefined,
          activeYears: activeYearsByTeam.get(teamKey),
          ranks: rankScopesByTeamKey.get(teamKey),
          generation,
          computedAt,
          videoByMatchKey,
          // The same object every event artifact got.
          tierCuts: seasonTierCuts,
        });
        const key = artifactKey({ page: "team", teamKey, year: season, algorithmId: algorithm.id, version });
        await publishTimed(() => uploader.publish("team", key, JSON.stringify(teamSeasonArtifact)));
      }

      const blockLabel = `${season}/${algorithm.id}`;
      timings.add(`${blockLabel} build`, performance.now() - blockStart - sidecarMs - uploadWaitMs);
      // Sidecar times are not comparable across algorithms: the first one pays for generating the
      // shared schedule structures.
      timings.add(`${blockLabel} sidecars`, sidecarMs);
      timings.add(`${blockLabel} uploadWait`, uploadWaitMs);
    }

    // As-of objects: an index and a log per folded event, a season object and a start object. Parsed so
    // a non finite number fails instead of becoming `null`. The start object holds the carried state.
    if (asOfCapture !== undefined && asOfAlgorithm !== undefined) {
      const asOfStart = performance.now();
      const captured = asOfCapture.finish();
      const keyParams = { algorithmId: asOfAlgorithm.id, version: asOfAlgorithm.version };
      for (const [eventKey, index] of captured.indexes) {
        await uploader.publishAsOf("asof", asOfIndexKey({ eventKey, ...keyParams }), JSON.stringify(AsOfIndexSchema.parse(index)));
        await uploader.publishAsOf("asof-log", asOfLogKey({ eventKey, ...keyParams }), JSON.stringify(AsOfLogSchema.parse(captured.logs.get(eventKey))));
      }
      await uploader.publishAsOf("asof-season", asOfSeasonKey({ season, ...keyParams }), JSON.stringify(AsOfSeasonSchema.parse(captured.season)));
      await uploader.publishAsOf("asof-start", asOfStartKey({ season, ...keyParams }), JSON.stringify(AsOfStartSchema.parse(captured.start)));
      timings.add(`season ${season} asof`, performance.now() - asOfStart);
    }

    // `corpusSeasons` must be the whole corpus set, or slices are silently marked ineligible.
    const compareStart = performance.now();
    const slices = aggregateScores(harnessPredictions, { corpusSeasons: selectCorpusSeasons(db), eligibility: "from-corpus-seasons" });
    const compareArtifact = buildCompareArtifact({
      algorithms: options.algorithms.map((a) => ({ id: a.id, version: a.version })),
      slices,
      generation,
      computedAt,
      rpCalibration: options.rpCalibration,
    });
    const compareKey = artifactKey({ page: "compare", year: season });
    await uploader.publish("compare", compareKey, JSON.stringify(compareArtifact));
    timings.add(`season ${season} compare`, performance.now() - compareStart);

    // Do not merge these two maps. `carryStates` feeds next season's carry. `finalStates` seeds D1, and
    // the Worker continues the offseason inclusive season.
    liveStatesAcrossSeasons = new Map(records.carryStates);
    if (sigmaCarryOn) {
      const nextCarry = new Map<string, SigmaSeasonCarry>();
      for (const [algorithmId, layer] of layers) {
        const carry = layer.sigmaCarryOut();
        if (carry !== undefined) nextCarry.set(algorithmId, carry);
      }
      sigmaCarryAcrossSeasons = nextCarry;
    }
    // Seed rows use the same offseason inclusive population.
    finalSeasonStateRows = seasonStateRows;
    // Chronological, so the last write per event is its last folded match.
    const lastFoldedByEvent = new Map<string, string>();
    for (const m of stream) lastFoldedByEvent.set(m.eventKey, m.matchKey);
    finalSeasonLastFoldedByEvent = lastFoldedByEvent;
    if (presimEnabled) nextPresim[String(season)] = { inputs: presimInputs, sidecars: seasonSidecars };
    finalSeasonNumber = season;
  }

  // All puts settle before the manifests point readers at them.
  await timings.timeAsync("uploadDrain", () => uploader.drain());

  // Only now are this run's sidecars all in R2. Seasons this run did not cover keep their record.
  if (!dryRun && options.presimReuse !== undefined) await options.presimReuse.save({ ...priorPresim, ...nextPresim });

  // Manifests and the D1 state seed.
  if (!skipState) {
    const liveWindows = buildLiveWindowsManifest(db, { seasons: seasonsSorted, generation, computedAt });
    const algorithmsManifest = buildAlgorithmsManifest({ generation, computedAt, stateSeason: finalSeasonNumber });
    const liveWindowsKey = "v1/manifest/live-windows.json";
    const algorithmsManifestKey = "v1/manifest/algorithms.json";
    manifestKeys.push(liveWindowsKey, algorithmsManifestKey);
    const seedIndexAlgorithms: { id: string; chunks: number; rows: number }[] = [];
    const seedCursors: SeedCursor[] = [];

    // Only the final season is seeded into D1.
    const algorithmIdsWithState: string[] = [];
    for (const algorithm of options.algorithms) {
      const stateRows = finalSeasonStateRows.get(algorithm.id);
      if (stateRows === undefined) continue;
      // The same memoized rows the event artifacts used.
      const rows = stateRows();
      const outPath = join(SEED_OUT_DIR, `seed-${algorithm.id}.sql`);
      emitSeedSql(rows, { algorithmId: algorithm.id, out: outPath });
      seedFiles.push(outPath);
      algorithmIdsWithState.push(algorithm.id);
      // The same rows as objects, for the Worker to load itself.
      const chunks = chunkStateRows(rows);
      seedIndexAlgorithms.push({ id: algorithm.id, chunks: chunks.length, rows: rows.length });
      if (!dryRun) {
        for (const [index, chunk] of chunks.entries()) await putObject(options.bucket, seedChunkKey(generation, algorithm.id, index), JSON.stringify(chunk), SEED_OBJECT_HEADERS);
      }
    }

    // The cursor and marker seed file goes last: cursors and permission to fold must land together.
    if (finalSeasonNumber !== undefined) {
      const skippedWindowKeys: string[] = [];
      const cursorEntries: { eventKey: string; lastFoldedMatchKey: string | null }[] = [];
      for (const window of liveWindows.windows) {
        if (window.season !== finalSeasonNumber) {
          skippedWindowKeys.push(window.eventKey);
          continue;
        }
        cursorEntries.push({ eventKey: window.eventKey, lastFoldedMatchKey: finalSeasonLastFoldedByEvent.get(window.eventKey) ?? null });
      }
      if (skippedWindowKeys.length > 0) {
        console.log(
          `publish: seed-cursors: skipped ${skippedWindowKeys.length} live-window event(s) whose season is not the final ` +
            `published season (${finalSeasonNumber}), never replayed by this run: ${skippedWindowKeys.join(", ")}`
        );
      }

      seedCursors.push(...cursorEntries);
      const cursorsOutPath = join(SEED_OUT_DIR, "seed-cursors.sql");
      emitCursorSeedSql({ generation, computedAt, algorithmIds: algorithmIdsWithState, cursors: cursorEntries, out: cursorsOutPath });
      seedFiles.push(cursorsOutPath);
      console.log(`publish: seed-cursors: ${cursorsOutPath} -- APPLY THIS FILE LAST, after every seed-<id>.sql.`);

      // This run's ordered `wrangler d1 execute` lines.
      const seedCommandsPath = join(SEED_OUT_DIR, "SEED-COMMANDS.txt");
      writeSeedCommandsFile({ databaseName: D1_DATABASE_NAME, seedFiles, out: seedCommandsPath });
      console.log(`publish: seed-commands: ${seedCommandsPath}`);
    }

    // The manifests go up last. They announce the generation: once the Worker sees it, it stops
    // folding until it has loaded the seed, so the seed index must already be there.
    if (!dryRun) {
      const seedIndex: SeedIndex = { schemaVersion: SEED_BUNDLE_SCHEMA_VERSION, generation, computedAt, algorithms: seedIndexAlgorithms, cursors: seedCursors };
      await putObject(options.bucket, seedIndexKey(generation), JSON.stringify(seedIndex), SEED_OBJECT_HEADERS);
      await putObject(options.bucket, liveWindowsKey, JSON.stringify(liveWindows), {
        contentType: "application/json",
        cacheControl: "public, max-age=60",
      });
      await putObject(options.bucket, algorithmsManifestKey, JSON.stringify(algorithmsManifest), {
        contentType: "application/json",
        cacheControl: "public, max-age=60",
      });
    }
  }

  const pages = computeSizeStats(uploader.records);
  const objectCount = uploader.records.length;
  const totalBytes = uploader.records.reduce((sum, r) => sum + r.bytes, 0);

  console.log(`\npublish: summary (generation=${generation})`);
  console.log(`  objects=${objectCount} totalBytes=${totalBytes}${dryRun ? " (dry-run — nothing uploaded)" : ""}`);
  for (const [kind, stats] of Object.entries(pages)) {
    console.log(
      `  ${kind}: count=${stats!.count} median=${stats!.medianBytes}B p95=${stats!.p95Bytes}B max=${stats!.maxBytes}B key=${stats!.largestKey}`
    );
  }
  // Sidecar sizes, kept out of `pages`.
  let sidecars: PageKindSizeStats | undefined;
  if (uploader.sidecarRecords.length > 0) {
    const sidecarBytesSorted = uploader.sidecarRecords.map((r) => r.bytes).sort((a, b) => a - b);
    const largestSidecar = uploader.sidecarRecords.reduce((max, r) => (r.bytes > max.bytes ? r : max));
    sidecars = {
      count: uploader.sidecarRecords.length,
      medianBytes: percentileOf(sidecarBytesSorted, 50),
      p95Bytes: percentileOf(sidecarBytesSorted, 95),
      maxBytes: largestSidecar.bytes,
      largestKey: largestSidecar.key,
    };
    console.log(
      `  presim: count=${sidecars.count} median=${sidecars.medianBytes}B p95=${sidecars.p95Bytes}B max=${sidecars.maxBytes}B key=${sidecars.largestKey}`
    );
  }
  const asOf = computeSizeStats(uploader.asOfRecords);
  for (const family of AS_OF_FAMILIES) {
    const stats = asOf[family];
    if (stats === undefined) continue;
    console.log(`  ${family}: count=${stats.count} median=${stats.medianBytes}B p95=${stats.p95Bytes}B max=${stats.maxBytes}B key=${stats.largestKey}`);
  }
  if (manifestKeys.length > 0) console.log(`  manifests: ${manifestKeys.join(", ")}`);
  if (seedFiles.length > 0) console.log(`  seed files: ${seedFiles.join(", ")}`);
  timings.add("total", performance.now() - runStart);
  for (const [label, elapsedMs] of Object.entries(timings.ms)) {
    console.log(`  timing: ${label} ${(elapsedMs / 1000).toFixed(1)}s`);
  }

  return { generation, computedAt, objectCount, totalBytes, pages, seedFiles, manifestKeys, timings: { ...timings.ms }, sidecars, asOf };
}

// CLI

/** Resolves `--algorithm` ids, throwing on an unknown id. */
export function resolvePublishAlgorithms(idsCsv: string | undefined): AlgorithmModule<any>[] {
  const ids = idsCsv
    ? idsCsv
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : [...PUBLISHED_ALGORITHM_IDS];
  const resolved: AlgorithmModule<any>[] = [];
  for (const id of ids) {
    const base = BASE_PUBLISH_ALGORITHMS[id];
    if (!base) {
      throw new Error(`Unknown algorithm for publish: "${id}" (known: ${Object.keys(BASE_PUBLISH_ALGORITHMS).join(", ")})`);
    }
    resolved.push(base);
  }
  return resolved;
}

/**
 * Parses `--seasons`: a year, range or comma list. The list form matters because 2021 has no
 * component map, so a range across it throws.
 */
export function parseSeasonsRange(spec: string): number[] {
  const terms = spec
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (terms.length === 0) {
    throw new Error(`--seasons must not be empty, got "${spec}"`);
  }

  const seasons = new Set<number>();
  for (const term of terms) {
    const singleMatch = /^(\d{4})$/.exec(term);
    if (singleMatch) {
      seasons.add(Number.parseInt(singleMatch[1]!, 10));
      continue;
    }
    const rangeMatch = /^(\d{4})-(\d{4})$/.exec(term);
    if (!rangeMatch) {
      throw new Error(
        `--seasons terms must each be a single year like "2026" or a range like "2022-2026" (or a comma-separated list of these, e.g. "2019,2020,2022-2026"), got invalid term "${term}" in "${spec}"`
      );
    }
    const start = Number.parseInt(rangeMatch[1]!, 10);
    const end = Number.parseInt(rangeMatch[2]!, 10);
    if (end < start) {
      throw new Error(`--seasons range end (${end}) must be >= start (${start}), in term "${term}" of "${spec}"`);
    }
    for (let year = start; year <= end; year++) seasons.add(year);
  }

  return Array.from(seasons).sort((a, b) => a - b);
}

async function runSeasonsCliMode(
  seasonsSpec: string,
  algorithmIdsCsv: string | undefined,
  bucket: string,
  concurrency: number,
  dryRun: boolean,
  skipState: boolean,
  includeOffseason: boolean,
  preScheduleFromSeason: number | undefined,
  writeBudget: boolean,
  rosterSeasonsOnly: boolean,
  reusePresim: boolean
): Promise<void> {
  let seasons = parseSeasonsRange(seasonsSpec);
  if (rosterSeasonsOnly) {
    // Writes only events lists, empty teams lists and roster event pages; never a manifest or seed.
    seasons = selectRosterOnlySeasons(seasons);
    if (seasons.length === 0) {
      throw new Error(`--roster-seasons-only: no roster-only season in "${seasonsSpec}"; publish game seasons with publish:seasons`);
    }
    if (writeBudget) {
      throw new Error("--roster-seasons-only cannot be combined with --write-budget: a roster-only run's sizes would overwrite the budget block in docs/publish-budget.md");
    }
    skipState = true;
  }
  const algorithms = resolvePublishAlgorithms(algorithmIdsCsv);
  // `undefined` for a missing file, which attaches nothing.
  const rpCalibration = loadRpCalibrationMeasurement(RP_CALIBRATION_MEASUREMENT_PATH);

  const db = openCorpusReadOnly(CORPUS_PATH);
  const startedAt = new Date();
  let summary: PublishSummary;
  try {
    summary = await publishSeasons(db, { seasons, algorithms, bucket, concurrency, dryRun, skipState, includeOffseason, preScheduleFromSeason, rpCalibration, loadPriorTeams: fetchPublishedTeams, ...(reusePresim && !rosterSeasonsOnly ? { presimReuse: r2PresimReuseStore(bucket) } : {}) });
  } finally {
    db.close();
  }
  if (writeBudget) writePublishBudgetDoc(summary, startedAt, new Date(), dryRun);
}

/**
 * `--write-budget`: rewrites the budget block after a successful run. The `run` string never includes
 * environment variables.
 */
function writePublishBudgetDoc(summary: PublishSummary, startedAt: Date, finishedAt: Date, dryRun: boolean): void {
  const durationSeconds = Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000);
  const duration = `${Math.floor(durationSeconds / 3600)}h${String(Math.floor((durationSeconds % 3600) / 60)).padStart(2, "0")}m${String(durationSeconds % 60).padStart(2, "0")}s`;
  const sidecarText =
    summary.sidecars === undefined
      ? "0 presim sidecars"
      : `${summary.sidecars.count} presim sidecars (median ${summary.sidecars.medianBytes} B, p95 ${summary.sidecars.p95Bytes} B, max ${summary.sidecars.maxBytes} B)`;
  const asOfCount = AS_OF_FAMILIES.reduce((sum, family) => sum + (summary.asOf[family]?.count ?? 0), 0);
  const run =
    `tsx packages/harness/publish.ts ${process.argv.slice(2).join(" ")} -- generation ${summary.generation}, ` +
    `${summary.objectCount} objects, ${summary.totalBytes} bytes total, ${sidecarText}, ${asOfCount} as-of objects, ` +
    `${startedAt.toISOString()} to ${finishedAt.toISOString()} (${duration})` +
    (dryRun ? " (dry-run: nothing uploaded)" : "");
  const block = renderPublishBudgetBlock({ measuredAt: finishedAt.toISOString(), run, pages: summary.pages, asOf: summary.asOf });
  const doc = readFileSync(PUBLISH_BUDGET_DOC_PATH, "utf8");
  writeFileSync(PUBLISH_BUDGET_DOC_PATH, replacePublishBudgetBlock(doc, block));
  console.log(`publish: wrote the json budget block to ${PUBLISH_BUDGET_DOC_PATH}`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      algorithm: { type: "string" },
      bucket: { type: "string" },
      "dry-run": { type: "boolean" },
      seasons: { type: "string" },
      concurrency: { type: "string" },
      "skip-state": { type: "boolean" },
      "include-offseason": { type: "boolean" },
      "presim-from-season": { type: "string" },
      "write-budget": { type: "boolean" },
      "roster-seasons-only": { type: "boolean" },
      "no-presim-reuse": { type: "boolean" },
      "allow-live-event": { type: "boolean" },
      "allow-unpushed": { type: "boolean" },
    },
  });

  const bucket = values.bucket ?? DEFAULT_BUCKET;
  const dryRun = values["dry-run"] === true;
  let preScheduleFromSeason: number | undefined;
  if (values["presim-from-season"] !== undefined) {
    preScheduleFromSeason = Number.parseInt(values["presim-from-season"], 10);
    if (!Number.isInteger(preScheduleFromSeason)) {
      throw new Error(`--presim-from-season must be an integer year, got "${values["presim-from-season"]}"`);
    }
  }

  // A dry run uploads nothing, so it needs no guard.
  // A roster-only run writes no manifest, seed or page the Worker folds into, so a live event does not block it.
  if (!dryRun) await assertSafeToPublish({ allowLiveEvent: values["allow-live-event"] === true || values["roster-seasons-only"] === true, allowUnpushed: values["allow-unpushed"] === true });

  {
    const concurrency = values.concurrency ? Number.parseInt(values.concurrency, 10) : DEFAULT_CONCURRENCY;
    await runSeasonsCliMode(
      // No flag publishes every listed season.
      values.seasons ?? PUBLISHED_SEASONS.join(","),
      values.algorithm,
      bucket,
      concurrency,
      dryRun,
      values["skip-state"] === true,
      values["include-offseason"] === true,
      preScheduleFromSeason,
      values["write-budget"] === true,
      values["roster-seasons-only"] === true,
      values["no-presim-reuse"] !== true
    );
  }
}

// Run only as the entry point; importing must not parse argv or touch the corpus or network.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error("publish:artifacts failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

// Re-exported for publish.test.ts.
export { OUTCOME_KEYS };
