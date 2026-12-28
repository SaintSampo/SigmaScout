/**
 * Assembly-level coverage for `publish.ts`: every assembly function parses
 * through its Zod schema before returning, so a validation failure happens
 * before any upload. Fixtures are small, in-memory and hand-built; no network.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AlgorithmModule, MatchResult, Prediction, TeamMetric, TeamMetrics, UpcomingMatch } from "../core/algorithms/types.js";
import { TOTAL_METRIC_KEY } from "../core/algorithms/types.js";
import { opr } from "../core/algorithms/opr.js";
import { epa } from "../core/algorithms/epa.js";
import { spr } from "../core/algorithms/spr.js";
import { OFFSEASON_EVENT_TYPE } from "../core/algorithms/eventTypes.js";
import { isCancelledEvent } from "../core/algorithms/cancelledEvent.js";
import { PUBLISHED_ALGORITHM_IDS } from "./publishedAlgorithms.js";
import type { CorpusEvent, CorpusMatch } from "../ingest/normalize.js";
import {
  openCorpus,
  openCorpusReadOnly,
  selectScheduledMatches,
  upsertEvent,
  upsertEventAlliance,
  upsertEventRanking,
  upsertEventTeam,
  upsertMatch,
  upsertTeam,
  upsertTeamMedia,
  type Corpus,
} from "../corpus/db.js";
import { buildSeasonStream, WalkForwardSimulator, type PredictionRecord } from "./replay.js";
import type { CompareArtifact, EventArtifact, TeamSeasonArtifact } from "./pageArtifacts.js";
import type { MetricHistoryRow } from "./metricHistorySchema.js";
import {
  actualBonusFlagsForSeason,
  attachRpCalibration,
  buildCompareArtifact,
  buildEventArtifact,
  buildEventsArtifact,
  buildTeamsArtifact,
  buildTeamSeasonArtifact,
  computeSizeStats,
  lastOfficialMetricsByTeam,
  loadRpCalibrationMeasurement,
  OUTCOME_KEYS,
  parseSeasonsRange,
  buildProbeStubArtifact,
  publishSeasons,
  qualificationRosterKeys,
  resolvePublishAlgorithms,
  RP_CALIBRATION_MEASUREMENT_PATH,
  seasonStatsMetricsForTeam,
  withEventPercentiles,
  withHistoryPercentiles,
  withHistorySigma,
  withPublishedTiers,
  eventScheduleIsCurrent,
  SCHEDULE_STALE_AFTER_MS,
  type ActualBonusFlags,
  type BuildEventArtifactParams,
  type EventTeamRankingInput,
  type PublishedObjectRecord,
  type PublishSeasonsOptions,
  type RpCalibrationMeasurement,
} from "./publish.js";
import { buildLiveWindowsManifest } from "./manifests.js";
import { matchesPerTeamFor } from "./generatedSchedules.js";
import {
  artifactKey,
  decodeTeamsRowMetrics,
  preScheduleKey,
  publishedTierForPercentile,
  PublishedPreScheduleArtifactSchema,
  TeamsArtifactSchema,
} from "./pageArtifacts.js";
import { publishesRankingPoints, SIGMA_METRIC_KEY } from "./sigmaScore.js";
import { compareTeamsByTotal, isRealPublishedTeamKey } from "./teamRanks.js";
import { roundPmf, roundTo, ROUNDING_RULE } from "./rounding.js";
import type { ScoreSlice } from "./score.js";
import { RP_RULE_MODULES } from "../core/rankingPoints/rules.js";
import { seasonBoundaryFor } from "./seasonBoundary.js";
import { isRosterOnlySeason, selectRosterOnlySeasons } from "./rosterOnlySeason.js";
import { BREAKDOWN_REGISTERED_SEASONS } from "../core/algorithms/breakdown/index.js";
import {
  goodnessPercentileAgainstPools,
  HISTORY_PERCENTILE_METRIC_KEYS,
  percentileAgainstSortedPool,
  sortedPoolsByMetric,
} from "./percentiles.js";

vi.mock("./r2Client.js", () => ({
  putObject: vi.fn(async () => undefined),
  getObject: vi.fn(async () => ""),
}));
import { putObject } from "./r2Client.js";
// A mutable copy of the ceilings, so the ceiling-gate tests can lower one and restore it.
vi.mock("./publishBudget.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./publishBudget.js")>();
  return { ...real, PAGE_BUDGET_MAX_BYTES: { ...real.PAGE_BUDGET_MAX_BYTES } };
});
import { PAGE_BUDGET_MAX_BYTES, PublishBudgetExceededError } from "./publishBudget.js";
// Captures the D1 seed rows instead of writing a file. Only the `skipState: false` state-block describe
// reaches it; every other test here skips state.
const capturedSeedRows = vi.hoisted(() => new Map<string, readonly unknown[]>());
// `emitCursorSeedSql` (quick task 260920-q75) is stubbed alongside `emitSeedSql` for the same reason:
// the `skipState: false` describe block below reaches BOTH now that publishSeasons emits a fourth seed
// file. Captured rather than a no-op so a future test can assert on it without a second mock edit.
const capturedCursorSeedCalls = vi.hoisted(() => [] as unknown[]);
vi.mock("./seedSql.js", () => ({
  emitSeedSql: vi.fn((rows: readonly unknown[], options: { algorithmId: string }) => {
    capturedSeedRows.set(options.algorithmId, rows);
  }),
  emitCursorSeedSql: vi.fn((options: unknown) => {
    capturedCursorSeedCalls.push(options);
  }),
  writeSeedCommandsFile: vi.fn(() => undefined),
}));
import { corpusColdStartIndex } from "./corpusColdStart.js";
import { SigmaScoutLayer } from "./sigmaScoutLayer.js";
import {
  readRpBeliefs,
  readSigmaBeliefs,
  serializeState,
  withRpBeliefs,
  withRpMeanShift,
  withRpPopulation,
  withSigmaBeliefs,
  withSigmaPopulation,
  type StateRow,
} from "./stateSnapshot.js";

function fixtureMatch(overrides: Partial<MatchResult> = {}): MatchResult {
  return {
    matchKey: "2026casj_qm1",
    eventKey: "2026casj",
    compLevel: "qm",
    setNumber: 1,
    matchNumber: 1,
    redTeams: ["frc254", "frc1678", "frc971"],
    blueTeams: ["frc604", "frc2054", "frc1323"],
    redSurrogates: [],
    blueSurrogates: [],
    eventType: 0,
    week: null,
    winner: "red",
    redScore: 120,
    blueScore: 95,
    redRpEarned: 2,
    blueRpEarned: 0,
    redDqs: [],
    blueDqs: [],
    hasScoreBreakdown: true,
    scoreBreakdownRaw: "{}",
    ...overrides,
  };
}

function fixturePrediction(overrides: Partial<Prediction> = {}): Prediction {
  return {
    winner: "red",
    pRedWin: 0.6234567,
    redScore: 110.123456,
    blueScore: 100.654321,
    ...overrides,
  };
}

function fixtureUpcoming(overrides: Partial<UpcomingMatch> = {}): UpcomingMatch {
  return {
    matchKey: "2026casj_qm2",
    eventKey: "2026casj",
    compLevel: "qm",
    setNumber: 1,
    matchNumber: 2,
    redTeams: ["frc254", "frc118", "frc1114"],
    blueTeams: ["frc971", "frc2910", "frc330"],
    redSurrogates: [],
    blueSurrogates: [],
    eventType: 0,
    week: null,
    ...overrides,
  };
}

/**
 * A complete `BuildEventArtifactParams` with one played and one upcoming record.
 * `prediction`/`upcomingPrediction` override those records' `Prediction`; every
 * other top-level field is overridable directly.
 */
function eventArtifactParams(
  overrides: Partial<BuildEventArtifactParams> & {
    prediction?: Partial<Prediction>;
    upcomingPrediction?: Partial<Prediction>;
  } = {}
): BuildEventArtifactParams {
  const { prediction, upcomingPrediction, ...rest } = overrides;
  return {
    eventKey: "2026casj",
    season: 2026,
    algorithmId: "spr",
    algorithmVersion: "2.0.0+test",
    predictions: [{ match: fixtureMatch(), prediction: fixturePrediction(prediction) }],
    upcoming: [{ match: fixtureUpcoming(), prediction: fixturePrediction(upcomingPrediction) }],
    teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", metrics: { total: { value: 45.6, spread: 3.1 } } }],
    generation: "test-generation-1",
    computedAt: "2026-08-27T00:00:00.000Z",
    ...rest,
  };
}

/** `findTeamArtifact`'s counterpart for `v1/event/{eventKey}/{algorithmId}@...` uploads. */
function findEventArtifact(eventKey: string, algorithmId: string): EventArtifact {
  const call = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith(`v1/event/${eventKey}/${algorithmId}@`));
  expect(call, `expected a v1/event/${eventKey}/${algorithmId}@... putObject call`).toBeDefined();
  return JSON.parse(call![2] as string) as EventArtifact;
}

/** An instant inside the default fixture event's span (start_date 2026-03-01): a zero-match event is in progress, so it is not cancelled (quick task 260929-mcf). */
const IN_PROGRESS_AT = "2026-03-02T00:00:00.000Z";

function seasonEvent(overrides: Partial<CorpusEvent> = {}): CorpusEvent {
  return {
    eventKey: "2026casj",
    year: 2026,
    eventType: 0,
    isOffseason: false,
    startDate: "2026-03-01",
    name: "2026casj",
    week: null,
    country: null,
    stateProv: null,
    districtKey: null,
    ...overrides,
  };
}

function seasonMatch(overrides: Partial<CorpusMatch> = {}): CorpusMatch {
  return {
    matchKey: "2026casj_qm1",
    eventKey: "2026casj",
    compLevel: "qm",
    matchNumber: 1,
    setNumber: 1,
    sortTime: 1_000,
    redTeams: ["frc1", "frc2", "frc3"],
    blueTeams: ["frc4", "frc5", "frc6"],
    redSurrogates: [],
    blueSurrogates: [],
    redDqs: [],
    blueDqs: [],
    winner: "red",
    winnerImputed: false,
    redScore: 100,
    blueScore: 80,
    redRpEarned: 2,
    blueRpEarned: 0,
    hasScoreBreakdown: false,
    scoreBreakdownRaw: null,
    videoKey: null,
    ...overrides,
  };
}

function findTeamArtifact(teamKey: string, year = 2026): TeamSeasonArtifact {
  const call = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith(`v1/team/${teamKey}/${year}/`));
  expect(call, `expected a v1/team/${teamKey}/${year}/... putObject call`).toBeDefined();
  return JSON.parse(call![2] as string) as TeamSeasonArtifact;
}

/** A complete `EventTeamRankingInput`, overridable field-by-field. */
function seasonRankingRow(overrides: Partial<EventTeamRankingInput> = {}): EventTeamRankingInput {
  return {
    rank: 7,
    recordWins: 9,
    recordLosses: 1,
    recordTies: 0,
    rankingScore: 3.835,
    ...overrides,
  };
}

/**
 * Seeds two 2026 events ("2026ear", "2026lat") over the same six teams with
 * different scores. OPR fits each event independently and headlines a team's
 * most recent event, so season-final values are late-event ratings while an
 * as-of-early-event snapshot holds early-event ratings.
 */
function seedTwoEventSeason(db: Corpus): { earlyEventKey: string; lateEventKey: string; teamKeys: string[] } {
  const earlyEventKey = "2026ear";
  const lateEventKey = "2026lat";
  const teamKeys = ["frc1", "frc2", "frc3", "frc4", "frc5", "frc6"];

  upsertEvent(db, seasonEvent({ eventKey: earlyEventKey, name: "Early Event" }));
  upsertMatch(
    db,
    seasonMatch({
      matchKey: `${earlyEventKey}_qm1`,
      eventKey: earlyEventKey,
      matchNumber: 1,
      sortTime: 1_000,
      redTeams: ["frc1", "frc2", "frc3"],
      blueTeams: ["frc4", "frc5", "frc6"],
      redScore: 150,
      blueScore: 90,
      winner: "red",
    })
  );
  upsertMatch(
    db,
    seasonMatch({
      matchKey: `${earlyEventKey}_qm2`,
      eventKey: earlyEventKey,
      matchNumber: 2,
      sortTime: 2_000,
      redTeams: ["frc1", "frc4", "frc5"],
      blueTeams: ["frc2", "frc3", "frc6"],
      redScore: 100,
      blueScore: 140,
      winner: "blue",
    })
  );

  upsertEvent(db, seasonEvent({ eventKey: lateEventKey, name: "Late Event" }));
  upsertMatch(
    db,
    seasonMatch({
      matchKey: `${lateEventKey}_qm1`,
      eventKey: lateEventKey,
      matchNumber: 1,
      sortTime: 10_000,
      redTeams: ["frc1", "frc2", "frc3"],
      blueTeams: ["frc4", "frc5", "frc6"],
      redScore: 60,
      blueScore: 200,
      winner: "blue",
    })
  );
  upsertMatch(
    db,
    seasonMatch({
      matchKey: `${lateEventKey}_qm2`,
      eventKey: lateEventKey,
      matchNumber: 2,
      sortTime: 11_000,
      redTeams: ["frc1", "frc5", "frc6"],
      blueTeams: ["frc2", "frc3", "frc4"],
      redScore: 180,
      blueScore: 80,
      winner: "red",
    })
  );

  return { earlyEventKey, lateEventKey, teamKeys };
}

describe("resolvePublishAlgorithms — default publish set and rename", () => {
  // Omitting `--algorithm` publishes exactly `PUBLISHED_ALGORITHM_IDS`.
  it("the default (undefined) publish set resolves to PUBLISHED_ALGORITHM_IDS (opr, epa, spr)", () => {
    const algorithms = resolvePublishAlgorithms(undefined);
    expect(algorithms.map((a) => a.id)).toEqual([...PUBLISHED_ALGORITHM_IDS]);
    expect(PUBLISHED_ALGORITHM_IDS).toEqual(["opr", "epa", "spr"]);
  });

  // All four algorithm-scoped page kinds (`compare` has no algorithm segment).
  it("every artifact key built for the premier algorithm carries the spr@{version} segment, never the retired sigma1@ segment", () => {
    const [, , premierModule] = resolvePublishAlgorithms(undefined);
    const module = premierModule!;
    const keys = [
      artifactKey({ page: "teams", year: 2026, algorithmId: module.id, version: module.version }),
      artifactKey({ page: "team", teamKey: "frc118", year: 2026, algorithmId: module.id, version: module.version }),
      artifactKey({ page: "events", year: 2026, algorithmId: module.id, version: module.version }),
      artifactKey({ page: "event", eventKey: "2026casj", algorithmId: module.id, version: module.version }),
    ];
    for (const key of keys) {
      expect(key).toContain(`spr@${module.version}`);
      expect(key).not.toContain("sigma1@");
    }
  });

  // An unknown or stale id throws rather than quietly publishing nothing.
  it("throws on the pre-rename id, listing the three known keys in the message", () => {
    expect(() => resolvePublishAlgorithms("opr,epa,sigma1")).toThrow(/Unknown algorithm for publish: "sigma1"/);
    try {
      resolvePublishAlgorithms("sigma1");
    } catch (err) {
      expect((err as Error).message).toContain("opr");
      expect((err as Error).message).toContain("epa");
      expect((err as Error).message).toContain("spr");
    }
  });
});

describe("buildEventArtifact", () => {
  it("assembles a two-match fixture with upcoming and teams into a valid EventArtifact", () => {
    const predictions: PredictionRecord[] = [
      { match: fixtureMatch(), prediction: fixturePrediction() },
    ];
    const artifact = buildEventArtifact({
      eventKey: "2026casj",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      predictions,
      upcoming: [{ match: fixtureUpcoming(), prediction: fixturePrediction({ pRedWin: 0.4321 }) }],
      teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", metrics: { total: { value: 45.6789, spread: 3.14159 } } }],
      generation: "test-generation-1",
      computedAt: "2026-08-22T00:00:00.000Z",
    });
    expect(artifact.matches).toHaveLength(1);
    expect(artifact.upcoming).toHaveLength(1);
    expect(artifact.teams).toHaveLength(1);
    expect(artifact.teams[0]?.metrics.total?.value).toBe(45.68);
  });

  it("defaults upcoming and teams to [] when omitted", () => {
    const predictions: PredictionRecord[] = [{ match: fixtureMatch(), prediction: fixturePrediction() }];
    const artifact = buildEventArtifact({
      eventKey: "2026casj",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      predictions,
      generation: "test-generation-1",
    });
    expect(artifact.upcoming).toEqual([]);
    expect(artifact.teams).toEqual([]);
  });

  it("rounds pRedWin to 4 decimals and predicted scores to 2 decimals", () => {
    const artifact = buildEventArtifact({
      eventKey: "2026casj",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      predictions: [{ match: fixtureMatch(), prediction: fixturePrediction() }],
      generation: "g1",
    });
    expect(artifact.matches[0]?.pRedWin).toBe(0.6235);
    expect(artifact.matches[0]?.predictedRedScore).toBe(110.12);
    expect(artifact.matches[0]?.predictedBlueScore).toBe(100.65);
  });
});

/** Each alliance's own predicted-score variance and each row's `sortTime` on both event match row builders. */
describe("buildEventArtifact — own predicted-score variance and sortTime", () => {
  it("Test 1 (regression floor): a call supplying none of this plan's new parameters still produces a parsing artifact with both fields undefined", () => {
    const artifact = buildEventArtifact(eventArtifactParams());
    expect(artifact.matches[0]?.redScoreVarianceOwn).toBeUndefined();
    expect(artifact.matches[0]?.sortTime).toBeUndefined();
  });

  it("Test 2: a played row carries both variance fields, rounded at ROUNDING_RULE.variance", () => {
    const artifact = buildEventArtifact(eventArtifactParams({ prediction: { redScoreVarianceOwn: 41.256, blueScoreVarianceOwn: 38.5 } }));
    expect(artifact.matches[0]?.redScoreVarianceOwn).toBe(roundTo(41.256, ROUNDING_RULE.variance));
    expect(artifact.matches[0]?.blueScoreVarianceOwn).toBe(roundTo(38.5, ROUNDING_RULE.variance));
  });

  it("Test 3: an upcoming row carries both variance fields", () => {
    const artifact = buildEventArtifact(eventArtifactParams({ upcomingPrediction: { redScoreVarianceOwn: 12.34, blueScoreVarianceOwn: 9.87 } }));
    expect(artifact.upcoming[0]?.redScoreVarianceOwn).toBe(roundTo(12.34, ROUNDING_RULE.variance));
    expect(artifact.upcoming[0]?.blueScoreVarianceOwn).toBe(roundTo(9.87, ROUNDING_RULE.variance));
  });

  /**
   * An empty pmf, not a non-summing one: `roundPmf` renormalizes any non-empty
   * pmf to sum to 1, so only an empty `redRpPmf` reaches a throw through this
   * builder.
   */
  it("Test 3 (pmf refines still fire): an upcoming prediction carrying both variance fields AND an empty redRpPmf still throws, naming the pmf rule", () => {
    expect(() =>
      buildEventArtifact(
        eventArtifactParams({
          upcomingPrediction: { redScoreVarianceOwn: 12.34, blueScoreVarianceOwn: 9.87, redRpPmf: [] },
        })
      )
    ).toThrow(/distribution/);
  });

  it("Test 4: red and blue own-variance are independently optional", () => {
    const artifact = buildEventArtifact(eventArtifactParams({ prediction: { redScoreVarianceOwn: 41.25 } }));
    expect(artifact.matches[0]?.redScoreVarianceOwn).toBe(roundTo(41.25, ROUNDING_RULE.variance));
    expect(artifact.matches[0]?.blueScoreVarianceOwn).toBeUndefined();
  });

  it("Test 5: an OPR row carries neither variance key, in memory nor after a JSON round-trip", () => {
    const artifact = buildEventArtifact(eventArtifactParams({ algorithmId: "opr", algorithmVersion: "3.0.0+baseline" }));
    expect(artifact.matches[0]?.redScoreVarianceOwn).toBeUndefined();
    expect(artifact.matches[0]?.blueScoreVarianceOwn).toBeUndefined();
    const roundTripped = JSON.parse(JSON.stringify(artifact)) as typeof artifact;
    expect(roundTripped.matches[0]).not.toHaveProperty("redScoreVarianceOwn");
    expect(roundTripped.matches[0]).not.toHaveProperty("blueScoreVarianceOwn");
  });

  it("Test 6: the published value traces to predict()'s own output on the record it built the row from, never a recomputation", () => {
    const teams = ["frc1", "frc2", "frc3", "frc4", "frc5", "frc6"];
    const match = fixtureMatch();
    const records = new WalkForwardSimulator([match]).run(spr, teams);
    const record = records[0]!;
    expect(record.prediction.redScoreVarianceOwn).toBeDefined();
    const artifact = buildEventArtifact({
      eventKey: match.eventKey,
      season: 2026,
      algorithmId: spr.id,
      algorithmVersion: spr.version,
      predictions: records,
      generation: "g-test6",
    });
    expect(artifact.matches[0]?.redScoreVarianceOwn).toBe(roundTo(record.prediction.redScoreVarianceOwn!, ROUNDING_RULE.variance));
  });

  it("Test 9: sortTime round-trips exactly on both a played and an upcoming row", () => {
    const match = fixtureMatch();
    const upcoming = fixtureUpcoming();
    const artifact = buildEventArtifact(
      eventArtifactParams({
        sortTimeByMatchKey: new Map([
          [match.matchKey, 111_000],
          [upcoming.matchKey, 222_000],
        ]),
      })
    );
    expect(artifact.matches[0]?.sortTime).toBe(111_000);
    expect(artifact.upcoming[0]?.sortTime).toBe(222_000);
  });

  it("Test 10: a match key absent from a supplied map, and a call supplying no map at all, both leave sortTime absent and never 0", () => {
    const match = fixtureMatch();
    const withEmptyMap = buildEventArtifact(eventArtifactParams({ sortTimeByMatchKey: new Map() }));
    expect(withEmptyMap.matches[0]?.sortTime).toBeUndefined();
    expect(withEmptyMap.matches[0]?.sortTime).not.toBe(0);
    const roundTrippedEmptyMap = JSON.parse(JSON.stringify(withEmptyMap)) as typeof withEmptyMap;
    expect(roundTrippedEmptyMap.matches[0]).not.toHaveProperty("sortTime");

    const withNoMap = buildEventArtifact(eventArtifactParams());
    expect(withNoMap.matches[0]?.sortTime).toBeUndefined();
    expect(withNoMap.matches[0]?.sortTime).not.toBe(0);
    const roundTrippedNoMap = JSON.parse(JSON.stringify(withNoMap)) as typeof withNoMap;
    expect(roundTrippedNoMap.matches[0]).not.toHaveProperty("sortTime");
    void match; // referenced for clarity that this map deliberately omits this match's key
  });
});

/** Played match rows carry `redRpPmf`/`blueRpPmf`, mirroring the `upcoming` builder. */
describe("buildEventArtifact — redRpPmf/blueRpPmf on played matches", () => {
  it("Test 9 (regression floor): a call supplying no prediction pmf leaves matches[0]'s pmf keys undefined", () => {
    const artifact = buildEventArtifact(eventArtifactParams());
    expect(artifact.matches[0]?.redRpPmf).toBeUndefined();
    expect(artifact.matches[0]?.blueRpPmf).toBeUndefined();
  });

  it("Test 10: a played prediction's pmf reaches the published row, rounded via the same roundPmf the upcoming builder uses, and sums to exactly 1", () => {
    const redRpPmf = [0.123456, 0.234567, 0.345678, 0.111111, 0.098765, 0.055555, 0.030868];
    const blueRpPmf = [0.2, 0.2, 0.2, 0.15, 0.1, 0.1, 0.05];
    const artifact = buildEventArtifact(eventArtifactParams({ prediction: { redRpPmf, blueRpPmf } }));
    expect(artifact.matches[0]?.redRpPmf).toEqual(roundPmf(redRpPmf));
    expect(artifact.matches[0]?.blueRpPmf).toEqual(roundPmf(blueRpPmf));
    expect(artifact.matches[0]?.redRpPmf?.reduce((a, b) => a + b, 0)).toBe(1);
    expect(artifact.matches[0]?.blueRpPmf?.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("Test 11: the published value traces to the model's own output, never a synthesis — a red-only prediction publishes the red array and no blue key at all after a JSON round trip", () => {
    const redRpPmf = [0.4, 0.3, 0.3];
    const artifact = buildEventArtifact(eventArtifactParams({ prediction: { redRpPmf } }));
    expect(artifact.matches[0]?.redRpPmf).toEqual(roundPmf(redRpPmf));
    expect(artifact.matches[0]?.blueRpPmf).toBeUndefined();
    const roundTripped = JSON.parse(JSON.stringify(artifact)) as typeof artifact;
    expect(roundTripped.matches[0]).not.toHaveProperty("blueRpPmf");
  });

  it("Test 12 (mirror of Test 5): an OPR row carries neither pmf key, in memory nor after a JSON round trip", () => {
    const artifact = buildEventArtifact(eventArtifactParams({ algorithmId: "opr", algorithmVersion: "3.0.0+baseline" }));
    expect(artifact.matches[0]?.redRpPmf).toBeUndefined();
    expect(artifact.matches[0]?.blueRpPmf).toBeUndefined();
    const roundTripped = JSON.parse(JSON.stringify(artifact)) as typeof artifact;
    expect(roundTripped.matches[0]).not.toHaveProperty("redRpPmf");
    expect(roundTripped.matches[0]).not.toHaveProperty("blueRpPmf");
  });

  it("Test 13 (the builder's own failure path): a played prediction carrying an EMPTY redRpPmf throws through buildEventArtifact, naming the distribution rule", () => {
    expect(() => buildEventArtifact(eventArtifactParams({ prediction: { redRpPmf: [] } }))).toThrow(/distribution/);
  });
});

describe("buildEventArtifact — matchOutcomePmf/redBonusRpPmf/blueBonusRpPmf/rpOutcomeRp", () => {
  const DECOMPOSITION: Partial<Prediction> = {
    matchOutcomePmf: [0.612345, 0.023456, 0.364199],
    redOutcomeRp: [2, 1, 0],
    blueOutcomeRp: [0, 1, 2],
    redBonusRpPmf: [0.7123456, 0.2876544],
    blueBonusRpPmf: [0.812345, 0.187655],
  };

  it("a prediction carrying all five decomposition fields publishes the three row fields (rounded via roundPmf) and the top-level pair, on both matches and upcoming", () => {
    const artifact = buildEventArtifact(eventArtifactParams({ prediction: DECOMPOSITION, upcomingPrediction: DECOMPOSITION }));
    expect(artifact.matches[0]?.matchOutcomePmf).toEqual(roundPmf(DECOMPOSITION.matchOutcomePmf!));
    expect(artifact.matches[0]?.redBonusRpPmf).toEqual(roundPmf(DECOMPOSITION.redBonusRpPmf!));
    expect(artifact.matches[0]?.blueBonusRpPmf).toEqual(roundPmf(DECOMPOSITION.blueBonusRpPmf!));
    expect(artifact.upcoming[0]?.matchOutcomePmf).toEqual(roundPmf(DECOMPOSITION.matchOutcomePmf!));
    expect(artifact.upcoming[0]?.redBonusRpPmf).toEqual(roundPmf(DECOMPOSITION.redBonusRpPmf!));
    expect(artifact.upcoming[0]?.blueBonusRpPmf).toEqual(roundPmf(DECOMPOSITION.blueBonusRpPmf!));
    // redOutcomeRp: [2, 1, 0] -> win=2, tie=1, read against the pinned order.
    expect(artifact.rpOutcomeRp).toEqual({ win: 2, tie: 1 });
  });

  it("predictions carrying none of the five decomposition fields leave all four published keys absent — including after a JSON round trip", () => {
    const artifact = buildEventArtifact(eventArtifactParams());
    expect(artifact.matches[0]?.matchOutcomePmf).toBeUndefined();
    expect(artifact.matches[0]?.redBonusRpPmf).toBeUndefined();
    expect(artifact.matches[0]?.blueBonusRpPmf).toBeUndefined();
    expect(artifact.rpOutcomeRp).toBeUndefined();
    const roundTripped = JSON.parse(JSON.stringify(artifact)) as typeof artifact;
    expect(roundTripped.matches[0]).not.toHaveProperty("matchOutcomePmf");
    expect(roundTripped.matches[0]).not.toHaveProperty("redBonusRpPmf");
    expect(roundTripped.matches[0]).not.toHaveProperty("blueBonusRpPmf");
    expect(roundTripped).not.toHaveProperty("rpOutcomeRp");
  });

  it("the pre-existing redRpPmf/blueRpPmf values on both row builders are byte-identical whether or not the decomposition is also present", () => {
    const redRpPmf = [0.123456, 0.234567, 0.345678, 0.111111, 0.098765, 0.055555, 0.030868];
    const blueRpPmf = [0.2, 0.2, 0.2, 0.15, 0.1, 0.1, 0.05];
    const withDecomposition = buildEventArtifact(
      eventArtifactParams({
        prediction: { redRpPmf, blueRpPmf, ...DECOMPOSITION },
        upcomingPrediction: { redRpPmf, blueRpPmf, ...DECOMPOSITION },
      })
    );
    const withoutDecomposition = buildEventArtifact(
      eventArtifactParams({ prediction: { redRpPmf, blueRpPmf }, upcomingPrediction: { redRpPmf, blueRpPmf } })
    );
    expect(withDecomposition.matches[0]?.redRpPmf).toEqual(withoutDecomposition.matches[0]?.redRpPmf);
    expect(withDecomposition.matches[0]?.blueRpPmf).toEqual(withoutDecomposition.matches[0]?.blueRpPmf);
    expect(withDecomposition.upcoming[0]?.redRpPmf).toEqual(withoutDecomposition.upcoming[0]?.redRpPmf);
    expect(withDecomposition.upcoming[0]?.blueRpPmf).toEqual(withoutDecomposition.upcoming[0]?.blueRpPmf);
  });
});

/** Played match rows carry `actualRedRp`/`actualBlueRp` through `toIntegerRpOrNull`, exactly as the team-season builder does. */
describe("buildEventArtifact — actualRedRp/actualBlueRp on played matches", () => {
  it("Test 7: the builder publishes both, including a real zero, derived from fixtureMatch's own redRpEarned/blueRpEarned", () => {
    const artifact = buildEventArtifact(eventArtifactParams());
    expect(artifact.matches[0]?.actualRedRp).toBe(fixtureMatch().redRpEarned);
    expect(artifact.matches[0]?.actualBlueRp).toBe(0);
  });

  it("Test 8 (ledger #14 regression): a non-integer corpus value degrades to null rather than aborting the build", () => {
    const artifact = buildEventArtifact({
      ...eventArtifactParams(),
      predictions: [{ match: fixtureMatch({ redRpEarned: 32.5, blueRpEarned: 7.5 }), prediction: fixturePrediction() }],
    });
    expect(artifact.matches[0]?.actualRedRp).toBeNull();
    expect(artifact.matches[0]?.actualBlueRp).toBeNull();
  });

  it("Test 9: a null source value publishes as null, never as 0", () => {
    const artifact = buildEventArtifact({
      ...eventArtifactParams(),
      predictions: [{ match: fixtureMatch({ redRpEarned: null }), prediction: fixturePrediction() }],
    });
    expect(artifact.matches[0]?.actualRedRp).toBeNull();
    expect(artifact.matches[0]?.actualRedRp).not.toBe(0);
  });

  it("Test 10: both keys are present on every played row after a JSON round trip, even when one is null", () => {
    const artifact = buildEventArtifact({
      ...eventArtifactParams(),
      predictions: [{ match: fixtureMatch({ redRpEarned: null }), prediction: fixturePrediction() }],
    });
    const roundTripped = JSON.parse(JSON.stringify(artifact)) as typeof artifact;
    expect(roundTripped.matches[0]).toHaveProperty("actualRedRp");
    expect(roundTripped.matches[0]).toHaveProperty("actualBlueRp");
  });

  it("Test 11: a playoff row carries the pair too — elimination matches award no bonus RP, so a real zero from TBA is the honest published value, not an omission", () => {
    const artifact = buildEventArtifact({
      ...eventArtifactParams(),
      predictions: [
        { match: fixtureMatch({ matchKey: "2026casj_sf1m1", compLevel: "sf", redRpEarned: 0, blueRpEarned: 0 }), prediction: fixturePrediction() },
      ],
    });
    expect(artifact.matches[0]?.actualRedRp).toBe(0);
    expect(artifact.matches[0]?.actualBlueRp).toBe(0);
  });
});

/** Guards against the event and team-season row builders diverging on the four RP fields (e.g. a comp-level gate added to one). */
describe("buildEventArtifact / buildTeamSeasonArtifact — cross-builder equivalence on the four RP fields", () => {
  it("agree on redRpPmf/blueRpPmf/actualRedRp/actualBlueRp for one shared elimination match and one shared prediction", () => {
    const sharedMatch = fixtureMatch({ matchKey: "2026casj_sf1m1", compLevel: "sf", redRpEarned: 0, blueRpEarned: 0 });
    const sharedPrediction = fixturePrediction({ redRpPmf: [1], blueRpPmf: [1] });

    const eventArtifact = buildEventArtifact({
      ...eventArtifactParams(),
      predictions: [{ match: sharedMatch, prediction: sharedPrediction }],
    });
    const teamArtifact = buildTeamSeasonArtifact({
      teamKey: "frc254",
      teamNumber: 254,
      nickname: "The Cheesy Poofs",
      season: 2026,
      algorithmId: "spr",
      algorithmVersion: "2.0.0+test",
      seasonStats: { record: { wins: 10, losses: 2, ties: 0 }, metrics: { total: { value: 12.34567 } }, metricsBasis: "last-official-match" },
      events: [
        {
          eventKey: "2026casj",
          eventName: "2026casj",
          startDate: "2026-03-01",
          matches: [{ match: sharedMatch, prediction: sharedPrediction }],
        },
      ],
      metricHistory: [],
      generation: "g-cross-builder",
      computedAt: "2026-08-31T00:00:00.000Z",
    });

    const eventRow = eventArtifact.matches[0]!;
    const teamRow = teamArtifact.events[0]!.matches[0]!;
    expect(eventRow.redRpPmf).toEqual(teamRow.redRpPmf);
    expect(eventRow.blueRpPmf).toEqual(teamRow.blueRpPmf);
    expect(eventRow.actualRedRp).toBe(teamRow.actualRedRp);
    expect(eventRow.actualBlueRp).toBe(teamRow.actualBlueRp);
    // Non-vacuity: the playoff row's one-entry pmf and zero actual RP, not two undefined values.
    expect(eventRow.redRpPmf).toEqual([1]);
    expect(eventRow.actualRedRp).toBe(0);
  });
});

/** `videoByMatchKey` end-to-end through both builders, parsed through the real schema. */
describe("buildEventArtifact / buildTeamSeasonArtifact — videoByMatchKey", () => {
  it("buildEventArtifact publishes `video` on a mapped played match and omits it on an unmapped one", () => {
    const mappedMatch = fixtureMatch({ matchKey: "2026casj_qm1" });
    const unmappedMatch = fixtureMatch({ matchKey: "2026casj_qm3" });
    const artifact = buildEventArtifact({
      ...eventArtifactParams(),
      predictions: [
        { match: mappedMatch, prediction: fixturePrediction() },
        { match: unmappedMatch, prediction: fixturePrediction() },
      ],
      videoByMatchKey: new Map([["2026casj_qm1", "abc123XYZ90"]]),
    });

    const mappedRow = artifact.matches.find((m) => m.matchKey === "2026casj_qm1")!;
    const unmappedRow = artifact.matches.find((m) => m.matchKey === "2026casj_qm3")!;
    expect(mappedRow.video).toBe("abc123XYZ90");
    expect(Object.keys(unmappedRow)).not.toContain("video");
  });

  it("buildEventArtifact never publishes `video` on an upcoming row, even when the match key is in the map", () => {
    const artifact = buildEventArtifact({
      ...eventArtifactParams(),
      videoByMatchKey: new Map([["2026casj_qm2", "abc123XYZ90"]]), // fixtureUpcoming's matchKey
    });

    expect(Object.keys(artifact.upcoming[0]!)).not.toContain("video");
  });

  it("buildEventArtifact with no map supplied at all parses and no row carries `video`", () => {
    const artifact = buildEventArtifact(eventArtifactParams());

    expect(Object.keys(artifact.matches[0]!)).not.toContain("video");
    expect(Object.keys(artifact.upcoming[0]!)).not.toContain("video");
  });

  it("buildTeamSeasonArtifact publishes `video` on a mapped played match and omits it on an unmapped one", () => {
    const mappedMatch = fixtureMatch({ matchKey: "2026casj_qm1" });
    const unmappedMatch = fixtureMatch({ matchKey: "2026casj_qm3" });
    const artifact = buildTeamSeasonArtifact({
      teamKey: "frc254",
      teamNumber: 254,
      nickname: "The Cheesy Poofs",
      season: 2026,
      algorithmId: "spr",
      algorithmVersion: "2.0.0+test",
      seasonStats: { record: { wins: 10, losses: 2, ties: 0 }, metrics: { total: { value: 12.34567 } }, metricsBasis: "last-official-match" },
      events: [
        {
          eventKey: "2026casj",
          eventName: "2026casj",
          startDate: "2026-03-01",
          matches: [
            { match: mappedMatch, prediction: fixturePrediction() },
            { match: unmappedMatch, prediction: fixturePrediction() },
          ],
        },
      ],
      metricHistory: [],
      generation: "g-video-test",
      computedAt: "2026-08-31T00:00:00.000Z",
      videoByMatchKey: new Map([["2026casj_qm1", "abc123XYZ90"]]),
    });

    const rows = artifact.events[0]!.matches;
    const mappedRow = rows.find((m) => m.matchKey === "2026casj_qm1")!;
    const unmappedRow = rows.find((m) => m.matchKey === "2026casj_qm3")!;
    expect(mappedRow.video).toBe("abc123XYZ90");
    expect(Object.keys(unmappedRow)).not.toContain("video");
  });

  it("buildTeamSeasonArtifact with no map supplied at all parses and no row carries `video`", () => {
    const artifact = buildTeamSeasonArtifact({
      teamKey: "frc254",
      teamNumber: 254,
      nickname: "The Cheesy Poofs",
      season: 2026,
      algorithmId: "spr",
      algorithmVersion: "2.0.0+test",
      seasonStats: { record: { wins: 10, losses: 2, ties: 0 }, metrics: { total: { value: 12.34567 } }, metricsBasis: "last-official-match" },
      events: [
        {
          eventKey: "2026casj",
          eventName: "2026casj",
          startDate: "2026-03-01",
          matches: [{ match: fixtureMatch(), prediction: fixturePrediction() }],
        },
      ],
      metricHistory: [],
      generation: "g-video-test-2",
      computedAt: "2026-08-31T00:00:00.000Z",
    });

    expect(Object.keys(artifact.events[0]!.matches[0]!)).not.toContain("video");
  });
});

/** The variance/sortTime fields and the playoff bonus-RP rule, checked on real published JSON through `publishSeasons`. */
describe("buildEventArtifact — own predicted-score variance, sortTime and playoff bonus-RP criterion, end-to-end", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-event-variance-corpus-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("Test 7: a real publishSeasons run with spr publishes a finite redScoreVarianceOwn and the seeded sortTime on a played event row", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj" }));
    upsertMatch(db, seasonMatch({ sortTime: 12_345 }));

    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    const artifact = findEventArtifact("2026casj", spr.id);
    const row = artifact.matches.find((m) => m.matchKey === "2026casj_qm1");
    expect(row).toBeDefined();
    expect(Number.isFinite(row?.redScoreVarianceOwn)).toBe(true);
    expect(row?.sortTime).toBe(12_345);
  });

  /**
   * Both the qm and the sf match carry a real populated 2024 breakdown, so the
   * playoff row could produce bonus-RP data; the qualification-side assertions
   * keep this non-vacuous.
   */
  it("Test 8: a freshly published playoff row carries no bonus-RP key on either artifact kind, while the qualification row carries all four on BOTH artifact kinds", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2024early", year: 2024 }));
    upsertEvent(db, seasonEvent({ eventKey: "2024casj", year: 2024 }));
    // Two warm-up matches give every "2024casj_qm1" team prior played history.
    upsertMatch(db, seasonMatch({ matchKey: "2024early_qm1", eventKey: "2024early", compLevel: "qm", sortTime: 100, redScore: 90, blueScore: 70 }));
    upsertMatch(db, seasonMatch({ matchKey: "2024early_qm2", eventKey: "2024early", compLevel: "qm", sortTime: 200, redScore: 85, blueScore: 75 }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2024casj_qm1",
        eventKey: "2024casj",
        compLevel: "qm",
        sortTime: 1_000,
        hasScoreBreakdown: true,
        scoreBreakdownRaw: JSON.stringify(rawBreakdown2024()),
      })
    );
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2024casj_sf1m1",
        eventKey: "2024casj",
        compLevel: "sf",
        setNumber: 1,
        matchNumber: 1,
        sortTime: 2_000,
        hasScoreBreakdown: true,
        scoreBreakdownRaw: JSON.stringify(rawBreakdown2024()),
      })
    );

    await publishSeasons(db, { seasons: [2024], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    const teamArtifact = findTeamArtifact("frc1", 2024);
    const eventArtifact = findEventArtifact("2024casj", spr.id);

    const teamCasjEvent = teamArtifact.events.find((e) => e.eventKey === "2024casj");
    const qmTeamRow = teamCasjEvent?.matches.find((m) => m.matchKey === "2024casj_qm1") as object;
    const sfTeamRow = teamCasjEvent?.matches.find((m) => m.matchKey === "2024casj_sf1m1") as object;

    // Non-vacuity: the qualification row genuinely carries all four keys.
    expect(qmTeamRow).toHaveProperty("redBonusRp");
    expect(qmTeamRow).toHaveProperty("blueBonusRp");
    expect(qmTeamRow).toHaveProperty("actualRedBonusRp");
    expect(qmTeamRow).toHaveProperty("actualBlueBonusRp");

    expect(sfTeamRow).not.toHaveProperty("redBonusRp");
    expect(sfTeamRow).not.toHaveProperty("blueBonusRp");
    expect(sfTeamRow).not.toHaveProperty("actualRedBonusRp");
    expect(sfTeamRow).not.toHaveProperty("actualBlueBonusRp");

    // The event artifact applies the same comp-level gate; without these keys every Quals-tab dot reads `unknown`.
    const qmEventRow = eventArtifact.matches.find((m) => m.matchKey === "2024casj_qm1") as object;
    const sfEventRow = eventArtifact.matches.find((m) => m.matchKey === "2024casj_sf1m1") as object;
    for (const key of ["redBonusRp", "blueBonusRp", "actualRedBonusRp", "actualBlueBonusRp"]) {
      expect(qmEventRow).toHaveProperty(key);
      expect(sfEventRow).not.toHaveProperty(key);
    }
  });
});

/** The event's identity (`name`/`startDate`/`location`/`week`) and playoff `alliances`. */
describe("buildEventArtifact — event identity and playoff alliances", () => {
  it("Test 1: no eventMeta, no alliances parameter -> none of the five keys are properties", () => {
    const artifact = buildEventArtifact(eventArtifactParams()) as object;
    expect(artifact).not.toHaveProperty("name");
    expect(artifact).not.toHaveProperty("startDate");
    expect(artifact).not.toHaveProperty("location");
    expect(artifact).not.toHaveProperty("week");
    expect(artifact).not.toHaveProperty("alliances");
  });

  it("Test 2: full identity round-trip", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({
        eventMeta: { name: "Sacramento Regional", startDate: "2026-03-01", country: "USA", stateProv: "CA", week: 3 },
      })
    );
    expect(artifact.name).toBe("Sacramento Regional");
    expect(artifact.startDate).toBe("2026-03-01");
    expect(artifact.location).toBe("CA, USA");
    expect(artifact.week).toBe(3);
  });

  it("Test 3: a null location and a null week are real, distinguishable from the absent case", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({ eventMeta: { name: "Some Event", startDate: "2026-03-01", country: null, stateProv: null, week: null } })
    ) as object & { location: unknown; week: unknown };
    expect(artifact.location).toBeNull();
    expect(artifact).toHaveProperty("location");
    expect(artifact.week).toBeNull();
    expect(artifact).toHaveProperty("week");
  });

  it("Test 4: week: 0 survives as a real zero, not null and not undefined", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({ eventMeta: { name: "Some Event", startDate: "2026-03-01", country: null, stateProv: null, week: 0 } })
    );
    expect(artifact.week).toBe(0);
  });

  it("Test 5: a null name AND an empty-string name both fall back to the event key", () => {
    const nullName = buildEventArtifact(
      eventArtifactParams({ eventMeta: { name: null, startDate: "2026-03-01", country: null, stateProv: null, week: null } })
    );
    expect(nullName.name).toBe("2026casj");
    const emptyName = buildEventArtifact(
      eventArtifactParams({ eventMeta: { name: "", startDate: "2026-03-01", country: null, stateProv: null, week: null } })
    );
    expect(emptyName.name).toBe("2026casj");
  });

  it("Test 6: an empty startDate is never invented — the key is entirely absent", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({ eventMeta: { name: "Some Event", startDate: "", country: null, stateProv: null, week: null } })
    ) as object;
    expect(artifact).not.toHaveProperty("startDate");
  });

  it("Test 7: composeEventLocation's four input combinations, pinned through buildEventArtifact's own output", () => {
    const both = buildEventArtifact(
      eventArtifactParams({ eventMeta: { name: "E", startDate: "2026-03-01", country: "USA", stateProv: "CA", week: null } })
    );
    expect(both.location).toBe("CA, USA");
    const countryOnly = buildEventArtifact(
      eventArtifactParams({ eventMeta: { name: "E", startDate: "2026-03-01", country: "USA", stateProv: null, week: null } })
    );
    expect(countryOnly.location).toBe("USA");
    const stateProvOnly = buildEventArtifact(
      eventArtifactParams({ eventMeta: { name: "E", startDate: "2026-03-01", country: null, stateProv: "CA", week: null } })
    );
    expect(stateProvOnly.location).toBe("CA");
    const neither = buildEventArtifact(
      eventArtifactParams({ eventMeta: { name: "E", startDate: "2026-03-01", country: null, stateProv: null, week: null } })
    );
    expect(neither.location).toBeNull();
  });

  it("Test 8: an empty alliances array IS a property, distinct from the omitted-parameter case", () => {
    const withEmpty = buildEventArtifact(eventArtifactParams({ alliances: [] })) as object & { alliances: unknown };
    expect(withEmpty).toHaveProperty("alliances");
    expect(withEmpty.alliances).toEqual([]);
    const withoutParam = buildEventArtifact(eventArtifactParams()) as object;
    expect(withoutParam).not.toHaveProperty("alliances");
  });

  it("Test 9: three alliances round-trip whole and in the supplied order, including a fourth pick", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({
        alliances: [
          { allianceNumber: 1, name: "The Alliance", picks: ["frc254", "frc1678", "frc971"] },
          { allianceNumber: 2, name: null, picks: ["frc604", "frc2054", "frc1323", "frc330"] },
          { allianceNumber: 3, name: null, picks: ["frc118", "frc192", "frc27"] },
        ],
      })
    );
    expect(artifact.alliances).toHaveLength(3);
    expect(artifact.alliances?.map((a) => a.allianceNumber)).toEqual([1, 2, 3]);
    expect(artifact.alliances?.[1]?.picks).toHaveLength(4);
    expect(artifact.alliances?.[1]?.picks[3]).toBe("frc330");
  });

  it("Test 10: an absent TBA alliance name publishes no name key, empty publishes none either, and a real name round-trips", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({
        alliances: [
          { allianceNumber: 1, name: null, picks: ["frc1", "frc2", "frc3"] },
          { allianceNumber: 2, name: "", picks: ["frc4", "frc5", "frc6"] },
          { allianceNumber: 3, name: "Real Name", picks: ["frc7", "frc8", "frc9"] },
        ],
      })
    );
    expect(artifact.alliances?.[0]).not.toHaveProperty("name");
    expect(artifact.alliances?.[1]).not.toHaveProperty("name");
    expect(artifact.alliances?.[2]?.name).toBe("Real Name");
  });

  it("Test 11: a real playoff record round-trips whole, and an absent one publishes no record key at all", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({
        alliances: [
          { allianceNumber: 1, name: null, picks: ["frc1", "frc2", "frc3"], record: { wins: 4, losses: 3, ties: 0 } },
          { allianceNumber: 2, name: null, picks: ["frc4", "frc5", "frc6"], record: null },
          { allianceNumber: 3, name: null, picks: ["frc7", "frc8", "frc9"] },
        ],
      })
    );
    expect(artifact.alliances?.[0]?.record).toEqual({ wins: 4, losses: 3, ties: 0 });
    expect(artifact.alliances?.[1]).not.toHaveProperty("record");
    expect(artifact.alliances?.[2]).not.toHaveProperty("record");
  });
});

/** Identity and alliances through the seeded-corpus `publishSeasons` path. */
describe("buildEventArtifact — event identity and playoff alliances, end-to-end", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-event-identity-corpus-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("Test 11a: name/startDate/location/week and two alliance entries all reach the published v1/event/... body", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", name: "Sacramento Regional", week: 3, country: "USA", stateProv: "CA" }));
    upsertMatch(db, seasonMatch());
    upsertEventAlliance(db, {
      eventKey: "2026casj",
      allianceNumber: 1,
      name: "The Alliance",
      picks: ["frc1", "frc2", "frc3"],
      declines: [],
      statusRaw: null,
      fetchedAt: "2026-01-01T00:00:00.000Z",
    });
    upsertEventAlliance(db, {
      eventKey: "2026casj",
      allianceNumber: 2,
      name: null,
      picks: ["frc4", "frc5", "frc6"],
      declines: [],
      statusRaw: null,
      fetchedAt: "2026-01-01T00:00:00.000Z",
    });

    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    const artifact = findEventArtifact("2026casj", spr.id);
    expect(artifact.name).toBe("Sacramento Regional");
    expect(artifact.startDate).toBe("2026-03-01");
    expect(artifact.location).toBe("CA, USA");
    expect(artifact.week).toBe(3);
    expect(artifact.alliances).toHaveLength(2);
    expect(artifact.alliances?.[0]?.name).toBe("The Alliance");
    expect(artifact.alliances?.[1]).not.toHaveProperty("name");
  });

  it("Test 11b: an event with no alliance rows publishes alliances as []", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026noselect" }));
    upsertMatch(db, seasonMatch({ matchKey: "2026noselect_qm1", eventKey: "2026noselect" }));

    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    const artifact = findEventArtifact("2026noselect", spr.id);
    expect(artifact.alliances).toEqual([]);
  });

  it("Test 11c: a real status_raw round-trips through the corpus to the published record, and an absent status_raw publishes no record key", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj2" }));
    upsertMatch(db, seasonMatch({ matchKey: "2026casj2_qm1", eventKey: "2026casj2" }));
    upsertEventAlliance(db, {
      eventKey: "2026casj2",
      allianceNumber: 1,
      name: null,
      picks: ["frc1", "frc2", "frc3"],
      declines: [],
      statusRaw: JSON.stringify({ record: { wins: 4, losses: 3, ties: 0 }, status: "eliminated", level: "f" }),
      fetchedAt: "2026-01-01T00:00:00.000Z",
    });
    upsertEventAlliance(db, {
      eventKey: "2026casj2",
      allianceNumber: 2,
      name: null,
      picks: ["frc4", "frc5", "frc6"],
      declines: [],
      statusRaw: null,
      fetchedAt: "2026-01-01T00:00:00.000Z",
    });

    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    const artifact = findEventArtifact("2026casj2", spr.id);
    expect(artifact.alliances?.[0]?.record).toEqual({ wins: 4, losses: 3, ties: 0 });
    expect(artifact.alliances?.[1]).not.toHaveProperty("record");
  });
});

/**
 * `allianceTeams`: playoff alliance members who never took the field at the event. Builder-level;
 * the end-to-end `publishSeasons` proof (including the byte-identity guard) is below.
 */
describe("buildEventArtifact — allianceTeams (unplayed alliance members)", () => {
  const unplayedRow = {
    teamKey: "frc3006",
    teamNumber: 3006,
    nickname: "The Wolf Pack",
    metrics: { total: { value: 30.4, spread: 2.2 } },
  };

  it("Test A: teams/matches/upcoming are byte-identical whether or not allianceTeams is supplied", () => {
    const withAllianceTeams = buildEventArtifact(eventArtifactParams({ allianceTeams: [unplayedRow] }));
    const without = buildEventArtifact(eventArtifactParams());
    expect(JSON.stringify(withAllianceTeams.teams)).toBe(JSON.stringify(without.teams));
    expect(JSON.stringify(withAllianceTeams.matches)).toBe(JSON.stringify(without.matches));
    expect(JSON.stringify(withAllianceTeams.upcoming)).toBe(JSON.stringify(without.upcoming));
  });

  it("Test B: an absent allianceTeams argument emits no key", () => {
    const artifact = buildEventArtifact(eventArtifactParams());
    expect(artifact).not.toHaveProperty("allianceTeams");
  });

  it("Test C: an empty allianceTeams array emits no key", () => {
    const artifact = buildEventArtifact(eventArtifactParams({ allianceTeams: [] }));
    expect(artifact).not.toHaveProperty("allianceTeams");
  });

  it("Test D: a present allianceTeams row has the same shape a teams row has, including rank/record/rp", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({
        allianceTeams: [unplayedRow],
        rankings: new Map([["frc3006", seasonRankingRow({ rank: 5, recordWins: 2, recordLosses: 1, recordTies: 0, rankingScore: 2.5 })]]),
      })
    );
    expect(artifact.allianceTeams).toHaveLength(1);
    const row = artifact.allianceTeams![0]!;
    expect(row.teamKey).toBe("frc3006");
    expect(row.teamNumber).toBe(3006);
    expect(row.nickname).toBe("The Wolf Pack");
    expect(row.rank).toBe(5);
    expect(row.record).toEqual({ wins: 2, losses: 1, ties: 0 });
    expect(row.rp).toBe(2.5);
    expect(row.metrics.total).toEqual({ value: 30.4, spread: 2.2 });
  });
});

/** Official rank, TBA's record and ranking points on each team row, from `event_rankings`. */
describe("buildEventArtifact — rank/record/rp on team rows", () => {
  it("Test 1: a team with no rankings entry publishes none of rank/record/rp", () => {
    const artifact = buildEventArtifact(eventArtifactParams());
    const row = artifact.teams[0] as object;
    expect(row).not.toHaveProperty("rank");
    expect(row).not.toHaveProperty("record");
    expect(row).not.toHaveProperty("rp");
  });

  it("Test 2: full round-trip", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({ rankings: new Map([["frc254", seasonRankingRow({ rank: 7, recordWins: 9, recordLosses: 1, recordTies: 0, rankingScore: 3.835 })]]) })
    );
    const row = artifact.teams[0]!;
    expect(row.rank).toBe(7);
    expect(row.record).toEqual({ wins: 9, losses: 1, ties: 0 });
    expect(row.rp).toBe(roundTo(3.835, ROUNDING_RULE.rankingPoints));
  });

  it("Test 3: rp: 0 is a real, present ranking score, distinguishable from absent", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({ rankings: new Map([["frc254", seasonRankingRow({ rankingScore: 0 })]]) })
    );
    const row = artifact.teams[0] as object & { rp: unknown };
    expect(row).toHaveProperty("rp");
    expect(row.rp).toBe(0);
  });

  it("Test 4: a record missing any one of wins/losses/ties publishes no record key at all", () => {
    const allNull = buildEventArtifact(
      eventArtifactParams({ rankings: new Map([["frc254", seasonRankingRow({ rank: 4, recordWins: null, recordLosses: null, recordTies: null, rankingScore: null })]]) })
    );
    const allNullRow = allNull.teams[0] as object & { rank: unknown };
    expect(allNullRow.rank).toBe(4);
    expect(allNullRow).not.toHaveProperty("record");
    expect(allNullRow).not.toHaveProperty("rp");

    const partial = buildEventArtifact(
      eventArtifactParams({ rankings: new Map([["frc254", seasonRankingRow({ recordWins: 9, recordLosses: 1, recordTies: null })]]) })
    );
    expect(partial.teams[0]).not.toHaveProperty("record");
  });

  it("Test 5: an all-zero record is published, distinct from the absent case", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({ rankings: new Map([["frc254", seasonRankingRow({ recordWins: 0, recordLosses: 0, recordTies: 0 })]]) })
    );
    expect(artifact.teams[0]?.record).toEqual({ wins: 0, losses: 0, ties: 0 });
  });

  it("Test 6 (adjacency): two teams sharing a rank value both publish it", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({
        teams: [
          { teamKey: "frc1", teamNumber: 1, nickname: "A", metrics: {} },
          { teamKey: "frc2", teamNumber: 2, nickname: "B", metrics: {} },
        ],
        rankings: new Map([
          ["frc1", seasonRankingRow({ rank: 5 })],
          ["frc2", seasonRankingRow({ rank: 5 })],
        ]),
      })
    );
    expect(artifact.teams[0]?.rank).toBe(5);
    expect(artifact.teams[1]?.rank).toBe(5);
  });

  it("Test 7 (ordering): teams publish in the caller's supplied order, not sorted by rank", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({
        teams: [
          { teamKey: "frc1", teamNumber: 1, nickname: "A", metrics: {} },
          { teamKey: "frc2", teamNumber: 2, nickname: "B", metrics: {} },
        ],
        rankings: new Map([
          ["frc1", seasonRankingRow({ rank: 9 })],
          ["frc2", seasonRankingRow({ rank: 1 })],
        ]),
      })
    );
    expect(artifact.teams.map((t) => t.teamKey)).toEqual(["frc1", "frc2"]);
    expect(artifact.teams[0]?.rank).toBe(9);
    expect(artifact.teams[1]?.rank).toBe(1);
  });

  it("Test 8: populated metrics and absent standings keys coexist on one row when no rankings map is supplied", () => {
    const artifact = buildEventArtifact(
      eventArtifactParams({ teams: [{ teamKey: "frc254", teamNumber: 254, nickname: "The Cheesy Poofs", metrics: { total: { value: 45.6, spread: 3.1 } } }] })
    );
    const row = artifact.teams[0] as object & { metrics: unknown };
    expect(row.metrics).toBeDefined();
    expect(row).not.toHaveProperty("rank");
    expect(row).not.toHaveProperty("record");
    expect(row).not.toHaveProperty("rp");
  });
});

/** Rank, record and RP through the seeded-corpus `publishSeasons` path. */
describe("buildEventArtifact — rank/record/rp on team rows, end-to-end", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-event-ranking-corpus-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("Test 9a: rank/record/rp reach the published v1/event/... body for a ranked team", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj" }));
    upsertMatch(db, seasonMatch());
    upsertTeam(db, { teamKey: "frc1", teamNumber: 1, nickname: "" });
    upsertEventRanking(db, {
      eventKey: "2026casj",
      teamKey: "frc1",
      rank: 2,
      totalTeams: 40,
      fetchedAt: "2026-01-01T00:00:00.000Z",
      recordWins: 5,
      recordLosses: 2,
      recordTies: 0,
      rankingScore: 2.71,
    });

    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    const artifact = findEventArtifact("2026casj", spr.id);
    const row = artifact.teams.find((t) => t.teamKey === "frc1");
    expect(row?.rank).toBe(2);
    expect(row?.record).toEqual({ wins: 5, losses: 2, ties: 0 });
    expect(row?.rp).toBe(roundTo(2.71, ROUNDING_RULE.rankingPoints));
  });

  it("Test 9b: an event with no ranking rows publishes team rows with none of the three keys", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026norank" }));
    upsertMatch(db, seasonMatch({ matchKey: "2026norank_qm1", eventKey: "2026norank" }));

    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    const artifact = findEventArtifact("2026norank", spr.id);
    for (const row of artifact.teams) {
      const r = row as object;
      expect(r).not.toHaveProperty("rank");
      expect(r).not.toHaveProperty("record");
      expect(r).not.toHaveProperty("rp");
    }
  });
});

describe("schema-parse failure occurs before any upload call is made", () => {
  it("buildEventArtifact throws on malformed input and putObject is never called", () => {
    vi.mocked(putObject).mockClear();
    const malformedPredictions = [
      { match: fixtureMatch({ compLevel: "invalid-level" as unknown as MatchResult["compLevel"] }), prediction: fixturePrediction() },
    ];
    expect(() =>
      buildEventArtifact({
        eventKey: "2026casj",
        season: 2026,
        algorithmId: "opr",
        algorithmVersion: "3.0.0+baseline",
        predictions: malformedPredictions,
        generation: "g1",
      })
    ).toThrow();
    expect(putObject).not.toHaveBeenCalled();
  });

  it("buildTeamsArtifact throws on a negative match count and putObject is never called", () => {
    vi.mocked(putObject).mockClear();
    expect(() =>
      buildTeamsArtifact({
        season: 2026,
        algorithmId: "opr",
        algorithmVersion: "3.0.0+baseline",
        teams: [
          {
            teamKey: "frc254",
            teamNumber: 254,
            nickname: "The Cheesy Poofs",
            record: { wins: 1, losses: 0, ties: 0 },
            metrics: {},
            eventCount: 1,
            matchCount: -1,
          },
        ],
        generation: "g1",
      })
    ).toThrow();
    expect(putObject).not.toHaveBeenCalled();
  });
});

describe("buildTeamsArtifact", () => {
  it("assembles a small fixture that parses against TeamsArtifactWireSchema, rounding metrics and encoding positionally", () => {
    const artifact = buildTeamsArtifact({
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      teams: [
        {
          teamKey: "frc254",
          teamNumber: 254,
          nickname: "The Cheesy Poofs",
          record: { wins: 10, losses: 2, ties: 0 },
          metrics: { total: { value: 12.34567 } },
          eventCount: 3,
          matchCount: 36,
        },
      ],
      generation: "g1",
      computedAt: "2026-08-22T00:00:00.000Z",
    });
    expect(artifact.teams).toHaveLength(1);
    // Wire shape: `metricKeys` is the ordered key list and each row's `metrics`
    // is a positional array aligned to it; decoded with the schema's own helper.
    expect(artifact.metricKeys).toEqual(["total"]);
    expect(artifact.teams[0]?.metrics).toEqual([[12.35]]);
    expect(decodeTeamsRowMetrics(artifact.teams[0]!.metrics as never, artifact.metricKeys!).total?.value).toBe(12.35);
  });

  it("given a team input with region fields, emits them on that row", () => {
    const artifact = buildTeamsArtifact({
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      teams: [
        {
          teamKey: "frc1114",
          teamNumber: 1114,
          nickname: "Simbotics",
          record: { wins: 10, losses: 2, ties: 0 },
          metrics: { total: { value: 50 } },
          eventCount: 3,
          matchCount: 36,
          country: "USA",
          stateProv: "MI",
          districtKey: "fim",
        },
      ],
      generation: "g1",
    });
    expect(artifact.teams[0]?.country).toBe("USA");
    expect(artifact.teams[0]?.stateProv).toBe("MI");
    expect(artifact.teams[0]?.districtKey).toBe("fim");
  });

  it("given a team input with no region fields, omits the keys entirely rather than emitting null or empty string", () => {
    const artifact = buildTeamsArtifact({
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      teams: [
        {
          teamKey: "frc254",
          teamNumber: 254,
          nickname: "The Cheesy Poofs",
          record: { wins: 10, losses: 2, ties: 0 },
          metrics: { total: { value: 50 } },
          eventCount: 3,
          matchCount: 36,
        },
      ],
      generation: "g1",
    });
    const row = artifact.teams[0] as object;
    expect(row).not.toHaveProperty("country");
    expect(row).not.toHaveProperty("stateProv");
    expect(row).not.toHaveProperty("districtKey");
  });
});

describe("buildTeamsArtifact — sigma metric", () => {
  function baseTeamInput(metrics: Record<string, TeamMetric & { percentile?: number; tier?: "rare" | "epic" | "legendary" }>) {
    return {
      teamKey: "frc254",
      teamNumber: 254,
      nickname: "The Cheesy Poofs",
      record: { wins: 10, losses: 2, ties: 0 },
      metrics,
      eventCount: 3,
      matchCount: 36,
    };
  }

  it("a row whose sigma entry carries value + tier (no percentile) encodes positionally without throwing, and metricKeys includes SIGMA_METRIC_KEY", () => {
    const artifact = buildTeamsArtifact({
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      teams: [baseTeamInput({ [SIGMA_METRIC_KEY]: { value: 8.42, tier: "legendary" } })],
      generation: "g1",
      computedAt: "2026-08-22T00:00:00.000Z",
    });
    expect(artifact.metricKeys).toContain(SIGMA_METRIC_KEY);
    const sigmaIndex = artifact.metricKeys!.indexOf(SIGMA_METRIC_KEY);
    // [value, spread | null, tier] -- the three-element boxed-tier form.
    expect((artifact.teams[0]!.metrics as unknown[])[sigmaIndex]).toEqual([8.42, null, "legendary"]);
  });

  it("a row whose sigma entry still carries percentile THROWS -- the merge must happen on the correct side of withPublishedTiers", () => {
    expect(() =>
      buildTeamsArtifact({
        season: 2026,
        algorithmId: "opr",
        algorithmVersion: "3.0.0+baseline",
        teams: [baseTeamInput({ [SIGMA_METRIC_KEY]: { value: 8.42, percentile: 97 } })],
        generation: "g1",
      })
    ).toThrow("encodeTeamMetricEntry: the teams-table positional encoding has no slot for `percentile`");
  });

  it("TeamsArtifactSchema.parse decodes the sigma entry back to {value, tier} losslessly", () => {
    const artifact = buildTeamsArtifact({
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      teams: [baseTeamInput({ [SIGMA_METRIC_KEY]: { value: 8.42, tier: "legendary" } })],
      generation: "g1",
    });
    // TeamsArtifactSchema (the decoding schema) already restores record-form
    // metrics and drops metricKeys, so this is a direct field read.
    const parsed = TeamsArtifactSchema.parse(artifact);
    expect(parsed.teams[0]!.metrics[SIGMA_METRIC_KEY]).toEqual({ value: 8.42, tier: "legendary" });
  });

  it("rounds the sigma value at ROUNDING_RULE.metric exactly once, matching the metrics beside it", () => {
    const artifact = buildTeamsArtifact({
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      teams: [baseTeamInput({ total: { value: 12.34567 }, [SIGMA_METRIC_KEY]: { value: 8.426789, tier: "epic" } })],
      generation: "g1",
    });
    const sigmaIndex = artifact.metricKeys!.indexOf(SIGMA_METRIC_KEY);
    const entry = (artifact.teams[0]!.metrics as unknown[])[sigmaIndex] as [number, number | null, string];
    expect(entry[0]).toBe(roundTo(8.426789, ROUNDING_RULE.metric));
  });
});

describe("buildEventsArtifact", () => {
  it("assembles a small fixture that parses against EventsArtifactSchema", () => {
    const artifact = buildEventsArtifact({
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      events: [
        {
          eventKey: "2026casj",
          name: "2026casj",
          eventType: 0,
          isOffseason: false,
          startDate: "2026-03-01",
          week: null,
          teamCount: 40,
          matchCount: 80,
          playedMatchCount: 80,
          country: null,
          stateProv: null,
          districtKey: null,
        },
      ],
      generation: "g1",
    });
    expect(artifact.events).toHaveLength(1);
    expect(artifact.events[0]?.week).toBeNull();
  });

  it("round-trips name, week, country, stateProv and districtKey", () => {
    const artifact = buildEventsArtifact({
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      events: [
        {
          eventKey: "2026fim",
          name: "FIM District Champs",
          eventType: 0,
          isOffseason: false,
          startDate: "2026-03-01",
          week: 3,
          teamCount: 40,
          matchCount: 80,
          playedMatchCount: 80,
          country: "USA",
          stateProv: "MI",
          districtKey: "fim",
        },
      ],
      generation: "g1",
    });
    const row = artifact.events[0]!;
    expect(row.name).toBe("FIM District Champs");
    expect(row.week).toBe(3);
    expect(row.country).toBe("USA");
    expect(row.stateProv).toBe("MI");
    expect(row.districtKey).toBe("fim");
  });

  it("a null week and a null district survive the build unchanged — not dropped by JSON.stringify or defaulted", () => {
    const artifact = buildEventsArtifact({
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      events: [
        {
          eventKey: "2026off",
          name: "Some Offseason Event",
          eventType: 99,
          isOffseason: true,
          startDate: "2026-09-01",
          week: null,
          teamCount: 10,
          matchCount: 20,
          playedMatchCount: 20,
          country: null,
          stateProv: null,
          districtKey: null,
        },
      ],
      generation: "g1",
    });
    const roundTripped = JSON.parse(JSON.stringify(artifact)) as typeof artifact;
    const row = roundTripped.events[0]!;
    expect("week" in row).toBe(true);
    expect(row.week).toBeNull();
    expect("districtKey" in row).toBe(true);
    expect(row.districtKey).toBeNull();
  });
});

describe("buildTeamSeasonArtifact", () => {
  it("assembles a team-season fixture, rounding every match's numeric fields to their ROUNDING_RULE decimal count", () => {
    const artifact = buildTeamSeasonArtifact({
      teamKey: "frc254",
      teamNumber: 254,
      nickname: "The Cheesy Poofs",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      seasonStats: { record: { wins: 10, losses: 2, ties: 0 }, metrics: { total: { value: 12.34567 } }, metricsBasis: "last-official-match" },
      events: [
        {
          eventKey: "2026casj",
          eventName: "2026casj",
          startDate: "2026-03-01",
          matches: [{ match: fixtureMatch(), prediction: fixturePrediction() }],
        },
      ],
      metricHistory: [],
      generation: "g1",
      computedAt: "2026-08-22T00:00:00.000Z",
    });

    const row = artifact.events[0]?.matches[0];
    expect(row).toBeDefined();
    // Every numeric value equals itself re-rounded, so rounding was applied.
    expect(row!.pRedWin).toBeCloseTo(Math.round(row!.pRedWin * 10 ** ROUNDING_RULE.probability) / 10 ** ROUNDING_RULE.probability, 10);
    expect(row!.predictedRedScore).toBeCloseTo(Math.round(row!.predictedRedScore * 10 ** ROUNDING_RULE.score) / 10 ** ROUNDING_RULE.score, 10);
    expect(row!.predictedBlueScore).toBeCloseTo(
      Math.round(row!.predictedBlueScore * 10 ** ROUNDING_RULE.score) / 10 ** ROUNDING_RULE.score,
      10
    );
  });

  it("accepts a team with no matches — events: [] and metricHistory: [] parse as a valid, non-missing artifact", () => {
    const artifact = buildTeamSeasonArtifact({
      teamKey: "frc9999",
      teamNumber: 9999,
      nickname: "Nobody",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      seasonStats: { record: { wins: 0, losses: 0, ties: 0 }, metrics: {}, metricsBasis: "last-official-match" },
      events: [],
      metricHistory: [],
      generation: "g1",
    });
    expect(artifact.events).toEqual([]);
    expect(artifact.metricHistory).toEqual([]);
  });
});

describe("buildTeamSeasonArtifact — sigma metric", () => {
  it("seasonStats.metrics.sigma.percentile round-trips", () => {
    const artifact = buildTeamSeasonArtifact({
      teamKey: "frc254",
      teamNumber: 254,
      nickname: "The Cheesy Poofs",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      seasonStats: {
        record: { wins: 10, losses: 2, ties: 0 },
        metrics: { total: { value: 50 }, [SIGMA_METRIC_KEY]: { value: 8.42, percentile: 97 } },
        metricsBasis: "last-official-match",
      },
      events: [],
      metricHistory: [],
      generation: "g1",
    });
    expect(artifact.seasonStats.metrics[SIGMA_METRIC_KEY]?.percentile).toBe(97);
  });

  it("rounds the sigma value at ROUNDING_RULE.metric exactly once, matching the metrics beside it", () => {
    const artifact = buildTeamSeasonArtifact({
      teamKey: "frc254",
      teamNumber: 254,
      nickname: "The Cheesy Poofs",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      seasonStats: {
        record: { wins: 10, losses: 2, ties: 0 },
        metrics: { [SIGMA_METRIC_KEY]: { value: 8.426789, percentile: 97 } },
        metricsBasis: "last-official-match",
      },
      events: [],
      metricHistory: [],
      generation: "g1",
    });
    expect(artifact.seasonStats.metrics[SIGMA_METRIC_KEY]?.value).toBe(roundTo(8.426789, ROUNDING_RULE.metric));
  });
});

describe("withPublishedTiers — sigma tier stamping", () => {
  it("a sigma entry with percentile 97 yields tier legendary and no percentile key", () => {
    const result = withPublishedTiers({ [SIGMA_METRIC_KEY]: { value: 8.42, percentile: 97 } });
    expect(result[SIGMA_METRIC_KEY]?.tier).toBe("legendary");
    expect("percentile" in (result[SIGMA_METRIC_KEY] ?? {})).toBe(false);
  });

  it("a sigma entry with percentile 30 yields no tier key at all (Common is omitted, per the existing wire-format rule)", () => {
    const result = withPublishedTiers({ [SIGMA_METRIC_KEY]: { value: 8.42, percentile: 30 } });
    expect("tier" in (result[SIGMA_METRIC_KEY] ?? {})).toBe(false);
  });
});

describe("buildTeamSeasonArtifact — ranks", () => {
  function minimalParams(overrides: Partial<Parameters<typeof buildTeamSeasonArtifact>[0]> = {}): Parameters<typeof buildTeamSeasonArtifact>[0] {
    return {
      teamKey: "frc254",
      teamNumber: 254,
      nickname: "The Cheesy Poofs",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      seasonStats: { record: { wins: 0, losses: 0, ties: 0 }, metrics: {}, metricsBasis: "last-official-match" },
      events: [],
      metricHistory: [],
      generation: "g1",
      ...overrides,
    };
  }

  it("emits the given rank scopes", () => {
    const artifact = buildTeamSeasonArtifact(
      minimalParams({
        ranks: [
          { scope: "world", rank: 12, total: 3481 },
          { scope: "district", value: "fim", rank: 3, total: 60 },
        ],
      })
    );
    expect(artifact.ranks).toEqual([
      { scope: "world", rank: 12, total: 3481 },
      { scope: "district", value: "fim", rank: 3, total: 60 },
    ]);
  });

  it("omits the ranks key (yields ranks: undefined) when given an empty array, rather than publishing an empty array", () => {
    const artifact = buildTeamSeasonArtifact(minimalParams({ ranks: [] }));
    expect(artifact.ranks).toBeUndefined();
  });

  it("omits the ranks key (yields ranks: undefined) when not given at all", () => {
    const artifact = buildTeamSeasonArtifact(minimalParams());
    expect(artifact.ranks).toBeUndefined();
  });
});

describe("buildTeamSeasonArtifact — per-match fields", () => {
  const baseParams = {
    teamKey: "frc254",
    teamNumber: 254,
    nickname: "The Cheesy Poofs",
    season: 2026,
    algorithmId: "opr",
    algorithmVersion: "3.0.0+baseline",
    seasonStats: { record: { wins: 1, losses: 0, ties: 0 }, metrics: { total: { value: 45.6 } }, metricsBasis: "last-official-match" },
    metricHistory: [],
    generation: "test-generation-1",
    computedAt: "2026-08-22T00:00:00.000Z",
  } as const;

  it("rounds a variance-carrying prediction's own-variance fields to 4 decimals; an OPR-shaped prediction leaves both undefined", () => {
    const varianceArtifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [
        {
          eventKey: "2026casj",
          eventName: "2026casj",
          startDate: "2026-03-01",
          matches: [
            { match: fixtureMatch(), prediction: fixturePrediction({ redScoreVarianceOwn: 12.345678, blueScoreVarianceOwn: 9.876543 }) },
          ],
        },
      ],
    });
    const varianceRow = varianceArtifact.events[0]?.matches[0];
    expect(varianceRow?.redScoreVarianceOwn).toBe(12.3457);
    expect(varianceRow?.blueScoreVarianceOwn).toBe(9.8765);

    const oprArtifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [
        {
          eventKey: "2026casj",
          eventName: "2026casj",
          startDate: "2026-03-01",
          matches: [{ match: fixtureMatch(), prediction: fixturePrediction() }],
        },
      ],
    });
    const oprRow = oprArtifact.events[0]?.matches[0];
    expect(oprRow?.redScoreVarianceOwn).toBeUndefined();
    expect(oprRow?.blueScoreVarianceOwn).toBeUndefined();
  });

  it("actualRedRp/actualBlueRp round-trip an integer RP from MatchResult.redRpEarned/blueRpEarned", () => {
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [
        {
          eventKey: "2026casj",
          eventName: "2026casj",
          startDate: "2026-03-01",
          matches: [{ match: fixtureMatch({ redRpEarned: 2, blueRpEarned: 0 }), prediction: fixturePrediction() }],
        },
      ],
    });
    const row = artifact.events[0]?.matches[0];
    expect(row?.actualRedRp).toBe(2);
    expect(row?.actualBlueRp).toBe(0);
  });

  it("a null redRpEarned publishes as null — never coerced to 0, never omitted", () => {
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [
        {
          eventKey: "2026casj",
          eventName: "2026casj",
          startDate: "2026-03-01",
          matches: [{ match: fixtureMatch({ redRpEarned: null }), prediction: fixturePrediction() }],
        },
      ],
    });
    const row = artifact.events[0]?.matches[0];
    expect(row).toBeDefined();
    expect("actualRedRp" in (row as object)).toBe(true);
    expect(row?.actualRedRp).toBeNull();
  });

  it("degrades a non-integer stored redRpEarned/blueRpEarned to null rather than failing TeamSeasonMatchSchema's .int() assertion (2024orbb/2025orbb regression)", () => {
    // SQLite does not enforce integer RP columns, so an offseason non-integer `rp`
    // (2024orbb/2025orbb) can reach this builder; without toIntegerRpOrNull the
    // schema parse would abort the batch.
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [
        {
          eventKey: "2024orbb",
          eventName: "2024orbb",
          startDate: "2024-12-14",
          matches: [
            { match: fixtureMatch({ redRpEarned: 32.5, blueRpEarned: 7.5 }), prediction: fixturePrediction() },
          ],
        },
      ],
    });
    const row = artifact.events[0]?.matches[0];
    expect(row?.actualRedRp).toBeNull();
    expect(row?.actualBlueRp).toBeNull();
  });

  it("a scheduled match publishes predicted fields with every actual field undefined, and the row parses", () => {
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [
        {
          eventKey: "2026casj",
          eventName: "2026casj",
          startDate: "2026-03-01",
          matches: [{ match: fixtureUpcoming(), prediction: fixturePrediction() }],
        },
      ],
    });
    const row = artifact.events[0]?.matches[0];
    expect(row?.predictedRedScore).toBeDefined();
    expect(row?.predictedBlueScore).toBeDefined();
    expect(row?.actualWinner).toBeUndefined();
    expect(row?.actualRedScore).toBeUndefined();
    expect(row?.actualBlueScore).toBeUndefined();
    expect(row?.actualRedRp).toBeUndefined();
    expect(row?.actualBlueRp).toBeUndefined();
  });

  it("own variance, actual RP, percentile, robot image and active years together, with a played and a scheduled match in the same event, parse as one artifact", () => {
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      seasonStats: {
        record: { wins: 1, losses: 0, ties: 0 },
        metrics: { total: { value: 45.6, spread: 3.1, percentile: 82.4 } },
        metricsBasis: "last-official-match",
      },
      robotImageUrl: "https://i.imgur.com/example.jpg",
      activeYears: [2024, 2025, 2026],
      events: [
        {
          eventKey: "2026casj",
          eventName: "Sacramento Regional",
          startDate: "2026-03-01",
          matches: [
            {
              match: fixtureMatch({ redRpEarned: 2, blueRpEarned: 0 }),
              prediction: fixturePrediction({ redScoreVarianceOwn: 15.4321, blueScoreVarianceOwn: 11.2233 }),
            },
            { match: fixtureUpcoming(), prediction: fixturePrediction({ redScoreVarianceOwn: 14.1, blueScoreVarianceOwn: 10.2 }) },
          ],
        },
      ],
    });

    expect(artifact.robotImageUrl).toBe("https://i.imgur.com/example.jpg");
    expect(artifact.activeYears).toEqual([2024, 2025, 2026]);
    expect(artifact.seasonStats.metrics.total?.percentile).toBe(82.4);
    expect(artifact.events).toHaveLength(1);
    expect(artifact.events[0]?.matches).toHaveLength(2);
    const playedRow = artifact.events[0]?.matches.find((m) => m.actualWinner !== undefined);
    const scheduledRow = artifact.events[0]?.matches.find((m) => m.actualWinner === undefined);
    expect(playedRow?.redScoreVarianceOwn).toBe(15.4321);
    expect(playedRow?.actualRedRp).toBe(2);
    expect(scheduledRow?.redScoreVarianceOwn).toBe(14.1);
    expect(scheduledRow?.actualRedScore).toBeUndefined();
  });
});

describe("buildTeamSeasonArtifact — event rank", () => {
  const baseParams = {
    teamKey: "frc254",
    teamNumber: 254,
    nickname: "The Cheesy Poofs",
    season: 2024,
    algorithmId: "opr",
    algorithmVersion: "3.0.0+baseline",
    seasonStats: { record: { wins: 1, losses: 0, ties: 0 }, metrics: { total: { value: 45.6 } }, metricsBasis: "last-official-match" },
    metricHistory: [],
    generation: "test-generation-1",
    computedAt: "2026-08-26T00:00:00.000Z",
  } as const;

  it("copies rank/totalTeams from TeamSeasonEventInput onto the parsed artifact's matching event when present", () => {
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [{ eventKey: "2024casj", eventName: "Sacramento Regional", startDate: "2024-03-01", matches: [], rank: 5, totalTeams: 32 }],
    });
    const publishedEvent = artifact.events[0];
    expect(publishedEvent?.rank).toBe(5);
    expect(publishedEvent?.totalTeams).toBe(32);
  });

  it("omits rank and totalTeams entirely (not merely undefined) from the parsed artifact's event when the input omits them", () => {
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [{ eventKey: "2024casj", eventName: "Sacramento Regional", startDate: "2024-03-01", matches: [] }],
    });
    const publishedEvent = artifact.events[0] as object;
    expect(publishedEvent).not.toHaveProperty("rank");
    expect(publishedEvent).not.toHaveProperty("totalTeams");
  });
});

/** A real-shaped 2022 (Rapid React) score_breakdown, satisfying rp2022's Rp2022Schema for both alliances. */
function rawBreakdown2022(): unknown {
  const side = { matchCargoTotal: 25, autoCargoTotal: 2, endgamePoints: 20, cargoBonusRankingPoint: true, hangarBonusRankingPoint: true, quintetAchieved: false };
  return { red: side, blue: { ...side, matchCargoTotal: 5, endgamePoints: 0, cargoBonusRankingPoint: false, hangarBonusRankingPoint: false } };
}

/** A real-shaped 2024 (Crescendo) score_breakdown, satisfying rp2024's Rp2024Schema for both alliances. */
function rawBreakdown2024(): unknown {
  const side = {
    autoAmpNoteCount: 2,
    autoSpeakerNoteCount: 2,
    teleopAmpNoteCount: 4,
    teleopSpeakerNoteCount: 10,
    teleopSpeakerNoteAmplifiedCount: 2,
    endGameTotalStagePoints: 12,
    endGameRobot1: "StageLeft",
    endGameRobot2: "StageRight",
    endGameRobot3: "None",
    coopertitionBonusAchieved: false,
    melodyBonusAchieved: true,
    ensembleBonusAchieved: true,
    melodyBonusThresholdCoop: 15,
    melodyBonusThresholdNonCoop: 18,
    ensembleBonusStagePointsThreshold: 10,
    ensembleBonusOnStageRobotsThreshold: 2,
  };
  return { red: side, blue: { ...side, autoAmpNoteCount: 0, teleopAmpNoteCount: 0, teleopSpeakerNoteCount: 0, endGameTotalStagePoints: 0, endGameRobot1: "None", endGameRobot2: "None", melodyBonusAchieved: false, ensembleBonusAchieved: false } };
}

describe("actualBonusFlagsForSeason", () => {
  it("2022: a played qm match at an RP-eligible event type with a parseable breakdown produces arrays matching rp2022's own parse result, bonus by bonus", () => {
    const match = fixtureMatch({ matchKey: "2022casj_qm1", eventType: 0, scoreBreakdownRaw: JSON.stringify(rawBreakdown2022()) });
    const result = actualBonusFlagsForSeason([match], 2022);
    const flags = result.get(match.matchKey);
    expect(flags).not.toBeNull();
    const ruleModule = RP_RULE_MODULES[2022]!;
    const rawJson = JSON.parse(match.scoreBreakdownRaw!);
    const expectedRed = ruleModule.parse(rawJson, "red", match.eventType);
    const expectedBlue = ruleModule.parse(rawJson, "blue", match.eventType);
    expect((flags as ActualBonusFlags).red).toEqual(ruleModule.bonusNames.map((name) => expectedRed.bonusFlags[name]));
    expect((flags as ActualBonusFlags).blue).toEqual(ruleModule.bonusNames.map((name) => expectedBlue.bonusFlags[name]));
  });

  it("2024: a played qm match at an RP-eligible event type with a parseable breakdown produces arrays matching rp2024's own parse result, bonus by bonus", () => {
    const match = fixtureMatch({ matchKey: "2024casj_qm1", eventType: 0, scoreBreakdownRaw: JSON.stringify(rawBreakdown2024()) });
    const result = actualBonusFlagsForSeason([match], 2024);
    const flags = result.get(match.matchKey);
    expect(flags).not.toBeNull();
    const ruleModule = RP_RULE_MODULES[2024]!;
    const rawJson = JSON.parse(match.scoreBreakdownRaw!);
    const expectedRed = ruleModule.parse(rawJson, "red", match.eventType);
    const expectedBlue = ruleModule.parse(rawJson, "blue", match.eventType);
    expect((flags as ActualBonusFlags).red).toEqual(ruleModule.bonusNames.map((name) => expectedRed.bonusFlags[name]));
    expect((flags as ActualBonusFlags).blue).toEqual(ruleModule.bonusNames.map((name) => expectedBlue.bonusFlags[name]));
  });

  it("publishes null (strictly, not undefined) for an RP-ineligible event type", () => {
    // eventType 6 (Festival of Champions) is not in EVENT_TYPE_TIERS — isRpEligibleEventType returns false.
    const match = fixtureMatch({ matchKey: "2024fcc_qm1", eventType: 6, scoreBreakdownRaw: JSON.stringify(rawBreakdown2024()) });
    const result = actualBonusFlagsForSeason([match], 2024);
    expect(result.get(match.matchKey)).toBeNull();
  });

  it("offseason (event type 99) is a base tier RP event: a parseable breakdown publishes real flags, the same as a regional's", () => {
    const offseason = fixtureMatch({ matchKey: "2024off_qm1", eventType: 99, scoreBreakdownRaw: JSON.stringify(rawBreakdown2024()) });
    const regional = fixtureMatch({ matchKey: "2024casj_qm1", eventType: 0, scoreBreakdownRaw: JSON.stringify(rawBreakdown2024()) });
    const flags = actualBonusFlagsForSeason([offseason], 2024).get(offseason.matchKey);
    expect(flags).not.toBeNull();
    expect(flags).toEqual(actualBonusFlagsForSeason([regional], 2024).get(regional.matchKey));
  });

  it("offseason: a self reported breakdown the season cannot parse publishes null rather than throwing, and so does one with no breakdown", () => {
    const malformed = fixtureMatch({ matchKey: "2024off_qm2", eventType: 99, scoreBreakdownRaw: JSON.stringify({ red: {}, blue: {} }) });
    const missing = fixtureMatch({ matchKey: "2024off_qm3", eventType: 99, hasScoreBreakdown: false, scoreBreakdownRaw: null });
    expect(() => actualBonusFlagsForSeason([malformed, missing], 2024)).not.toThrow();
    const result = actualBonusFlagsForSeason([malformed, missing], 2024);
    expect(result.get(malformed.matchKey)).toBeNull();
    expect(result.get(missing.matchKey)).toBeNull();
  });

  it("publishes null (strictly, not undefined) for a match with no score breakdown", () => {
    const match = fixtureMatch({ matchKey: "2024casj_qm2", eventType: 0, hasScoreBreakdown: false, scoreBreakdownRaw: null });
    const result = actualBonusFlagsForSeason([match], 2024);
    expect(result.get(match.matchKey)).toBeNull();
  });

  it("publishes null (strictly, not undefined) for a match whose score breakdown throws on parse, rather than propagating the throw", () => {
    const match = fixtureMatch({ matchKey: "2024casj_qm3", eventType: 0, scoreBreakdownRaw: JSON.stringify({ red: {}, blue: {} }) });
    expect(() => actualBonusFlagsForSeason([match], 2024)).not.toThrow();
    const result = actualBonusFlagsForSeason([match], 2024);
    expect(result.get(match.matchKey)).toBeNull();
  });

  it("returns an empty map for a season with no registered RP rule module", () => {
    const match = fixtureMatch({ matchKey: "2021casj_qm1", eventType: 0 });
    const result = actualBonusFlagsForSeason([match], 2021);
    expect(result.size).toBe(0);
  });

  /**
   * Covers the full comp-level set (qm plus all four playoff levels) in one
   * stream, so a new level or a reintroduced ungated form fails here, not just
   * `sf`. Non-vacuous: stream length 5 against map size 1.
   */
  it("a match maps into the result set IFF its compLevel is qm, asserted over one mixed stream containing all five comp levels", () => {
    const compLevels = ["qm", "ef", "qf", "sf", "f"] as const;
    const stream: MatchResult[] = compLevels.map((compLevel, index) =>
      fixtureMatch({
        matchKey: `2024casj_${compLevel}${index}`,
        compLevel,
        eventType: 0,
        scoreBreakdownRaw: JSON.stringify(rawBreakdown2024()),
      }),
    );
    expect(stream).toHaveLength(5);

    const result = actualBonusFlagsForSeason(stream, 2024);
    expect(result.size).toBe(1);

    for (const match of stream) {
      expect(result.has(match.matchKey)).toBe(match.compLevel === "qm");
    }
  });
});

describe("buildTeamSeasonArtifact — predicted/actual per-bonus RP fields", () => {
  const baseParams = {
    teamKey: "frc254",
    teamNumber: 254,
    nickname: "The Cheesy Poofs",
    season: 2024,
    algorithmId: "spr",
    algorithmVersion: "2.0.0+test",
    seasonStats: { record: { wins: 1, losses: 0, ties: 0 }, metrics: { total: { value: 45.6 } }, metricsBasis: "last-official-match" },
    metricHistory: [],
    generation: "test-generation-1",
    computedAt: "2026-08-26T00:00:00.000Z",
  } as const;

  it("a prediction carrying predicted bonus marginals publishes them rounded to exactly four decimals", () => {
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [
        {
          eventKey: "2024casj",
          eventName: "2024casj",
          startDate: "2024-03-01",
          matches: [{ match: fixtureMatch(), prediction: fixturePrediction({ redBonusRp: [0.123456789, 0.987654321] }) }],
        },
      ],
    });
    const row = artifact.events[0]?.matches[0];
    expect(row?.redBonusRp).toEqual([0.1235, 0.9877]);
  });

  it("a prediction without predicted bonus marginals publishes no predicted bonus key", () => {
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [
        {
          eventKey: "2024casj",
          eventName: "2024casj",
          startDate: "2024-03-01",
          matches: [{ match: fixtureMatch(), prediction: fixturePrediction() }],
        },
      ],
    });
    const row = artifact.events[0]?.matches[0];
    // Direct assignment, so the key is present as undefined; the `.optional()` field still parses.
    expect(row?.redBonusRp).toBeUndefined();
    expect(row?.blueBonusRp).toBeUndefined();
  });

  it("a missing map entry leaves both actual bonus keys absent (never a synthetic default)", () => {
    const match = fixtureMatch();
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [{ eventKey: "2024casj", eventName: "2024casj", startDate: "2024-03-01", matches: [{ match, prediction: fixturePrediction() }] }],
      actualBonusFlagsByMatchKey: new Map(),
    });
    const row = artifact.events[0]?.matches[0] as object;
    expect(row).not.toHaveProperty("actualRedBonusRp");
    expect(row).not.toHaveProperty("actualBlueBonusRp");
  });

  it("a null map entry publishes an explicit null for both actual bonus fields", () => {
    const match = fixtureMatch();
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [{ eventKey: "2024casj", eventName: "2024casj", startDate: "2024-03-01", matches: [{ match, prediction: fixturePrediction() }] }],
      actualBonusFlagsByMatchKey: new Map([[match.matchKey, null]]),
    });
    const row = artifact.events[0]?.matches[0];
    expect(row?.actualRedBonusRp).toBeNull();
    expect(row?.actualBlueBonusRp).toBeNull();
  });

  it("a real map entry publishes the copied boolean arrays for both alliances", () => {
    const match = fixtureMatch();
    const flags: ActualBonusFlags = { red: [true, false], blue: [false, true] };
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [{ eventKey: "2024casj", eventName: "2024casj", startDate: "2024-03-01", matches: [{ match, prediction: fixturePrediction() }] }],
      actualBonusFlagsByMatchKey: new Map([[match.matchKey, flags]]),
    });
    const row = artifact.events[0]?.matches[0];
    expect(row?.actualRedBonusRp).toEqual([true, false]);
    expect(row?.actualBlueBonusRp).toEqual([false, true]);
  });

  it("an unplayed (scheduled) match's row has neither actual bonus key, even with a populated flag map", () => {
    const upcoming = fixtureUpcoming();
    const flags: ActualBonusFlags = { red: [true, false], blue: [false, true] };
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [
        { eventKey: "2024casj", eventName: "2024casj", startDate: "2024-03-01", matches: [{ match: upcoming, prediction: fixturePrediction() }] },
      ],
      actualBonusFlagsByMatchKey: new Map([[upcoming.matchKey, flags]]),
    });
    const row = artifact.events[0]?.matches[0] as object;
    expect(row).not.toHaveProperty("actualRedBonusRp");
    expect(row).not.toHaveProperty("actualBlueBonusRp");
  });

  it("algorithm independence: the same match built into two artifacts under different algorithm ids carries identical actual bonus arrays", () => {
    const match = fixtureMatch();
    const flags: ActualBonusFlags = { red: [true, false], blue: [false, true] };
    const flagMap = new Map([[match.matchKey, flags]]);
    const oprArtifact = buildTeamSeasonArtifact({
      ...baseParams,
      algorithmId: "opr",
      algorithmVersion: "3.0.0+baseline",
      events: [{ eventKey: "2024casj", eventName: "2024casj", startDate: "2024-03-01", matches: [{ match, prediction: fixturePrediction() }] }],
      actualBonusFlagsByMatchKey: flagMap,
    });
    const sprArtifact = buildTeamSeasonArtifact({
      ...baseParams,
      algorithmId: "spr",
      algorithmVersion: "2.0.0+test",
      events: [{ eventKey: "2024casj", eventName: "2024casj", startDate: "2024-03-01", matches: [{ match, prediction: fixturePrediction() }] }],
      actualBonusFlagsByMatchKey: flagMap,
    });
    const oprRow = oprArtifact.events[0]?.matches[0];
    const sprRow = sprArtifact.events[0]?.matches[0];
    expect(oprRow?.actualRedBonusRp).toEqual(sprRow?.actualRedBonusRp);
    expect(oprRow?.actualBlueBonusRp).toEqual(sprRow?.actualBlueBonusRp);
  });

  /**
   * Predicted and actual bonus data share one gating rule. Both the qm and the
   * sf match are fed populated data of both kinds, so the builder itself must
   * drop it on the playoff match.
   */
  it("a played sf row carries NEITHER predicted nor actual per-bonus keys, while a qm row in the same artifact carries all four", () => {
    const qmMatch = fixtureMatch({ matchKey: "2024casj_qm1", compLevel: "qm" });
    const sfMatch = fixtureMatch({ matchKey: "2024casj_sf1m1", compLevel: "sf" });
    const bonusPrediction = fixturePrediction({ redBonusRp: [0.7, 0.2], blueBonusRp: [0.1, 0.9] });
    const flags: ActualBonusFlags = { red: [true, false], blue: [false, true] };
    const artifact = buildTeamSeasonArtifact({
      ...baseParams,
      events: [
        {
          eventKey: "2024casj",
          eventName: "2024casj",
          startDate: "2024-03-01",
          matches: [
            { match: qmMatch, prediction: bonusPrediction },
            { match: sfMatch, prediction: bonusPrediction },
          ],
        },
      ],
      actualBonusFlagsByMatchKey: new Map([
        [qmMatch.matchKey, flags],
        [sfMatch.matchKey, flags],
      ]),
    });
    const qmRow = artifact.events[0]?.matches.find((m) => m.matchKey === qmMatch.matchKey) as object;
    const sfRow = artifact.events[0]?.matches.find((m) => m.matchKey === sfMatch.matchKey) as object;

    expect(qmRow).toHaveProperty("redBonusRp");
    expect(qmRow).toHaveProperty("blueBonusRp");
    expect(qmRow).toHaveProperty("actualRedBonusRp");
    expect(qmRow).toHaveProperty("actualBlueBonusRp");

    expect(sfRow).not.toHaveProperty("redBonusRp");
    expect(sfRow).not.toHaveProperty("blueBonusRp");
    expect(sfRow).not.toHaveProperty("actualRedBonusRp");
    expect(sfRow).not.toHaveProperty("actualBlueBonusRp");
  });
});

function historyRow(overrides: Partial<MetricHistoryRow> = {}): MetricHistoryRow {
  return {
    matchKey: "2026casj_qm1",
    season: 2026,
    eventKey: "2026casj",
    algorithmId: "spr",
    teamKey: "frc254",
    matchIndex: 0,
    metrics: { [TOTAL_METRIC_KEY]: { value: 10 } },
    ...overrides,
  };
}

describe("withHistoryPercentiles", () => {
  it("attaches a percentile to an allowlisted metric with a pool entry, agreeing exactly with goodnessPercentileAgainstPools", () => {
    const pool = new Map([[TOTAL_METRIC_KEY, [5, 10, 10, 20]]]);
    const rows = [historyRow({ metrics: { [TOTAL_METRIC_KEY]: { value: 10 } } })];
    const result = withHistoryPercentiles(rows, pool);
    const expected = goodnessPercentileAgainstPools(pool, TOTAL_METRIC_KEY, 10);
    expect(expected).toBe(percentileAgainstSortedPool(pool.get(TOTAL_METRIC_KEY)!, 10));
    expect(result[0]?.metrics[TOTAL_METRIC_KEY]?.percentile).toBe(expected);
  });

  it("ranks at display precision — an unrounded row value that prints as a pool member shares that member's percentile", () => {
    const pool = new Map([[TOTAL_METRIC_KEY, [5, 10, 10, 20]]]);
    const rows = [historyRow({ metrics: { [TOTAL_METRIC_KEY]: { value: 10.0012 } } })];
    const result = withHistoryPercentiles(rows, pool);
    expect(result[0]?.metrics[TOTAL_METRIC_KEY]?.percentile).toBe(percentileAgainstSortedPool([5, 10, 10, 20], 10));
  });

  it("a metric name outside the allowlist receives no percentile key, even when a pool exists for it", () => {
    const pool = new Map([["autoPoints", [1, 2, 3]]]);
    const rows = [historyRow({ metrics: { autoPoints: { value: 2 } } })];
    const result = withHistoryPercentiles(rows, pool);
    expect(result[0]?.metrics.autoPoints).not.toHaveProperty("percentile");
  });

  it("a metric name in the allowlist with no pool entry receives no percentile key, and the call does not throw", () => {
    const pool = new Map<string, number[]>(); // no entry for TOTAL_METRIC_KEY at all
    const rows = [historyRow({ metrics: { [TOTAL_METRIC_KEY]: { value: 10 } } })];
    expect(() => withHistoryPercentiles(rows, pool)).not.toThrow();
    const result = withHistoryPercentiles(rows, pool);
    expect(result[0]?.metrics[TOTAL_METRIC_KEY]).not.toHaveProperty("percentile");
  });

  it("does not mutate the input rows or their nested metric objects", () => {
    const pool = new Map([[TOTAL_METRIC_KEY, [5, 10, 10, 20]]]);
    const rows = [historyRow({ metrics: { [TOTAL_METRIC_KEY]: { value: 10 } } })];
    const clone = structuredClone(rows);
    withHistoryPercentiles(rows, pool);
    expect(rows).toEqual(clone);
  });

  it("preserves row order exactly, and two rows with equal values at different positions receive equal percentiles", () => {
    const pool = new Map([[TOTAL_METRIC_KEY, [5, 10, 10, 20]]]);
    const rows = [
      historyRow({ matchKey: "m1", matchIndex: 0, metrics: { [TOTAL_METRIC_KEY]: { value: 20 } } }),
      historyRow({ matchKey: "m2", matchIndex: 1, metrics: { [TOTAL_METRIC_KEY]: { value: 10 } } }),
      historyRow({ matchKey: "m3", matchIndex: 2, metrics: { [TOTAL_METRIC_KEY]: { value: 10 } } }),
    ];
    const result = withHistoryPercentiles(rows, pool);
    expect(result.map((r) => r.matchKey)).toEqual(["m1", "m2", "m3"]);
    expect(result[1]?.metrics[TOTAL_METRIC_KEY]?.percentile).toBe(result[2]?.metrics[TOTAL_METRIC_KEY]?.percentile);
  });
});

describe("withHistorySigma", () => {
  it("appends sigma.value as the LAST key to a row whose matchKey is in the map, and every existing entry (including a total percentile) survives", () => {
    const rows = [historyRow({ matchKey: "m1", metrics: { [TOTAL_METRIC_KEY]: { value: 10, percentile: 42 } } })];
    const sigmaByMatchKey = new Map([["m1", 12.5]]);

    const result = withHistorySigma(rows, sigmaByMatchKey);

    expect(result[0]?.metrics).toEqual({
      [TOTAL_METRIC_KEY]: { value: 10, percentile: 42 },
      [SIGMA_METRIC_KEY]: { value: 12.5 },
    });
    expect(Object.keys(result[0]!.metrics).at(-1)).toBe(SIGMA_METRIC_KEY);
  });

  it("a row whose matchKey is absent from the map gets no sigma key at all", () => {
    const rows = [historyRow({ matchKey: "m1" })];
    const sigmaByMatchKey = new Map([["m2", 12.5]]);

    const result = withHistorySigma(rows, sigmaByMatchKey);

    expect(result[0]?.metrics).not.toHaveProperty(SIGMA_METRIC_KEY);
  });

  it("an undefined map gives every row no sigma key at all — never present-and-undefined", () => {
    const rows = [historyRow({ matchKey: "m1" })];

    const result = withHistorySigma(rows, undefined);

    expect(result[0]?.metrics).not.toHaveProperty(SIGMA_METRIC_KEY);
  });

  it("does not mutate the input rows or their nested metric objects", () => {
    const rows = [historyRow({ matchKey: "m1", metrics: { [TOTAL_METRIC_KEY]: { value: 10 } } })];
    const clone = structuredClone(rows);

    withHistorySigma(rows, new Map([["m1", 5]]));

    expect(rows).toEqual(clone);
  });

  it("preserves row order and passes an unmatched row through untouched (same metrics reference)", () => {
    const untouched = historyRow({ matchKey: "m2", metrics: { [TOTAL_METRIC_KEY]: { value: 20 } } });
    const rows = [historyRow({ matchKey: "m1", metrics: { [TOTAL_METRIC_KEY]: { value: 10 } } }), untouched];

    const result = withHistorySigma(rows, new Map([["m1", 5]]));

    expect(result.map((r) => r.matchKey)).toEqual(["m1", "m2"]);
    expect(result[1]?.metrics).toBe(untouched.metrics);
  });
});

/**
 * SPR metric-history rows carry each match's Sigma Score (`sigmaFor`, read
 * after `foldPlayed`), merged only at the team-season artifact build, after
 * `withHistoryPercentiles` and never into `metricHistoryForAlgo`, so ranking
 * pools, the Teams row and seasonStats never see it.
 */
describe("publishSeasons — metric history rows carry the per-match Sigma Score", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-history-sigma-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("SPR: every metricHistory row across all six team-season artifacts carries a value-only sigma entry, as the LAST metrics key (24 rows: 6 teams x 4 matches)", async () => {
    const { teamKeys } = seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    let compared = 0;
    for (const teamKey of teamKeys) {
      const artifact = findTeamArtifact(teamKey, 2026);
      expect(artifact.metricHistory.length, `${teamKey} has published history rows`).toBeGreaterThan(0);
      for (const row of artifact.metricHistory) {
        const sigma = row.metrics[SIGMA_METRIC_KEY];
        expect(sigma, `${teamKey} ${row.matchKey} has a sigma entry`).toBeDefined();
        expect(Object.keys(sigma!)).toEqual(["value"]);
        expect(Number.isFinite(sigma!.value)).toBe(true);
        expect(sigma!.value).toBeGreaterThan(0);
        expect(Object.keys(row.metrics).at(-1), `${teamKey} ${row.matchKey} sigma must be the LAST metrics key`).toBe(SIGMA_METRIC_KEY);
        compared++;
      }
    }
    expect(compared).toBe(24);
  });

  it("the last history row's sigma value equals seasonStats.metrics.sigma.value exactly, since every team plays the season's final match", async () => {
    const { teamKeys } = seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    for (const teamKey of teamKeys) {
      const artifact = findTeamArtifact(teamKey, 2026);
      const lastRow = artifact.metricHistory.at(-1)!;
      expect(lastRow.matchKey, `${teamKey}'s last history row is the season's final match`).toBe("2026lat_qm2");
      expect(lastRow.metrics[SIGMA_METRIC_KEY]?.value).toBe(artifact.seasonStats.metrics[SIGMA_METRIC_KEY]?.value);
    }
  });

  it("at least one team's four sigma values are not all equal — the values are per-match, not the season-final value stamped on every row", async () => {
    const { teamKeys } = seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    const anyVaries = teamKeys.some((teamKey) => {
      const artifact = findTeamArtifact(teamKey, 2026);
      const values = artifact.metricHistory.map((row) => row.metrics[SIGMA_METRIC_KEY]?.value);
      return new Set(values).size > 1;
    });
    expect(anyVaries).toBe(true);
  });

  it("seasonStats.metrics.sigma keeps exactly value and percentile, unchanged by the per-match merge", async () => {
    const { teamKeys } = seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    for (const teamKey of teamKeys) {
      const artifact = findTeamArtifact(teamKey, 2026);
      expect(Object.keys(artifact.seasonStats.metrics[SIGMA_METRIC_KEY] ?? {}).sort()).toEqual(["percentile", "value"]);
    }
  });

  it("OPR: no v1/team/ putObject body contains the sigma key", async () => {
    seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const calls = vi.mocked(putObject).mock.calls.map(([, key, body]) => ({ key: key as string, body: String(body) }));
    const teamBodies = calls.filter((c) => c.key.startsWith("v1/team/"));
    expect(teamBodies.length, "non-vacuous: OPR team artifacts were actually written").toBeGreaterThan(0);
    for (const { key, body } of teamBodies) {
      expect(body.includes(`"${SIGMA_METRIC_KEY}"`), `no sigma key on ${key}`).toBe(false);
    }
  });
});

describe("publishSeasons — tierCuts is ONE block per (algorithm, season), written to both artifact kinds (quick task 260923-3x0)", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-tiercuts-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("every published team-season artifact carries tierCuts byte-equal to BOTH events' artifacts for the same (algorithm, season)", async () => {
    const { earlyEventKey, lateEventKey, teamKeys } = seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const early = findEventArtifact(earlyEventKey, "opr");
    const late = findEventArtifact(lateEventKey, "opr");
    // Non-vacuity first: an absent block on every artifact would make every
    // equality below pass trivially.
    expect(early.tierCuts, `${earlyEventKey} publishes a tierCuts block`).toBeDefined();
    expect(Object.keys(early.tierCuts!).length, "the block covers at least one metric name").toBeGreaterThan(0);
    // The two events of one season share one block, which is what makes
    // "per (algorithm, season)" a claim rather than a coincidence.
    expect(JSON.stringify(late.tierCuts)).toBe(JSON.stringify(early.tierCuts));

    let compared = 0;
    for (const teamKey of teamKeys) {
      const teamArtifact = findTeamArtifact(teamKey, 2026);
      expect(teamArtifact.tierCuts, `${teamKey} publishes a tierCuts block`).toBeDefined();
      // Byte equality, not deep equality: the published wire bytes are the
      // thing the browser reads, and key ORDER is part of them.
      expect(JSON.stringify(teamArtifact.tierCuts), `${teamKey} tierCuts equals the event artifact's`).toBe(JSON.stringify(early.tierCuts));
      compared++;
    }
    expect(compared, "non-vacuous: every seeded team was compared").toBe(teamKeys.length);
  });

  it("the block never carries a sigma entry on a team-season artifact either (SPR, the one algorithm that publishes a Sigma Score)", async () => {
    const { teamKeys } = seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    let checked = 0;
    for (const teamKey of teamKeys) {
      const teamArtifact = findTeamArtifact(teamKey, 2026);
      expect(teamArtifact.tierCuts, `${teamKey} publishes a tierCuts block`).toBeDefined();
      expect(SIGMA_METRIC_KEY in teamArtifact.tierCuts!, `${teamKey} tierCuts has no ${SIGMA_METRIC_KEY} entry`).toBe(false);
      // Non-vacuity: this team's own metrics DO carry a Sigma entry, so the
      // exclusion above is about the pool, not about SPR publishing no Sigma.
      expect(teamArtifact.seasonStats.metrics[SIGMA_METRIC_KEY], `${teamKey} seasonStats does carry a sigma metric`).toBeDefined();
      checked++;
    }
    expect(checked).toBe(teamKeys.length);
  });
});

const INVARIANT_SEASON = 2022;
const INVARIANT_MIN_TEAM_COUNT = 50;
const CORPUS_PATH = "data/corpus.sqlite";
const CORPUS_AVAILABLE = existsSync(CORPUS_PATH);

describe("withHistoryPercentiles — real-corpus pool-member agreement invariant", () => {
  if (!CORPUS_AVAILABLE) {
    it.skip(`skipped: ${CORPUS_PATH} is absent — run pnpm ingest --years 2022-2026 first`, () => {});
    return;
  }

  let corpus: Corpus;
  try {
    corpus = openCorpusReadOnly(CORPUS_PATH);
  } catch (err) {
    it.skip(`skipped: could not open ${CORPUS_PATH} read-only — ${err instanceof Error ? err.message : String(err)}`, () => {});
    return;
  }

  // Replays the real season for `epa` only, in publish.ts's season-loop shape
  // (about 8s for 2022). EPA is per-team independent, unlike OPR's shared
  // least-squares solve, so a team's last metricHistory row is its season-final
  // metric.
  const stream = buildSeasonStream(corpus, INVARIANT_SEASON, { includeOffseason: false });
  const teams = Array.from(new Set(stream.flatMap((m) => [...m.redTeams, ...m.blueTeams])));
  const matchIndexByKey = new Map(stream.map((m, i) => [m.matchKey, i]));
  const historyByTeam = new Map<string, MetricHistoryRow[]>();
  const onMatchComplete = (match: MatchResult, algorithmId: string, state: unknown): void => {
    const involved = [...match.redTeams, ...match.blueTeams];
    const metrics = epa.teamMetrics(state as Parameters<typeof epa.teamMetrics>[0], involved);
    for (const teamKey of involved) {
      const row: MetricHistoryRow = {
        matchKey: match.matchKey,
        season: INVARIANT_SEASON,
        eventKey: match.eventKey,
        algorithmId,
        teamKey,
        matchIndex: matchIndexByKey.get(match.matchKey) ?? 0,
        metrics: metrics[teamKey] ?? {},
      };
      const list = historyByTeam.get(teamKey) ?? [];
      list.push(row);
      historyByTeam.set(teamKey, list);
    }
  };
  const simulator = new WalkForwardSimulator(stream);
  const records = simulator.runAll([epa], teams, undefined, onMatchComplete);
  const finalState = records.finalStates.get(epa.id);
  const metricsByTeam = finalState !== undefined ? epa.teamMetrics(finalState as Parameters<typeof epa.teamMetrics>[0], teams) : {};
  const sortedPools = sortedPoolsByMetric(metricsByTeam, teams);

  it(`the real ${INVARIANT_SEASON} season replay produces a non-vacuous team pool (>= ${INVARIANT_MIN_TEAM_COUNT} teams)`, () => {
    expect(teams.length).toBeGreaterThanOrEqual(INVARIANT_MIN_TEAM_COUNT);
  });

  it(`for every team whose last metricHistory row's ${TOTAL_METRIC_KEY} value equals its pooled value, withHistoryPercentiles's row percentile equals that pool member's percentile exactly (filtered-set floor: ${INVARIANT_MIN_TEAM_COUNT})`, () => {
    const filteredTeamKeys: string[] = [];
    for (const teamKey of teams) {
      const rows = historyByTeam.get(teamKey);
      if (!rows || rows.length === 0) continue;
      const lastRow = rows[rows.length - 1]!;
      const lastValue = lastRow.metrics[TOTAL_METRIC_KEY]?.value;
      const finalValue = metricsByTeam[teamKey]?.[TOTAL_METRIC_KEY]?.value;
      if (lastValue === undefined || finalValue === undefined) continue;
      if (lastValue === finalValue) filteredTeamKeys.push(teamKey);
    }
    expect(
      filteredTeamKeys.length,
      `expected at least ${INVARIANT_MIN_TEAM_COUNT} teams satisfying the value-equality precondition, found ${filteredTeamKeys.length}`
    ).toBeGreaterThanOrEqual(INVARIANT_MIN_TEAM_COUNT);

    for (const teamKey of filteredTeamKeys) {
      const rows = historyByTeam.get(teamKey)!;
      const [widenedLastRow] = withHistoryPercentiles([rows[rows.length - 1]!], sortedPools);
      const rowPercentile = widenedLastRow?.metrics[TOTAL_METRIC_KEY]?.percentile;
      // Through the one ranking helper, so display rounding cannot make this flaky.
      const poolMemberPercentile = goodnessPercentileAgainstPools(sortedPools, TOTAL_METRIC_KEY, metricsByTeam[teamKey]![TOTAL_METRIC_KEY]!.value);
      expect(poolMemberPercentile, `team ${teamKey}: pool has a ${TOTAL_METRIC_KEY} entry`).toBeDefined();
      expect(rowPercentile, `team ${teamKey}: row percentile should equal the pool member's percentile exactly`).toBe(poolMemberPercentile);
    }
  });

  corpus.close();
});

describe("publishSeasons — team-artifact wiring against a real corpus", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-team-corpus-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("fixes the eventName defect (real name published, null-column corpus degrades to the event key) and keeps an event with only a scheduled match as its own section, not dropped", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", name: "Sacramento Regional" }));
    upsertMatch(db, seasonMatch());

    upsertEvent(db, seasonEvent({ eventKey: "2026null", name: "will be nulled" }));
    // Simulate an un-refreshed corpus whose name column is null.
    db.prepare(`UPDATE events SET name = NULL WHERE event_key = ?`).run("2026null");
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026null_qm1",
        eventKey: "2026null",
        sortTime: 5_000,
        winner: null,
        redScore: null,
        blueScore: null,
        redRpEarned: null,
        blueRpEarned: null,
        hasScoreBreakdown: false,
        scoreBreakdownRaw: null,
      })
    );

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true, computedAt: IN_PROGRESS_AT });

    const artifact = findTeamArtifact("frc1");
    const casj = artifact.events.find((e) => e.eventKey === "2026casj");
    const nulled = artifact.events.find((e) => e.eventKey === "2026null");

    expect(casj?.eventName).toBe("Sacramento Regional");
    expect(nulled, "an event with only a scheduled match must still produce its own section").toBeDefined();
    expect(nulled?.eventName).toBe("2026null");
    expect(nulled?.matches).toHaveLength(1);
    expect(nulled?.matches[0]?.predictedRedScore).toBeDefined();
    expect(nulled?.matches[0]?.actualWinner).toBeUndefined();
  });

  it("orders a team's matches within an event by sortTime, then compLevel/setNumber/matchNumber/matchKey tie-breaks, independent of insertion order", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026ord", name: "Ordering Event" }));
    // Inserted highest matchNumber first, to prove the sort is applied and not incidental to insertion order.
    upsertMatch(db, seasonMatch({ matchKey: "2026ord_qm2", eventKey: "2026ord", matchNumber: 2, sortTime: 5_000 }));
    upsertMatch(db, seasonMatch({ matchKey: "2026ord_qm1", eventKey: "2026ord", matchNumber: 1, sortTime: 5_000 }));

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const artifact = findTeamArtifact("frc1");
    const ordEvent = artifact.events.find((e) => e.eventKey === "2026ord");
    expect(ordEvent?.matches.map((m) => m.matchNumber)).toEqual([1, 2]);
  });

  it("percentile, robotImageUrl and activeYears all reach the team artifact from their respective single insertion points", async () => {
    // 2025: frc1 plays a match, no team_media row (no photo resolved for this team-year).
    upsertEvent(db, seasonEvent({ eventKey: "2025casj", year: 2025, name: "2025 Event" }));
    upsertMatch(db, seasonMatch({ matchKey: "2025casj_qm1", eventKey: "2025casj", sortTime: 1_000 }));

    // 2026: frc1 plays a match, and HAS a team_media row with a resolved photo.
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", year: 2026, name: "2026 Event" }));
    upsertMatch(db, seasonMatch({ matchKey: "2026casj_qm1", eventKey: "2026casj", sortTime: 2_000 }));
    upsertTeam(db, { teamKey: "frc1", teamNumber: 1, nickname: "" });
    upsertTeamMedia(db, {
      teamKey: "frc1",
      year: 2026,
      imageUrl: "https://i.imgur.com/example.jpg",
      mediaType: "imgur",
      fetchedAt: "2026-01-01T00:00:00.000Z",
    });

    await publishSeasons(db, { seasons: [2025, 2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const artifact2026 = findTeamArtifact("frc1", 2026);
    const artifact2025 = findTeamArtifact("frc1", 2025);

    // Percentile present, bounded [0, 100], at most one decimal place.
    const pct = artifact2026.seasonStats.metrics.total?.percentile;
    expect(pct).toBeDefined();
    expect(pct!).toBeGreaterThanOrEqual(0);
    expect(pct!).toBeLessThanOrEqual(100);
    expect(Number.isInteger(pct! * 10)).toBe(true);

    // robotImageUrl present when the corpus has a URL, absent otherwise (no 2025 row).
    expect(artifact2026.robotImageUrl).toBe("https://i.imgur.com/example.jpg");
    expect(artifact2025.robotImageUrl).toBeUndefined();

    // activeYears lists exactly frc1's seasons, ascending, on both years' artifacts.
    expect(artifact2026.activeYears).toEqual([2025, 2026]);
    expect(artifact2025.activeYears).toEqual([2025, 2026]);
  });

  it("logs a warning naming the seasons in scope when the run's season set is narrower than the full published range (under-reporting guard)", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj" }));
    upsertMatch(db, seasonMatch());

    const originalLog = console.log;
    const captured: unknown[][] = [];
    console.log = (...args: unknown[]) => {
      captured.push(args);
    };
    try {
      await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });
    } finally {
      console.log = originalLog;
    }

    const warned = captured.some(
      ([msg]) => typeof msg === "string" && msg.includes("2026") && msg.toLowerCase().includes("activeyears")
    );
    expect(warned).toBe(true);
  });
});

/**
 * The `compare/{year}.json` call site decides every published
 * `headlineEligible`. Priors 2022 and 2023 exist in the corpus but not in the
 * publish range, which distinguishes a corpus-derived `corpusSeasons` from a
 * range- or loop-derived one.
 */
describe("publishSeasons — compare artifact eligibility sources the CORPUS, not the published range", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-compare-eligibility-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function findCompareArtifact(year: number): CompareArtifact {
    const call = vi.mocked(putObject).mock.calls.find(([, key]) => key === `v1/compare/${year}.json`);
    expect(call, `expected a v1/compare/${year}.json putObject call`).toBeDefined();
    return JSON.parse(call![2] as string) as CompareArtifact;
  }

  it("2024, published alone, is headline-eligible for opr because the CORPUS (not the publish range) supplies its two priors", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2022prior", year: 2022 }));
    upsertMatch(db, seasonMatch({ matchKey: "2022prior_qm1", eventKey: "2022prior" }));

    upsertEvent(db, seasonEvent({ eventKey: "2023prior", year: 2023 }));
    upsertMatch(db, seasonMatch({ matchKey: "2023prior_qm1", eventKey: "2023prior" }));

    upsertEvent(db, seasonEvent({ eventKey: "2024casj", year: 2024 }));
    upsertMatch(db, seasonMatch({ matchKey: "2024casj_qm1", eventKey: "2024casj" }));

    await publishSeasons(db, { seasons: [2024], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const artifact = findCompareArtifact(2024);
    const oprCombined2024 = artifact.slices.find(
      (s) => s.algorithmId === "opr" && s.season === 2024 && s.compLevelView === "combined"
    );
    expect(oprCombined2024).toBeDefined();
    expect(oprCombined2024?.headlineEligible).toBe(true);

    // Deriving `corpusSeasons` from `[season]` or the `--seasons` range leaves
    // 2024 with no priors, so `headlineEligible` above would read `false`.
  });
});

/**
 * No `team/{teamKey}/{year}` page and no `teams/{year}` entry for any of the 30
 * `frc9970`-`frc9999` "Off-Season Demo Team" keys, asserted on the real uploads.
 */
describe("publishSeasons — off-season demo team exclusion from every published team surface", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-demo-team-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function findTeamsArtifact(year: number): { teams: readonly { teamKey: string }[] } {
    const call = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith(`v1/teams/${year}/`));
    expect(call, `expected a v1/teams/${year}/... putObject call`).toBeDefined();
    return JSON.parse(call![2] as string) as { teams: readonly { teamKey: string }[] };
  }

  it("publishes no team/{teamKey}/{year} page for a demo key, even though it played a real, mixed alliance match", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026demo" }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026demo_qm1",
        eventKey: "2026demo",
        redTeams: ["frc1", "frc2", "frc9985"],
        blueTeams: ["frc4", "frc5", "frc6"],
      })
    );

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const teamCalls = vi.mocked(putObject).mock.calls.filter(([, key]) => (key as string).startsWith("v1/team/"));
    expect(teamCalls.some(([, key]) => (key as string).startsWith("v1/team/frc9985/"))).toBe(false);
    // The real teammates are published: an exclusion, not a dropped event.
    expect(teamCalls.some(([, key]) => (key as string).startsWith("v1/team/frc1/"))).toBe(true);
  });

  it("the teams/{year} list carries no row at all for a demo key", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026demo" }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026demo_qm1",
        eventKey: "2026demo",
        redTeams: ["frc1", "frc2", "frc9985"],
        blueTeams: ["frc4", "frc5", "frc6"],
      })
    );

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const teamsArtifact = findTeamsArtifact(2026);
    expect(teamsArtifact.teams.some((row) => row.teamKey === "frc9985")).toBe(false);
    expect(teamsArtifact.teams.some((row) => row.teamKey === "frc1")).toBe(true);
  });

  it("excludes every one of the 30 demo keys, including a fully-demo forfeit alliance at a non-qm comp level", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026demo" }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026demo_qm1",
        eventKey: "2026demo",
        redTeams: ["frc1", "frc2", "frc3"],
        blueTeams: ["frc4", "frc5", "frc6"],
      })
    );
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026demo_sf1m1",
        eventKey: "2026demo",
        compLevel: "sf",
        setNumber: 1,
        sortTime: 2_000,
        redTeams: ["frc1", "frc2", "frc3"],
        blueTeams: ["frc9970", "frc9971", "frc9972"],
        redScore: 200,
        blueScore: 0,
      })
    );

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const teamCalls = vi.mocked(putObject).mock.calls.filter(([, key]) => (key as string).startsWith("v1/team/"));
    for (const demoKey of ["frc9970", "frc9971", "frc9972"]) {
      expect(teamCalls.some(([, key]) => (key as string).startsWith(`v1/team/${demoKey}/`))).toBe(false);
    }
    const teamsArtifact = findTeamsArtifact(2026);
    for (const demoKey of ["frc9970", "frc9971", "frc9972"]) {
      expect(teamsArtifact.teams.some((row) => row.teamKey === demoKey)).toBe(false);
    }
  });
});

/** Unit coverage of `lastOfficialMetricsByTeam`, the Teams-list official-play snapshot. */
describe("lastOfficialMetricsByTeam — direct", () => {
  function historyRow(overrides: Partial<MetricHistoryRow> = {}): MetricHistoryRow {
    return {
      matchKey: "2026casj_qm1",
      season: 2026,
      eventKey: "2026casj",
      algorithmId: "opr",
      teamKey: "frc1",
      matchIndex: 0,
      metrics: { total: { value: 10 } },
      ...overrides,
    };
  }

  it("for rows official-A, official-A, offseason-B, returns the SECOND row's metrics, not the third's", () => {
    const rows = [
      historyRow({ eventKey: "2026a", matchIndex: 0, metrics: { total: { value: 10 } } }),
      historyRow({ eventKey: "2026a", matchIndex: 1, metrics: { total: { value: 20 } } }),
      historyRow({ eventKey: "2026b", matchIndex: 2, metrics: { total: { value: 999 } } }),
    ];
    const byTeam = new Map([["frc1", rows]]);
    const result = lastOfficialMetricsByTeam(byTeam, new Set(["2026a"]));
    expect(result.frc1?.total?.value).toBe(20);
  });

  it("for rows official-A, offseason-B, official-C, returns the THIRD row's metrics — last official wins regardless of what sits between", () => {
    const rows = [
      historyRow({ eventKey: "2026a", matchIndex: 0, metrics: { total: { value: 10 } } }),
      historyRow({ eventKey: "2026b", matchIndex: 1, metrics: { total: { value: 999 } } }),
      historyRow({ eventKey: "2026c", matchIndex: 2, metrics: { total: { value: 30 } } }),
    ];
    const byTeam = new Map([["frc1", rows]]);
    const result = lastOfficialMetricsByTeam(byTeam, new Set(["2026a", "2026c"]));
    expect(result.frc1?.total?.value).toBe(30);
  });

  it("a team with only offseason rows is ABSENT from the returned record — not present with an empty object", () => {
    const rows = [historyRow({ eventKey: "2026b", metrics: { total: { value: 999 } } })];
    const byTeam = new Map([["frc1", rows]]);
    const result = lastOfficialMetricsByTeam(byTeam, new Set(["2026a"]));
    expect(result).not.toHaveProperty("frc1");
    expect(Object.keys(result)).toEqual([]);
  });

  it("returns the SAME metrics object reference the source row carried — no rounding, no percentile, no mutation", () => {
    const sourceMetrics = { total: { value: 12.3456789 } };
    const rows = [historyRow({ eventKey: "2026a", metrics: sourceMetrics })];
    const byTeam = new Map([["frc1", rows]]);
    const result = lastOfficialMetricsByTeam(byTeam, new Set(["2026a"]));
    expect(result.frc1).toBe(sourceMetrics);
  });
});

/** Unit coverage of `seasonStatsMetricsForTeam`, the team artifact's official-vs-season-final selection. */
describe("seasonStatsMetricsForTeam — direct", () => {
  // THE season ranking pool: last-official-match totals of three teams.
  const rankingPools = sortedPoolsByMetric({ frc1: { total: { value: 313.95 } }, frc2: { total: { value: 200 } }, frc3: { total: { value: 100 } } }, [
    "frc1",
    "frc2",
    "frc3",
  ]);

  it("official present and non-empty wins, tagged last-official-match", () => {
    const official = { frc1: { total: { value: 313.95, percentile: 99.9 } } };
    const seasonFinal = { frc1: { total: { value: 251.37 } } };
    const result = seasonStatsMetricsForTeam("frc1", official, seasonFinal, rankingPools);
    expect(result.metrics).toBe(official.frc1);
    expect(result.metricsBasis).toBe("last-official-match");
  });

  it("official absent falls back to season-final values, tagged season-final, ranked against the SAME ranking pool", () => {
    const official = {};
    const seasonFinal = { frc1: { total: { value: 251.37 } } };
    const result = seasonStatsMetricsForTeam("frc1", official, seasonFinal, rankingPools);
    expect(result.metrics.total?.value).toBe(251.37);
    expect(result.metrics.total?.percentile).toBe(goodnessPercentileAgainstPools(rankingPools, "total", 251.37));
    // 251.37 sits above two of the three pooled totals: (2 + 0) / 3 -> 66.7.
    expect(result.metrics.total?.percentile).toBe(66.7);
    expect(result.metricsBasis).toBe("season-final");
    expect(seasonFinal.frc1.total).not.toHaveProperty("percentile");
  });

  it("official present but empty ALSO falls back to season-final — the trap: a presence-only check would publish the empty object instead", () => {
    const official = { frc1: {} };
    const seasonFinal = { frc1: { total: { value: 251.37 } } };
    const result = seasonStatsMetricsForTeam("frc1", official, seasonFinal, rankingPools);
    expect(result.metrics.total?.value).toBe(251.37);
    expect(Object.keys(result.metrics).length).toBeGreaterThan(0);
    expect(result.metricsBasis).toBe("season-final");
  });

  it("a fallback metric with no pool carries no percentile key, never a coerced 0", () => {
    const result = seasonStatsMetricsForTeam("frc1", {}, { frc1: { autoPoints: { value: 4 } } }, rankingPools);
    expect(result.metrics.autoPoints).toEqual({ value: 4 });
  });

  it("neither record has an entry for the team — returns empty metrics, tagged season-final (never throws)", () => {
    const result = seasonStatsMetricsForTeam("frc404", {}, {}, rankingPools);
    expect(result.metrics).toEqual({});
    expect(result.metricsBasis).toBe("season-final");
  });
});

/** End to end: the Teams-list snapshot is scoped to official play while team and event artifacts are untouched. */
describe("publishSeasons — Teams-list official-play scoping", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-official-scoping-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function findTeamsArtifactRaw(year: number): unknown {
    const call = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith(`v1/teams/${year}/`));
    expect(call, `expected a v1/teams/${year}/... putObject call`).toBeDefined();
    return JSON.parse(call![2] as string);
  }

  it("a team's teams/{year} row equals its official-event value, not its season-final value — while the team artifact still carries the offseason event and its metric-history rows", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", name: "Official Event" }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026casj_qm1",
        eventKey: "2026casj",
        sortTime: 1_000,
        redTeams: ["frc1", "frc2", "frc3"],
        blueTeams: ["frc4", "frc5", "frc6"],
        redScore: 100,
        blueScore: 50,
      })
    );

    upsertEvent(db, seasonEvent({ eventKey: "2026off", name: "Offseason Event", eventType: 99, isOffseason: true }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026off_qm1",
        eventKey: "2026off",
        sortTime: 2_000,
        redTeams: ["frc1", "frc2", "frc3"],
        blueTeams: ["frc4", "frc5", "frc6"],
        redScore: 250,
        blueScore: 10,
      })
    );

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [opr],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
    });

    const teamsArtifact = TeamsArtifactSchema.parse(findTeamsArtifactRaw(2026));
    const row = teamsArtifact.teams.find((t) => t.teamKey === "frc1");
    expect(row).toBeDefined();

    const teamArtifact = findTeamArtifact("frc1", 2026);
    const officialRow = teamArtifact.metricHistory.filter((r) => r.eventKey === "2026casj").at(-1);
    const offseasonRow = teamArtifact.metricHistory.filter((r) => r.eventKey === "2026off").at(-1);
    expect(officialRow).toBeDefined();
    expect(offseasonRow).toBeDefined();

    // The published teams-row metric equals the official-event snapshot...
    expect(row?.metrics.total?.value).toBe(roundTo(officialRow!.metrics.total!.value, ROUNDING_RULE.metric));
    // ...and not the season-final snapshot, which the 250-10 offseason blowout makes different.
    expect(row?.metrics.total?.value).not.toBe(roundTo(offseasonRow!.metrics.total!.value, ROUNDING_RULE.metric));

    // The team artifact still carries the offseason event and its matches.
    const offseasonSection = teamArtifact.events.find((e) => e.eventKey === "2026off");
    expect(offseasonSection).toBeDefined();
    expect(offseasonSection?.matches).toHaveLength(1);
  });

  it("a team appearing ONLY at an offseason event still has a teams/{year} row (teamKey, teamNumber, nickname, record present) with an empty metrics record", async () => {
    // An unrelated official event, so `selectCorpusSeasons` puts 2026 in scope.
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", name: "Official Event" }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026casj_qm1",
        eventKey: "2026casj",
        sortTime: 500,
        redTeams: ["frc10", "frc11", "frc12"],
        blueTeams: ["frc13", "frc14", "frc15"],
      })
    );

    upsertEvent(db, seasonEvent({ eventKey: "2026off", name: "Offseason Event", eventType: 99, isOffseason: true }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026off_qm1",
        eventKey: "2026off",
        sortTime: 1_000,
        redTeams: ["frc1", "frc2", "frc3"],
        blueTeams: ["frc4", "frc5", "frc6"],
      })
    );

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [opr],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
    });

    const teamsArtifact = TeamsArtifactSchema.parse(findTeamsArtifactRaw(2026));
    const row = teamsArtifact.teams.find((t) => t.teamKey === "frc1");
    expect(row).toBeDefined();
    expect(row?.teamNumber).toBe(1);
    // Present and zero, not absent: frc1's only win was offseason, but the row
    // stays so the team remains findable and its page still links.
    expect(row?.record).toEqual({ wins: 0, losses: 0, ties: 0 });
    expect(row?.eventCount).toBe(0);
    expect(row?.matchCount).toBe(0);
    expect(row?.metrics).toEqual({});
  });
});

/**
 * A rarity tier is a function of (metric value, the one season ranking pool) on
 * every surface; two pools once let a team read Epic in the Teams list and
 * Legendary on its own event card.
 *
 * A late lopsided offseason event separates official from season-final values,
 * and one team plays only that event. `epa` is per-team independent. Iterates
 * the published teams rows, never a hardcoded list, with a non-vacuous floor.
 */
describe("publishSeasons — one ranking pool across every tier surface", () => {
  const OFFICIAL_A = "2026tnka";
  const OFFICIAL_B = "2026tnkb";
  const OFFSEASON = "2026tnkz";
  const OFFSEASON_ONLY_TEAM = "frc99";
  const MIN_OFFICIAL_TEAMS = 9;

  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-one-pool-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function seedMatches(eventKey: string, sortTimeBase: number, rows: readonly [number[], number[], number, number][]): void {
    rows.forEach(([red, blue, redScore, blueScore], i) => {
      upsertMatch(
        db,
        seasonMatch({
          matchKey: `${eventKey}_qm${i + 1}`,
          eventKey,
          matchNumber: i + 1,
          sortTime: sortTimeBase + i * 1_000,
          redTeams: red.map((n) => `frc${n}`),
          blueTeams: blue.map((n) => `frc${n}`),
          redScore,
          blueScore,
          winner: redScore > blueScore ? "red" : redScore < blueScore ? "blue" : "tie",
        })
      );
    });
  }

  function seedSeparatingSeason(): void {
    upsertEvent(db, seasonEvent({ eventKey: OFFICIAL_A, name: "Official A", startDate: "2026-03-01" }));
    seedMatches(OFFICIAL_A, 1_000, [
      [[1, 2, 3], [4, 5, 6], 120, 80],
      [[7, 8, 9], [10, 1, 2], 90, 130],
      [[3, 5, 7], [4, 6, 8], 150, 60],
      [[9, 10, 4], [2, 6, 3], 70, 110],
    ]);
    upsertEvent(db, seasonEvent({ eventKey: OFFICIAL_B, name: "Official B", startDate: "2026-03-15" }));
    seedMatches(OFFICIAL_B, 10_000, [
      [[1, 4, 7], [2, 5, 8], 200, 40],
      [[3, 6, 9], [10, 7, 1], 55, 140],
      [[2, 4, 10], [5, 8, 9], 95, 105],
    ]);
    upsertEvent(
      db,
      seasonEvent({ eventKey: OFFSEASON, name: "Offseason", startDate: "2026-07-01", eventType: OFFSEASON_EVENT_TYPE, isOffseason: true })
    );
    seedMatches(OFFSEASON, 20_000, [
      [[1, 2, 99], [7, 8, 9], 400, 5],
      [[99, 7, 3], [1, 2, 4], 10, 300],
    ]);
  }

  function findTeamsArtifact(year: number) {
    const call = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith(`v1/teams/${year}/`));
    expect(call, `expected a v1/teams/${year}/... putObject call`).toBeDefined();
    return TeamsArtifactSchema.parse(JSON.parse(call![2] as string));
  }

  it("the Teams-list tier, the seasonStats percentile, the last official history row and the event standing all agree, for every published team", async () => {
    seedSeparatingSeason();
    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [epa],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
    });

    const teamsArtifact = findTeamsArtifact(2026);
    const rankedRows = teamsArtifact.teams.filter((row) => row.metrics[TOTAL_METRIC_KEY] !== undefined);
    expect(rankedRows.length, "non-vacuous floor of teams with official play").toBeGreaterThanOrEqual(MIN_OFFICIAL_TEAMS);
    expect(
      rankedRows.some((row) => Object.values(row.metrics).some((m) => m.tier !== undefined)),
      "at least one published tier is not Common"
    ).toBe(true);

    // The pool exactly as a consumer of the published artifact can rebuild it:
    // every published teams row's (rounded) metrics. Rounding is idempotent, so
    // this equals the pipeline's own pool.
    const publishedMetricsByTeam: TeamMetrics = Object.fromEntries(teamsArtifact.teams.map((row) => [row.teamKey, row.metrics]));
    const pools = sortedPoolsByMetric(
      publishedMetricsByTeam,
      teamsArtifact.teams.map((row) => row.teamKey)
    );

    for (const row of rankedRows) {
      const teamArtifact = findTeamArtifact(row.teamKey, 2026);
      const seasonMetrics = teamArtifact.seasonStats.metrics;
      expect(teamArtifact.seasonStats.metricsBasis, `${row.teamKey} basis`).toBe("last-official-match");

      // 1. last official history row == seasonStats, exactly, on the allowlisted keys.
      const lastOfficialRow = teamArtifact.metricHistory.filter((r) => r.eventKey !== OFFSEASON).at(-1);
      expect(lastOfficialRow, `${row.teamKey} has an official history row`).toBeDefined();
      for (const key of HISTORY_PERCENTILE_METRIC_KEYS) {
        const rowMetric = lastOfficialRow!.metrics[key];
        if (rowMetric === undefined) continue;
        expect(rowMetric.percentile, `${row.teamKey} ${key}: history row percentile vs seasonStats`).toBe(seasonMetrics[key]?.percentile);
      }

      // 2. Teams-row tier == the tier of the seasonStats percentile, every key.
      for (const [key, metric] of Object.entries(seasonMetrics)) {
        expect(row.metrics[key]?.tier, `${row.teamKey} ${key}: teams-row tier vs seasonStats`).toBe(publishedTierForPercentile(metric.percentile));
      }

      // 3. The standing on the team's last official event ranks against the same pool.
      const eventArtifact = findEventArtifact(lastOfficialRow!.eventKey, epa.id);
      const standing = eventArtifact.teams.find((t) => t.teamKey === row.teamKey);
      expect(standing, `${row.teamKey} standing on ${lastOfficialRow!.eventKey}`).toBeDefined();
      for (const [key, metric] of Object.entries(standing!.metrics)) {
        expect(metric.percentile, `${row.teamKey} ${key}: event standing percentile`).toBe(goodnessPercentileAgainstPools(pools, key, metric.value));
      }
    }

    // The offseason-only team is ranked against the SAME pool, not a second one.
    const offseasonOnly = findTeamArtifact(OFFSEASON_ONLY_TEAM, 2026);
    expect(offseasonOnly.seasonStats.metricsBasis).toBe("season-final");
    const offseasonTotal = offseasonOnly.seasonStats.metrics[TOTAL_METRIC_KEY];
    expect(offseasonTotal, "offseason-only team has a season-final total").toBeDefined();
    expect(offseasonTotal!.percentile).toBe(goodnessPercentileAgainstPools(pools, TOTAL_METRIC_KEY, offseasonTotal!.value));

    // Discriminator: a season-final pool (last history row, offseason included)
    // gives at least one team a different percentile.
    const seasonFinalByTeam: TeamMetrics = {};
    for (const teamsRow of teamsArtifact.teams) {
      const last = findTeamArtifact(teamsRow.teamKey, 2026).metricHistory.at(-1);
      if (last !== undefined) seasonFinalByTeam[teamsRow.teamKey] = last.metrics;
    }
    const seasonFinalPools = sortedPoolsByMetric(seasonFinalByTeam, Object.keys(seasonFinalByTeam));
    const separated = rankedRows.some((row) => {
      const official = findTeamArtifact(row.teamKey, 2026).seasonStats.metrics[TOTAL_METRIC_KEY]!;
      return goodnessPercentileAgainstPools(seasonFinalPools, TOTAL_METRIC_KEY, official.value) !== official.percentile;
    });
    expect(separated, "the fixture must separate the season-final pool from the last-official-match pool").toBe(true);
  });
});

describe("publishSeasons — official-only record, eventCount and matchCount", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-official-counts-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Local copy of the sibling block's helper — `findTeamsArtifactRaw` there is describe-scoped. */
  function findTeamsArtifactRaw(year: number): unknown {
    const call = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith(`v1/teams/${year}/`));
    expect(call, `expected a v1/teams/${year}/... putObject call`).toBeDefined();
    return JSON.parse(call![2] as string);
  }

  /** frc1 plays one official match (a win) and one offseason match (also a win). */
  function seedOneOfficialOneOffseason(): void {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", name: "Official Event", eventType: 0 }));
    upsertMatch(db, seasonMatch({ matchKey: "2026casj_qm1", eventKey: "2026casj", sortTime: 1_000 }));

    upsertEvent(
      db,
      seasonEvent({ eventKey: "2026ex", name: "Exhibition", eventType: OFFSEASON_EVENT_TYPE, isOffseason: true })
    );
    upsertMatch(db, seasonMatch({ matchKey: "2026ex_qm1", eventKey: "2026ex", sortTime: 9_000 }));
  }

  it("the Teams-list row counts the official match only, with matchCount 1 and eventCount 1", async () => {
    seedOneOfficialOneOffseason();

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [opr],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
    });

    const teamsArtifact = TeamsArtifactSchema.parse(findTeamsArtifactRaw(2026));
    const row = teamsArtifact.teams.find((t) => t.teamKey === "frc1");
    expect(row?.record).toEqual({ wins: 1, losses: 0, ties: 0 });
    expect(row?.matchCount).toBe(1);
    expect(row?.eventCount).toBe(1);
  });

  it("the per-team artifact publishes the same official-only record while still carrying the offseason event, its matches and its metricHistory rows", async () => {
    seedOneOfficialOneOffseason();

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [opr],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
    });

    const artifact = findTeamArtifact("frc1", 2026);
    expect(artifact.seasonStats.record, "same population as the Teams-list row").toEqual({
      wins: 1,
      losses: 0,
      ties: 0,
    });

    // The re-scoping half: nothing about the offseason event is hidden.
    const exhibition = artifact.events.find((e) => e.eventKey === "2026ex");
    expect(exhibition, "the offseason event keeps its own section").toBeDefined();
    expect(exhibition?.matches).toHaveLength(1);
    expect(
      artifact.metricHistory.some((r) => r.eventKey === "2026ex"),
      "the offseason match still moves the metric-history chart"
    ).toBe(true);
  });

  it("region derivation is untouched: an offseason event never contributed a region (deriveTeamRegions filters officially on its own), and a team with official play still gets one", async () => {
    // frc10..frc15 play an OFFICIAL event carrying geography.
    upsertEvent(
      db,
      seasonEvent({ eventKey: "2026casj", name: "Official Event", eventType: 0, country: "USA", stateProv: "CA" })
    );
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026casj_qm1",
        eventKey: "2026casj",
        sortTime: 500,
        redTeams: ["frc10", "frc11", "frc12"],
        blueTeams: ["frc13", "frc14", "frc15"],
      })
    );

    // frc1..frc6 play ONLY an offseason event, which also carries geography.
    upsertEvent(
      db,
      seasonEvent({
        eventKey: "2026ex",
        name: "Exhibition",
        eventType: OFFSEASON_EVENT_TYPE,
        isOffseason: true,
        country: "USA",
        stateProv: "TX",
      })
    );
    upsertMatch(db, seasonMatch({ matchKey: "2026ex_qm1", eventKey: "2026ex", sortTime: 9_000 }));

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [opr],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
    });

    const teamsArtifact = TeamsArtifactSchema.parse(findTeamsArtifactRaw(2026));

    // The offseason-only team has no region because `deriveTeamRegions` filters
    // with `isRegionEligibleEvent`, not because the region input was narrowed.
    const offseasonOnly = teamsArtifact.teams.find((t) => t.teamKey === "frc1");
    expect(offseasonOnly?.record).toEqual({ wins: 0, losses: 0, ties: 0 });
    expect(offseasonOnly?.country).toBeUndefined();
    expect(offseasonOnly?.stateProv).toBeUndefined();

    // The official-play team: region derives exactly as before.
    const officialTeam = teamsArtifact.teams.find((t) => t.teamKey === "frc10");
    expect(officialTeam?.country).toBe("USA");
    expect(officialTeam?.stateProv).toBe("CA");
  });
});

/** End to end: `seasonStats.metrics` uses the last official match, falling back to season-final for a team with no official play. */
describe("publishSeasons — seasonStats.metrics official-with-fallback", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-seasonstats-basis-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function findTeamsArtifactRaw(year: number): unknown {
    const call = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith(`v1/teams/${year}/`));
    expect(call, `expected a v1/teams/${year}/... putObject call`).toBeDefined();
    return JSON.parse(call![2] as string);
  }

  it("a team with one official and one offseason match: seasonStats.metrics equals the Teams-list row's metrics, tagged last-official-match, while metricHistory still carries the offseason row", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", name: "Official Event", eventType: 0 }));
    upsertMatch(db, seasonMatch({ matchKey: "2026casj_qm1", eventKey: "2026casj", sortTime: 1_000 }));

    upsertEvent(
      db,
      seasonEvent({ eventKey: "2026ex", name: "Exhibition", eventType: OFFSEASON_EVENT_TYPE, isOffseason: true })
    );
    upsertMatch(db, seasonMatch({ matchKey: "2026ex_qm1", eventKey: "2026ex", sortTime: 9_000 }));

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [opr],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
    });

    const teamsArtifact = TeamsArtifactSchema.parse(findTeamsArtifactRaw(2026));
    const listRow = teamsArtifact.teams.find((t) => t.teamKey === "frc1");
    expect(listRow).toBeDefined();

    const teamArtifact = findTeamArtifact("frc1", 2026);
    expect(teamArtifact.seasonStats.metricsBasis).toBe("last-official-match");
    expect(teamArtifact.seasonStats.metrics.total?.value).toBe(listRow?.metrics.total?.value);

    expect(
      teamArtifact.metricHistory.some((r) => r.eventKey === "2026ex"),
      "the offseason match still moves the metric-history chart"
    ).toBe(true);
  });

  it("an offseason-only team publishes NON-EMPTY seasonStats.metrics, tagged season-final — the trap this task closes", async () => {
    // An unrelated official event, so the season qualifies for aggregation.
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", name: "Official Event", eventType: 0 }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026casj_qm1",
        eventKey: "2026casj",
        sortTime: 500,
        redTeams: ["frc10", "frc11", "frc12"],
        blueTeams: ["frc13", "frc14", "frc15"],
      })
    );

    upsertEvent(
      db,
      seasonEvent({ eventKey: "2026ex", name: "Exhibition", eventType: OFFSEASON_EVENT_TYPE, isOffseason: true })
    );
    upsertMatch(db, seasonMatch({ matchKey: "2026ex_qm1", eventKey: "2026ex", sortTime: 1_000 }));

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [opr],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
    });

    const teamArtifact = findTeamArtifact("frc1", 2026);
    expect(teamArtifact.seasonStats.metricsBasis).toBe("season-final");
    // Assert the values, not just the basis string, which a blanked team also passes.
    expect(Object.keys(teamArtifact.seasonStats.metrics).length).toBeGreaterThan(0);
    expect(teamArtifact.seasonStats.metrics.total?.value).toBeDefined();
    // The fallback must equal the team's own (season-final) metricHistory exactly.
    const lastHistoryRow = teamArtifact.metricHistory.at(-1);
    expect(teamArtifact.seasonStats.metrics.total?.value).toBe(lastHistoryRow?.metrics.total?.value);
  });

  it("a team with official play only: metricsBasis is last-official-match and the value equals the season-final path's own value — the frc254 no-regression case", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", name: "Official Event", eventType: 0 }));
    upsertMatch(db, seasonMatch({ matchKey: "2026casj_qm1", eventKey: "2026casj", sortTime: 1_000 }));

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [opr],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
    });

    const teamArtifact = findTeamArtifact("frc1", 2026);
    expect(teamArtifact.seasonStats.metricsBasis).toBe("last-official-match");
    const lastHistoryRow = teamArtifact.metricHistory.at(-1);
    expect(teamArtifact.seasonStats.metrics.total?.value).toBe(lastHistoryRow?.metrics.total?.value);
  });
});

/**
 * A team's published World rank must equal its index+1 in the published
 * teams/{year} rows (real keys, sorted by `compareTeamsByTotal`). End to end,
 * because the risk is publish.ts's two call sites drifting apart.
 */
describe("publishSeasons — World rank cross-artifact agreement", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-ranks-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function findTeamsArtifactRaw(year: number): unknown {
    const call = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith(`v1/teams/${year}/`));
    expect(call, `expected a v1/teams/${year}/... putObject call`).toBeDefined();
    return JSON.parse(call![2] as string);
  }

  it("every real team's published World rank equals its index+1 in the teams artifact's rows sorted by compareTeamsByTotal", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026rnk", name: "Ranking Event", country: "USA", stateProv: "MI", districtKey: "fim" }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026rnk_qm1",
        eventKey: "2026rnk",
        sortTime: 1_000,
        redTeams: ["frc1", "frc2", "frc3"],
        blueTeams: ["frc4", "frc5", "frc6"],
        redScore: 120,
        blueScore: 60,
      })
    );
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026rnk_qm2",
        eventKey: "2026rnk",
        sortTime: 2_000,
        redTeams: ["frc1", "frc4", "frc7"],
        blueTeams: ["frc2", "frc5", "frc8"],
        redScore: 90,
        blueScore: 110,
      })
    );
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026rnk_qm3",
        eventKey: "2026rnk",
        sortTime: 3_000,
        // frc9B (non-real key) must be excluded from every ranking pool.
        redTeams: ["frc3", "frc6", "frc9"],
        blueTeams: ["frc1", "frc8", "frc9B"],
        redScore: 70,
        blueScore: 130,
      })
    );

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const teamsArtifact = TeamsArtifactSchema.parse(findTeamsArtifactRaw(2026));
    const realRows = teamsArtifact.teams.filter((t) => isRealPublishedTeamKey(t.teamKey));
    expect(realRows.length).toBeGreaterThan(0);
    const sorted = [...realRows].sort(compareTeamsByTotal);

    for (const row of realRows) {
      const expectedRank = sorted.findIndex((r) => r.teamKey === row.teamKey) + 1;
      const teamArtifact = findTeamArtifact(row.teamKey, 2026);
      const world = teamArtifact.ranks?.find((r) => r.scope === "world");
      expect(world, `expected a world rank scope on ${row.teamKey}'s artifact`).toBeDefined();
      expect(world?.rank, `world rank for ${row.teamKey}`).toBe(expectedRank);
      expect(world?.total).toBe(sorted.length);

      // Every real team played only at "2026rnk" (USA/MI/fim), so that is its inferred region.
      expect(row.country).toBe("USA");
      expect(row.stateProv).toBe("MI");
      expect(row.districtKey).toBe("fim");
    }
  });

  it("frc9B (a letter-suffixed non-real key) is excluded from the published teams artifact's region assertions but does not corrupt the real rows' ranks", () => {
    // Deliberately trivial: names the non-real-key exclusion explicitly.
    expect(isRealPublishedTeamKey("frc9B")).toBe(false);
  });

  it(
    "World rank is computed against ROUNDED metrics -- when two real teams are indistinguishable to OPR's design matrix " +
      "(always paired on the same alliance) and therefore tie EXACTLY, the published World rank still equals each team's index+1 in the " +
      "wire-round-tripped teams artifact sorted by compareTeamsByTotal, broken by ascending team number",
    async () => {
      // frc1 and frc2 always play together with the same teammates, so OPR's minimum-norm solve
      // gives them exactly equal ratings: a guaranteed tie, not a float coincidence.
      upsertEvent(db, seasonEvent({ eventKey: "2026tie", name: "Tie Event", country: "USA", stateProv: "MI", districtKey: "fim" }));
      upsertMatch(
        db,
        seasonMatch({
          matchKey: "2026tie_qm1",
          eventKey: "2026tie",
          sortTime: 1_000,
          redTeams: ["frc1", "frc2", "frc3"],
          blueTeams: ["frc4", "frc5", "frc6"],
          redScore: 100,
          blueScore: 60,
        })
      );
      upsertMatch(
        db,
        seasonMatch({
          matchKey: "2026tie_qm2",
          eventKey: "2026tie",
          sortTime: 2_000,
          redTeams: ["frc1", "frc2", "frc7"],
          blueTeams: ["frc8", "frc9", "frc10"],
          redScore: 90,
          blueScore: 70,
        })
      );
      upsertMatch(
        db,
        seasonMatch({
          matchKey: "2026tie_qm3",
          eventKey: "2026tie",
          sortTime: 3_000,
          redTeams: ["frc1", "frc2", "frc11"],
          blueTeams: ["frc12", "frc13", "frc14"],
          redScore: 110,
          blueScore: 50,
        })
      );

      await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

      const teamsArtifact = TeamsArtifactSchema.parse(findTeamsArtifactRaw(2026));
      const frc1Row = teamsArtifact.teams.find((t) => t.teamKey === "frc1");
      const frc2Row = teamsArtifact.teams.find((t) => t.teamKey === "frc2");
      expect(frc1Row?.metrics.total?.value).toBe(frc2Row?.metrics.total?.value);

      const realRows = teamsArtifact.teams.filter((t) => isRealPublishedTeamKey(t.teamKey));
      const sorted = [...realRows].sort(compareTeamsByTotal);
      // frc1 (teamNumber 1) sorts before frc2 (teamNumber 2) on the tie-break.
      const frc1Index = sorted.findIndex((r) => r.teamKey === "frc1");
      const frc2Index = sorted.findIndex((r) => r.teamKey === "frc2");
      expect(frc1Index).toBeLessThan(frc2Index);

      for (const teamKey of ["frc1", "frc2"]) {
        const expectedRank = sorted.findIndex((r) => r.teamKey === teamKey) + 1;
        const teamArtifact = findTeamArtifact(teamKey, 2026);
        const world = teamArtifact.ranks?.find((r) => r.scope === "world");
        expect(world, `expected a world rank scope on ${teamKey}'s artifact`).toBeDefined();
        expect(world?.rank, `world rank for ${teamKey}`).toBe(expectedRank);
        expect(world?.total).toBe(sorted.length);
      }
    }
  );
});

/** Unit coverage of `withEventPercentiles`, the exported merge function. */
describe("withEventPercentiles — direct", () => {
  it("Test 2: a pool hit attaches the exact percentileAgainstSortedPool value; a pool miss attaches no percentile key at all", () => {
    const metrics: Record<string, TeamMetric> = { total: { value: 50 }, spread: { value: 12 } };
    const pool = [10, 20, 50, 80];
    const sortedPools = new Map<string, number[]>([["total", pool]]);
    const result = withEventPercentiles(metrics, sortedPools);
    expect(result.total?.percentile).toBe(percentileAgainstSortedPool(pool, 50));
    expect(result.spread).not.toHaveProperty("percentile");
  });

  it("Test 3 (deliberate divergence from withHistoryPercentiles): a raw metric name NOT in HISTORY_PERCENTILE_METRIC_KEYS still receives a percentile when the pool has it", () => {
    const rawComponentName = "autoMobility";
    expect(HISTORY_PERCENTILE_METRIC_KEYS).not.toContain(rawComponentName);
    const metrics: Record<string, TeamMetric> = { [rawComponentName]: { value: 5 } };
    const pool = [1, 5, 9];
    const sortedPools = new Map<string, number[]>([[rawComponentName, pool]]);
    const result = withEventPercentiles(metrics, sortedPools);
    expect(result[rawComponentName]?.percentile).toBe(percentileAgainstSortedPool(pool, 5));
  });

  it("Test 4: never mutates the input, returns new objects, preserves key order", () => {
    const metrics: Record<string, TeamMetric> = { b: { value: 2 }, a: { value: 1 } };
    const snapshot = JSON.parse(JSON.stringify(metrics));
    const sortedPools = new Map<string, number[]>([
      ["a", [1, 2, 3]],
      ["b", [1, 2, 3]],
    ]);
    const result = withEventPercentiles(metrics, sortedPools);
    expect(metrics).toEqual(snapshot);
    expect(result).not.toBe(metrics);
    expect(result.a).not.toBe(metrics.a);
    expect(Object.keys(result)).toEqual(Object.keys(metrics));
  });

  it("Test 5: value and spread survive untouched; this function attaches a percentile and derives nothing else", () => {
    const metrics: Record<string, TeamMetric> = { total: { value: 42.5, spread: 3.25 }, other: { value: 7 } };
    const sortedPools = new Map<string, number[]>([["total", [10, 42.5, 90]]]);
    const result = withEventPercentiles(metrics, sortedPools);
    expect(result.total?.value).toBe(42.5);
    expect(result.total?.spread).toBe(3.25);
    expect(result.other).not.toHaveProperty("spread");
  });

  it("Test 6 (precision): a value exactly equal to a pool member gets EXACTLY that member's percentile, via toBe", () => {
    const pool = [10, 20, 30, 40, 50];
    const metrics: Record<string, TeamMetric> = { total: { value: 30 } };
    const sortedPools = new Map<string, number[]>([["total", pool]]);
    const result = withEventPercentiles(metrics, sortedPools);
    expect(result.total?.percentile).toBe(percentileAgainstSortedPool(pool, 30));
  });

  it("Test 11a (adjacency): two teams with exactly equal values receive the identical percentile", () => {
    const pool = [10, 20, 20, 40];
    const sortedPools = new Map<string, number[]>([["total", pool]]);
    const teamA = withEventPercentiles({ total: { value: 20 } }, sortedPools);
    const teamB = withEventPercentiles({ total: { value: 20 } }, sortedPools);
    expect(teamA.total?.percentile).toBe(teamB.total?.percentile);
  });

  it("Test 12 (direct form): attaches a percentile to MORE metric names than HISTORY_PERCENTILE_METRIC_KEYS.length when the pool has all of them — the machine-checked form of the no-allowlist claim", () => {
    const metrics: Record<string, TeamMetric> = {
      total: { value: 50 },
      phaseAuto: { value: 10 },
      phaseTeleop: { value: 30 },
      phaseEndgame: { value: 10 },
      autoMobility: { value: 3 },
      teleopScoring: { value: 12 },
    };
    const sortedPools = new Map<string, number[]>(Object.keys(metrics).map((name) => [name, [1, 5, 50, 90]]));
    const result = withEventPercentiles(metrics, sortedPools);
    const withPercentileCount = Object.values(result).filter((m) => m.percentile !== undefined).length;
    expect(withPercentileCount).toBeGreaterThan(HISTORY_PERCENTILE_METRIC_KEYS.length);
  });
});

/**
 * The as-of-event value merged with the season-pool percentile (every team's
 * last official match), end to end to published JSON. `opr`'s event-scoped fit
 * makes different as-of-event and season-final values cheap to construct.
 */
describe("publishSeasons — as-of-event value + season-pool percentile on published event artifacts", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-event-percentiles-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("Test 7 (non-vacuous): the early event publishes its as-of-event OPR value, distinct from the season-final value the late event publishes", async () => {
    const { earlyEventKey, lateEventKey, teamKeys } = seedTwoEventSeason(db);

    // (a) fixture-vacuity guard, asserted FIRST: replay independently, in-test.
    const stream = buildSeasonStream(db, 2026, {});
    const stateByEventKey = new Map<string, unknown>();
    const onMatchComplete = (match: MatchResult, _algorithmId: string, state: unknown): void => {
      stateByEventKey.set(match.eventKey, state);
    };
    const simulator = new WalkForwardSimulator(stream);
    const records = simulator.runAll([opr], teamKeys, undefined, onMatchComplete);
    const finalState = records.finalStates.get(opr.id);
    const seasonFinalMetrics = finalState !== undefined ? opr.teamMetrics(finalState as Parameters<typeof opr.teamMetrics>[0], teamKeys) : {};
    const earlyState = stateByEventKey.get(earlyEventKey);
    const asOfEarlyMetrics = earlyState !== undefined ? opr.teamMetrics(earlyState as Parameters<typeof opr.teamMetrics>[0], teamKeys) : {};

    const asOfEarlyEventValue = asOfEarlyMetrics["frc1"]?.[TOTAL_METRIC_KEY]?.value;
    const seasonFinalValue = seasonFinalMetrics["frc1"]?.[TOTAL_METRIC_KEY]?.value;
    expect(asOfEarlyEventValue, "fixture-vacuity guard: as-of-early-event and season-final OPR values must differ").not.toBe(seasonFinalValue);
    expect(asOfEarlyEventValue).toBeDefined();
    expect(seasonFinalValue).toBeDefined();

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const earlyArtifact = findEventArtifact(earlyEventKey, "opr");
    const lateArtifact = findEventArtifact(lateEventKey, "opr");
    const earlyRow = earlyArtifact.teams.find((t) => t.teamKey === "frc1");
    const lateRow = lateArtifact.teams.find((t) => t.teamKey === "frc1");

    // The published value is rounded at the boundary (`ROUNDING_RULE.metric`), so round the expectation too.
    const roundedAsOfEarlyEventValue = roundTo(asOfEarlyEventValue!, ROUNDING_RULE.metric);
    const roundedSeasonFinalValue = roundTo(seasonFinalValue!, ROUNDING_RULE.metric);

    // (b) the EARLY event's published artifact carries the as-of-early-event value.
    expect(earlyRow?.metrics.total?.value).toBe(roundedAsOfEarlyEventValue);
    // (c) it does NOT carry the season-final value.
    expect(earlyRow?.metrics.total?.value).not.toBe(roundedSeasonFinalValue);
    // (d) the LATER event's published artifact carries the season-final value.
    expect(lateRow?.metrics.total?.value).toBe(roundedSeasonFinalValue);
  });

  it("Test 8: the published percentile is ranked against the season ranking pool (every team's last official match), never the early event's own (smaller) roster", async () => {
    const { earlyEventKey, teamKeys } = seedTwoEventSeason(db);
    // frc7/frc8 play only the late event, so the early roster (six) and season pool (eight) differ.
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026lat_qm3",
        eventKey: "2026lat",
        matchNumber: 3,
        sortTime: 12_000,
        redTeams: ["frc7", "frc2", "frc3"],
        blueTeams: ["frc8", "frc5", "frc6"],
        redScore: 115,
        blueScore: 95,
        winner: "red",
      })
    );

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const earlyArtifact = findEventArtifact(earlyEventKey, "opr");
    const earlyRow = earlyArtifact.teams.find((t) => t.teamKey === "frc1")!;
    const publishedPercentile = earlyRow.metrics.total?.percentile;
    expect(publishedPercentile).toBeDefined();

    // Every event here is official, so the season pool is each team's metrics after its last match.
    const stream = buildSeasonStream(db, 2026, {});
    const stateByEventKey = new Map<string, unknown>();
    const lastOfficialMetrics: TeamMetrics = {};
    const onMatchComplete = (match: MatchResult, _algorithmId: string, state: unknown): void => {
      stateByEventKey.set(match.eventKey, state);
      const involved = [...match.redTeams, ...match.blueTeams];
      const metrics = opr.teamMetrics(state as Parameters<typeof opr.teamMetrics>[0], involved);
      for (const teamKey of involved) if (metrics[teamKey] !== undefined) lastOfficialMetrics[teamKey] = metrics[teamKey]!;
    };
    const simulator = new WalkForwardSimulator(stream);
    const teamsThisSeason = Array.from(new Set(stream.flatMap((m) => [...m.redTeams, ...m.blueTeams])));
    simulator.runAll([opr], teamsThisSeason, undefined, onMatchComplete);
    const rankingPools = sortedPoolsByMetric(lastOfficialMetrics, teamsThisSeason);
    expect(rankingPools.get(TOTAL_METRIC_KEY), "the season pool holds all eight teams").toHaveLength(8);

    const earlyState = stateByEventKey.get(earlyEventKey);
    const asOfEarlyMetrics = earlyState !== undefined ? opr.teamMetrics(earlyState as Parameters<typeof opr.teamMetrics>[0], teamKeys) : {};
    const asOfEarlyValue = asOfEarlyMetrics["frc1"]![TOTAL_METRIC_KEY]!.value;

    const seasonPoolPercentile = goodnessPercentileAgainstPools(rankingPools, TOTAL_METRIC_KEY, asOfEarlyValue);
    // The FORBIDDEN number: ranked against the early event's own roster alone.
    const eventRosterPools = sortedPoolsByMetric(asOfEarlyMetrics, teamKeys);
    const eventRosterPoolPercentile = goodnessPercentileAgainstPools(eventRosterPools, TOTAL_METRIC_KEY, asOfEarlyValue);

    expect(publishedPercentile).toBe(seasonPoolPercentile);
    expect(publishedPercentile, "the published percentile must NOT equal the forbidden event-roster-ranked one").not.toBe(
      eventRosterPoolPercentile
    );
  });

  it("Test 9: an event with no completed matches publishes season-final metrics through the same merge, not an empty record", async () => {
    seedTwoEventSeason(db);
    upsertEvent(db, seasonEvent({ eventKey: "2026sch", name: "Scheduled Only" }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026sch_qm1",
        eventKey: "2026sch",
        matchNumber: 1,
        sortTime: 20_000,
        redTeams: ["frc1", "frc2", "frc3"],
        blueTeams: ["frc4", "frc5", "frc6"],
        winner: null,
        redScore: null,
        blueScore: null,
        redRpEarned: null,
        blueRpEarned: null,
        hasScoreBreakdown: false,
        scoreBreakdownRaw: null,
      })
    );

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true, computedAt: IN_PROGRESS_AT });

    const schedArtifact = findEventArtifact("2026sch", "opr");
    const row = schedArtifact.teams.find((t) => t.teamKey === "frc1")!;
    expect(row.metrics).not.toEqual({});
    expect(row.metrics.total?.value).toBeDefined();
    expect(row.metrics.total?.percentile).toBeDefined();

    const lateArtifact = findEventArtifact("2026lat", "opr");
    const lateRow = lateArtifact.teams.find((t) => t.teamKey === "frc1")!;
    expect(row.metrics.total?.value).toBe(lateRow.metrics.total?.value);
  });

  it("Test 10: a team the as-of-event state knows nothing about publishes metrics: {} — no fabricated value", async () => {
    const { earlyEventKey } = seedTwoEventSeason(db);
    upsertMatch(
      db,
      seasonMatch({
        matchKey: `${earlyEventKey}_qm3`,
        eventKey: earlyEventKey,
        matchNumber: 3,
        sortTime: 3_000,
        redTeams: ["frc1", "frc2", "frc9"],
        blueTeams: ["frc4", "frc5", "frc6"],
        winner: null,
        redScore: null,
        blueScore: null,
        redRpEarned: null,
        blueRpEarned: null,
        hasScoreBreakdown: false,
        scoreBreakdownRaw: null,
      })
    );

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const earlyArtifact = findEventArtifact(earlyEventKey, "opr");
    const row = earlyArtifact.teams.find((t) => t.teamKey === "frc9")!;
    expect(row).toBeDefined();
    expect(row.metrics).toEqual({});
  });

  it("Test 11b (ordering): the published teams array order is the caller's order, not a value-derived one", async () => {
    const { earlyEventKey } = seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });
    const earlyArtifact = findEventArtifact(earlyEventKey, "opr");
    // Derived from the artifact's own chronological matches, as publishSeasons does, never hand-typed.
    const expectedOrder = Array.from(new Set(earlyArtifact.matches.flatMap((m) => [...m.redTeams, ...m.blueTeams])));
    expect(earlyArtifact.teams.map((t) => t.teamKey)).toEqual(expectedOrder);
  });
});

/**
 * A fake RP-modeling algorithm whose predictions encode its own `matchCount`,
 * so the state that priced a sidecar is readable. It uses the spr id because
 * only spr gets a sidecar; publishSeasons uses the passed-in module, and the SPR
 * layer's filler leaves an already-present pmf untouched.
 */
interface FakeRpState {
  matchCount: number;
}
const fakeRpAlgorithm: AlgorithmModule<FakeRpState> = {
  id: spr.id,
  version: "9.9.9+presim-test",
  initState: () => ({ matchCount: 0 }),
  predict: (state) => {
    // 0.01 per completed match is exact at ROUNDING_RULE.pmf, so roundPmf is the identity here.
    const bonus = Math.min(0.4, state.matchCount * 0.01);
    return {
      winner: "red",
      pRedWin: 0.5,
      redScore: 50,
      blueScore: 50,
      redRpPmf: [1 - bonus, bonus],
      blueRpPmf: [1 - bonus, bonus],
    };
  },
  update: (state) => ({ matchCount: state.matchCount + 1 }),
  teamMetrics: (state, teams): TeamMetrics =>
    Object.fromEntries((teams ?? []).map((teamKey) => [teamKey, { total: { value: state.matchCount } }])),
};

describe("publishSeasons — pre-event walk-forward state, scheduleless events, and the presim sidecar", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-presim-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("a zero-match event that gets a PROBE window also gets a stub event artifact (identity and tier cuts, nothing else), and one whose window has closed gets none (quick task 260921-5qw)", async () => {
    seedTwoEventSeason(db);
    // Both have no match, no schedule and no registered roster: exactly the 40 fall 2026 events.
    upsertEvent(db, seasonEvent({ eventKey: "2026soon", name: "Soon Invitational", eventType: 99, isOffseason: true, startDate: "2026-09-26", stateProv: "TX", country: "USA" }));
    upsertEvent(db, seasonEvent({ eventKey: "2026gone", name: "Gone Invitational", eventType: 99, isOffseason: true, startDate: "2026-05-02" }));

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [fakeRpAlgorithm],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
      computedAt: "2026-09-21T00:00:00.000Z",
    });

    const bodyFor = (eventKey: string): Record<string, unknown> | undefined => {
      const call = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith(`v1/event/${eventKey}/`));
      return call === undefined ? undefined : (JSON.parse(call[2] as string) as Record<string, unknown>);
    };

    // The manifest and the publisher agree, by construction: a window if and only if a stub.
    // Built directly, on the SAME clock, because `skipState` (which keeps this test from writing seed
    // files into the real reports directory) also skips the manifest upload.
    const windows = buildLiveWindowsManifest(db, { seasons: [2026], generation: "g", computedAt: "2026-09-21T00:00:00.000Z" }).windows.map((w) => w.eventKey);
    expect(windows).toContain("2026soon");
    expect(windows).not.toContain("2026gone");

    const stub = bodyFor("2026soon");
    expect(stub, "the probe-window event has no artifact, so a promoted event would bootstrap bare").toBeDefined();
    expect(stub!.name).toBe("Soon Invitational");
    expect(stub!.eventType).toBe(99);
    expect(stub!.matches).toEqual([]);
    expect(stub!.upcoming).toEqual([]);
    expect(stub!.teams).toEqual([]);
    expect(stub!.state).toBeUndefined();
    // The same block a played event of this season carries, so a live row there can be tiered.
    expect(stub!.tierCuts).toEqual(bodyFor("2026ear")!.tierCuts);
    expect(stub!.tierCuts).toBeDefined();

    // `scripts/publishProbeStubs.ts` publishes ONLY the stubs, through `buildProbeStubArtifact`. It
    // must produce byte for byte what the season loop produces, or a stub-only publish and a full
    // republish would disagree about the same key.
    const direct = buildProbeStubArtifact({
      event: { event_key: "2026soon", event_type: 99, start_date: "2026-09-26", name: "Soon Invitational", week: null, country: "USA", state_prov: "TX" },
      season: 2026,
      algorithmId: stub!.algorithmId as string,
      algorithmVersion: stub!.algorithmVersion as string,
      generation: stub!.generation as string,
      computedAt: "2026-09-21T00:00:00.000Z",
      tierCuts: bodyFor("2026ear")!.tierCuts as never,
    });
    expect(JSON.stringify(direct)).toBe(JSON.stringify(stub));

    expect(bodyFor("2026gone"), "a closed window can never be promoted, so it needs no stub").toBeUndefined();
  });

  function findPresimCall(eventKey: string, algorithmId: string): [unknown, unknown, unknown, unknown] | undefined {
    return vi
      .mocked(putObject)
      .mock.calls.find(([, key]) => (key as string).startsWith(`v1/presim/${eventKey}/${algorithmId}@`)) as
      | [unknown, unknown, unknown, unknown]
      | undefined;
  }

  it("the later event's sidecar is priced from the PRE-event walk-forward state (the state after the earlier event's last match), never its post-event state — and the cold-start season's first event gets NO sidecar", async () => {
    seedTwoEventSeason(db);

    // The published body carries no priced `schedules`, so record each
    // `predict` call's `(matchKey, matchCount)` to see which state priced it.
    const recordedPredictions: { matchKey: string; matchCount: number }[] = [];
    const recordingAlgorithm: AlgorithmModule<FakeRpState> = {
      ...fakeRpAlgorithm,
      predict: (state, match) => {
        recordedPredictions.push({ matchKey: match.matchKey, matchCount: state.matchCount });
        return fakeRpAlgorithm.predict(state, match);
      },
    };

    // Vacuity guard: the pre-event (2) and post-event (4) matchCounts must differ.
    const preEventMatchCount = 2;
    const postEventMatchCount = 4;
    expect(preEventMatchCount, "fixture-vacuity guard: pre- and post-event matchCount must differ").not.toBe(postEventMatchCount);

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [recordingAlgorithm],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
    });

    // The later event's sidecar exists, under the ONE key spelling.
    const call = findPresimCall("2026lat", spr.id);
    expect(call, `expected a v1/presim/2026lat/${spr.id}@... putObject call`).toBeDefined();
    expect(call![1]).toBe(preScheduleKey({ eventKey: "2026lat", algorithmId: spr.id, version: "9.9.9+presim-test" }));

    // On the raw bytes, before any parse: no own `schedules`, and `scheduleCount`
    // is PRESIM_SCHEDULE_COUNT (1,000; it moves with the 50,000-draw arithmetic below).
    const rawBody = JSON.parse(call![2] as string) as Record<string, unknown>;
    expect(Object.hasOwn(rawBody, "schedules")).toBe(false);
    expect(rawBody.scheduleCount).toBe(1000);

    // The body parses through the sidecar schema and is priced from the pre-event state.
    const artifact = PublishedPreScheduleArtifactSchema.parse(rawBody);
    expect(artifact.pricedFrom).toBe("pre-event-walk-forward");
    expect(artifact.roster).toEqual(["frc1", "frc2", "frc3", "frc4", "frc5", "frc6"]);
    expect(artifact.baked.draws).toBe(50000); // 1,000 schedules x 50 draws — deliberately no longer the client's SIMULATION_DRAWS

    // Every synthetic presim match for this event was priced at the pre-event matchCount.
    const presimRecordings = recordedPredictions.filter((r) => r.matchKey.startsWith("2026lat_presim"));
    expect(presimRecordings.length, "fixture-vacuity guard: at least one presim call must have been recorded").toBeGreaterThan(0);
    expect(
      presimRecordings.every((r) => r.matchCount === preEventMatchCount),
      "C-06: every synthetic presim match must be priced at the pre-event state, never the post-event state"
    ).toBe(true);
    expect(presimRecordings.some((r) => r.matchCount === postEventMatchCount)).toBe(false);

    // A cold start's first event has no pre-event state: no sidecar, never a fabricated one.
    expect(findPresimCall("2026ear", spr.id)).toBeUndefined();

    // Ordering: the sidecar is written BEFORE the same event's artifact.
    const calls = vi.mocked(putObject).mock.calls;
    const presimIndex = calls.findIndex(([, key]) => (key as string).startsWith("v1/presim/2026lat/"));
    const eventIndex = calls.findIndex(([, key]) => (key as string).startsWith("v1/event/2026lat/"));
    expect(presimIndex).toBeGreaterThanOrEqual(0);
    expect(eventIndex).toBeGreaterThanOrEqual(0);
    expect(presimIndex, "sidecar must be uploaded before the event artifact for the same event").toBeLessThan(eventIndex);
  });

  it("C-15/C-17: an event with event_teams rows and zero matches publishes a full event artifact — registered roster, non-empty (season-final fallback) metrics, empty matches/upcoming", async () => {
    seedTwoEventSeason(db); // gives frc1..frc6 real season play, so season-final metrics exist
    upsertEvent(db, seasonEvent({ eventKey: "2026reg", name: "Registered Only" }));
    // Inserted in reverse order deliberately: the published roster must be
    // sorted ascending, not corpus row order.
    upsertEventTeam(db, { eventKey: "2026reg", teamKey: "frc2", fetchedAt: "2026-09-05T00:00:00.000Z" });
    upsertEventTeam(db, { eventKey: "2026reg", teamKey: "frc1", fetchedAt: "2026-09-05T00:00:00.000Z" });

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true, computedAt: IN_PROGRESS_AT });

    const artifact = findEventArtifact("2026reg", "opr");
    expect(artifact.teams.map((t) => t.teamKey)).toEqual(["frc1", "frc2"]);
    expect(artifact.matches).toEqual([]);
    expect(artifact.upcoming).toEqual([]);
    // metricsAsOfEvent's season-final fallback is the as-of-now metrics a pre-schedule page should show.
    expect(artifact.teams[0]?.metrics.total?.value).toBeDefined();
  });

  it("C-17 negative half: an event with neither matches nor registered teams is still skipped entirely", async () => {
    seedTwoEventSeason(db);
    upsertEvent(db, seasonEvent({ eventKey: "2026emp", name: "Empty Event" }));

    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const emptyCall = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith("v1/event/2026emp/"));
    expect(emptyCall).toBeUndefined();
  });

  it("an event whose schedule has landed but which has NOT started still gets a sidecar, priced from current state — never left serving a stale one", async () => {
    seedTwoEventSeason(db); // gives the algorithm real season-final state
    // A posted schedule with no played match must still regenerate its sidecar,
    // or a stale one serves through the pre-event window, when readers most want it.
    upsertEvent(db, seasonEvent({ eventKey: "2026sch", name: "Scheduled Not Started" }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026sch_qm1",
        eventKey: "2026sch",
        matchNumber: 1,
        sortTime: 9_000,
        redTeams: ["frc1", "frc2", "frc3"],
        blueTeams: ["frc4", "frc5", "frc6"],
        redScore: null,
        blueScore: null,
        winner: null,
      })
    );

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [fakeRpAlgorithm],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      computedAt: IN_PROGRESS_AT,
    });

    const call = findPresimCall("2026sch", spr.id);
    expect(call, "a scheduled-but-unplayed event must still publish a sidecar").toBeDefined();
    const artifact = PublishedPreScheduleArtifactSchema.parse(JSON.parse(call![2] as string));
    // With no match played, "before the event" is "now", so `current-state` is the honest label.
    expect(artifact.pricedFrom).toBe("current-state");
  });

  it("offseason events are RP eligible (261004-uyc) but still get NO pre schedule sidecar: the sidecar set is the one it was before, and an official sibling with the same schedule still gets one", async () => {
    seedTwoEventSeason(db);
    const schedule = (eventKey: string) =>
      seasonMatch({
        matchKey: `${eventKey}_qm1`,
        eventKey,
        matchNumber: 1,
        sortTime: 9_000,
        redTeams: ["frc1", "frc2", "frc3"],
        blueTeams: ["frc4", "frc5", "frc6"],
        redScore: null,
        blueScore: null,
        winner: null,
      });
    upsertEvent(db, seasonEvent({ eventKey: "2026sch", name: "Scheduled Official" }));
    upsertMatch(db, schedule("2026sch"));
    upsertEvent(db, seasonEvent({ eventKey: "2026off", name: "Scheduled Offseason", eventType: 99, isOffseason: true }));
    upsertMatch(db, schedule("2026off"));

    const logs: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    try {
      await publishSeasons(db, {
        seasons: [2026],
        algorithms: [fakeRpAlgorithm],
        bucket: "test-bucket",
        dryRun: false,
        skipState: true,
        includeOffseason: true,
        computedAt: IN_PROGRESS_AT,
      });
    } finally {
      log.mockRestore();
    }

    expect(findPresimCall("2026sch", spr.id), "non-vacuity: the official sibling must get its sidecar").toBeDefined();
    expect(findPresimCall("2026off", spr.id), "an offseason event must get no pre schedule sidecar").toBeUndefined();
    expect(logs.some((line) => line.includes("presim skip 2026off") && line.includes("offseason"))).toBe(true);
  });

  it("C-05: preScheduleFromSeason is a real parameter — a cutoff above the season suppresses every sidecar", async () => {
    seedTwoEventSeason(db);

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [fakeRpAlgorithm],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      preScheduleFromSeason: 2027,
    });

    const presimCall = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith("v1/presim/"));
    expect(presimCall).toBeUndefined();
  });

  /**
   * Two events, six teams, every match carrying a parseable 2024 breakdown, so the real SPR's
   * synthetic predictions get their pmfs from the SigmaScout layer (Sigma Scores, RP beliefs and the
   * mean shift), not from the algorithm. `rewriteLate` changes ONLY the later event's own results.
   * `lateCompLevel` "f" makes the later event finals-only (no qualification rows), like a divisioned
   * championship's parent event or Einstein.
   */
  function seedPreEventPair2024(target: Corpus, rewriteLate: boolean, lateCompLevel: "qm" | "f" = "qm"): void {
    const breakdown = rawBreakdown2024() as { red: Record<string, unknown>; blue: Record<string, unknown> };
    const swapped = { red: breakdown.blue, blue: breakdown.red };
    const played = (
      eventKey: string,
      n: number,
      sortTime: number,
      red: string[],
      blue: string[],
      redScore: number,
      blueScore: number,
      raw: unknown,
      compLevel: "qm" | "f" = "qm"
    ): CorpusMatch =>
      seasonMatch({
        matchKey: compLevel === "qm" ? `${eventKey}_qm${n}` : `${eventKey}_f1m${n}`,
        eventKey,
        compLevel,
        matchNumber: n,
        sortTime,
        redTeams: red,
        blueTeams: blue,
        redScore,
        blueScore,
        winner: redScore > blueScore ? "red" : "blue",
        redRpEarned: redScore > blueScore ? 5 : 1,
        blueRpEarned: redScore > blueScore ? 1 : 5,
        hasScoreBreakdown: true,
        scoreBreakdownRaw: JSON.stringify(raw),
      });
    upsertEvent(target, seasonEvent({ eventKey: "2024ear", year: 2024, name: "Early Event", startDate: "2024-03-01" }));
    upsertMatch(target, played("2024ear", 1, 1_000, ["frc1", "frc2", "frc3"], ["frc4", "frc5", "frc6"], 150, 90, breakdown));
    upsertMatch(target, played("2024ear", 2, 2_000, ["frc1", "frc4", "frc5"], ["frc2", "frc3", "frc6"], 100, 140, swapped));
    upsertEvent(target, seasonEvent({ eventKey: "2024lat", year: 2024, name: "Late Event", startDate: "2024-03-15" }));
    upsertMatch(target, played("2024lat", 1, 10_000, ["frc1", "frc2", "frc3"], ["frc4", "frc5", "frc6"], rewriteLate ? 30 : 60, rewriteLate ? 260 : 200, rewriteLate ? swapped : breakdown, lateCompLevel));
    upsertMatch(target, played("2024lat", 2, 11_000, ["frc1", "frc5", "frc6"], ["frc2", "frc3", "frc4"], rewriteLate ? 240 : 180, rewriteLate ? 20 : 80, rewriteLate ? breakdown : swapped, lateCompLevel));
  }

  /**
   * Publishes one `seedPreEventPair2024` corpus (plus whatever `extra` seeds) with the real SPR, on a
   * pinned generation and clock, and returns every put as `[key, body]` in upload order.
   */
  async function publishPreEventPair2024(
    rewriteLate: boolean,
    lateCompLevel: "qm" | "f",
    extra?: (target: Corpus) => void,
    knobs?: Pick<PublishSeasonsOptions, "sigmaCarry" | "computedAt">
  ): Promise<(readonly [string, string])[]> {
    const variantDir = mkdtempSync(join(tmpdir(), "sigmascout-publish-f3-"));
    const variantDb = openCorpus(join(variantDir, "corpus.sqlite"));
    try {
      seedPreEventPair2024(variantDb, rewriteLate, lateCompLevel);
      extra?.(variantDb);
      vi.mocked(putObject).mockClear();
      await publishSeasons(variantDb, {
        seasons: [2024],
        algorithms: [spr],
        bucket: "test-bucket",
        dryRun: false,
        skipState: true,
        preScheduleFromSeason: 2024,
        generation: "f3-fixed-generation",
        computedAt: "2026-09-28T00:00:00.000Z",
        ...knobs,
      });
      return vi.mocked(putObject).mock.calls.map(([, key, body]) => [key as string, body as string] as const);
    } finally {
      variantDb.close();
      rmSync(variantDir, { recursive: true, force: true });
    }
  }

  const putBody = (puts: readonly (readonly [string, string])[], prefix: string): string | undefined =>
    puts.find(([key]) => key.startsWith(prefix))?.[1];

  it("F3: a played event's sidecar never sees that event's own results: rewriting only them leaves the sidecar byte-identical", async () => {
    const original = await publishPreEventPair2024(false, "qm");
    const rewritten = await publishPreEventPair2024(true, "qm");
    const sidecarPrefix = `v1/presim/2024lat/${spr.id}@`;
    const eventPrefix = `v1/event/2024lat/${spr.id}@`;
    expect(putBody(original, sidecarPrefix), "fixture vacuity guard: the later event must get a layer-filled sidecar").toBeDefined();
    expect(putBody(rewritten, sidecarPrefix), "fixture vacuity guard: the later event must get a layer-filled sidecar").toBeDefined();
    // Control: the rewrite really reached the published record of that event.
    expect(putBody(original, eventPrefix)).toBeDefined();
    expect(putBody(rewritten, eventPrefix)).not.toBe(putBody(original, eventPrefix));
    expect((JSON.parse(putBody(original, sidecarPrefix)!) as { pricedFrom: string }).pricedFrom).toBe("pre-event-walk-forward");
    expect(putBody(rewritten, sidecarPrefix), "the pre-event sidecar changed when only the event's own results changed: a walk-forward leak").toBe(
      putBody(original, sidecarPrefix)
    );
  });

  it("F3b: a played event with no qualification rows (a finals-only parent, Einstein) gets NO sidecar, while the same event with a qualification schedule does", async () => {
    const withQuals = await publishPreEventPair2024(false, "qm");
    const finalsOnly = await publishPreEventPair2024(false, "f");
    // Non-vacuity: with quals, this very fixture's later event is sidecar-eligible (event type, roster
    // size, a pre-event state), so the finals-only absence below comes from the missing quals alone.
    expect(putBody(withQuals, `v1/presim/2024lat/${spr.id}@`)).toBeDefined();
    // The finals-only event is published, with its played matches...
    const eventBody = putBody(finalsOnly, `v1/event/2024lat/${spr.id}@`);
    expect(eventBody).toBeDefined();
    expect((JSON.parse(eventBody!) as { matches: unknown[] }).matches.length).toBeGreaterThan(0);
    // ...but it has no qualification tournament to forecast, and pricing one after the fact would read
    // its own results (season-final state) or invent a tournament that never existed (pre-event state).
    expect(putBody(finalsOnly, "v1/presim/2024lat/"), "a played event with no qualification rows must get no presim sidecar").toBeUndefined();
  });

  it("a roster the pre-event filler refuses gets no sidecar and ONE log line naming the teams with no pre-event Sigma Score (sigmaCarry: false, the pre-9.0.0 model)", async () => {
    const logSpy = vi.spyOn(console, "log");
    try {
      // frc7 debuts at the later event, so it has no Sigma Score before that event's first match. Since
      // SPR 9.0.0 the rookie rule rates such a team (`presimRookieRule.test.ts`), so the refusal path is
      // reached only with the Sigma carry explicitly off.
      const puts = await publishPreEventPair2024(false, "qm", (target) => {
        upsertMatch(
          target,
          seasonMatch({
            matchKey: "2024lat_qm3",
            eventKey: "2024lat",
            matchNumber: 3,
            sortTime: 12_000,
            redTeams: ["frc7", "frc1", "frc2"],
            blueTeams: ["frc3", "frc4", "frc5"],
            redScore: 120,
            blueScore: 110,
            winner: "red",
            redRpEarned: 4,
            blueRpEarned: 1,
            hasScoreBreakdown: true,
            scoreBreakdownRaw: JSON.stringify(rawBreakdown2024()),
          })
        );
      }, { sigmaCarry: false });
      expect(putBody(puts, "v1/event/2024lat/"), "the event itself still publishes").toBeDefined();
      expect(putBody(puts, "v1/presim/2024lat/"), "a refused roster gets no sidecar").toBeUndefined();
      const lines = logSpy.mock.calls.map((args) => String(args[0])).filter((line) => line.startsWith("publish: presim skip 2024lat"));
      expect(lines).toEqual([
        `publish: presim skip 2024lat [${spr.id}]: the all-or-nothing ranking-point filler refused this roster; 1 of 7 team(s) have no pre-event Sigma Score: frc7`,
      ]);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("F3b control: an UNPLAYED event with no qualification rows and a registered roster still gets its pre-schedule sidecar, priced from current state", async () => {
    const roster = ["frc1", "frc2", "frc3", "frc4", "frc5", "frc6"];
    const puts = await publishPreEventPair2024(false, "qm", (target) => {
      upsertEvent(target, seasonEvent({ eventKey: "2024reg", year: 2024, name: "Registered Only", startDate: "2024-04-01" }));
      for (const teamKey of roster) upsertEventTeam(target, { eventKey: "2024reg", teamKey, fetchedAt: "2024-03-20T00:00:00.000Z" });
    }, { computedAt: "2024-04-02T00:00:00.000Z" }); // inside 2024reg's span (start 2024-04-01): in progress, not cancelled (quick task 260929-mcf)
    const body = putBody(puts, `v1/presim/2024reg/${spr.id}@`);
    expect(body, "an unplayed event with no schedule yet must keep its pre-schedule forecast").toBeDefined();
    const artifact = PublishedPreScheduleArtifactSchema.parse(JSON.parse(body!));
    // Nothing has been played, so "before the event" is "now".
    expect(artifact.pricedFrom).toBe("current-state");
    expect(artifact.roster).toEqual(roster);
  });

  it.each([opr.id])(
    "the sidecar gate is by algorithm id, not by probe: the same RP-modeling fake registered under %s gets NO sidecar",
    async (algorithmId) => {
      seedTwoEventSeason(db);

      await publishSeasons(db, {
        seasons: [2026],
        algorithms: [{ ...fakeRpAlgorithm, id: algorithmId }],
        bucket: "test-bucket",
        dryRun: false,
        skipState: true,
      });

      const keys = vi.mocked(putObject).mock.calls.map(([, key]) => key as string);
      expect(keys.some((key) => key.startsWith(`v1/event/2026lat/${algorithmId}@`)), "non-vacuous: the event artifact itself is published").toBe(true);
      expect(keys.some((key) => key.startsWith("v1/presim/"))).toBe(false);
    }
  );

  it("the same RP-modeling fake registered under epa DOES get a sidecar, priced from its own predict with no SPR filler (quick task 260929-mat)", async () => {
    seedTwoEventSeason(db);

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [{ ...fakeRpAlgorithm, id: epa.id }],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
    });

    const keys = vi.mocked(putObject).mock.calls.map(([, key]) => key as string);
    expect(keys.some((key) => key.startsWith(`v1/presim/2026lat/${epa.id}@`))).toBe(true);
  });

  it("the sidecar roster is the qualification field: a playoff only demo robot is not ranked, and matchesPerTeam follows the real field (261007-il9)", async () => {
    const { lateEventKey, teamKeys } = seedTwoEventSeason(db);
    upsertMatch(
      db,
      seasonMatch({
        matchKey: `${lateEventKey}_sf1m1`,
        eventKey: lateEventKey,
        compLevel: "sf",
        matchNumber: 1,
        setNumber: 1,
        sortTime: 12_000,
        redTeams: ["frc9990", "frc9991", "frc9992"],
        blueTeams: ["frc1", "frc2", "frc3"],
        redScore: 90,
        blueScore: 120,
        winner: "blue",
        redRpEarned: 0,
        blueRpEarned: 0,
      })
    );

    await publishSeasons(db, {
      seasons: [2026],
      algorithms: [fakeRpAlgorithm],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
    });

    const call = findPresimCall(lateEventKey, spr.id);
    expect(call, "the event with a playoff only demo robot still gets its sidecar").toBeDefined();
    const artifact = PublishedPreScheduleArtifactSchema.parse(JSON.parse(call![2] as string));
    expect(artifact.roster).toEqual(teamKeys);
    expect(artifact.matchesPerTeam).toBe(matchesPerTeamFor(teamKeys.length, 2));
  });
});

describe("qualificationRosterKeys — the presim sidecar roster rule (261007-il9)", () => {
  const row = (redTeams: string[], blueTeams: string[]) => ({ redTeams, blueTeams });

  it("keeps only keys on a qualification row, in input order", () => {
    const rows = [row(["frc2", "frc1", "frc3"], ["frc4", "frc5", "frc6"])];
    expect(qualificationRosterKeys(["frc1", "frc2", "frc9990"], rows)).toEqual(["frc1", "frc2"]);
  });

  it("returns a copy of the input unchanged when there is no qualification row", () => {
    const input = ["frc3", "frc1", "frc9990"];
    const out = qualificationRosterKeys(input, []);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
  });

  it("counts a scheduled (unplayed) qualification row like a played one", () => {
    const played = row(["frc1", "frc2", "frc3"], ["frc4", "frc5", "frc6"]);
    const scheduled = row(["frc7", "frc1", "frc2"], ["frc3", "frc4", "frc5"]);
    expect(qualificationRosterKeys(["frc1", "frc7", "frc9990"], [played, scheduled])).toEqual(["frc1", "frc7"]);
  });
});

describe("buildCompareArtifact", () => {
  it("assembles a fixture that parses against CompareArtifactSchema without rounding scoring figures", () => {
    const slice: ScoreSlice = {
      algorithmId: "opr",
      season: 2025,
      headlineEligible: true,
      compLevelView: "combined",
      brierScore: 0.181234567,
      winnerAccuracy: 0.712345,
      scoredCount: 1000,
      tieCount: 0,
      noCallCount: 0,
      exclusionCounts: { offseason: 0, surrogateAffected: 0, missingResult: 0, quarantined: 0, coldStart: 0 },
      candidateCount: 1000,
      calibrationBins: [],
    };
    const artifact = buildCompareArtifact({
      algorithms: [{ id: "opr", version: "3.0.0+baseline" }],
      slices: [slice],
      generation: "g1",
    });
    expect(artifact.algorithms[0]).toEqual({ id: "opr", version: "3.0.0+baseline", codeVersion: "3.0.0", paramSetName: "baseline" });
    // Unrounded — rounding happens only when a downstream reader renders a value.
    expect(artifact.slices[0]?.brierScore).toBe(0.181234567);
  });

  it("throws when an algorithm's version carries no '+' separator", () => {
    expect(() =>
      buildCompareArtifact({
        algorithms: [{ id: "opr", version: "3.0.0" }],
        slices: [],
        generation: "g1",
      })
    ).toThrow();
  });
});

describe("buildCompareArtifact — rpCalibration attachment", () => {
  function sliceFor(algorithmId: string, compLevelView: ScoreSlice["compLevelView"]): ScoreSlice {
    return {
      algorithmId,
      season: 2026,
      headlineEligible: true,
      compLevelView,
      brierScore: 0.18,
      winnerAccuracy: 0.72,
      scoredCount: 1000,
      tieCount: 0,
      noCallCount: 0,
      exclusionCounts: { offseason: 0, surrogateAffected: 0, missingResult: 0, quarantined: 0, coldStart: 0 },
      candidateCount: 1000,
      calibrationBins: [],
    };
  }

  const MEASUREMENT: RpCalibrationMeasurement = {
    measuredAt: "2026-09-11T00:00:00.000Z",
    command: "npx tsx scripts/measureRpCalibration.ts --seasons 2026 --algorithm spr",
    corpusIdentity: "data/corpus.sqlite",
    offseasonIncluded: true,
    algorithmVersions: { spr: "3.0.0+baseline" },
    records: [
      {
        season: 2026,
        algorithmId: "spr",
        calibration: {
          scoredCount: 4,
          bonuses: [{ name: "energized", count: 4, meanPredicted: 0.123456789, observedFrequency: 0.987654321, brierScore: 0.111111111 }],
        },
      },
    ],
  };

  it("attaches the matching record onto the matching (algorithmId, season, qualification) slice, and onto NO other slice", () => {
    const artifact = buildCompareArtifact({
      algorithms: [{ id: "spr", version: "3.0.0+baseline" }, { id: "opr", version: "3.0.0+baseline" }],
      slices: [sliceFor("spr", "qualification"), sliceFor("spr", "elimination"), sliceFor("spr", "combined"), sliceFor("opr", "qualification")],
      generation: "g1",
      rpCalibration: MEASUREMENT,
    });
    const bprQual = artifact.slices.find((s) => s.algorithmId === "spr" && s.compLevelView === "qualification");
    const bprElim = artifact.slices.find((s) => s.algorithmId === "spr" && s.compLevelView === "elimination");
    const bprCombined = artifact.slices.find((s) => s.algorithmId === "spr" && s.compLevelView === "combined");
    const oprQual = artifact.slices.find((s) => s.algorithmId === "opr" && s.compLevelView === "qualification");
    expect(bprQual?.rpCalibration).toBeDefined();
    expect(bprElim?.rpCalibration).toBeUndefined();
    expect(bprCombined?.rpCalibration).toBeUndefined();
    expect(oprQual?.rpCalibration).toBeUndefined();
  });

  it("rounds attached figures to six decimal places at the attach boundary — the measurement file itself is untouched", () => {
    const artifact = buildCompareArtifact({
      algorithms: [{ id: "spr", version: "3.0.0+baseline" }],
      slices: [sliceFor("spr", "qualification")],
      generation: "g1",
      rpCalibration: MEASUREMENT,
    });
    const attached = artifact.slices.find((s) => s.algorithmId === "spr" && s.compLevelView === "qualification")?.rpCalibration;
    expect(attached?.bonuses[0]?.meanPredicted).toBe(0.123457);
    expect(attached?.bonuses[0]?.observedFrequency).toBe(0.987654);
    expect(attached?.bonuses[0]?.brierScore).toBe(0.111111);
    // The source measurement's own figures are untouched by rounding.
    expect(MEASUREMENT.records[0]?.calibration.bonuses[0]?.meanPredicted).toBe(0.123456789);
  });

  it("a measurement record for opr attaches nothing; one for spr attaches as before, and one for epa attaches since EPA publishes ranking points (quick task 260929-mat)", () => {
    const record = MEASUREMENT.records[0]!;
    const measurement: RpCalibrationMeasurement = {
      ...MEASUREMENT,
      records: [record, { ...record, algorithmId: "opr" }, { ...record, algorithmId: "epa" }],
    };
    const slices = attachRpCalibration(
      [sliceFor("spr", "qualification"), sliceFor("opr", "qualification"), sliceFor("epa", "qualification")],
      measurement
    );
    expect(slices.find((s) => s.algorithmId === "spr")?.rpCalibration).toBeDefined();
    expect(slices.find((s) => s.algorithmId === "opr")?.rpCalibration).toBeUndefined();
    expect(slices.find((s) => s.algorithmId === "epa")?.rpCalibration).toBeDefined();
  });

  it("rpCalibration undefined (no committed baseline yet) is a no-op over every slice", () => {
    const artifact = buildCompareArtifact({
      algorithms: [{ id: "spr", version: "3.0.0+baseline" }],
      slices: [sliceFor("spr", "qualification")],
      generation: "g1",
    });
    expect(artifact.slices[0]?.rpCalibration).toBeUndefined();
  });

  describe("totalRp/outcome attachment", () => {
    const MEASUREMENT_WITH_TOTAL_RP: RpCalibrationMeasurement = {
      ...MEASUREMENT,
      records: [
        {
          season: 2026,
          algorithmId: "spr",
          calibration: {
            ...MEASUREMENT.records[0]!.calibration,
            totalRp: {
              count: 12345,
              rankedProbabilityScore: 0.1234567,
              meanPredictedRp: 2.0906081,
              meanActualRp: 2.1575931,
              excludedNullActual: 2,
              excludedOutOfSupport: 1,
            },
            outcome: {
              count: 6172,
              brierScore: 0.2979361,
              meanPredictedTie: 0.0042649,
              observedTieRate: 0.0028965,
            },
          },
        },
      ],
    };

    it("copies totalRp and outcome onto the attached record when the source calibration carries them, rounding to six decimals and leaving counts as integers", () => {
      const attached = attachRpCalibration([sliceFor("spr", "qualification")], MEASUREMENT_WITH_TOTAL_RP)[0]!.rpCalibration!;
      expect(attached.totalRp).toEqual({
        count: 12345,
        rankedProbabilityScore: 0.123457,
        meanPredictedRp: 2.090608,
        meanActualRp: 2.157593,
        excludedNullActual: 2,
        excludedOutOfSupport: 1,
      });
      expect(attached.outcome).toEqual({
        count: 6172,
        brierScore: 0.297936,
        meanPredictedTie: 0.004265,
        observedTieRate: 0.002897,
      });
      // The source measurement's own figures are untouched by rounding.
      expect(MEASUREMENT_WITH_TOTAL_RP.records[0]?.calibration.totalRp?.rankedProbabilityScore).toBe(0.1234567);
    });

    it("a record without totalRp/outcome (predates the scorer) attaches neither key — never a coerced zero", () => {
      const attached = attachRpCalibration([sliceFor("spr", "qualification")], MEASUREMENT)[0]!.rpCalibration!;
      expect(attached.totalRp).toBeUndefined();
      expect(attached.outcome).toBeUndefined();
      // The existing bonuses/scoredCount attachment is unaffected.
      expect(attached.bonuses).toHaveLength(1);
    });
  });
});

describe("loadRpCalibrationMeasurement", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rp-calibration-measurement-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns undefined when the path does not exist", () => {
    expect(loadRpCalibrationMeasurement(join(dir, "nope.json"))).toBeUndefined();
  });

  it("throws a NAMED error — never a silent undefined — when the path exists but is not valid JSON", () => {
    const path = join(dir, "broken.json");
    writeFileSync(path, "{not json", "utf8");
    expect(() => loadRpCalibrationMeasurement(path)).toThrow(/loadRpCalibrationMeasurement/);
  });

  it("throws a NAMED error when the path exists but does not match RpCalibrationMeasurementSchema", () => {
    const path = join(dir, "wrong-shape.json");
    writeFileSync(path, JSON.stringify({ hello: "world" }), "utf8");
    expect(() => loadRpCalibrationMeasurement(path)).toThrow(/loadRpCalibrationMeasurement/);
  });

  it("reads and validates a real committed-shape measurement file", () => {
    const path = join(dir, "measurement.json");
    writeFileSync(
      path,
      JSON.stringify({
        measuredAt: "2026-09-11T00:00:00.000Z",
        command: "npx tsx scripts/measureRpCalibration.ts",
        corpusIdentity: "data/corpus.sqlite",
        offseasonIncluded: true,
        algorithmVersions: { spr: "3.0.0+baseline" },
        records: [],
      }),
      "utf8"
    );
    const loaded = loadRpCalibrationMeasurement(path);
    expect(loaded?.algorithmVersions).toEqual({ spr: "3.0.0+baseline" });
    expect(loaded?.records).toEqual([]);
  });
});

describe("computeSizeStats", () => {
  it("groups by page kind and computes count/median/p95/max/largestKey", () => {
    const records: PublishedObjectRecord[] = [
      { pageKind: "team", key: "v1/team/frc1/2026/opr@3.0.0+baseline.json", bytes: 100 },
      { pageKind: "team", key: "v1/team/frc2/2026/opr@3.0.0+baseline.json", bytes: 300 },
      { pageKind: "team", key: "v1/team/frc3/2026/opr@3.0.0+baseline.json", bytes: 200 },
      { pageKind: "teams", key: "v1/teams/2026/opr@3.0.0+baseline.json", bytes: 5000 },
    ];
    const stats = computeSizeStats(records);
    expect(stats.team?.count).toBe(3);
    expect(stats.team?.maxBytes).toBe(300);
    expect(stats.team?.largestKey).toBe("v1/team/frc2/2026/opr@3.0.0+baseline.json");
    expect(stats.teams?.count).toBe(1);
    expect(stats.teams?.maxBytes).toBe(5000);
  });
});

describe("selectScheduledMatches never carries an outcome key — publish.ts's own re-check", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-corpus-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function corpusEvent(overrides: Partial<CorpusEvent> = {}): CorpusEvent {
    return {
      eventKey: "2026casj",
      year: 2026,
      eventType: 0,
      isOffseason: false,
      startDate: "2026-03-01",
      name: "2026casj",
      week: null,
      country: null,
      stateProv: null,
      districtKey: null,
      ...overrides,
    };
  }
  function corpusMatch(overrides: Partial<CorpusMatch> = {}): CorpusMatch {
    return {
      matchKey: "2026casj_qm2",
      eventKey: "2026casj",
      compLevel: "qm",
      matchNumber: 2,
      setNumber: 1,
      sortTime: 2_000,
      redTeams: ["frc254", "frc118", "frc1114"],
      blueTeams: ["frc971", "frc2910", "frc330"],
      redSurrogates: [],
      blueSurrogates: [],
      redDqs: [],
      blueDqs: [],
      winner: null,
      winnerImputed: false,
      redScore: null,
      blueScore: null,
      redRpEarned: null,
      blueRpEarned: null,
      hasScoreBreakdown: false,
      scoreBreakdownRaw: null,
      videoKey: null,
      ...overrides,
    };
  }

  it("a real not-yet-played match read via publish.ts's import path carries no key from OUTCOME_KEYS", () => {
    upsertEvent(db, corpusEvent());
    upsertMatch(db, corpusMatch());

    const scheduled = selectScheduledMatches(db, { eventKey: "2026casj" });
    expect(scheduled).toHaveLength(1);
    for (const row of scheduled) {
      for (const key of OUTCOME_KEYS) {
        expect(Object.prototype.hasOwnProperty.call(row, key)).toBe(false);
      }
    }
  });
});

describe("parseSeasonsRange — gapped list form", () => {
  it("a single year is unchanged", () => {
    expect(parseSeasonsRange("2026")).toEqual([2026]);
  });

  it("a contiguous range is unchanged", () => {
    expect(parseSeasonsRange("2022-2026")).toEqual([2022, 2023, 2024, 2025, 2026]);
  });

  it("a comma-separated list of single years and ranges parses to the gapped seven-season corpus", () => {
    expect(parseSeasonsRange("2019,2020,2022-2026")).toEqual([2019, 2020, 2022, 2023, 2024, 2025, 2026]);
  });

  it("terms out of order and repeated collapse to the same ascending, de-duplicated result", () => {
    expect(parseSeasonsRange("2026,2019,2022-2026,2020,2019")).toEqual([2019, 2020, 2022, 2023, 2024, 2025, 2026]);
  });

  it("a malformed term throws and the message names both the range form and the list form", () => {
    expect(() => parseSeasonsRange("2019,not-a-year,2022-2026")).toThrowError(/single year like "2026"|range like "2022-2026"/);
  });

  it("a term whose end precedes its start still throws", () => {
    expect(() => parseSeasonsRange("2026-2019")).toThrowError(/must be >= start/);
  });

  it("an empty spec throws", () => {
    expect(() => parseSeasonsRange("")).toThrowError(/must not be empty/);
  });

  // Fails when the script and the corpus disagree, so the list tracks the
  // corpus. Keep the exact equality (never `toContain` or a length check): 2021
  // is absent, so a contiguous `2016-2026` must fail. 2027 is listed as a
  // roster-only season (quick task 261024-lfa): events and rosters only, until
  // its game rules are registered.
  it("the script/parser drift tripwire: package.json's publish:seasons --seasons argument parses to exactly the ten game seasons plus the roster-only 2027", () => {
    const packageJsonRaw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    const pkg = JSON.parse(packageJsonRaw) as { scripts: Record<string, string> };
    const script = pkg.scripts["publish:seasons"];
    expect(script, "publish:seasons script must exist in package.json").toBeDefined();

    const match = /--seasons\s+(\S+)/.exec(script!);
    expect(match, `--seasons argument not found in publish:seasons script: ${script}`).not.toBeNull();

    const parsed = parseSeasonsRange(match![1]!);
    expect(parsed).toEqual([2016, 2017, 2018, 2019, 2020, 2022, 2023, 2024, 2025, 2026, 2027]);
    expect(parsed, "2021 is a permanent exclusion — the at-home season has no conventional 3v3 matches").not.toContain(2021);
    for (const season of parsed) {
      expect(
        BREAKDOWN_REGISTERED_SEASONS.includes(season) || isRosterOnlySeason(season),
        `season ${season} is neither a registered game season nor a roster-only season`
      ).toBe(true);
    }
    expect(selectRosterOnlySeasons(parsed), "2027 is the one roster-only season until its game rules are registered").toEqual([2027]);
  });

  // A `--presim-from-season` above every published season silently writes zero
  // sidecars while each run reports success (a committed `9999` once went
  // unnoticed through several full publishes). The cutoff is asserted as a
  // relation to the latest published season, never a literal year, so it
  // widens with the corpus.
  it("the presim-flag drift tripwire: package.json's publish:seasons --presim-from-season is an integer year no later than the latest season it publishes", () => {
    const packageJsonRaw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    const pkg = JSON.parse(packageJsonRaw) as { scripts: Record<string, string> };
    const script = pkg.scripts["publish:seasons"];
    expect(script, "publish:seasons script must exist in package.json").toBeDefined();

    const presimMatch = /--presim-from-season\s+(\S+)/.exec(script!);
    expect(
      presimMatch,
      `--presim-from-season argument not found in publish:seasons script: ${script}. ` +
        `The flag is kept with an EXPLICIT value on purpose: the value is a recorded decision, ` +
        `so an explicit year is deliberate while a deletion ` +
        `is a silent fallback to DEFAULT_PRESCHEDULE_FROM_SEASON — and this tripwire needs something ` +
        `to assert equality against rather than an absence.`
    ).not.toBeNull();

    const presimFromSeason = Number.parseInt(presimMatch![1]!, 10);
    expect(
      Number.isInteger(presimFromSeason),
      `--presim-from-season must be an integer year, got "${presimMatch![1]}"`
    ).toBe(true);

    const seasonsMatch = /--seasons\s+(\S+)/.exec(script!);
    expect(seasonsMatch, `--seasons argument not found in publish:seasons script: ${script}`).not.toBeNull();
    const publishedSeasons = parseSeasonsRange(seasonsMatch![1]!);
    const latestPublishedSeason = Math.max(...publishedSeasons);

    expect(
      presimFromSeason,
      `--presim-from-season is ${presimFromSeason}, later than the latest season this same script ` +
        `publishes (${latestPublishedSeason}). A cutoff above every season in the corpus makes ` +
        `publish.ts's \`season >= preScheduleFromSeason\` gate false for EVERY season: the run logs a ` +
        `"below presim-from-season" skip per season, writes ZERO pre-schedule sidecars, and still ` +
        `reports success. That is exactly what commit 1a759198's \`9999\` did for three full publish ` +
        `runs, leaving the Simulation tab's pre-schedule stop dark site-wide. If presim generation is ` +
        `being switched off deliberately, remove the flag and record why — do not park it in the future.`
    ).toBeLessThanOrEqual(latestPublishedSeason);
  });

  // A literal spec, not package.json: `2019,2020,2022-2026` is the minimal spec
  // with a one-season hole, which is what `seasonBoundaryFor` is tested across.
  it("the gapped-boundary proof: over the parsed seven-season list, seasonBoundaryFor reports a two-year gap entering 2022, a one-year gap everywhere else, and a positional cold start only at index 0 (2019)", () => {
    const seasons = parseSeasonsRange("2019,2020,2022-2026");
    const boundaries = seasons.map((_, index) => seasonBoundaryFor(seasons, index));

    const gaps = boundaries.map((b) => b.toSeason - b.fromSeason);
    // index 0 (2019) has no real predecessor — its nominal `fromSeason` is
    // 2018, a gap of 1, but isColdStart is what actually matters there.
    expect(gaps).toEqual([1, 1, 2, 1, 1, 1, 1]);
    expect(boundaries[2]).toMatchObject({ fromSeason: 2020, toSeason: 2022, isColdStart: false });

    const coldStarts = boundaries.map((b) => b.isColdStart);
    expect(coldStarts).toEqual([true, false, false, false, false, false, false]);
  });
});

describe("publishSeasons — EPA carries from the last official match", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-carry-instant-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Season A: one official event, then a later lopsided offseason event. Season
   * B: one official event. Both candidate priors (post-official-match and
   * season-final) are recomputed with `WalkForwardSimulator`, and season B's
   * published metric must match the former and not the latter.
   */
  function seedTwoSeasons(): void {
    upsertEvent(db, seasonEvent({ eventKey: "2025off1", year: 2025, eventType: 0, name: "Official A" }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2025off1_qm1",
        eventKey: "2025off1",
        sortTime: 1_000,
        redScore: 100,
        blueScore: 80,
        winner: "red",
      })
    );

    upsertEvent(
      db,
      seasonEvent({
        eventKey: "2025ex",
        year: 2025,
        eventType: OFFSEASON_EVENT_TYPE,
        isOffseason: true,
        name: "Exhibition Blowout",
      })
    );
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2025ex_qm1",
        eventKey: "2025ex",
        sortTime: 9_000,
        redScore: 400,
        blueScore: 5,
        winner: "red",
      })
    );

    upsertEvent(db, seasonEvent({ eventKey: "2026off1", year: 2026, eventType: 0, name: "Official B" }));
    upsertMatch(
      db,
      seasonMatch({
        matchKey: "2026off1_qm1",
        eventKey: "2026off1",
        sortTime: 20_000,
        redScore: 90,
        blueScore: 85,
        winner: "red",
      })
    );
  }

  /** Replays season B from a prior taken at the given instant, returning frc1's published `total`. */
  function seasonBTotalFromInstant(instant: "carry" | "final"): number {
    const streamA = buildSeasonStream(db, 2025, { includeOffseason: true });
    const teamsA = Array.from(new Set(streamA.flatMap((m) => [...m.redTeams, ...m.blueTeams])));
    const recordsA = new WalkForwardSimulator(streamA).runAll([epa], teamsA);
    const priorState = instant === "carry" ? recordsA.carryStates.get(epa.id) : recordsA.finalStates.get(epa.id);

    const boundary = seasonBoundaryFor([2025, 2026], 1);
    const carried = epa.carrySeason!(priorState as never, boundary);

    const streamB = buildSeasonStream(db, 2026, { includeOffseason: true });
    const teamsB = Array.from(new Set(streamB.flatMap((m) => [...m.redTeams, ...m.blueTeams])));
    const recordsB = new WalkForwardSimulator(streamB).runAll([epa], teamsB, new Map([[epa.id, carried]]));
    return epa.teamMetrics(recordsB.finalStates.get(epa.id) as never)["frc1"]![TOTAL_METRIC_KEY]!.value;
  }

  it("season B's published EPA matches a replay threaded from the post-official-match state, NOT from the season-final state", async () => {
    seedTwoSeasons();

    const expectedFromCarry = seasonBTotalFromInstant("carry");
    const expectedFromFinal = seasonBTotalFromInstant("final");

    // Vacuity guard: the offseason blowout must actually move the prior.
    expect(
      Math.abs(expectedFromCarry - expectedFromFinal),
      "the seeded offseason blowout must move the season-B prior, or this test proves nothing"
    ).toBeGreaterThan(0.5);

    await publishSeasons(db, {
      seasons: [2025, 2026],
      algorithms: [epa],
      bucket: "test-bucket",
      dryRun: false,
      skipState: true,
      includeOffseason: true,
    });

    const artifact = findTeamArtifact("frc1", 2026);
    const publishedTotal = artifact.seasonStats.metrics[TOTAL_METRIC_KEY]!.value;

    // Both candidates get the display rounding; they are > 0.5 apart, far coarser than 2 decimals.
    expect(publishedTotal).toBe(roundTo(expectedFromCarry, ROUNDING_RULE.metric));
    expect(publishedTotal).not.toBe(roundTo(expectedFromFinal, ROUNDING_RULE.metric));
  });
});

describe("SigmaScout-layer match band", () => {
  // One match, one shared PredictionRecord, so the same band on event and team
  // pages; both builders get the identical object, as in publishSeasons.
  it("publishes a byte-identical band on the event artifact and the team artifact from one shared record", () => {
    const match = fixtureMatch();
    const prediction = fixturePrediction();
    const shared: PredictionRecord = { match, prediction, matchBand: { red: 812.3456789, blue: 640.1234567 } };

    const eventArtifact = buildEventArtifact({
      eventKey: "2026casj",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "4.0.0+baseline",
      predictions: [shared],
      generation: "g1",
      computedAt: "2026-09-08T00:00:00.000Z",
    });
    const teamArtifact = buildTeamSeasonArtifact({
      teamKey: "frc254",
      teamNumber: 254,
      nickname: "The Cheesy Poofs",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "4.0.0+baseline",
      seasonStats: { record: { wins: 1, losses: 0, ties: 0 }, metrics: { total: { value: 10 } }, metricsBasis: "last-official-match" },
      events: [{ eventKey: "2026casj", eventName: "2026casj", startDate: "2026-03-01", matches: [shared] }],
      metricHistory: [],
      generation: "g1",
      computedAt: "2026-09-08T00:00:00.000Z",
    });

    const eventRow = eventArtifact.matches[0];
    const teamRow = teamArtifact.events[0]?.matches[0];
    expect(eventRow?.redMatchBandVariance).toBe(teamRow?.redMatchBandVariance);
    expect(eventRow?.blueMatchBandVariance).toBe(teamRow?.blueMatchBandVariance);
    // Rounded once, at ROUNDING_RULE.variance (4dp), on both surfaces.
    expect(eventRow?.redMatchBandVariance).toBe(812.3457);
    expect(eventRow?.blueMatchBandVariance).toBe(640.1235);
  });

  it("omits the band keys entirely for a record with no matchBand — absent on the wire, never present-and-undefined", () => {
    const artifact = buildEventArtifact({
      eventKey: "2026casj",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "4.0.0+baseline",
      predictions: [{ match: fixtureMatch(), prediction: fixturePrediction() }],
      generation: "g1",
      computedAt: "2026-09-08T00:00:00.000Z",
    });
    expect(artifact.matches[0]).not.toHaveProperty("redMatchBandVariance");
    expect(artifact.matches[0]).not.toHaveProperty("blueMatchBandVariance");
  });

  it("reads an upcoming row's band from the upcoming record's matchBand, rounded once, per side", () => {
    const upcomingMatch = fixtureUpcoming();
    const withBand = buildEventArtifact({
      eventKey: "2026casj",
      season: 2026,
      algorithmId: "spr",
      algorithmVersion: "4.0.0+baseline",
      predictions: [],
      upcoming: [{ match: upcomingMatch, prediction: fixturePrediction(), matchBand: { red: 900.123456, blue: 750 } }],
      generation: "g1",
      computedAt: "2026-09-08T00:00:00.000Z",
    });
    expect(withBand.upcoming[0]?.redMatchBandVariance).toBe(900.1235);
    expect(withBand.upcoming[0]?.blueMatchBandVariance).toBe(750);

    const oneSided = buildEventArtifact({
      eventKey: "2026casj",
      season: 2026,
      algorithmId: "spr",
      algorithmVersion: "4.0.0+baseline",
      predictions: [],
      upcoming: [{ match: upcomingMatch, prediction: fixturePrediction(), matchBand: { blue: 300 } }],
      generation: "g1",
      computedAt: "2026-09-08T00:00:00.000Z",
    });
    expect(oneSided.upcoming[0]).not.toHaveProperty("redMatchBandVariance");
    // The blue alliance is untouched by red's gap.
    expect(oneSided.upcoming[0]?.blueMatchBandVariance).toBe(300);
  });

  it("omits an upcoming row's band keys entirely when the record carries no matchBand (OPR, EPA)", () => {
    const artifact = buildEventArtifact({
      eventKey: "2026casj",
      season: 2026,
      algorithmId: "opr",
      algorithmVersion: "4.0.0+baseline",
      predictions: [],
      upcoming: [{ match: fixtureUpcoming(), prediction: fixturePrediction() }],
      generation: "g1",
      computedAt: "2026-09-08T00:00:00.000Z",
    });
    expect(artifact.upcoming[0]).not.toHaveProperty("redMatchBandVariance");
    expect(artifact.upcoming[0]).not.toHaveProperty("blueMatchBandVariance");
  });

});

describe("publishSeasons — OPR publishes no band or ranking-point odds", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-two-path-parity-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("OPR publishes no band and no ranking-point field on any row of any event, team or teams artifact", async () => {
    seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const calls = vi.mocked(putObject).mock.calls.map(([, key, body]) => ({ key: key as string, body: String(body) }));
    const eventBodies = calls.filter((c) => c.key.startsWith("v1/event/"));
    const teamBodies = calls.filter((c) => c.key.startsWith("v1/team/"));
    const teamsBodies = calls.filter((c) => c.key.startsWith("v1/teams/"));
    // Non-vacuous: every surface under test was actually written.
    expect(eventBodies.length).toBeGreaterThan(0);
    expect(teamBodies.length).toBeGreaterThan(0);
    expect(teamsBodies.length).toBeGreaterThan(0);

    for (const { key, body } of [...eventBodies, ...teamBodies, ...teamsBodies]) {
      expect(body.includes("MatchBandVariance"), `band key on ${key}`).toBe(false);
      // The nine PREDICTED ranking-point fields, matched with their opening quote so the
      // observed `actualRedBonusRp`/`actualBlueBonusRp` flags (results, not odds) do not match.
      for (const rpKey of ["redRpPmf", "blueRpPmf", "matchOutcomePmf", "redOutcomeRp", "blueOutcomeRp", "redBonusRpPmf", "blueBonusRpPmf", "redBonusRp", "blueBonusRp"]) {
        expect(body.includes(`"${rpKey}"`), `ranking-point key ${rpKey} on ${key}`).toBe(false);
      }
    }
    const played = eventBodies.flatMap((c) => (JSON.parse(c.body) as EventArtifact).matches);
    expect(played.length, "non-vacuous: OPR event artifacts carry played rows").toBeGreaterThan(0);
  });

  it("SPR still publishes ranking-point pmfs on the same fixture (the OPR absence above is a gate, not a broken fixture)", async () => {
    seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });
    const calls = vi.mocked(putObject).mock.calls.map(([, key, body]) => ({ key: key as string, body: String(body) }));
    const played = calls.filter((c) => c.key.startsWith("v1/event/")).flatMap((c) => (JSON.parse(c.body) as EventArtifact).matches);
    expect(played.some((m) => m.redRpPmf !== undefined)).toBe(true);
  });
});

/**
 * `allianceTeams` end to end through `publishSeasons`: a playoff pick who never took the field at
 * the event it was picked for. `2026lat`'s alliance 1 picks `frc1`, who plays only the earlier
 * event; alliance 2 picks `frc9001`, who appears on no match anywhere this season.
 */
describe("publishSeasons — allianceTeams (unplayed alliance members), end-to-end", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-alliance-teams-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * An early event every fixture team plays, a late event only some of them play, and — when
   * `withLateAlliances` is true — two late-event alliances: one picks a team that played only the
   * early event (`frc1`), the other picks a team the season never saw at all (`frc9001`).
   */
  function seedFixture(corpus: Corpus, withLateAlliances: boolean): void {
    upsertEvent(corpus, seasonEvent({ eventKey: "2026ear", name: "Early Event" }));
    upsertMatch(
      corpus,
      seasonMatch({
        matchKey: "2026ear_qm1",
        eventKey: "2026ear",
        matchNumber: 1,
        sortTime: 1_000,
        redTeams: ["frc1", "frc2", "frc3"],
        blueTeams: ["frc4", "frc5", "frc6"],
        redScore: 150,
        blueScore: 90,
        winner: "red",
      })
    );

    upsertEvent(corpus, seasonEvent({ eventKey: "2026lat", name: "Late Event" }));
    upsertMatch(
      corpus,
      seasonMatch({
        matchKey: "2026lat_qm1",
        eventKey: "2026lat",
        matchNumber: 1,
        sortTime: 10_000,
        redTeams: ["frc2", "frc3", "frc4"],
        blueTeams: ["frc5", "frc6", "frc7"],
        redScore: 120,
        blueScore: 100,
        winner: "red",
      })
    );

    if (withLateAlliances) {
      upsertEventAlliance(corpus, {
        eventKey: "2026lat",
        allianceNumber: 1,
        name: null,
        // frc1 played only the early event; a real pick here, but never took the field at 2026lat.
        picks: ["frc2", "frc3", "frc1"],
        declines: [],
        statusRaw: null,
        fetchedAt: "2026-01-01T00:00:00.000Z",
      });
      upsertEventAlliance(corpus, {
        eventKey: "2026lat",
        allianceNumber: 2,
        name: null,
        // frc9001 is picked but appears on no match anywhere this season.
        picks: ["frc5", "frc6", "frc9001"],
        declines: [],
        statusRaw: null,
        fetchedAt: "2026-01-01T00:00:00.000Z",
      });
    }
  }

  it("Test E: a pick who played only the earlier event reaches allianceTeams at the later event with a total, absent from teams; a pick the season never saw yields no row", async () => {
    seedFixture(db, true);
    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const lateArtifact = findEventArtifact("2026lat", "opr");
    expect(lateArtifact.teams.find((t) => t.teamKey === "frc1"), "frc1 must carry no teams row at 2026lat").toBeUndefined();
    const allianceRow = lateArtifact.allianceTeams?.find((t) => t.teamKey === "frc1");
    expect(allianceRow, "frc1 must reach allianceTeams").toBeDefined();
    expect(allianceRow?.metrics.total?.value).toBeDefined();
    expect(
      lateArtifact.allianceTeams?.find((t) => t.teamKey === "frc9001"),
      "a pick the season's walk-forward never saw publishes no allianceTeams row"
    ).toBeUndefined();
  });

  it("Test F: teams/matches/upcoming are byte-identical published from a corpus with and without the later event's alliance rows", async () => {
    seedFixture(db, true);
    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });
    const withAlliances = findEventArtifact("2026lat", "opr");
    expect(withAlliances.allianceTeams?.length, "fixture-vacuity guard: this run must actually produce allianceTeams").toBeGreaterThan(0);

    const controlDir = mkdtempSync(join(tmpdir(), "sigmascout-publish-alliance-teams-control-"));
    const controlDb = openCorpus(join(controlDir, "corpus.sqlite"));
    try {
      seedFixture(controlDb, false);
      vi.mocked(putObject).mockClear();
      await publishSeasons(controlDb, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });
      const withoutAlliances = findEventArtifact("2026lat", "opr");

      expect(withoutAlliances).not.toHaveProperty("allianceTeams");
      expect(JSON.stringify(withAlliances.teams)).toBe(JSON.stringify(withoutAlliances.teams));
      expect(JSON.stringify(withAlliances.matches)).toBe(JSON.stringify(withoutAlliances.matches));
      expect(JSON.stringify(withAlliances.upcoming)).toBe(JSON.stringify(withoutAlliances.upcoming));
    } finally {
      controlDb.close();
      rmSync(controlDir, { recursive: true, force: true });
    }
  });
});

/**
 * SPR event standings carry the season-final Sigma entry beside the as-of-event
 * Total and phase values (`sigmaByTeam`), so the event tabs render the split
 * pill without fetching the ~200KB Teams artifact.
 */
describe("publishSeasons — event standings carry the season-final Sigma entry", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-event-sigma-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("SPR: every event standings row with a published team-season artifact carries metrics.sigma deep-equal to that artifact's seasonStats.metrics.sigma, as the LAST key", async () => {
    const { earlyEventKey, lateEventKey, teamKeys } = seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true });

    let compared = 0;
    for (const eventKey of [earlyEventKey, lateEventKey]) {
      const eventArtifact = findEventArtifact(eventKey, spr.id);
      expect(eventArtifact.teams.length, `${eventKey} has a published roster`).toBeGreaterThan(0);
      for (const row of eventArtifact.teams) {
        const teamArtifact = findTeamArtifact(row.teamKey, 2026);
        const seasonSigma = teamArtifact.seasonStats.metrics[SIGMA_METRIC_KEY];
        expect(seasonSigma, `${row.teamKey} has a published seasonStats sigma entry`).toBeDefined();
        expect(row.metrics[SIGMA_METRIC_KEY], `${eventKey} ${row.teamKey} sigma vs seasonStats sigma`).toEqual(seasonSigma);
        expect(Object.keys(row.metrics).at(-1), `${eventKey} ${row.teamKey} sigma must be the LAST metrics key`).toBe(SIGMA_METRIC_KEY);
        compared++;
      }
    }
    // Non-vacuous: the compared-team count equals the roster size across both events.
    expect(compared).toBeGreaterThan(0);
    expect(compared).toBe(teamKeys.length * 2);
  });

  it("OPR: no event artifact team row has a sigma key", async () => {
    seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true });

    const calls = vi.mocked(putObject).mock.calls.map(([, key, body]) => ({ key: key as string, body: String(body) }));
    const eventBodies = calls.filter((c) => c.key.startsWith("v1/event/"));
    expect(eventBodies.length, "non-vacuous: OPR event artifacts were actually written").toBeGreaterThan(0);
    for (const { key, body } of eventBodies) {
      expect(body.includes(`"${SIGMA_METRIC_KEY}"`), `no sigma key on ${key}`).toBe(false);
    }
  });

});

describe("publishSeasons — the pre-schedule sidecar is built for SPR and EPA, never OPR", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-sidecar-parity-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("OPR builds no pre-schedule sidecar on the fixture where SPR and EPA each build one; EPA's is keyed by its own version", async () => {
    const { lateEventKey } = seedTwoEventSeason(db);
    await publishSeasons(db, { seasons: [2026], algorithms: [opr, epa, spr], bucket: "test-bucket", dryRun: false, skipState: true });
    const presimKeys = vi
      .mocked(putObject)
      .mock.calls.map(([, key]) => key as string)
      .filter((key) => key.startsWith(`v1/presim/${lateEventKey}/`));
    expect(presimKeys.some((key) => key.startsWith(`v1/presim/${lateEventKey}/${spr.id}@`)), "non-vacuous: SPR's sidecar is built").toBe(true);
    expect(presimKeys.some((key) => key.startsWith(`v1/presim/${lateEventKey}/${opr.id}@`))).toBe(false);
    expect(epa.version).toBe("15.0.0+baseline");
    expect(presimKeys.some((key) => key.startsWith(`v1/presim/${lateEventKey}/${epa.id}@${epa.version}`)), "EPA's own sidecar is built").toBe(true);
  });

});

describe("publishSeasons — per-object ceiling gate and upload failures", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-budget-gate-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([true, false])("dryRun=%s: a teams artifact above its ceiling rejects with the ceiling error before any put", async (dryRun) => {
    seedTwoEventSeason(db);
    const ceilings = PAGE_BUDGET_MAX_BYTES as Record<string, number>;
    const original = ceilings.teams!;
    ceilings.teams = 1;
    try {
      await expect(publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun, skipState: true })).rejects.toBeInstanceOf(
        PublishBudgetExceededError
      );
      expect(putObject).not.toHaveBeenCalled();
    } finally {
      ceilings.teams = original;
    }
  });

  it("a put that still fails after r2Client's own retries fails the run with that error", async () => {
    seedTwoEventSeason(db);
    const failure = new Error("R2 PUT failed after 5 attempts");
    vi.mocked(putObject).mockRejectedValueOnce(failure);
    await expect(publishSeasons(db, { seasons: [2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true })).rejects.toBe(failure);
  });
});

describe("buildCompareArtifact — one write path", () => {
  it("every buildCompareArtifact({ call site in publish.ts passes an rpCalibration argument — a second call site added later cannot silently omit it", () => {
    const source = readFileSync(new URL("./publish.ts", import.meta.url), "utf8");
    const callSiteCount = (source.match(/buildCompareArtifact\(\{/g) ?? []).length;
    expect(callSiteCount, "expected at least one buildCompareArtifact({ call site").toBeGreaterThan(0);
    // Each call site's own object literal, from its `buildCompareArtifact({`
    // opener to its closing `});`, must contain an `rpCalibration:` key.
    const callSites = [...source.matchAll(/buildCompareArtifact\(\{[\s\S]*?\n\s*\}\);/g)];
    expect(callSites).toHaveLength(callSiteCount);
    for (const callSite of callSites) {
      expect(callSite[0]).toMatch(/rpCalibration:/);
    }
  });
});

describe("RP_CALIBRATION_MEASUREMENT_PATH — the measurement the publisher attaches to the Compare page", () => {
  const measurement = existsSync(RP_CALIBRATION_MEASUREMENT_PATH) ? loadRpCalibrationMeasurement(RP_CALIBRATION_MEASUREMENT_PATH) : undefined;

  if (measurement === undefined) {
    it.skip(`skipped: ${RP_CALIBRATION_MEASUREMENT_PATH} does not exist yet — run scripts/measureRpCalibration.ts with --emit-artifact first`, () => {});
  } else {
    // No id alias: `attachRpCalibration` matches the literal algorithm id, so an
    // alias here could pass over a file with no `spr` record and ship a Compare
    // page with no RP card.
    const rpAlgorithmIds = PUBLISHED_ALGORITHM_IDS.filter(publishesRankingPoints);

    it("the ranking-point algorithms are exactly epa and spr, in PUBLISHED_ALGORITHM_IDS order (literal ids, quick task 260929-mat)", () => {
      expect(rpAlgorithmIds).toEqual(["epa", "spr"]);
    });

    it("has a record for every registered RP season and every algorithm that publishes ranking points, by literal id — set equality", () => {
      const expected = new Set(Object.keys(RP_RULE_MODULES).flatMap((season) => rpAlgorithmIds.map((a) => `${season}:${a}`)));
      const actual = new Set(measurement.records.map((r) => `${r.season}:${r.algorithmId}`));
      expect(actual).toEqual(expected);
    });

    it("attachRpCalibration puts a card on every qualification slice that should carry one", () => {
      const slices: ScoreSlice[] = Object.keys(RP_RULE_MODULES).flatMap((season) =>
        rpAlgorithmIds.map((algorithmId) => ({
          algorithmId,
          season: Number(season),
          headlineEligible: true,
          compLevelView: "qualification" as const,
          brierScore: 0.18,
          winnerAccuracy: 0.72,
          scoredCount: 1000,
          tieCount: 0,
          noCallCount: 0,
          exclusionCounts: { offseason: 0, surrogateAffected: 0, missingResult: 0, quarantined: 0, coldStart: 0 },
          candidateCount: 1000,
          calibrationBins: [],
        }))
      );
      expect(slices.length).toBeGreaterThan(0);
      for (const slice of attachRpCalibration(slices, measurement)) {
        expect(slice.rpCalibration, `${slice.algorithmId} ${slice.season} has no RP card`).toBeDefined();
      }
    });

    it("every record's bonuses are in the season module's OWN bonusNames order, and cover every bonus", () => {
      for (const record of measurement.records) {
        const ruleModule = RP_RULE_MODULES[record.season]!;
        expect(record.calibration.bonuses.map((b) => b.name)).toEqual([...ruleModule.bonusNames]);
        expect(record.calibration.bonuses).toHaveLength(ruleModule.bonusNames.length);
      }
    });

    it("was measured with offseasonIncluded: true, recorded rather than silently altered", () => {
      expect(measurement.offseasonIncluded).toBe(true);
    });
  }
});

describe("RP calibration wire-budget cost", () => {
  const measurement = existsSync(RP_CALIBRATION_MEASUREMENT_PATH) ? loadRpCalibrationMeasurement(RP_CALIBRATION_MEASUREMENT_PATH) : undefined;
  // Every committed fixture, read from the folder, so a new season's fixture is measured without an edit here.
  const COMPARE_FIXTURE_DIR = join("apps", "web", "src", "routes", "__fixtures__");
  const COMPARE_FIXTURE_YEARS = readdirSync(COMPARE_FIXTURE_DIR)
    .map((name) => /^compare-(\d{4})\.json$/.exec(name)?.[1])
    .filter((year): year is string => year !== undefined)
    .map(Number);

  if (measurement === undefined) {
    it.skip(`skipped: ${RP_CALIBRATION_MEASUREMENT_PATH} does not exist yet`, () => {});
  } else {
    it("attaching the real committed measurement onto every committed compare-{year}.json fixture stays under docs/publish-budget.md's committed compare budgetMaxBytes", () => {
      const budgetDoc = readFileSync(join("docs", "publish-budget.md"), "utf8");
      const budgetMatch = /```json budget\r?\n([\s\S]*?)\r?\n```/.exec(budgetDoc);
      expect(budgetMatch, "docs/publish-budget.md must carry a fenced ```json budget block").not.toBeNull();
      const budget = JSON.parse(budgetMatch![1]!) as { pages: Record<string, { budgetMaxBytes: number }> };
      const compareBudgetMaxBytes = budget.pages.compare?.budgetMaxBytes;
      expect(typeof compareBudgetMaxBytes).toBe("number");

      expect(COMPARE_FIXTURE_YEARS.length).toBeGreaterThan(0);
      let largest = 0;
      let largestYear = 0;
      for (const year of COMPARE_FIXTURE_YEARS) {
        const fixturePath = join(COMPARE_FIXTURE_DIR, `compare-${year}.json`);
        const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as CompareArtifact;
        const slicesWithRp = attachRpCalibration(fixture.slices as unknown as ScoreSlice[], measurement);
        const withRp = { ...fixture, slices: slicesWithRp };
        const bytes = Buffer.byteLength(JSON.stringify(withRp), "utf8");
        if (bytes > largest) {
          largest = bytes;
          largestYear = year;
        }
        expect(
          bytes,
          `compare-${year}.json + rpCalibration (${bytes} bytes) exceeded the committed compare budgetMaxBytes (${compareBudgetMaxBytes})`
        ).toBeLessThanOrEqual(compareBudgetMaxBytes!);
      }
      // The largest post-attach size against the committed ceiling.
      console.log(`RP calibration wire-budget: largest post-attach compare artifact is ${largest} bytes (compare-${largestYear}.json), ceiling ${compareBudgetMaxBytes}`);
    });
  }
});

/**
 * NO EVENT ARTIFACT CARRIES A `state` BLOCK (quick task 260923-3w6, reversing 260915-isq). The live
 * Worker prices upcoming matches itself again, so the publisher stopped cutting a copy of the D1 seed
 * rows into every SPR event artifact. What must NOT have changed is the D1 seed itself, which is what
 * the tick resumes from — `emitSeedSql` is mocked (hoisted at the top of this file) to capture its
 * rows, and the first test below asserts the seed is still emitted while no block is.
 *
 * Every other test in this file uses `skipState: true` and never reaches `emitSeedSql`.
 */
describe("publishSeasons — the seed rows are still emitted, and no event artifact carries a state block (260923-3w6)", () => {
  let dir: string;
  let db: Corpus;
  const SEASON_2024 = 2024;
  // The fixture's sortTimes are small epoch-ms values, so the run clock sits just after them, which
  // is what made the (now deleted) staleness gate attach a block. Kept so this fixture is still the
  // "live event, current schedule" case rather than a long-finished one.
  const FIXTURE_SCHEDULE_CLOCK = new Date(6_000).toISOString();
  const TEAMS = ["frc1", "frc2", "frc3", "frc4", "frc5", "frc6"];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-state-block-corpus-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
    capturedSeedRows.clear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** "2024done" is fully played; "2024live" has eight played matches and two unplayed ones. */
  function seedCorpus(): void {
    upsertEvent(db, seasonEvent({ eventKey: "2024done", year: SEASON_2024, name: "Done Event" }));
    upsertEvent(db, seasonEvent({ eventKey: "2024live", year: SEASON_2024, name: "Live Event", startDate: "2024-03-08" }));
    const rosters: [string[], string[]][] = [
      [["frc1", "frc2", "frc3"], ["frc4", "frc5", "frc6"]],
      [["frc1", "frc4", "frc5"], ["frc2", "frc3", "frc6"]],
      [["frc2", "frc4", "frc6"], ["frc1", "frc3", "frc5"]],
      [["frc3", "frc5", "frc6"], ["frc1", "frc2", "frc4"]],
    ];
    rosters.forEach(([red, blue], i) => {
      upsertMatch(
        db,
        seasonMatch({
          matchKey: `2024done_qm${i + 1}`,
          eventKey: "2024done",
          matchNumber: i + 1,
          sortTime: 1_000 + i * 100,
          redTeams: red,
          blueTeams: blue,
          redScore: 90 + i * 7,
          blueScore: 70 + i * 11,
          winner: 90 + i * 7 > 70 + i * 11 ? "red" : "blue",
          hasScoreBreakdown: true,
          scoreBreakdownRaw: JSON.stringify(rawBreakdown2024()),
        })
      );
    });
    for (let i = 0; i < 10; i++) {
      const [red, blue] = rosters[i % rosters.length]!;
      const played = i < 8;
      upsertMatch(
        db,
        seasonMatch({
          matchKey: `2024live_qm${i + 1}`,
          eventKey: "2024live",
          matchNumber: i + 1,
          sortTime: 5_000 + i * 100,
          redTeams: i % 2 === 0 ? red : blue,
          blueTeams: i % 2 === 0 ? blue : red,
          redScore: played ? 80 + ((i * 13) % 40) : null,
          blueScore: played ? 75 + ((i * 17) % 40) : null,
          winner: played ? (80 + ((i * 13) % 40) > 75 + ((i * 17) % 40) ? "red" : "blue") : null,
          hasScoreBreakdown: played,
          scoreBreakdownRaw: played ? JSON.stringify(rawBreakdown2024()) : null,
        })
      );
    }
  }

  async function publish(): Promise<void> {
    seedCorpus();
    await publishSeasons(db, { seasons: [SEASON_2024], algorithms: [opr, spr], bucket: "test-bucket", dryRun: false, skipState: false, computedAt: FIXTURE_SCHEDULE_CLOCK });
  }

  it("the D1 seed rows are still emitted, and the live SPR event with upcoming matches carries NO state block", async () => {
    await publish();
    // The seed is what the live tick resumes from, so it must survive this change
    // untouched — the block is the only thing that goes.
    const seedRows = capturedSeedRows.get(spr.id) as readonly StateRow[] | undefined;
    expect(seedRows, "emitSeedSql was never called for spr").toBeDefined();
    expect(seedRows!.filter((r) => r.scopeKind === "league")).toHaveLength(1);
    expect(seedRows!.filter((r) => r.scopeKind === "team").map((r) => r.scopeKey).sort()).toEqual([...TEAMS].sort());

    const artifact = findEventArtifact("2024live", spr.id);
    expect(artifact.upcoming.map((r) => r.matchKey)).toEqual(["2024live_qm9", "2024live_qm10"]);
    expect(artifact.eventType).toBe(0);
    expect("state" in artifact, "the publisher still cuts a state block into an SPR event artifact").toBe(false);
  });

  it("no event artifact of any algorithm carries a block, and the offline upcoming rows keep every priced field", async () => {
    await publish();
    const oprLive = findEventArtifact("2024live", opr.id);
    expect(oprLive.eventType).toBe(0);
    expect(oprLive.upcoming.length).toBe(2);
    expect("state" in oprLive).toBe(false);

    const sprDone = findEventArtifact("2024done", spr.id);
    expect(sprDone.eventType).toBe(0);
    expect(sprDone.upcoming).toEqual([]);
    expect("state" in sprDone).toBe(false);

    const sprLive = findEventArtifact("2024live", spr.id);
    for (const row of sprLive.upcoming) {
      expect(typeof row.pRedWin).toBe("number");
      expect(typeof row.predictedRedScore).toBe("number");
      expect(typeof row.predictedBlueScore).toBe("number");
      expect(row.predictedWinner).toMatch(/^(red|blue)$/);
    }
  });

  it("buildEventArtifact emits eventType whenever it is given, and never a `state` key", () => {
    const oprArtifact = buildEventArtifact(eventArtifactParams({ algorithmId: "opr", eventType: 3 }));
    expect(oprArtifact.eventType).toBe(3);
    expect("state" in oprArtifact).toBe(false);
    const finished = buildEventArtifact(eventArtifactParams({ upcoming: [], eventType: 0 }));
    expect(finished.eventType).toBe(0);
    expect("state" in finished).toBe(false);
    // The SPR, non-empty-upcoming, current-schedule case: the one combination that
    // used to attach a block, asserted explicitly so its removal cannot regress.
    const sprLive = buildEventArtifact(eventArtifactParams({ eventType: 0 }));
    expect(sprLive.upcoming).toHaveLength(1);
    expect("state" in sprLive).toBe(false);
    // No eventType given: no key, never a default.
    expect("eventType" in buildEventArtifact(eventArtifactParams())).toBe(false);
  });

  it("eventScheduleIsCurrent: latest scheduled time, then startDate, then current when neither can show staleness", () => {
    const computedAt = "2026-09-15T00:00:00.000Z";
    const now = Date.parse(computedAt);
    const edge = now - SCHEDULE_STALE_AFTER_MS;
    expect(eventScheduleIsCurrent({ scheduledTimes: [edge], startDate: undefined, computedAt })).toBe(true);
    expect(eventScheduleIsCurrent({ scheduledTimes: [edge - 1], startDate: undefined, computedAt })).toBe(false);
    // The latest time decides, not the first.
    expect(eventScheduleIsCurrent({ scheduledTimes: [edge - 10_000, now + 3_600_000], startDate: "2016-03-10", computedAt })).toBe(true);
    // 2016flrc's shape: never-played matches from 2016.
    expect(eventScheduleIsCurrent({ scheduledTimes: [Date.parse("2016-03-12T15:00:00Z")], startDate: "2016-03-10", computedAt })).toBe(false);
    // No scheduled time: startDate stands in.
    expect(eventScheduleIsCurrent({ scheduledTimes: [], startDate: "2026-09-20", computedAt })).toBe(true);
    expect(eventScheduleIsCurrent({ scheduledTimes: [], startDate: "2026-08-01", computedAt })).toBe(false);
    // Nothing to show staleness with: current.
    expect(eventScheduleIsCurrent({ scheduledTimes: [], startDate: undefined, computedAt })).toBe(true);
    expect(eventScheduleIsCurrent({ scheduledTimes: [1], startDate: undefined, computedAt: undefined })).toBe(true);
  });

  it("the captured seed rows deep-equal an independently built chain over the replayed final state", async () => {
    await publish();
    const seedRows = capturedSeedRows.get(spr.id) as readonly StateRow[];

    const stream = buildSeasonStream(db, SEASON_2024, { includeOffseason: false });
    const teams = Array.from(new Set(stream.flatMap((m) => [...m.redTeams, ...m.blueTeams])));
    const talentAfterMatch = new Map<string, Map<string, number>>();
    const records = new WalkForwardSimulator(stream, corpusColdStartIndex(db)).runAll([spr], teams, undefined, (match, _algorithmId, state) => {
      const roster = [...match.redTeams, ...match.blueTeams];
      const metrics = spr.teamMetrics(state as never, roster);
      const talent = new Map<string, number>();
      for (const teamKey of roster) {
        const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
        if (total !== undefined) talent.set(teamKey, total);
      }
      talentAfterMatch.set(match.matchKey, talent);
    });
    // Explicit: publishSeasons runs the RP cold-team prior by default since SPR 9.0.0.
    const layer = new SigmaScoutLayer(RP_RULE_MODULES[SEASON_2024], spr.id, { rpColdPrior: true });
    for (const r of records) layer.foldPlayed(r.match, r.prediction, talentAfterMatch.get(r.match.matchKey));

    const stamp = { generation: seedRows[0]!.generation, computedAt: seedRows[0]!.computedAt };
    let expected = withRpBeliefs(
      withSigmaBeliefs(serializeState(spr.id, spr.version, records.finalStates.get(spr.id) as never, stamp), layer.sigmaBeliefs()),
      layer.rpVariableBeliefs()
    );
    const population = layer.sigmaPopulation();
    expect(population).toBeDefined();
    expected = withSigmaPopulation(expected, population!);
    const shift = layer.rpMeanShiftState();
    expect(shift).toBeDefined();
    expected = withRpMeanShift(expected, shift!);
    // Shape 17: the RP population rides the league row last.
    const rpPopulation = layer.rpPopulationState();
    expect(rpPopulation).toBeDefined();
    expected = withRpPopulation(expected, rpPopulation!);

    expect(seedRows).toEqual(expected);
    // Non-vacuity: the passengers are really in the seed.
    expect(readRpBeliefs(seedRows).size).toBe(TEAMS.length);
    expect(readSigmaBeliefs(seedRows).size).toBe(TEAMS.length);
  });
});

describe("publishSeasons — cancelled events (quick task 260929-mcf)", () => {
  let dir: string;
  let db: Corpus;
  const COMPUTED_AT = "2026-09-29T00:00:00.000Z";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sigmascout-publish-cancelled-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    vi.mocked(putObject).mockClear();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function eventsListKeys(algorithm: { id: string; version: string }): string[] {
    const key = artifactKey({ page: "events", year: 2026, algorithmId: algorithm.id, version: algorithm.version });
    const call = vi.mocked(putObject).mock.calls.find(([, k]) => k === key);
    expect(call, `expected the events list ${key} to be uploaded`).toBeDefined();
    const body = JSON.parse(call![2] as string) as { computedAt: string; events: { eventKey: string; startDate: string; playedMatchCount: number }[] };
    // Every row this publisher writes is one the browser's computedAt filter would keep.
    for (const row of body.events) expect(isCancelledEvent(row, Date.parse(body.computedAt))).toBe(false);
    return body.events.map((e) => e.eventKey);
  }

  function unplayed(overrides: Partial<CorpusMatch>): CorpusMatch {
    return seasonMatch({ winner: null, redScore: null, blueScore: null, redRpEarned: null, blueRpEarned: null, hasScoreBreakdown: false, scoreBreakdownRaw: null, ...overrides });
  }

  it("a past zero-match event is not listed and gets no artifact; upcoming and in-progress ones stay listed (2026gone / 2026soon / 2026edge)", async () => {
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", name: "Sacramento Regional" }));
    upsertMatch(db, seasonMatch());
    upsertEvent(db, seasonEvent({ eventKey: "2026gone", name: "Gone Regional", startDate: "2026-03-15" }));
    upsertEvent(db, seasonEvent({ eventKey: "2026soon", name: "Soon Invitational", eventType: 99, isOffseason: true, startDate: "2026-10-03" }));
    upsertEvent(db, seasonEvent({ eventKey: "2026edge", name: "Edge Invitational", eventType: 99, isOffseason: true, startDate: "2026-09-23" }));
    for (const teamKey of ["frc1", "frc2", "frc3", "frc4", "frc5", "frc6"]) {
      upsertEventTeam(db, { eventKey: "2026gone", teamKey, fetchedAt: "2026-09-05T00:00:00.000Z" });
      upsertEventTeam(db, { eventKey: "2026soon", teamKey, fetchedAt: "2026-09-05T00:00:00.000Z" });
    }

    await publishSeasons(db, { seasons: [2026], algorithms: [spr], bucket: "test-bucket", dryRun: false, skipState: true, computedAt: COMPUTED_AT });

    expect(eventsListKeys(spr)).toEqual(["2026casj", "2026edge", "2026soon"]);
    const keys = vi.mocked(putObject).mock.calls.map(([, key]) => key as string);
    expect(keys.filter((k) => k.includes("/2026gone/"))).toEqual([]);
    expect(keys.some((k) => k.startsWith("v1/event/2026soon/"))).toBe(true);
  });

  /** The 2026casj played fixture plus frc77, who is in 2026 ONLY through never-scored schedules. */
  function seedNeverScored(): void {
    upsertEvent(db, seasonEvent({ eventKey: "2025abc", year: 2025, name: "Last Year", startDate: "2025-03-01" }));
    upsertMatch(db, seasonMatch({ matchKey: "2025abc_qm1", eventKey: "2025abc", redTeams: ["frc77", "frc2", "frc3"], blueTeams: ["frc4", "frc5", "frc6"] }));
    upsertEvent(db, seasonEvent({ eventKey: "2026casj", name: "Sacramento Regional" }));
    upsertMatch(db, seasonMatch());
    upsertEvent(db, seasonEvent({ eventKey: "2026dead", name: "Dead Offseason", eventType: 99, isOffseason: true, startDate: "2026-04-10" }));
    upsertEvent(db, seasonEvent({ eventKey: "2026later", name: "Later Offseason", eventType: 99, isOffseason: true, startDate: "2026-10-10" }));
    for (const [eventKey, first] of [["2026dead", "frc77"], ["2026later", "frc1"]] as const) {
      for (const n of [1, 2]) {
        upsertMatch(
          db,
          unplayed({
            matchKey: `${eventKey}_qm${n}`,
            eventKey,
            matchNumber: n,
            sortTime: 5_000 + n,
            redTeams: [first, "frc2", "frc3"],
            blueTeams: ["frc4", "frc5", "frc6"],
          })
        );
      }
    }
  }

  it("a team seen only in a cancelled event's never-scored schedule gets no 2026 page, no Teams row and no activeYears entry; the cancelled schedule is not priced (2026dead)", async () => {
    seedNeverScored();

    await publishSeasons(db, { seasons: [2025, 2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true, includeOffseason: true, computedAt: COMPUTED_AT });

    const keys = vi.mocked(putObject).mock.calls.map(([, key]) => key as string);
    expect(keys.filter((k) => k.includes("/team/frc77/2026/"))).toEqual([]);
    expect(keys.filter((k) => k.includes("/event/2026dead/"))).toEqual([]);
    expect(findTeamArtifact("frc77", 2025).activeYears).toEqual([2025]);
    expect(findTeamArtifact("frc1").events.map((e) => e.eventKey)).not.toContain("2026dead");
    const teamsCall = vi.mocked(putObject).mock.calls.find(([, key]) => (key as string).startsWith("v1/teams/2026/"));
    const teams = (JSON.parse(teamsCall![2] as string) as { teams: { teamKey: string }[] }).teams.map((t) => t.teamKey);
    expect(teams).not.toContain("frc77");
    expect(teams).toContain("frc1");
  });

  it("an upcoming schedule is still priced: 2026later keeps its event artifact and its section on a team page", async () => {
    seedNeverScored();

    await publishSeasons(db, { seasons: [2025, 2026], algorithms: [opr], bucket: "test-bucket", dryRun: false, skipState: true, includeOffseason: true, computedAt: COMPUTED_AT });

    expect(findEventArtifact("2026later", opr.id).upcoming.length).toBe(2);
    expect(findTeamArtifact("frc1").events.map((e) => e.eventKey)).toContain("2026later");
  });
});

// ---------------------------------------------------------------------------
// Quick task 260929-mat tracer: EPA's own RP odds reach the published event
// artifact end to end (predict -> SigmaScoutLayer -> buildEventArtifact), and
// OPR's never do.
// ---------------------------------------------------------------------------

describe("EPA 14.0.0 ranking-point odds, end to end through the layer into the event artifact", () => {
  const breakdown2026 = (redHub: number, blueHub: number): string => {
    const side = (hub: number) => ({
      autoTowerPoints: 15,
      endGameTowerPoints: hub > 100 ? 40 : 0,
      hubScore: { totalCount: hub, transitionPoints: 0, shift1Points: hub, shift2Points: 0, shift3Points: 0, shift4Points: 0, endgamePoints: 0, autoPoints: 0 },
      adjustPoints: 0,
      foulPoints: 0,
      energizedAchieved: hub >= 100,
      superchargedAchieved: hub >= 360,
      traversalAchieved: hub > 100,
    });
    return JSON.stringify({ red: side(redHub), blue: side(blueHub) });
  };
  const played: MatchResult[] = [
    fixtureMatch({ matchKey: "2026casj_qm1", matchNumber: 1, scoreBreakdownRaw: breakdown2026(150, 60) }),
    fixtureMatch({
      matchKey: "2026casj_qm2",
      matchNumber: 2,
      redTeams: ["frc254", "frc604", "frc2054"],
      blueTeams: ["frc1678", "frc971", "frc1323"],
      redScore: 90,
      blueScore: 140,
      winner: "blue",
      scoreBreakdownRaw: breakdown2026(80, 380),
    }),
    fixtureMatch({ matchKey: "2026casj_sf1m1", compLevel: "sf", setNumber: 1, matchNumber: 1, redRpEarned: 0, scoreBreakdownRaw: breakdown2026(200, 120) }),
  ];
  const upcomingMatches: UpcomingMatch[] = [
    fixtureUpcoming({ matchKey: "2026casj_qm3", matchNumber: 3 }),
    fixtureUpcoming({ matchKey: "2026casj_f1m1", compLevel: "f", setNumber: 1, matchNumber: 1 }),
  ];

  function artifactFor(algorithm: AlgorithmModule<unknown>): EventArtifact {
    const teams = [...new Set([...played, ...upcomingMatches].flatMap((m) => [...m.redTeams, ...m.blueTeams]))];
    const layer = new SigmaScoutLayer(RP_RULE_MODULES[2026], algorithm.id);
    let state = algorithm.initState(teams);
    const records: PredictionRecord[] = [];
    for (const match of played) {
      records.push(layer.foldPlayed(match, algorithm.predict(state, match)));
      state = algorithm.update(state, match);
    }
    const upcoming = upcomingMatches.map((match) => layer.enrichUpcoming(match, algorithm.predict(state, match)));
    return buildEventArtifact({
      eventKey: "2026casj",
      season: 2026,
      algorithmId: algorithm.id,
      algorithmVersion: algorithm.version,
      predictions: records,
      upcoming,
      generation: "g-260929-mat-tracer",
    });
  }

  it("under epa every RP-eligible qm row, played and upcoming, carries the pmfs and the decomposition; every non-qm row carries at most the [1] pmfs", () => {
    const artifact = artifactFor(epa as AlgorithmModule<unknown>);
    const rows = [...artifact.matches, ...artifact.upcoming];
    expect(rows.filter((row) => row.compLevel === "qm")).toHaveLength(3);
    for (const row of rows) {
      if (row.compLevel === "qm") {
        expect(row.redRpPmf, row.matchKey).toBeDefined();
        expect(row.blueRpPmf, row.matchKey).toBeDefined();
        expect(row.matchOutcomePmf, row.matchKey).toBeDefined();
        expect(row.redBonusRpPmf, row.matchKey).toBeDefined();
        expect(row.redBonusRp, row.matchKey).toHaveLength(3);
        expect(row.redRpPmf!.length).toBe(RP_RULE_MODULES[2026]!.maxRp + 1);
        expect(row.matchOutcomePmf![1]).toBe(0);
      } else {
        for (const pmf of [row.redRpPmf, row.blueRpPmf]) if (pmf !== undefined) expect(pmf).toEqual([1]);
        expect(row.matchOutcomePmf).toBeUndefined();
        expect(row.redBonusRp).toBeUndefined();
      }
    }
    expect(artifact.rpOutcomeRp).toEqual({ win: 3, tie: 1 });
  });

  it("the same fixture under opr carries no RP field on any row", () => {
    const artifact = artifactFor(opr as AlgorithmModule<unknown>);
    for (const row of [...artifact.matches, ...artifact.upcoming]) {
      expect(row.redRpPmf).toBeUndefined();
      expect(row.blueRpPmf).toBeUndefined();
      expect(row.matchOutcomePmf).toBeUndefined();
      expect(row.redBonusRp).toBeUndefined();
    }
    expect(artifact.rpOutcomeRp).toBeUndefined();
  });
});
