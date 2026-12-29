/**
 * Offline equivalence test: drives `runTick` over a small fixture, one match per
 * tick, replays the same matches offline, and checks the prediction streams
 * agree for every published algorithm. It catches code changes;
 * `scripts/replayRig.ts` catches platform differences.
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runTick } from "../src/scheduled.js";
import { LIVE_WINDOWS_MANIFEST_KEY, ALGORITHMS_MANIFEST_KEY } from "../src/liveWindows.js";
import { artifactKey } from "../../../packages/harness/pageArtifacts.js";
import { opr } from "../../../packages/core/algorithms/opr.js";
import { spr } from "../../../packages/core/algorithms/spr.js";
import { epa } from "../../../packages/core/algorithms/epa.js";
import { toLeakProofUpcoming } from "../../../packages/core/algorithms/leakProof.js";
import { roundMetric, roundProbability, roundTo, ROUNDING_RULE } from "../../../packages/harness/rounding.js";
import { SigmaScoutLayer } from "../../../packages/harness/sigmaScoutLayer.js";
import { usesSigmaScore } from "../../../packages/harness/sigmaScore.js";
import { TOTAL_METRIC_KEY } from "../../../packages/core/algorithms/types.js";
import type { AlgorithmModule, MatchResult, Prediction } from "../../../packages/core/algorithms/types.js";
import { PUBLISHED_ALGORITHM_IDS } from "../../../packages/harness/publishedAlgorithms.js";
import { seedStateBaselineMarkers } from "./support/stateBaseline.js";
import type { Env } from "../src/env.js";
import type { D1Database } from "@cloudflare/workers-types";
import { IngestLogFakeStore, isIngestLogSql } from "./support/ingestLogFake.js";
import { EventLeaseFakeStore, isEventLeaseSql } from "./support/eventLeaseFake.js";
import { officialDataStubResponse } from "./support/officialDataStubs.js";

/**
 * `replay.ts` and `predictionStreamDigest.ts` import `better-sqlite3`, whose
 * types clash in the Worker's program, so the two functions needed are copied
 * here byte for byte.
 */
interface OfflinePredictionRecord {
  readonly match: MatchResult;
  readonly prediction: Prediction;
}

function runOfflineWalkForward(matches: readonly MatchResult[], algorithm: AlgorithmModule<any>, teams: readonly string[]): OfflinePredictionRecord[] {
  let state = algorithm.initState([...teams]);
  const predictions: OfflinePredictionRecord[] = [];
  for (const result of matches) {
    const prediction = algorithm.predict(state, toLeakProofUpcoming(result));
    predictions.push({ match: result, prediction });
    state = algorithm.update(state, result);
  }
  return predictions;
}

/** Copy of `computePredictionStreamDigest`. */
function computePredictionStreamDigestLocal(records: readonly OfflinePredictionRecord[]): string {
  const lines = records.map((r) => JSON.stringify([r.match.matchKey, r.prediction.pRedWin, r.prediction.redScore, r.prediction.blueScore]));
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** Separate from the prediction digest, which covers no Match Band. */
function computeBandStreamDigestLocal(rows: readonly { matchKey: string; red: number | undefined; blue: number | undefined }[]): string {
  return createHash("sha256").update(rows.map((r) => JSON.stringify([r.matchKey, r.red ?? null, r.blue ?? null])).join("\n")).digest("hex");
}

// Fakes match `scheduled.test.ts`, which validates them against real SQL.

interface FakeAlgorithmStateRow {
  algorithm_id: string;
  algorithm_version: string;
  scope_kind: string;
  scope_key: string;
  state_json: string;
  generation: string;
  computed_at: string;
}
interface FakeEventCursorRow {
  event_key: string;
  tba_etag: string | null;
  last_folded_match_key: string | null;
  last_polled_at: string | null;
  last_advanced_at: string | null;
}

class FakePreparedStatement {
  readonly sql: string;
  boundArgs: readonly unknown[] = [];
  constructor(
    sql: string,
    private readonly db: FakeD1Database
  ) {
    this.sql = sql;
  }
  bind(...args: unknown[]): FakePreparedStatement {
    const bound = new FakePreparedStatement(this.sql, this.db);
    bound.boundArgs = args;
    return bound;
  }
  async all<T = unknown>(): Promise<{ results: T[] }> {
    return { results: this.db.executeSelect(this.sql, this.boundArgs) as T[] };
  }
  async first<T = unknown>(): Promise<T | null> {
    const results = this.db.executeSelect(this.sql, this.boundArgs) as T[];
    return results.length > 0 ? results[0]! : null;
  }
  async run(): Promise<{ success: true; meta: { changes: number } }> {
    const changes = this.db.executeWrite(this.sql, this.boundArgs);
    return { success: true, meta: { changes } };
  }
}

class FakeD1Database {
  algorithmState = new Map<string, FakeAlgorithmStateRow>();
  eventCursors = new Map<string, FakeEventCursorRow>();
  readonly ingestLog = new IngestLogFakeStore();
  readonly eventLease = new EventLeaseFakeStore();

  constructor() {
    // Seed a marker at the manifest's "gen-1" so ticks fold.
    seedStateBaselineMarkers(this.eventCursors, PUBLISHED_ALGORITHM_IDS, "gen-1");
  }

  prepare(sql: string): FakePreparedStatement {
    return new FakePreparedStatement(sql, this);
  }

  async batch(statements: readonly FakePreparedStatement[]): Promise<{ success: true; meta: { changes: number } }[]> {
    // The lease first: a lease batch must never consume a rejection meant for Phase A.
    if (statements.length > 0 && statements.every((stmt) => isEventLeaseSql(stmt.sql))) {
      return statements.map((stmt) => ({ success: true as const, meta: { changes: this.eventLease.apply(stmt.sql, stmt.boundArgs) } }));
    }
    return statements.map((stmt) => ({ success: true as const, meta: { changes: this.executeWrite(stmt.sql, stmt.boundArgs) } }));
  }

  executeSelect(sql: string, args: readonly unknown[]): unknown[] {
    if (sql.includes("FROM algorithm_state")) {
      const algorithmId = args[0] as string;
      const groupSizes = [...sql.matchAll(/\(scope_kind = \? AND scope_key IN \(([^)]*)\)\)/g)].map((m) => m[1]!.split(",").filter((s) => s.length > 0).length);
      if (groupSizes.length === 0) {
        return [...this.algorithmState.values()].filter((row) => row.algorithm_id === algorithmId && row.scope_kind === "league");
      }
      let idx = 1;
      const matchers: { scopeKind: string; keySet: Set<string> }[] = [];
      for (const size of groupSizes) {
        const scopeKind = args[idx] as string;
        idx += 1;
        const keys = args.slice(idx, idx + size) as string[];
        idx += size;
        matchers.push({ scopeKind, keySet: new Set(keys) });
      }
      return [...this.algorithmState.values()].filter((row) => {
        if (row.algorithm_id !== algorithmId) return false;
        if (row.scope_kind === "league") return true;
        return matchers.some((m) => m.scopeKind === row.scope_kind && m.keySet.has(row.scope_key));
      });
    }
    if (sql.includes("FROM event_cursor")) {
      // One bound key or an `IN (...)` list; return every hit.
      const eventKeys = args as string[];
      return eventKeys.map((key) => this.eventCursors.get(key)).filter((row): row is FakeEventCursorRow => row !== undefined);
    }
    throw new Error(`FakeD1Database.executeSelect: unrecognized SQL: ${sql}`);
  }

  executeWrite(sql: string, args: readonly unknown[]): number {
    if (isEventLeaseSql(sql)) return this.eventLease.apply(sql, args);
    if (isIngestLogSql(sql)) return this.ingestLog.apply(sql, args);
    if (sql.includes("INSERT INTO algorithm_state")) {
      const [algorithmId, algorithmVersion, scopeKind, scopeKey, stateJson, generation, computedAt] = args as string[];
      this.algorithmState.set(`${algorithmId}::${scopeKind}::${scopeKey}`, {
        algorithm_id: algorithmId!,
        algorithm_version: algorithmVersion!,
        scope_kind: scopeKind!,
        scope_key: scopeKey!,
        state_json: stateJson!,
        generation: generation!,
        computed_at: computedAt!,
      });
      return 1;
    }
    if (sql.includes("UPDATE event_cursor") && sql.includes("WHERE event_key")) {
      const [tbaEtag, lastFoldedMatchKey, lastPolledAt, lastAdvancedAt, eventKey, expectedPrior] = args as (string | null)[];
      const existing = this.eventCursors.get(eventKey!);
      const currentPrior = existing ? existing.last_folded_match_key : null;
      if (!existing || currentPrior !== (expectedPrior ?? null)) return 0;
      this.eventCursors.set(eventKey!, { event_key: eventKey!, tba_etag: tbaEtag ?? null, last_folded_match_key: lastFoldedMatchKey ?? null, last_polled_at: lastPolledAt ?? null, last_advanced_at: lastAdvancedAt ?? null });
      return 1;
    }
    if (sql.includes("INSERT INTO event_cursor") && sql.includes("WHERE NOT EXISTS")) {
      const [eventKey, tbaEtag, lastFoldedMatchKey, lastPolledAt, lastAdvancedAt] = args as (string | null)[];
      if (this.eventCursors.has(eventKey as string)) return 0;
      this.eventCursors.set(eventKey as string, { event_key: eventKey as string, tba_etag: tbaEtag ?? null, last_folded_match_key: lastFoldedMatchKey ?? null, last_polled_at: lastPolledAt ?? null, last_advanced_at: lastAdvancedAt ?? null });
      return 1;
    }
    // writeEventCursor's upsert.
    if (sql.includes("INSERT INTO event_cursor")) {
      const [eventKey, tbaEtag, lastFoldedMatchKey, lastPolledAt, lastAdvancedAt] = args as (string | null)[];
      this.eventCursors.set(eventKey as string, { event_key: eventKey as string, tba_etag: tbaEtag ?? null, last_folded_match_key: lastFoldedMatchKey ?? null, last_polled_at: lastPolledAt ?? null, last_advanced_at: lastAdvancedAt ?? null });
      return 1;
    }
    throw new Error(`FakeD1Database.executeWrite: unrecognized SQL: ${sql}`);
  }
}

class FakeR2Object {
  constructor(private readonly value: string) {}
  async text(): Promise<string> {
    return this.value;
  }
}

class FakeR2Bucket {
  private readonly store = new Map<string, string>();
  async put(key: string, body: string): Promise<void> {
    this.store.set(key, body);
  }
  async get(key: string): Promise<FakeR2Object | null> {
    const value = this.store.get(key);
    return value === undefined ? null : new FakeR2Object(value);
  }
  /** Preloads an object. */
  seed(key: string, body: string): void {
    this.store.set(key, body);
  }
}

// All three algorithms stay live so each one's equivalence is covered.
function makeEnv(manifests: Map<string, string>, d1: FakeD1Database, r2: FakeR2Bucket): Env {
  for (const [key, body] of manifests) r2.seed(key, body);

  return {
    DB: d1 as unknown as D1Database,
    ARTIFACTS: r2 as unknown,
    TBA_API_KEY: "test-key",
    TBA_BASE_URL: "https://tba.example.invalid/api/v3",
    LIVE_ALGORITHM_IDS: "opr,epa,spr",
  } as Env;
}

function liveWindowsManifest(windows: readonly { eventKey: string; season: number; startMs: number; endMs: number }[]): string {
  return JSON.stringify({ schemaVersion: 1, generation: "gen-1", computedAt: "2026-08-22T00:00:00.000Z", windows: windows.map((w) => ({ ...w, inferred: false })) });
}

const ALGORITHM_IDS = ["opr", "epa", "spr"] as const;

function algorithmsManifestJson(): string {
  const algorithms = [
    { id: "opr", version: "3.0.0+baseline", codeVersion: "3.0.0", paramSetName: "baseline" },
    { id: "epa", version: "1.0.0+baseline", codeVersion: "1.0.0", paramSetName: "baseline" },
    { id: "spr", version: "2.0.0+test", codeVersion: "2.0.0", paramSetName: "test" },
  ];
  return JSON.stringify({ schemaVersion: 1, generation: "gen-1", computedAt: "2026-08-22T00:00:00.000Z", algorithms });
}

/** Copied, not imported, so a divergence from `buildAlgorithmModules` can show. */
function buildOfflineModule(id: string): AlgorithmModule<any> {
  if (id === "opr") return opr;
  if (id === "epa") return epa;
  if (id === "spr") return spr;
  // No default branch: an unknown id must not be compared as another model.
  throw new Error(`buildOfflineModule: no module for algorithm id "${id}"`);
}

// One fixture, projected into both TBA and `MatchResult` shapes so they cannot drift.

const EVENT_KEY = "2026casj";
const SEASON = 2026;
const NOW_MS = Date.parse("2026-08-22T12:00:00.000Z");

interface MatchFixture {
  readonly matchNumber: number;
  readonly redTeams: readonly string[];
  readonly blueTeams: readonly string[];
  readonly redScore: number;
  readonly blueScore: number;
    /** DQ keys go to both halves; without a DQ the test cannot prove they agree. */
  readonly redDqs?: readonly string[];
  readonly blueDqs?: readonly string[];
}

const MATCH_FIXTURES: readonly MatchFixture[] = [
  { matchNumber: 1, redTeams: ["frc1", "frc2", "frc3"], blueTeams: ["frc4", "frc5", "frc6"], redScore: 120, blueScore: 95 },
  { matchNumber: 2, redTeams: ["frc7", "frc8", "frc1"], blueTeams: ["frc2", "frc3", "frc4"], redScore: 88, blueScore: 110 },
  // Match 3 is a fully DQ'd zero score red alliance. It must not be last: a
  // prediction is made before its match folds, so only later matches see the
  // effect. Those DQ'd teams play again in matches 4 to 7.
  { matchNumber: 3, redTeams: ["frc2", "frc6", "frc8"], blueTeams: ["frc1", "frc3", "frc5"], redScore: 0, blueScore: 118, redDqs: ["frc2", "frc6", "frc8"] },
  { matchNumber: 4, redTeams: ["frc5", "frc6", "frc7"], blueTeams: ["frc8", "frc1", "frc2"], redScore: 140, blueScore: 130 },
  { matchNumber: 5, redTeams: ["frc3", "frc4", "frc5"], blueTeams: ["frc6", "frc7", "frc8"], redScore: 75, blueScore: 100 },
  { matchNumber: 6, redTeams: ["frc1", "frc4", "frc7"], blueTeams: ["frc2", "frc5", "frc8"], redScore: 160, blueScore: 155 },
  { matchNumber: 7, redTeams: ["frc3", "frc6", "frc8"], blueTeams: ["frc1", "frc5", "frc7"], redScore: 99, blueScore: 101 },
];

const ALL_TOUCHED_TEAMS = [...new Set(MATCH_FIXTURES.flatMap((m) => [...m.redTeams, ...m.blueTeams]))].sort();

function matchKeyOf(f: MatchFixture): string {
  return `${EVENT_KEY}_qm${f.matchNumber}`;
}

function winnerOf(f: MatchFixture): "red" | "blue" {
  return f.redScore > f.blueScore ? "red" : "blue";
}

/** Raw TBA `GET /event/{key}/matches` element shape (mirrors scheduled.test.ts's `tbaMatch` helper). */
function toTbaMatch(f: MatchFixture): unknown {
  return {
    key: matchKeyOf(f),
    event_key: EVENT_KEY,
    comp_level: "qm",
    set_number: 1,
    match_number: f.matchNumber,
    time: null,
    predicted_time: null,
    actual_time: Math.floor(NOW_MS / 1000) + f.matchNumber * 60,
    winning_alliance: winnerOf(f),
    alliances: {
      red: { team_keys: f.redTeams, surrogate_team_keys: [], dq_team_keys: f.redDqs ?? [], score: f.redScore },
      blue: { team_keys: f.blueTeams, surrogate_team_keys: [], dq_team_keys: f.blueDqs ?? [], score: f.blueScore },
    },
    score_breakdown: null,
  };
}

/** The SAME match, as a leak-proof-eligible `MatchResult` for the offline `WalkForwardSimulator` half. */
function toMatchResult(f: MatchFixture): MatchResult {
  return {
    matchKey: matchKeyOf(f),
    eventKey: EVENT_KEY,
    compLevel: "qm",
    setNumber: 1,
    matchNumber: f.matchNumber,
    redTeams: f.redTeams,
    blueTeams: f.blueTeams,
    redSurrogates: [],
    blueSurrogates: [],
    redDqs: f.redDqs ?? [],
    blueDqs: f.blueDqs ?? [],
    eventType: 0,
    week: null,
    winner: winnerOf(f),
    redScore: f.redScore,
    blueScore: f.blueScore,
    redRpEarned: null,
    blueRpEarned: null,
    hasScoreBreakdown: false,
    scoreBreakdownRaw: null,
  };
}

function makeTbaFetchStub(): ReturnType<typeof vi.fn> {
  return vi.fn(async (url: unknown) => {
    const u = String(url);
    const quietOfficialData = officialDataStubResponse(u);
    if (quietOfficialData !== undefined) return quietOfficialData;
    if (/\/event\/[^/]+\/matches$/.test(u)) {
      const revealed = MATCH_FIXTURES.slice(0, revealedCount).map(toTbaMatch);
      return { status: 200, ok: true, headers: { get: (name: string) => (name === "etag" ? `etag-${revealedCount}` : null) }, json: async () => revealed };
    }
    if (/\/event\/[^/]+$/.test(u)) {
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ key: EVENT_KEY, name: EVENT_KEY, year: SEASON, event_type: 0, start_date: "2026-08-01" }) };
    }
    // The roster poll, answered 304. Must come before the fallthrough throw.
    if (/\/event\/[^/]+\/teams\/simple$/.test(u)) {
      return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
    }
    throw new Error(`unexpected TBA fetch URL in test stub: ${u}`);
  });
}

// The stubbed fetch returns the matches revealed so far.
let revealedCount = 0;

afterEach(() => {
  vi.unstubAllGlobals();
  revealedCount = 0;
});

describe("scheduled.replay — offline equivalence", () => {
  it(
    "drives runTick over a recorded fixture slice, one match per tick, and matches an independent offline WalkForwardSimulator replay's prediction-stream digest for opr/epa/spr",
    async () => {
      const window = { eventKey: EVENT_KEY, season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
      const manifests = (new Map([[LIVE_WINDOWS_MANIFEST_KEY, liveWindowsManifest([window])], [ALGORITHMS_MANIFEST_KEY, algorithmsManifestJson()]]));
      const d1 = new FakeD1Database();
      const r2 = new FakeR2Bucket();
      vi.stubGlobal("fetch", makeTbaFetchStub());
      const env = makeEnv(manifests, d1, r2);

      // One tick per revealed match, each with its own `nowMs`.
      for (let i = 0; i < MATCH_FIXTURES.length; i++) {
        revealedCount = i + 1;
        const result = await runTick(env, { nowMs: NOW_MS + i * 60_000 });
        expect(result.eventsFailed).toBe(0);
        expect(result.eventsAdvanced).toBe(1);
      }

      const matchResults = MATCH_FIXTURES.map(toMatchResult);

      for (const algorithmId of ALGORITHM_IDS) {
        const offlineModule = buildOfflineModule(algorithmId);
        const offlineRecords = runOfflineWalkForward(matchResults, offlineModule, [...ALL_TOUCHED_TEAMS]);
        const offlineRounded = offlineRecords.map((r) => ({
          match: r.match,
          prediction: { ...r.prediction, pRedWin: roundProbability(r.prediction.pRedWin), redScore: roundMetric(r.prediction.redScore), blueScore: roundMetric(r.prediction.blueScore) },
        }));
        const offlineDigest = computePredictionStreamDigestLocal(offlineRounded);

        const key = artifactKey({ page: "event", eventKey: EVENT_KEY, algorithmId, version: offlineModule.version });
        const publishedText = await r2.get(key);
        expect(publishedText, `no published event artifact found at ${key} for algorithm "${algorithmId}"`).not.toBeNull();
        const published = JSON.parse(await publishedText!.text()) as { matches: { matchKey: string; pRedWin: number; predictedRedScore: number; predictedBlueScore: number; redMatchBandVariance?: number; blueMatchBandVariance?: number }[] };
        expect(published.matches).toHaveLength(MATCH_FIXTURES.length);

        // The digest is order sensitive.
        const byKey = new Map(published.matches.map((m) => [m.matchKey, m]));
        const onlineOrdered = matchResults.map((m) => byKey.get(m.matchKey)!);
        const onlineDigestInput = onlineOrdered.map((row) => ({
          match: { matchKey: row.matchKey } as MatchResult,
          prediction: { winner: "red" as const, pRedWin: row.pRedWin, redScore: row.predictedRedScore, blueScore: row.predictedBlueScore },
        }));
        const onlineDigest = computePredictionStreamDigestLocal(onlineDigestInput);

        expect(onlineDigest, `algorithm "${algorithmId}": online (deployed-tick) and offline (WalkForwardSimulator) prediction-stream digests diverged`).toBe(offlineDigest);

        // The Match Band, built offline with the real `SigmaScoutLayer`. Talent
        // is applied after folding, as `publish.ts` does.
        const layer = new SigmaScoutLayer(undefined, algorithmId);
        let offlineState: unknown = offlineModule.initState([...ALL_TOUCHED_TEAMS]);
        // Sigma read after each `foldPlayed`. One match per tick makes this
        // equal to the Worker's end of tick read.
        const offlineSigmaByTeam = new Map<string, number[]>();
        const offlineBands = offlineRecords.map((r) => {
          offlineState = offlineModule.update(offlineState, r.match);
          const roster = [...r.match.redTeams, ...r.match.blueTeams];
          const metrics = offlineModule.teamMetrics(offlineState, roster);
          const talent = new Map<string, number>();
          for (const teamKey of roster) {
            const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
            if (total !== undefined) talent.set(teamKey, total);
          }
          const enriched = layer.foldPlayed(r.match, r.prediction, talent);
          if (usesSigmaScore(algorithmId)) {
            for (const teamKey of roster) {
              const list = offlineSigmaByTeam.get(teamKey) ?? [];
              list.push(roundMetric(layer.sigmaFor(teamKey)!));
              offlineSigmaByTeam.set(teamKey, list);
            }
          }
          const red = enriched.matchBand?.red;
          const blue = enriched.matchBand?.blue;
          return {
            matchKey: r.match.matchKey,
            red: red === undefined ? undefined : roundTo(red, ROUNDING_RULE.variance),
            blue: blue === undefined ? undefined : roundTo(blue, ROUNDING_RULE.variance),
          };
        });
        const onlineBands = onlineOrdered.map((row) => ({ matchKey: row.matchKey, red: row.redMatchBandVariance, blue: row.blueMatchBandVariance }));

        const offlineBanded = offlineBands.filter((b) => b.red !== undefined || b.blue !== undefined).length;
        const onlineBanded = onlineBands.filter((b) => b.red !== undefined || b.blue !== undefined).length;
        if (usesSigmaScore(algorithmId)) {
          // Guard against passing with no band at all.
          expect(offlineBanded, `algorithm "${algorithmId}": the fixture produced no band at all, so the band digest below would be vacuous`).toBeGreaterThan(0);
        } else {
          // OPR and EPA publish no band.
          expect(offlineBanded, `algorithm "${algorithmId}": offline published a band for a non-Sigma algorithm`).toBe(0);
          expect(onlineBanded, `algorithm "${algorithmId}": the live tick published a band for a non-Sigma algorithm`).toBe(0);
        }
        expect(
          computeBandStreamDigestLocal(onlineBands),
          `algorithm "${algorithmId}": online (deployed-tick) and offline Match Band streams diverged`
        ).toBe(computeBandStreamDigestLocal(offlineBands));

        // The Sigma stream from the team artifact's `metricHistory` must equal
        // the offline one.
        const eventText = await r2.get(artifactKey({ page: "event", eventKey: EVENT_KEY, algorithmId, version: offlineModule.version }));
        expect(eventText, `algorithm "${algorithmId}": no event artifact was written`).not.toBeNull();

        const historyByTeam = new Map<string, { metrics: Record<string, { value: number } | undefined> }[]>();
        for (const teamKey of ALL_TOUCHED_TEAMS) {
          const teamArtifactKey = artifactKey({ page: "team", teamKey, year: SEASON, algorithmId, version: offlineModule.version });
          const teamText = await r2.get(teamArtifactKey);
          expect(teamText, `${teamArtifactKey} was not written by the live tick`).not.toBeNull();
          const parsed = JSON.parse(await teamText!.text()) as { metricHistory: { metrics: Record<string, { value: number } | undefined> }[] };
          historyByTeam.set(teamKey, parsed.metricHistory);
        }

        if (usesSigmaScore(algorithmId)) {
          let comparedRows = 0;
          for (const [teamKey, expectedSigmas] of offlineSigmaByTeam) {
            const actualSigmas = (historyByTeam.get(teamKey) ?? []).map((row) => row.metrics.sigma?.value);
            expect(actualSigmas, `algorithm "${algorithmId}" team "${teamKey}": live vs offline sigma stream diverged`).toEqual(expectedSigmas);
            comparedRows += actualSigmas.length;
          }
          // Non-vacuous, and EXACT: 7 matches x 6 roster teams per match.
          expect(comparedRows, `algorithm "${algorithmId}": expected exactly 42 compared sigma rows`).toBe(42);
        } else {
          // OPR/EPA: no metric-history row carries a sigma key at all.
          let checkedRows = 0;
          for (const teamKey of ALL_TOUCHED_TEAMS) {
            for (const row of historyByTeam.get(teamKey) ?? []) {
              expect(row.metrics, `algorithm "${algorithmId}" team "${teamKey}": no sigma key on a non-Sigma algorithm's row`).not.toHaveProperty("sigma");
              checkedRows++;
            }
          }
          expect(checkedRows, `algorithm "${algorithmId}": non-vacuous — metric-history rows were actually checked`).toBeGreaterThan(0);
        }
      }
    },
    60_000
  );
});
