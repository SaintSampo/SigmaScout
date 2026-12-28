/**
 * Drives `runTick` with injected fakes for D1/R2/KV and a stubbed `fetch` —
 * no network, no wrangler. Covers the nothing-live early exit,
 * state-before-artifact ordering, idempotent repeats, overlapping-invocation
 * folding, per-event error confinement (rejecting write / throwing poll),
 * concurrent live events, and the global-rebuild triggers.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { runTick, touchedTeamsRowMetrics, touchedEventTeamMetrics } from "../src/scheduled.js";
import type { TickResult } from "../src/scheduled.js";
import { reportTick } from "../src/tickLog.js";
import { TICK_META_EVENT_KEY } from "../../../packages/harness/stateBaseline.js";
import { checkLiveEventArtifactShape, checkTeamSeasonArtifactShape } from "../src/artifactShapeCheck.js";
import { LIVE_WINDOWS_MANIFEST_KEY, ALGORITHMS_MANIFEST_KEY } from "../src/liveWindows.js";
import {
  artifactKey,
  decodeTeamsRowMetrics,
  EventArtifactSchema,
  PAGE_ARTIFACT_SCHEMA_VERSION,
  TeamSeasonArtifactSchema,
} from "../../../packages/harness/pageArtifacts.js";
// `runTick` builds every artifact key from the LIVE algorithm module's
// `version` (see scheduled.ts's `info.algorithm.version`), never from the
// algorithms manifest below, so deriving these expectations from the module
// tracks any future version bump instead of standing as a literal trip-wire.
import { opr } from "../../../packages/core/algorithms/opr.js";
import { PUBLISHED_ALGORITHM_IDS } from "../../../packages/harness/publishedAlgorithms.js";
import { seedStateBaselineMarkers } from "./support/stateBaseline.js";
import { buildLiveReport } from "../../../scripts/liveReport.js";
import type { Env } from "../src/env.js";
import type { D1Database } from "@cloudflare/workers-types";
import { IngestLogFakeStore, isIngestLogSql } from "./support/ingestLogFake.js";
import { EventLeaseFakeStore, isEventLeaseSql } from "./support/eventLeaseFake.js";
import { officialDataStubResponse } from "./support/officialDataStubs.js";
import { EVENT_LEASE_TTL_MS } from "../src/eventLease.js";

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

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

type SharedLogEntry = { readonly type: "d1-batch" } | { readonly type: "r2-put"; readonly key: string };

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
  batchCallCount = 0;
  algorithmState = new Map<string, FakeAlgorithmStateRow>();
  eventCursors = new Map<string, FakeEventCursorRow>();
  /** The ingest log table (quick task 261004-uyc). */
  readonly ingestLog = new IngestLogFakeStore();
  /** The event lease table (quick task 261019-oim). */
  readonly eventLease = new EventLeaseFakeStore();
  rejectNextBatchWith: Error | null = null;

  constructor(private readonly sharedLog: SharedLogEntry[] = []) {
    // Every existing fixture's algorithms manifest publishes `generation:
    // "gen-1"` (see `algorithmsManifest` below) — seeding a marker at that
    // generation for every published algorithm id is what keeps every
    // pre-existing test in this file folding exactly as before quick task
    // 260920-q75 (a mismatch would otherwise suspend folding by default).
    seedStateBaselineMarkers(this.eventCursors, PUBLISHED_ALGORITHM_IDS, "gen-1");
  }

  prepare(sql: string): FakePreparedStatement {
    return new FakePreparedStatement(sql, this);
  }

  async batch(statements: readonly FakePreparedStatement[]): Promise<{ success: true; meta: { changes: number } }[]> {
    // The event lease (quick task 261019-oim) first, before any counter, log or
    // rejection below: those model the fold's state writes, and a lease batch
    // must never consume a rejection meant for Phase A.
    if (statements.length > 0 && statements.every((stmt) => isEventLeaseSql(stmt.sql))) {
      return statements.map((stmt) => ({ success: true as const, meta: { changes: this.eventLease.apply(stmt.sql, stmt.boundArgs) } }));
    }
    this.batchCallCount++;
    if (this.rejectNextBatchWith) {
      const err = this.rejectNextBatchWith;
      this.rejectNextBatchWith = null;
      throw err;
    }
    const results = statements.map((stmt) => ({ success: true as const, meta: { changes: this.executeWrite(stmt.sql, stmt.boundArgs) } }));
    this.sharedLog.push({ type: "d1-batch" });
    return results;
  }

  executeSelect(sql: string, args: readonly unknown[]): unknown[] {
    if (sql.includes("FROM algorithm_state")) {
      const algorithmId = args[0] as string;
      // A request may name more than one scope kind in one query (e.g. OPR's
      // event key + team keys). Each `(scope_kind = ? AND scope_key IN
      // (?,?,...))` group in the SQL text names its own placeholder count, in
      // the SAME order the real query binds its args -- walking the SQL text
      // is what lets this fake support an arbitrary number of selections
      // without hardcoding shape.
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
      // Every bound argument is an `event_key` to match, whether the caller
      // asked for one (`readEventCursor`) or several via an `IN (...)` list
      // (`readEventCursors` — the tick-meta sentinel plus every live
      // algorithm's state-baseline marker, quick task 260920-q75). Returning
      // every hit serves both shapes with one branch.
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
    // The CAS claim (scheduled.ts's claimEventAdvance): conditional UPDATE,
    // matches only if the row's current last_folded_match_key still equals
    // the value the caller expected when it read the cursor.
    if (sql.includes("UPDATE event_cursor") && sql.includes("WHERE event_key")) {
      const [tbaEtag, lastFoldedMatchKey, lastPolledAt, lastAdvancedAt, eventKey, expectedPrior] = args as (string | null)[];
      const existing = this.eventCursors.get(eventKey!);
      const currentPrior = existing ? existing.last_folded_match_key : null;
      if (!existing || currentPrior !== (expectedPrior ?? null)) return 0;
      this.eventCursors.set(eventKey!, {
        event_key: eventKey!,
        tba_etag: tbaEtag ?? null,
        last_folded_match_key: lastFoldedMatchKey ?? null,
        last_polled_at: lastPolledAt ?? null,
        last_advanced_at: lastAdvancedAt ?? null,
      });
      return 1;
    }
    // claimEventAdvance's INSERT-if-absent fallback (the row didn't exist
    // yet at all, distinct from "a row exists but the CAS condition failed").
    if (sql.includes("INSERT INTO event_cursor") && sql.includes("WHERE NOT EXISTS")) {
      const [eventKey, tbaEtag, lastFoldedMatchKey, lastPolledAt, lastAdvancedAt] = args as (string | null)[];
      if (this.eventCursors.has(eventKey as string)) return 0;
      this.eventCursors.set(eventKey as string, {
        event_key: eventKey as string,
        tba_etag: tbaEtag ?? null,
        last_folded_match_key: lastFoldedMatchKey ?? null,
        last_polled_at: lastPolledAt ?? null,
        last_advanced_at: lastAdvancedAt ?? null,
      });
      return 1;
    }
    if (sql.includes("INSERT INTO event_cursor")) {
      const [eventKey, tbaEtag, lastFoldedMatchKey, lastPolledAt, lastAdvancedAt] = args as (string | null)[];
      this.eventCursors.set(eventKey!, {
        event_key: eventKey!,
        tba_etag: tbaEtag ?? null,
        last_folded_match_key: lastFoldedMatchKey ?? null,
        last_polled_at: lastPolledAt ?? null,
        last_advanced_at: lastAdvancedAt ?? null,
      });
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
  getCallCount = 0;
  /** ATTEMPTS, not successes — a rejected put still counts here, which is what makes "the retry consumed no second subrequest" assertable. */
  putCallCount = 0;
  puts: { key: string; body: string }[] = [];
  /** Set to make every `put` reject, modelling an R2/network failure AFTER the subrequest has already been counted. */
  rejectPutsWith: Error | null = null;
  /** Awaited at the very top of `put`, before anything lands, so a test can hold a write in flight (quick task 261019-oim). */
  beforePut: ((key: string) => Promise<void>) | undefined = undefined;
  private readonly store = new Map<string, string>();

  constructor(private readonly sharedLog: SharedLogEntry[] = []) {}

  async put(key: string, body: string): Promise<void> {
    if (this.beforePut !== undefined) await this.beforePut(key);
    this.putCallCount++;
    if (this.rejectPutsWith !== null) throw this.rejectPutsWith;
    this.puts.push({ key, body });
    this.store.set(key, body);
    this.sharedLog.push({ type: "r2-put", key });
  }

  async get(key: string): Promise<FakeR2Object | null> {
    this.getCallCount++;
    const value = this.store.get(key);
    return value === undefined ? null : new FakeR2Object(value);
  }

  /** Pre-load an object as if a previous tick or an offline publish had written it — deliberately NOT counted in `putCallCount`/`puts`, which exist to count what THIS tick wrote. */
  seed(key: string, body: string): void {
    this.store.set(key, body);
  }
}

// THE FAKE KV BINDING IS GONE (quick task 260923-3w4): the Worker reads both
// manifests straight from R2, so every `makeEnv` below seeds them into the R2
// fake instead of into a second store that production never wrote to.

// Every `makeManifests` call site in this file uses the default OPR-ONLY manifest,
// so `LIVE_ALGORITHM_IDS: "opr"` keeps assertions exercising a non-empty
// live tier -- an empty tier throws EmptyLiveAlgorithmTierError.
function makeEnv(manifests: Map<string, string>, d1: FakeD1Database, r2: FakeR2Bucket): Env {
  for (const [key, body] of manifests) r2.seed(key, body);
  return { DB: d1 as unknown as D1Database, ARTIFACTS: r2 as unknown, TBA_API_KEY: "test-key", TBA_BASE_URL: "https://tba.example.invalid/api/v3", LIVE_ALGORITHM_IDS: "opr" } as Env;
}

// ---------------------------------------------------------------------------
// Manifest / TBA fixtures
// ---------------------------------------------------------------------------

interface WindowFixture {
  eventKey: string;
  season: number;
  startMs: number;
  endMs: number;
  /** PROBE-ONLY when true (260920-lny) — a reader must prove matches exist before folding. Defaults to `false` (a measured, foldable window) so every pre-existing call site is untouched. */
  inferred?: boolean;
}

function liveWindowsManifest(windows: readonly WindowFixture[]): string {
  return JSON.stringify({
    schemaVersion: 1,
    generation: "gen-1",
    computedAt: "2026-08-22T00:00:00.000Z",
    windows: windows.map((w) => ({ ...w, inferred: w.inferred ?? false })),
  });
}

function algorithmsManifest(ids: readonly string[] = ["opr"]): string {
  const algorithms = ids.map((id) => {
    if (id === "opr") return { id: "opr", version: "3.1.0+baseline", codeVersion: "3.0.0", paramSetName: "baseline" };
    if (id === "epa") return { id: "epa", version: "1.0.0+baseline", codeVersion: "1.0.0", paramSetName: "baseline" };
    return { id: "vpr", version: "2.0.0+test", codeVersion: "2.0.0", paramSetName: "test" };
  });
  return JSON.stringify({ schemaVersion: 1, generation: "gen-1", computedAt: "2026-08-22T00:00:00.000Z", algorithms });
}

interface TbaMatchFixture {
  key: string;
  eventKey: string;
  matchNumber: number;
  redTeams: readonly string[];
  blueTeams: readonly string[];
  redScore?: number | null;
  blueScore?: number | null;
  actualTimeSec?: number;
  /** Emitted only when defined (`post_result_time` is not in the shared ingest schema, so the tick reads it off the raw object). */
  postResultTimeSec?: number;
  predictedTimeSec?: number;
  /** Emitted only when defined, so every existing fixture's payload stays byte-identical. */
  videos?: readonly { type: string; key: string }[];
}

function tbaMatch(f: TbaMatchFixture): unknown {
  const played = f.redScore != null && f.blueScore != null;
  return {
    key: f.key,
    event_key: f.eventKey,
    comp_level: "qm",
    set_number: 1,
    match_number: f.matchNumber,
    time: null,
    predicted_time: f.predictedTimeSec ?? null,
    actual_time: f.actualTimeSec ?? null,
    ...(f.postResultTimeSec !== undefined ? { post_result_time: f.postResultTimeSec } : {}),
    winning_alliance: played ? (f.redScore! > f.blueScore! ? "red" : f.blueScore! > f.redScore! ? "blue" : "") : "",
    alliances: {
      red: { team_keys: f.redTeams, surrogate_team_keys: [], dq_team_keys: [], score: f.redScore ?? null },
      blue: { team_keys: f.blueTeams, surrogate_team_keys: [], dq_team_keys: [], score: f.blueScore ?? null },
    },
    ...(f.videos !== undefined ? { videos: f.videos } : {}),
    score_breakdown: null,
  };
}

interface TbaEventRecord {
  matches: unknown[];
  etag: string;
  /** Sent as the `Last-Modified` header on a 200 when defined. */
  lastModified?: string;
  eventType: number;
  season: number;
}

function makeTbaFetchStub(events: Map<string, TbaEventRecord>): ReturnType<typeof vi.fn> {
  return vi.fn(async (url: unknown, init?: { headers?: Record<string, string> }) => {
    const u = String(url);
    const quietOfficialData = officialDataStubResponse(u);
    if (quietOfficialData !== undefined) return quietOfficialData;
    const ifNoneMatch = init?.headers?.["If-None-Match"];

    const matchesMatch = /\/event\/([^/]+)\/matches$/.exec(u);
    if (matchesMatch) {
      const eventKey = matchesMatch[1]!;
      const record = events.get(eventKey);
      if (!record) return { status: 404, ok: false, headers: new Map(), json: async () => ({}) };
      if (ifNoneMatch && ifNoneMatch === record.etag) {
        return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
      }
      return { status: 200, ok: true, headers: { get: (name: string) => (name === "etag" ? record.etag : name === "last-modified" ? (record.lastModified ?? null) : null) }, json: async () => record.matches };
    }

    const detailMatch = /\/event\/([^/]+)$/.exec(u);
    if (detailMatch) {
      const eventKey = detailMatch[1]!;
      const record = events.get(eventKey);
      if (!record) return { status: 404, ok: false, headers: new Map(), json: async () => ({}) };
      // `tbaEventSchema` requires `name`; its absence would silently throw
      // inside `processEvent`'s swallowed try/catch, degrading `eventType` to
      // the `-1` sentinel regardless of `record.eventType`.
      return {
        status: 200,
        ok: true,
        headers: { get: () => null },
        json: async () => ({ key: eventKey, name: eventKey, year: record.season, event_type: record.eventType, start_date: "2026-08-01" }),
      };
    }

    // The roster pass's conditional poll (quick task 260925-uy5), answered 304 by
    // default so every expectation in this file holds unchanged. BEFORE the
    // fallthrough throw, which would otherwise turn one extra request per open
    // window into a per-window `roster-failed` warning.
    if (/\/event\/[^/]+\/teams\/simple$/.test(u)) {
      return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
    }
    throw new Error(`unexpected TBA fetch URL in test stub: ${u}`);
  });
}

const NOW_MS = Date.parse("2026-08-22T12:00:00.000Z");
const SEASON = 2026;

const RED_TEAMS = ["frc1", "frc2", "frc3"];
const BLUE_TEAMS = ["frc4", "frc5", "frc6"];
const ALL_TEAMS = [...RED_TEAMS, ...BLUE_TEAMS];

/** One played match plus one unplayed "upcoming" match at a DIFFERENT pair of teams — keeps `eventComplete` false (disables the event-boundary global-rebuild trigger) without perturbing `touchedTeams` (derived only from newly-folded matches). */
function twoMatchEventRecord(eventKey: string, etag: string): TbaEventRecord {
  return {
    etag,
    eventType: 0, // Regional — RP-eligible tier, though this plan's opr-only manifests never model RP
    season: SEASON,
    matches: [
      tbaMatch({ key: `${eventKey}_qm1`, eventKey, matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 }),
      tbaMatch({ key: `${eventKey}_qm2`, eventKey, matchNumber: 2, redTeams: ["frc7", "frc8", "frc9"], blueTeams: ["frc10", "frc11", "frc12"], predictedTimeSec: Math.floor(NOW_MS / 1000) + 3600 }),
    ],
  };
}

function makeManifests(windows: readonly WindowFixture[], algorithmIds: readonly string[] = ["opr"]): Map<string, string> {
  return new Map([
    [LIVE_WINDOWS_MANIFEST_KEY, liveWindowsManifest(windows)],
    [ALGORITHMS_MANIFEST_KEY, algorithmsManifest(algorithmIds)],
  ]);
}


afterEach(() => {
  vi.unstubAllGlobals();
  // Unconditional, because a per-test `mockRestore()` placed after an
  // assertion never runs when that assertion throws — leaving `console.warn`
  // spied, and the NEXT test's `vi.spyOn` reusing the same spy with the
  // previous test's calls still on it. That turns one real failure into a
  // second, fictional one, which is exactly what it did the first time these
  // retry tests were mutation-checked.
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("runTick — nothing live", () => {
  it("performs exactly one manifest read, zero TBA requests, zero puts, and reports zero events", async () => {
    const manifests = makeManifests([]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(r2.getCallCount).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(r2.putCallCount).toBe(0);
    expect(result).toMatchObject({ eventsConsidered: 0, eventsAdvanced: 0, eventsFailed: 0, tbaRequests: 0, globalRebuildRan: false });
  });
});

describe("runTick — one live event, one new match", () => {
  it("writes state before any artifact put, exactly ONE event artifact put, and zero team puts", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const sharedLog: SharedLogEntry[] = [];
    const d1 = new FakeD1Database(sharedLog);
    const r2 = new FakeR2Bucket(sharedLog);
    const tbaEvents = new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]]);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);
    expect(d1.batchCallCount).toBe(1); // one algorithm (opr) -> one batched state write
    // Since 260918-16t the EVENT half of Phase B is ONE put: the event artifact
    // alone, with the live rows inside it. It was TWO (event + a separate metric
    // sidecar) after 260917-jr4, and `1 + ALL_TEAMS.length` -- a whole
    // team-season artifact rewritten per touched team -- before that. Removing
    // those puts is the whole change, in two steps.
    // Since quick task 260921-5qw a FIRST fold also writes the event's live roster, the tiny object a
    // robot page finds a promoted event through. It is one object per EVENT, not per algorithm, and it
    // is written only when the roster grew, so never on an ordinary tick.
    // Since quick task 260923-3w4 the teams-of-the-year rebuild also runs on
    // every tick that touched a team rather than on a ten-minute interval, so it
    // is subtracted here too. Since quick task 260923-3w6 each touched team gets
    // its own artifact back, so those are subtracted as well and asserted by name
    // below — what this test still pins is that there is exactly ONE EVENT put.
    const teamsPutKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    const isTeamPut = (key: string) => key.startsWith("v1/team/");
    expect(r2.puts.filter((p) => p.key !== teamsPutKey && !isTeamPut(p.key))).toHaveLength(1);
    expect(r2.puts.filter((p) => p.key === teamsPutKey)).toHaveLength(1);

    const eventPutKey = artifactKey({ page: "event", eventKey: "2026casj", algorithmId: "opr", version: opr.version });
    expect(r2.puts.some((p) => p.key === eventPutKey)).toBe(true);
    const teamPutKeys = ALL_TEAMS.map((teamKey) => artifactKey({ page: "team", teamKey, year: SEASON, algorithmId: "opr", version: opr.version }));
    expect(new Set(r2.puts.filter((p) => isTeamPut(p.key)).map((p) => p.key))).toEqual(new Set(teamPutKeys));
    // ONE object keyed by this EVENT. 260918-16t's live rows rode inside the body
    // and 260921-5qw's live roster was a second object; quick task 260923-3w6
    // deleted both, and a team artifact is keyed by team and season so it is
    // outside this filter by construction. Asserted by equality, so any second
    // per-event object fails here by name.
    expect(new Set(r2.puts.map((p) => p.key).filter((key) => key.includes("2026casj")))).toEqual(new Set([eventPutKey]));

    // OPR's lastEventByTeam bookkeeping lives in its OWN team-scoped rows,
    // and the ONE batched state write for this event includes them alongside
    // the event row -- proof the tick reads/folds/writes both scope kinds
    // together, in the same single-statement read and single batched write.
    for (const teamKey of RED_TEAMS) {
      const row = d1.algorithmState.get(`opr::team::${teamKey}`);
      expect(row).toBeDefined();
      // The row carries OPR's own `lastEventKey` and NOTHING else: OPR has no
      // Sigma Score or ranking-point passenger, so no level-2 key rides on
      // its team rows.
      expect(JSON.parse(row!.state_json)).toEqual({
        lastEventKey: "2026casj",
      });
    }
    expect(d1.algorithmState.get("opr::event::2026casj")).toBeDefined();

    // Ordering: the state write (d1-batch) for this event precedes EVERY
    // artifact put (r2-put) for it.
    const lastD1Index = sharedLog.reduce((acc, entry, i) => (entry.type === "d1-batch" ? i : acc), -1);
    const firstR2Index = sharedLog.findIndex((entry) => entry.type === "r2-put");
    expect(lastD1Index).toBeGreaterThanOrEqual(0);
    expect(firstR2Index).toBeGreaterThan(lastD1Index);
  });
});

describe("runTick — idempotency", () => {
  it("a second identical tick against an unchanged TBA payload performs zero further state writes and zero further puts", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 7_200_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const tbaEvents = new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]]);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents));

    await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    const batchesAfterFirst = d1.batchCallCount;
    const putsAfterFirst = r2.putCallCount;
    expect(batchesAfterFirst).toBeGreaterThan(0);
    expect(putsAfterFirst).toBeGreaterThan(0);

    const result2 = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS + 60_000 });

    expect(d1.batchCallCount).toBe(batchesAfterFirst);
    expect(r2.putCallCount).toBe(putsAfterFirst);
    expect(result2.eventsAdvanced).toBe(0);
  });
});

describe("runTick — overlapping invocations", () => {
  it("folds a match exactly once even when two runTick calls race against the same fakes", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };

    // Baseline: a single, non-overlapping tick's resulting state.
    const baselineManifests = makeManifests([window]);
    const baselineD1 = new FakeD1Database();
    const baselineR2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]])));
    await runTick(makeEnv(baselineManifests, baselineD1, baselineR2), { nowMs: NOW_MS });
    const baselineStateJson = baselineD1.algorithmState.get("opr::event::2026casj")?.state_json;
    expect(baselineStateJson).toBeDefined();
    vi.unstubAllGlobals();

    // Overlapping: two runTick calls started against the SAME fakes.
    const raceManifests = makeManifests([window]);
    const raceD1 = new FakeD1Database();
    const raceR2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]])));
    const env = makeEnv(raceManifests, raceD1, raceR2);
    await Promise.all([runTick(env, { nowMs: NOW_MS }), runTick(env, { nowMs: NOW_MS })]);

    const raceStateJson = raceD1.algorithmState.get("opr::event::2026casj")?.state_json;
    expect(raceStateJson).toBe(baselineStateJson); // folded exactly once, not twice
  });
});

describe("runTick — per-event error confinement", () => {
  it("a rejecting state write for one event yields zero artifact puts for it, while the other live event still completes", async () => {
    const windowA: WindowFixture = { eventKey: "2026aaaa", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const windowB: WindowFixture = { eventKey: "2026bbbb", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([windowA, windowB]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const tbaEvents = new Map([
      ["2026aaaa", twoMatchEventRecord("2026aaaa", "etag-a")],
      ["2026bbbb", twoMatchEventRecord("2026bbbb", "etag-b")],
    ]);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents));
    d1.rejectNextBatchWith = new Error("simulated D1 batch failure"); // consumed by the FIRST batch() call (event A, rotation offset 0)

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsFailed).toBe(1);
    expect(result.eventsAdvanced).toBe(1);
    expect(r2.puts.some((p) => p.key.includes("2026aaaa"))).toBe(false);
    expect(r2.puts.some((p) => p.key.includes("2026bbbb"))).toBe(true);
  });

  it("a throwing TBA poll for one event is recorded as failed, and the other live event still completes", async () => {
    const windowA: WindowFixture = { eventKey: "2026aaaa", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const windowB: WindowFixture = { eventKey: "2026bbbb", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([windowA, windowB]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();

    const fetchMock = vi.fn(async (url: unknown, init?: { headers?: Record<string, string> }) => {
      const u = String(url);
      const quietOfficialData = officialDataStubResponse(u);
      if (quietOfficialData !== undefined) return quietOfficialData;
      if (u.includes("/event/2026aaaa/matches")) {
        return { status: 500, ok: false, headers: new Map(), json: async () => ({}) };
      }
      const stub = makeTbaFetchStub(new Map([["2026bbbb", twoMatchEventRecord("2026bbbb", "etag-b")]]));
      const stubFn = stub as unknown as (url: unknown, init?: { headers?: Record<string, string> }) => Promise<unknown>;
      return stubFn(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsFailed).toBe(1);
    expect(result.eventsAdvanced).toBe(1);
  });
});

/**
 * WAS "no-starvation under a restrictive budget" until quick task 260923-3w4.
 * That test drove two concurrent live events with `subrequestCap: 17,
 * subrequestReserve: 2`, sized so exactly one event fitted and the second
 * deferred, then asserted the union of two ticks covered both. There is no cap
 * to restrict and no deferral to observe any more, so the fixture cannot be
 * rebuilt — and the rotation property it was standing in for is proved directly,
 * over an abstract early stop, by `subrequestCounter.test.ts`'s "no-starvation
 * property" describe (including its counterfactual that a pinned offset
 * permanently omits the tail).
 *
 * What replaces it here is the BEHAVIOUR CHANGE that made it unbuildable: two
 * concurrent live events now both fold in ONE tick.
 */
describe("runTick — two concurrent live events", () => {
  it("folds and publishes BOTH in a single tick, with no second tick needed", async () => {
    const windowA: WindowFixture = { eventKey: "2026aaaa", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const windowB: WindowFixture = { eventKey: "2026bbbb", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([windowA, windowB]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const tbaEvents = new Map([
      ["2026aaaa", twoMatchEventRecord("2026aaaa", "etag-a")],
      ["2026bbbb", twoMatchEventRecord("2026bbbb", "etag-b")],
    ]);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents));

    const tick = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(tick.eventsAdvanced).toBe(2);
    expect(tick.eventsFailed).toBe(0);

    const eventAPut = r2.puts.some((p) => p.key.includes("2026aaaa") && p.key.startsWith("v1/event/"));
    const eventBPut = r2.puts.some((p) => p.key.includes("2026bbbb") && p.key.startsWith("v1/event/"));
    expect(eventAPut).toBe(true);
    expect(eventBPut).toBe(true);
  });

  it("a slow event no longer delays another: B's matches are observed well before A's slow response lands (quick task 261018-3ju)", async () => {
    // Event A starts first (rotation offset 0, sorted order) and its `/matches`
    // answer is held for 400 ms; event B answers at once. Walked one at a time,
    // B could not be observed until A had finished. Run concurrently, B's
    // request goes out one throttle interval (100 ms) after A's and is observed
    // roughly 300 ms before A's. 400 ms rather than 250 ms leaves the assertion
    // a margin over the TBA client's 100 ms spacing between request starts.
    const SLOW_MS = 400;
    const windowA: WindowFixture = { eventKey: "2026aaaa", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const windowB: WindowFixture = { eventKey: "2026bbbb", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([windowA, windowB]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const tbaEvents = new Map([
      ["2026aaaa", twoMatchEventRecord("2026aaaa", "etag-a")],
      ["2026bbbb", twoMatchEventRecord("2026bbbb", "etag-b")],
    ]);
    const stub = makeTbaFetchStub(tbaEvents) as unknown as (url: unknown, init?: { headers?: Record<string, string> }) => Promise<unknown>;
    const slowStub = vi.fn(async (url: unknown, init?: { headers?: Record<string, string> }) => {
      if (/\/event\/2026aaaa\/matches$/.test(String(url))) await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
      return stub(url, init);
    });
    vi.stubGlobal("fetch", slowStub);

    let constructionCount = 0;
    const { buildAlgorithmModules: realBuildAlgorithmModules } = await import("../src/scheduled.js");
    const countingBuilder = (manifest: Parameters<typeof realBuildAlgorithmModules>[0], liveAlgorithmIds: Parameters<typeof realBuildAlgorithmModules>[1]) => {
      constructionCount++;
      return realBuildAlgorithmModules(manifest, liveAlgorithmIds);
    };

    const tick = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS, ingestClock: Date.now, buildAlgorithmModules: countingBuilder });

    expect(tick.eventsAdvanced).toBe(2);
    expect(tick.eventsFailed).toBe(0);
    // The memoized promise: two events asking for the algorithm context at once still build the modules once.
    expect(constructionCount).toBe(1);

    const matchesObservedAt = (eventKey: string): number => {
      const row = d1.ingestLog.rows.find((r) => r.eventKey === eventKey && r.kind === "endpoint" && r.subject === "matches");
      expect(row, `${eventKey} matches endpoint row`).toBeDefined();
      return Date.parse(row!.observedAt);
    };
    const observedA = matchesObservedAt("2026aaaa");
    const observedB = matchesObservedAt("2026bbbb");
    expect(observedA - observedB).toBeGreaterThanOrEqual(150);
  });

  it("two events folding at once leave the same state rows as folding them one after the other: no event's league or team update is lost (quick task 261018-3ju)", async () => {
    // Every fold reads and rewrites each algorithm's league row, and these two
    // fixture events share their teams too. The state write is held for 300 ms,
    // so without the tick's state lock event B would read the state before A's
    // write landed and its own write would erase A's contribution.
    const windowA: WindowFixture = { eventKey: "2026aaaa", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const windowB: WindowFixture = { eventKey: "2026bbbb", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const algorithmIds = ["opr", "epa"];
    const tbaEvents = () =>
      new Map([
        ["2026aaaa", twoMatchEventRecord("2026aaaa", "etag-a")],
        ["2026bbbb", twoMatchEventRecord("2026bbbb", "etag-b")],
      ]);
    const stateJsonByRow = (d1: FakeD1Database): Record<string, string> =>
      Object.fromEntries([...d1.algorithmState].map(([key, row]) => [key, row.state_json]).sort(([a], [b]) => a!.localeCompare(b!)));

    // Reference: A alone in one tick, then B alone in the next, on one database.
    const sequentialD1 = new FakeD1Database();
    const sequentialR2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));
    const tickA = await runTick(makeEnv(makeManifests([windowA], algorithmIds), sequentialD1, sequentialR2), { nowMs: NOW_MS });
    const tickB = await runTick(makeEnv(makeManifests([windowB], algorithmIds), sequentialD1, sequentialR2), { nowMs: NOW_MS });
    expect(tickA.eventsAdvanced + tickB.eventsAdvanced).toBe(2);

    // Both in ONE tick, with every state write held for 300 ms.
    const concurrentD1 = new FakeD1Database();
    const realBatch = concurrentD1.batch.bind(concurrentD1);
    concurrentD1.batch = async (statements) => {
      if (statements.some((stmt) => stmt.sql.includes("INSERT INTO algorithm_state"))) await new Promise((resolve) => setTimeout(resolve, 300));
      return realBatch(statements);
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));
    const tick = await runTick(makeEnv(makeManifests([windowA, windowB], algorithmIds), concurrentD1, new FakeR2Bucket()), { nowMs: NOW_MS });
    expect(tick.eventsAdvanced).toBe(2);
    expect(tick.eventsFailed).toBe(0);

    const sequentialRows = stateJsonByRow(sequentialD1);
    expect(Object.keys(sequentialRows).some((key) => key.includes("::league::"))).toBe(true);
    expect(stateJsonByRow(concurrentD1)).toEqual(sequentialRows);
  });
});

describe("runTick — overlapping invocations (quick task 261019-oim)", () => {
  // Two cron invocations overlap when a tick runs past 60 s. The fold claim stops
  // them folding the SAME event twice; the event lease stops a new tick touching
  // any window an older tick still holds, so two invocations never rewrite the
  // league row at once.
  const windowA: WindowFixture = { eventKey: "2026aaaa", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
  const windowB: WindowFixture = { eventKey: "2026bbbb", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
  const tbaEvents = () =>
    new Map([
      ["2026aaaa", twoMatchEventRecord("2026aaaa", "etag-a")],
      ["2026bbbb", twoMatchEventRecord("2026bbbb", "etag-b")],
    ]);
  const stateJsonByRow = (d1: FakeD1Database): Record<string, string> =>
    Object.fromEntries([...d1.algorithmState].map(([key, row]) => [key, row.state_json]).sort(([a], [b]) => a!.localeCompare(b!)));
  const iso = (ms: number): string => new Date(ms).toISOString();
  /** Holds every `algorithm_state` write for 300 ms, as the 261018-3ju test does. */
  const holdStateWrites = (d1: FakeD1Database): void => {
    const realBatch = d1.batch.bind(d1);
    d1.batch = async (statements) => {
      if (statements.some((stmt) => stmt.sql.includes("INSERT INTO algorithm_state"))) await new Promise((resolve) => setTimeout(resolve, 300));
      return realBatch(statements);
    };
  };
  const linesNamed = (spy: { mock: { calls: unknown[][] } }, msg: string): Record<string, unknown>[] =>
    spy.mock.calls
      .map((call) => {
        try {
          return JSON.parse(String(call[0])) as Record<string, unknown>;
        } catch {
          return undefined;
        }
      })
      .filter((line): line is Record<string, unknown> => line !== undefined && line.msg === msg);

  it("a tick started while another still holds both events skips them both: no TBA request, no write, and the state equals the sequential reference", async () => {
    const algorithmIds = ["opr", "epa"];

    // Reference: A alone in one tick, then B alone in the next, on one database.
    const sequentialD1 = new FakeD1Database();
    const sequentialR2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));
    const tickA = await runTick(makeEnv(makeManifests([windowA], algorithmIds), sequentialD1, sequentialR2), { nowMs: NOW_MS });
    const tickB = await runTick(makeEnv(makeManifests([windowB], algorithmIds), sequentialD1, sequentialR2), { nowMs: NOW_MS });
    expect(tickA.eventsAdvanced + tickB.eventsAdvanced).toBe(2);

    // Two invocations on ONE database and ONE bucket, tick 1's state writes held 300 ms.
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    holdStateWrites(d1);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));
    const env = makeEnv(makeManifests([windowA, windowB], algorithmIds), d1, r2);

    const tick1 = runTick(env, { nowMs: NOW_MS, tickId: "tick-1" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const putsBeforeTick2 = r2.putCallCount;
    const tick2 = await runTick(env, { nowMs: NOW_MS + 60_000, tickId: "tick-2" });

    expect(tick2.eventsSkippedInFlight).toBe(2);
    expect(tick2.eventsAdvanced).toBe(0);
    expect(tick2.tbaRequests).toBe(0);
    // 1 live windows read + 1 lease acquire. It holds nothing, so it releases nothing.
    expect(tick2.subrequestsUsed).toBe(2);
    expect(r2.putCallCount).toBe(putsBeforeTick2);

    const first = await tick1;
    expect(first.eventsAdvanced).toBe(2);
    expect(first.eventsSkippedInFlight).toBe(0);
    const sequentialRows = stateJsonByRow(sequentialD1);
    expect(Object.keys(sequentialRows).some((key) => key.includes("::league::"))).toBe(true);
    expect(stateJsonByRow(d1)).toEqual(sequentialRows);
    expect(d1.eventLease.rows.size).toBe(0);

    const tick3 = await runTick(env, { nowMs: NOW_MS + 120_000 });
    expect(tick3.eventsSkippedInFlight).toBe(0);
  });

  it("a window another tick holds under an unexpired lease is skipped: no cursor, no put, one events-in-flight line, and the foreign lease is left alone", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const leasedAtMs = NOW_MS - 30_000;
    d1.eventLease.rows.set("2026aaaa", { tickId: "other-tick", leasedAt: iso(leasedAtMs), expiresAt: iso(leasedAtMs + EVENT_LEASE_TTL_MS) });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));

    const tick = await runTick(makeEnv(makeManifests([windowA, windowB]), d1, r2), { nowMs: NOW_MS, tickId: "tick-1" });

    expect(tick.eventsAdvanced).toBe(1);
    expect(tick.eventsSkippedInFlight).toBe(1);
    expect(d1.eventCursors.get("2026aaaa")).toBeUndefined();
    expect(d1.eventCursors.get("2026bbbb")?.last_folded_match_key).toBe("2026bbbb_qm1");
    expect(r2.puts.filter((put) => put.key.includes("2026aaaa"))).toEqual([]);
    expect(r2.puts.some((put) => put.key.includes("2026bbbb"))).toBe(true);
    const inFlight = linesNamed(log, "events-in-flight");
    expect(inFlight).toHaveLength(1);
    expect(inFlight[0]).toMatchObject({ tickId: "tick-1", skipped: ["2026aaaa"] });
    expect([...d1.eventLease.rows.keys()]).toEqual(["2026aaaa"]);
    expect(d1.eventLease.rows.get("2026aaaa")!.tickId).toBe("other-tick");
  });

  it("a lease that expired (a killed tick) is taken over, and both events fold", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    d1.eventLease.rows.set("2026aaaa", { tickId: "other-tick", leasedAt: iso(NOW_MS - EVENT_LEASE_TTL_MS - 1), expiresAt: iso(NOW_MS - 1) });
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));

    const tick = await runTick(makeEnv(makeManifests([windowA, windowB]), d1, r2), { nowMs: NOW_MS, tickId: "tick-1" });

    expect(tick.eventsAdvanced).toBe(2);
    expect(tick.eventsSkippedInFlight).toBe(0);
    expect(d1.eventLease.rows.size).toBe(0);
  });

  it("a lease table that cannot be read fails open: both events fold, one event-lease-unavailable line, and no release is attempted", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    d1.eventLease.rejectWith = new Error("D1_ERROR: no such table: event_lease");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));

    const tick = await runTick(makeEnv(makeManifests([windowA, windowB]), d1, r2), { nowMs: NOW_MS, tickId: "tick-1" });

    expect(tick.eventsAdvanced).toBe(2);
    expect(tick.eventsSkippedInFlight).toBe(0);
    expect(linesNamed(warn, "event-lease-unavailable")).toHaveLength(1);
    expect(d1.eventLease.releaseCount).toBe(0);
  });

  it("one team at two events folding in the same tick keeps both events' matches on its team page", async () => {
    // frc1 plays qm1 at both fixture events. Every frc1 team page write is held
    // 300 ms, so without the team page lock the second event would read the page
    // before the first event's write landed and its own write would drop it.
    const frc1Key = artifactKey({ page: "team", teamKey: "frc1", year: SEASON, algorithmId: "opr", version: opr.version });
    const comparable = (body: string): Record<string, unknown> => {
      const { generation: _generation, computedAt: _computedAt, ...rest } = JSON.parse(body) as Record<string, unknown>;
      return rest;
    };

    // Reference: A alone in one tick, then B alone in the next, on one pair.
    const sequentialD1 = new FakeD1Database();
    const sequentialR2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));
    expect((await runTick(makeEnv(makeManifests([windowA]), sequentialD1, sequentialR2), { nowMs: NOW_MS })).eventsAdvanced).toBe(1);
    expect((await runTick(makeEnv(makeManifests([windowB]), sequentialD1, sequentialR2), { nowMs: NOW_MS })).eventsAdvanced).toBe(1);
    const reference = await (await sequentialR2.get(frc1Key))!.text();

    // Both in ONE tick, every frc1 team page put held 300 ms.
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    r2.beforePut = async (key) => {
      if (key.startsWith("v1/team/frc1/")) await new Promise((resolve) => setTimeout(resolve, 300));
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));
    const tick = await runTick(makeEnv(makeManifests([windowA, windowB]), d1, r2), { nowMs: NOW_MS });

    expect(tick.eventsAdvanced).toBe(2);
    const body = await (await r2.get(frc1Key))!.text();
    const artifact = TeamSeasonArtifactSchema.parse(JSON.parse(body));
    const matchKeys = artifact.events.flatMap((event) => event.matches.map((row) => row.matchKey));
    expect(matchKeys).toEqual(expect.arrayContaining(["2026aaaa_qm1", "2026bbbb_qm1"]));
    expect(comparable(body)).toEqual(comparable(reference));
  });

  it("the fold lease held by another invocation is waited for, then taken, and the event folds", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const heldFrom = Date.now();
    d1.eventLease.rows.set("#fold", { tickId: "other-tick", leasedAt: iso(heldFrom), expiresAt: iso(heldFrom + 600) });
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));

    const tick = await runTick(makeEnv(makeManifests([windowA]), d1, r2), { nowMs: NOW_MS, tickId: "tick-1" });

    expect(tick.eventsAdvanced).toBe(1);
    expect(tick.eventsFailed).toBe(0);
    expect(Date.now() - heldFrom).toBeGreaterThanOrEqual(500);
    expect(d1.eventLease.rows.has("#fold")).toBe(false);
    expect(d1.eventLease.rows.size).toBe(0);
  });

  it("a fold lease never freed before the deadline fails the event: the claim is reverted, no state is written, and one event-failed line names FoldLeaseTimeoutError", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    d1.eventLease.rows.set("#fold", { tickId: "other-tick", leasedAt: iso(Date.now()), expiresAt: iso(Date.now() + 3_600_000) });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));

    const tick = await runTick(makeEnv(makeManifests([windowA]), d1, r2), { nowMs: NOW_MS, tickId: "tick-1", deadlineMs: Date.now() + 400 });

    expect(tick.eventsFailed).toBe(1);
    expect(tick.eventsAdvanced).toBe(0);
    // The claim wrote a cursor row; the revert put back what the tick read: nothing folded.
    expect(d1.eventCursors.get("2026aaaa")?.last_folded_match_key ?? null).toBeNull();
    expect(d1.algorithmState.size).toBe(0);
    const failed = linesNamed(error, "event-failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ eventKey: "2026aaaa" });
    expect(String(failed[0]!.error)).toContain("FoldLeaseTimeoutError");
    // The other tick's fold lease is untouched, and this tick's event lease is released.
    expect([...d1.eventLease.rows.keys()]).toEqual(["#fold"]);
    expect(d1.eventLease.rows.get("#fold")!.tickId).toBe("other-tick");
  });

  it("two invocations folding DIFFERENT events on one database leave the same state rows as folding them one after the other", async () => {
    // The event lease cannot help here: each invocation holds its own window. The
    // fold lease makes the second invocation's Phase A wait for the first's, so
    // B's league write starts from A's instead of erasing it.
    const algorithmIds = ["opr", "epa"];
    const sequentialD1 = new FakeD1Database();
    const sequentialR2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));
    const tickA = await runTick(makeEnv(makeManifests([windowA], algorithmIds), sequentialD1, sequentialR2), { nowMs: NOW_MS });
    const tickB = await runTick(makeEnv(makeManifests([windowB], algorithmIds), sequentialD1, sequentialR2), { nowMs: NOW_MS });
    expect(tickA.eventsAdvanced + tickB.eventsAdvanced).toBe(2);

    const d1 = new FakeD1Database();
    holdStateWrites(d1);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));
    const env1 = makeEnv(makeManifests([windowA], algorithmIds), d1, new FakeR2Bucket());
    const env2 = makeEnv(makeManifests([windowB], algorithmIds), d1, new FakeR2Bucket());

    const tick1 = runTick(env1, { nowMs: NOW_MS, tickId: "tick-1" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const tick2 = await runTick(env2, { nowMs: NOW_MS, tickId: "tick-2" });
    const first = await tick1;

    expect(first.eventsAdvanced).toBe(1);
    expect(tick2.eventsAdvanced).toBe(1);
    const sequentialRows = stateJsonByRow(sequentialD1);
    expect(Object.keys(sequentialRows).some((key) => key.includes("::league::"))).toBe(true);
    expect(stateJsonByRow(d1)).toEqual(sequentialRows);
    expect(d1.eventLease.rows.has("#fold")).toBe(false);
  });
});

describe("runTick — one-event webhook tick (quick task 261019-ooj)", () => {
  // A TBA webhook names one event. The tick it starts folds that event only,
  // never touches another, and leaves the cron's rotation offset alone.
  const windowA: WindowFixture = { eventKey: "2026aaaa", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
  const windowB: WindowFixture = { eventKey: "2026bbbb", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
  const tbaEvents = () =>
    new Map([
      ["2026aaaa", twoMatchEventRecord("2026aaaa", "etag-a")],
      ["2026bbbb", twoMatchEventRecord("2026bbbb", "etag-b")],
    ]);
  /** The row `writeTickMeta` writes, with a rotation offset of 1 and a fixed stamp. */
  const seededMeta = (): FakeEventCursorRow => ({
    event_key: TICK_META_EVENT_KEY,
    tba_etag: null,
    last_folded_match_key: JSON.stringify({ rotationOffset: 1 }),
    last_polled_at: null,
    last_advanced_at: "2026-08-22T11:00:00.000Z",
  });
  const linesNamed = (spy: { mock: { calls: unknown[][] } }, msg: string): Record<string, unknown>[] =>
    spy.mock.calls
      .map((call) => {
        try {
          return JSON.parse(String(call[0])) as Record<string, unknown>;
        } catch {
          return undefined;
        }
      })
      .filter((line): line is Record<string, unknown> => line !== undefined && line.msg === msg);

  it("folds only the named event, touches nothing of the other, and never writes the tick meta row; a following full tick folds the other and does", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    d1.eventCursors.set(TICK_META_EVENT_KEY, seededMeta());
    const metaBefore = structuredClone(d1.eventCursors.get(TICK_META_EVENT_KEY)!);
    const fetchMock = makeTbaFetchStub(tbaEvents());
    vi.stubGlobal("fetch", fetchMock);
    const env = makeEnv(makeManifests([windowA, windowB]), d1, r2);

    const tick = await runTick(env, { nowMs: NOW_MS, onlyEventKeys: ["2026aaaa"], trigger: "webhook" });

    expect(tick.eventsAdvanced).toBe(1);
    expect(d1.eventCursors.get("2026aaaa")?.last_folded_match_key).toBe("2026aaaa_qm1");
    expect([...d1.eventCursors.keys()].some((key) => key.includes("2026bbbb"))).toBe(false);
    expect(r2.puts.some((p) => p.key.includes("2026bbbb"))).toBe(false);
    expect(r2.puts.some((p) => p.key.includes("2026aaaa") && p.key.startsWith("v1/event/"))).toBe(true);
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("2026bbbb"))).toBe(false);
    expect(d1.eventCursors.get(TICK_META_EVENT_KEY)).toEqual(metaBefore);

    // The control: a cron tick a minute later folds B and DOES rewrite the meta row.
    const full = await runTick(env, { nowMs: NOW_MS + 60_000 });

    expect(full.eventsAdvanced).toBe(1);
    expect(d1.eventCursors.get("2026bbbb")?.last_folded_match_key).toBe("2026bbbb_qm1");
    expect(d1.eventCursors.get(TICK_META_EVENT_KEY)?.last_advanced_at).not.toBe(metaBefore.last_advanced_at);
  });

  it("a key with no live window costs one manifest read and no TBA request, and logs webhook-event-not-live", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const fetchMock = makeTbaFetchStub(tbaEvents());
    vi.stubGlobal("fetch", fetchMock);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const tick = await runTick(makeEnv(makeManifests([windowA, windowB]), d1, r2), { nowMs: NOW_MS, onlyEventKeys: ["2026zzzz"], trigger: "webhook" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(r2.getCallCount).toBe(1);
    expect(r2.putCallCount).toBe(0);
    expect(tick).toMatchObject({ eventsConsidered: 0, eventsAdvanced: 0, tbaRequests: 0, districtsConsidered: 0 });
    expect(linesNamed(log, "webhook-event-not-live")).toEqual([{ msg: "webhook-event-not-live", eventKey: "2026zzzz", trigger: "webhook" }]);
  });

  it("a tick past its deadline takes no fold claim: nothing folds, no cursor row, one tick-deadline-skip line, and the next tick folds the same matches", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const env = makeEnv(makeManifests([windowA]), d1, r2);

    const tick = await runTick(env, { nowMs: NOW_MS, deadlineMs: Date.now() - 1 });

    expect(tick.eventsAdvanced).toBe(0);
    expect(tick.eventsConsidered).toBe(0);
    expect(d1.eventCursors.has("2026aaaa")).toBe(false);
    expect(d1.algorithmState.size).toBe(0);
    expect(linesNamed(log, "tick-deadline-skip")).toEqual([{ msg: "tick-deadline-skip", eventKey: "2026aaaa" }]);

    const next = await runTick(env, { nowMs: NOW_MS + 60_000 });

    expect(next.eventsAdvanced).toBe(1);
    expect(d1.eventCursors.get("2026aaaa")?.last_folded_match_key).toBe("2026aaaa_qm1");
  });

  it("a cron tick with no deadline set still claims after its default fold lease deadline has passed, as it always has", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents()));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    // The first read sets the default deadline (60 s on); every later read is two minutes on, past it.
    let leaseClockReads = 0;
    const leaseClock = (): number => (leaseClockReads++ === 0 ? Date.now() : Date.now() + 120_000);

    const tick = await runTick(makeEnv(makeManifests([windowA]), d1, r2), { nowMs: NOW_MS, leaseClock });

    expect(leaseClockReads).toBeGreaterThan(1);
    expect(tick.eventsAdvanced).toBe(1);
    expect(d1.eventCursors.get("2026aaaa")?.last_folded_match_key).toBe("2026aaaa_qm1");
    expect(linesNamed(log, "tick-deadline-skip")).toEqual([]);
  });
});

describe("reportTick — the shared tick log line (quick task 261019-ooj)", () => {
  it("with no extras logs exactly one tick line: msg, ok, durationMs, then the result's keys, and no trigger", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const result = { eventsConsidered: 2, eventsAdvanced: 1 } as unknown as TickResult;

    await reportTick(Promise.resolve(result), 1_000, undefined, () => 1_250);

    expect(log).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(log.mock.calls[0]![0])) as Record<string, unknown>;
    expect(Object.keys(line)).toEqual(["msg", "ok", "durationMs", "eventsConsidered", "eventsAdvanced"]);
    expect(line).toEqual({ msg: "tick", ok: true, durationMs: 250, eventsConsidered: 2, eventsAdvanced: 1 });
  });

  it("a rejected run logs one error tick line and rejects with the same error", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const boom = new Error("boom");

    await expect(reportTick(Promise.reject(boom), 1_000, {}, () => 1_100)).rejects.toBe(boom);

    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(error.mock.calls[0]![0]))).toEqual({ msg: "tick", ok: false, durationMs: 100, error: "boom" });
  });
});

describe("runTick — algorithm module construction", () => {
  it("constructs the algorithm modules exactly once per tick, not once per event", async () => {
    const windowA: WindowFixture = { eventKey: "2026aaaa", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const windowB: WindowFixture = { eventKey: "2026bbbb", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([windowA, windowB]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    // Both events are already fully folded (pre-seeded cursor with a
    // matching etag) so processing stays cheap -- 304 "not-modified" for
    // both -- while still exercising the "2 live events, 1 tick" shape the
    // construction-counter assertion needs.
    d1.eventCursors.set("2026aaaa", { event_key: "2026aaaa", tba_etag: "etag-a", last_folded_match_key: "2026aaaa_qm1", last_polled_at: null, last_advanced_at: null });
    d1.eventCursors.set("2026bbbb", { event_key: "2026bbbb", tba_etag: "etag-b", last_folded_match_key: "2026bbbb_qm1", last_polled_at: null, last_advanced_at: null });
    const tbaEvents = new Map([
      ["2026aaaa", twoMatchEventRecord("2026aaaa", "etag-a")],
      ["2026bbbb", twoMatchEventRecord("2026bbbb", "etag-b")],
    ]);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents));

    let constructionCount = 0;
    const { buildAlgorithmModules: realBuildAlgorithmModules } = await import("../src/scheduled.js");
    // `buildAlgorithmModules` requires a second parameter (the live tier),
    // passed through unchanged here since this test's own concern is call
    // COUNT, not filtering behavior.
    const countingBuilder = (manifest: Parameters<typeof realBuildAlgorithmModules>[0], liveAlgorithmIds: Parameters<typeof realBuildAlgorithmModules>[1]) => {
      constructionCount++;
      return realBuildAlgorithmModules(manifest, liveAlgorithmIds);
    };

    await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS, buildAlgorithmModules: countingBuilder });

    expect(constructionCount).toBe(1);
  });
});

describe("runTick — off-season demo team exclusion", () => {
  it("a live match containing a demo team writes no team/{demoKey} artifact and acquires no D1 state for it, while real teammates ARE updated and the event page stays untouched", async () => {
    const window: WindowFixture = { eventKey: "2026demo", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 0,
      season: SEASON,
      matches: [
        tbaMatch({
          key: "2026demo_qm1",
          eventKey: "2026demo",
          matchNumber: 1,
          redTeams: ["frc1", "frc2", "frc9985"],
          blueTeams: BLUE_TEAMS,
          redScore: 120,
          blueScore: 95,
          actualTimeSec: Math.floor(NOW_MS / 1000) - 60,
        }),
      ],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026demo", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);

    // No team/{demoKey} artifact for the demo teammate.
    const demoTeamPutKey = artifactKey({ page: "team", teamKey: "frc9985", year: SEASON, algorithmId: "opr", version: opr.version });
    expect(r2.puts.some((p) => p.key === demoTeamPutKey)).toBe(false);

    // The real teammate AND the real opposing alliance's teams DO get their own
    // team artifacts: an exclusion of the demo key, not an accidental drop of the
    // whole match's real teammates. Asserted against the team artifacts again since
    // quick task 260923-3w6 — it was the event artifact's `live` rows between
    // 260918-16t and that, and a sidecar object before, each time because no team
    // artifact existed to read. The property under test is unchanged.
    const teamsWritten = new Set(
      r2.puts.filter((p) => p.key.startsWith("v1/team/")).map((p) => (JSON.parse(p.body) as { teamKey: string }).teamKey)
    );
    expect(teamsWritten.has("frc9985")).toBe(false);
    for (const teamKey of ["frc1", "frc2", ...BLUE_TEAMS]) {
      expect(teamsWritten.has(teamKey), teamKey).toBe(true);
    }

    // No D1 state row is ever created under the raw demo key.
    expect(d1.algorithmState.has("opr::team::frc9985")).toBe(false);
    // The real teammate's own state DID acquire a row.
    expect(d1.algorithmState.has("opr::team::frc1")).toBe(true);

    // The event page's own standings are deliberately untouched by this
    // exclusion — a demo robot's real historical presence in an event's own
    // match/alliance record stays visible, matching `publish.ts`'s unfiltered
    // `eventTeamKeys`.
    const eventPutKey = artifactKey({ page: "event", eventKey: "2026demo", algorithmId: "opr", version: opr.version });
    const eventPut = r2.puts.find((p) => p.key === eventPutKey);
    expect(eventPut).toBeDefined();
    const eventArtifact = JSON.parse(eventPut!.body) as { teams: readonly { teamKey: string }[] };
    expect(eventArtifact.teams.some((t) => t.teamKey === "frc9985")).toBe(true);
  });

  it("a fully-demo alliance is a no-op fold — resulting rating state is byte-identical to never having replayed the match at all, and no demo key ever acquires D1 state or an artifact", async () => {
    const RED = ["frc1", "frc2", "frc3"];
    const baselineMatch = tbaMatch({
      key: "2026demo_qm1",
      eventKey: "2026demo",
      matchNumber: 1,
      redTeams: RED,
      blueTeams: BLUE_TEAMS,
      redScore: 120,
      blueScore: 95,
      actualTimeSec: Math.floor(NOW_MS / 1000) - 120,
    });
    const fullyDemoMatch = tbaMatch({
      key: "2026demo_qm2",
      eventKey: "2026demo",
      matchNumber: 2,
      redTeams: RED,
      blueTeams: ["frc9970", "frc9971", "frc9972"],
      redScore: 200,
      blueScore: 0,
      actualTimeSec: Math.floor(NOW_MS / 1000) - 60,
    });

    // Baseline: only the real-vs-real match ever gets folded at this event.
    const baselineWindow: WindowFixture = { eventKey: "2026demo", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const baselineManifests = makeManifests([baselineWindow]);
    const baselineD1 = new FakeD1Database();
    const baselineR2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026demo", { etag: "etag-1", eventType: 0, season: SEASON, matches: [baselineMatch] }]])));
    await runTick(makeEnv(baselineManifests, baselineD1, baselineR2), { nowMs: NOW_MS });
    const baselineEventState = baselineD1.algorithmState.get("opr::event::2026demo")?.state_json;
    const baselineTeamState = baselineD1.algorithmState.get("opr::team::frc1")?.state_json;
    expect(baselineEventState).toBeDefined();
    expect(baselineTeamState).toBeDefined();
    vi.unstubAllGlobals();

    // Test: the SAME real-vs-real match, PLUS a fully-demo forfeit at the
    // same event — should fold as a complete no-op for every real team.
    const testWindow: WindowFixture = { eventKey: "2026demo", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const testManifests = makeManifests([testWindow]);
    const testD1 = new FakeD1Database();
    const testR2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026demo", { etag: "etag-2", eventType: 0, season: SEASON, matches: [baselineMatch, fullyDemoMatch] }]])));
    await runTick(makeEnv(testManifests, testD1, testR2), { nowMs: NOW_MS });

    expect(testD1.algorithmState.get("opr::event::2026demo")?.state_json).toBe(baselineEventState);
    expect(testD1.algorithmState.get("opr::team::frc1")?.state_json).toBe(baselineTeamState);

    // No D1 state row or published artifact ever acquired under a raw demo key.
    for (const demoKey of ["frc9970", "frc9971", "frc9972"]) {
      expect(testD1.algorithmState.has(`opr::team::${demoKey}`)).toBe(false);
      const demoTeamPutKey = artifactKey({ page: "team", teamKey: demoKey, year: SEASON, algorithmId: "opr", version: opr.version });
      expect(testR2.puts.some((p) => p.key === demoTeamPutKey)).toBe(false);
    }
  });
});

/**
 * NO TRIGGERS LEFT TO DISTINGUISH (quick task 260923-3w4). The rebuild used to
 * fire on a 10-minute `GLOBAL_REBUILD_INTERVAL_MS` OR on an event completing its
 * last scheduled match, and the two cases below drove
 * `globalRebuildIntervalMs: 0` / `Number.MAX_SAFE_INTEGER` to isolate each
 * trigger. It now runs on EVERY tick that touched a team, so both cases assert
 * the same single rule — they are kept as two, rather than merged, because a
 * complete event and an in-progress one are still the two shapes a reader wants
 * to see covered.
 */
describe("runTick — global rebuild", () => {
  it("runs on a tick whose event completed its last scheduled match", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    // A SINGLE played match and nothing else -- stillUpcoming is empty, so
    // this event is complete after folding it.
    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 0,
      season: SEASON,
      matches: [tbaMatch({ key: "2026casj_qm1", eventKey: "2026casj", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 })],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.globalRebuildRan).toBe(true);
    const teamsPutKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    expect(r2.puts.some((p) => p.key === teamsPutKey)).toBe(true);
  });

  it("moves a touched team's record, match count and event count by what the tick folded, and counts the event once", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const teamsKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    const veteran = RED_TEAMS[0]!;
    await r2.put(
      teamsKey,
      JSON.stringify({
        schemaVersion: 1,
        generation: "gen-0",
        computedAt: "2026-08-01T00:00:00.000Z",
        algorithmId: "opr",
        algorithmVersion: opr.version,
        season: SEASON,
        teams: [{ teamKey: veteran, teamNumber: 1, nickname: "Veteran", record: { wins: 3, losses: 1, ties: 0 }, metrics: { total: { value: 10 } }, eventCount: 1, matchCount: 4 }],
      })
    );
    const nowSec = Math.floor(NOW_MS / 1000);
    const qm1 = tbaMatch({ key: "2026casj_qm1", eventKey: "2026casj", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: nowSec - 120 });
    const qm2 = tbaMatch({ key: "2026casj_qm2", eventKey: "2026casj", matchNumber: 2, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 80, blueScore: 90, actualTimeSec: nowSec - 60 });
    const rowsAfterTick = async (etag: string, matches: TbaEventRecord["matches"]) => {
      vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", { etag, eventType: 0, season: SEASON, matches }]])));
      await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
      const written = JSON.parse(r2.puts.filter((p) => p.key === teamsKey).at(-1)!.body) as { teams: { teamKey: string; record: unknown; eventCount: number; matchCount: number }[] };
      const pick = (teamKey: string) => {
        const { record, eventCount, matchCount } = written.teams.find((t) => t.teamKey === teamKey)!;
        return { record, eventCount, matchCount };
      };
      return { veteran: pick(veteran), newcomer: pick(BLUE_TEAMS[0]!) };
    };

    expect(await rowsAfterTick("etag-1", [qm1])).toEqual({
      veteran: { record: { wins: 4, losses: 1, ties: 0 }, eventCount: 2, matchCount: 5 },
      newcomer: { record: { wins: 0, losses: 1, ties: 0 }, eventCount: 1, matchCount: 1 },
    });
    expect(await rowsAfterTick("etag-2", [qm1, qm2])).toEqual({
      veteran: { record: { wins: 4, losses: 2, ties: 0 }, eventCount: 2, matchCount: 6 },
      newcomer: { record: { wins: 1, losses: 1, ties: 0 }, eventCount: 1, matchCount: 2 },
    });
  });

  it("runs on a tick whose event is still in progress — no event boundary needed", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]]))); // event NOT complete (has an upcoming match)

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.globalRebuildRan).toBe(true);
    const teamsPutKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    expect(r2.puts.some((p) => p.key === teamsPutKey)).toBe(true);
  });

  it("writes NOTHING on a tick that touched no team, while still reporting the rebuild as run", async () => {
    // A 304 from TBA: nothing newly folded, so `touchedTeamsByAlgorithm` is
    // empty and `runGlobalRebuild` is a legitimate no-op. This is what stops an
    // every-tick rebuild costing an R2 write on an idle-but-live tick.
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const r2 = new FakeR2Bucket();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        if (!/\/event\/[^/]+\/matches$/.test(String(url))) throw new Error(`unexpected URL: ${String(url)}`);
        return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
      })
    );

    const result = await runTick(makeEnv(manifests, new FakeD1Database(), r2), { nowMs: NOW_MS });

    expect(result.globalRebuildRan).toBe(true);
    expect(r2.putCallCount).toBe(0);
  });

  /**
   * DELETED by quick task 260923-3w4: "is skipped when the budget is exhausted
   * by per-event work". It sized `subrequestCap`/`subrequestReserve` so that
   * exactly one subrequest was left after the event's own processing — enough
   * for the rebuild's read but not its write — and asserted
   * `globalRebuildRan: false`. Both the cap and `writeArtifactObject`'s
   * `{ deferred: true }` return are gone; the rebuild now reports `false` only
   * for a genuine read/parse/write FAILURE, which the throwing-put cases in this
   * file already cover.
   */

  it("reads an object-form (pre-republish) teams artifact, merges touched teams, and writes it back POSITIONALLY — an untouched row's metrics survive the decode/re-encode round trip exactly", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();

    // Seed R2 with the shape production actually serves today: object-form
    // `metrics`, no `metricKeys` preamble at all — this Worker has never
    // written one before this task.
    const teamsKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    const legacyObjectFormArtifact = {
      schemaVersion: 1,
      generation: "gen-0",
      computedAt: "2026-08-01T00:00:00.000Z",
      algorithmId: "opr",
      algorithmVersion: opr.version,
      season: SEASON,
      teams: [
        {
          teamKey: "frc999",
          teamNumber: 999,
          nickname: "Untouched Legacy Team",
          record: { wins: 1, losses: 0, ties: 0 },
          metrics: { total: { value: 10, spread: 1 } },
          eventCount: 1,
          matchCount: 1,
        },
      ],
    };
    await r2.put(teamsKey, JSON.stringify(legacyObjectFormArtifact));

    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 0,
      season: SEASON,
      matches: [tbaMatch({ key: "2026casj_qm1", eventKey: "2026casj", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 })],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.globalRebuildRan).toBe(true);

    const teamsPut = r2.puts.filter((p) => p.key === teamsKey).at(-1);
    expect(teamsPut).toBeDefined();
    const written = JSON.parse(teamsPut!.body) as { metricKeys?: string[]; teams: { teamKey: string; metrics: unknown }[] };

    // Every write this Worker makes is positional now, regardless of what
    // shape it just read.
    expect(Array.isArray(written.metricKeys)).toBe(true);
    for (const row of written.teams) {
      expect(Array.isArray(row.metrics)).toBe(true);
    }

    // The untouched legacy row survived the decode-then-re-encode round trip
    // with its exact metrics intact — the merge path's whole safety argument.
    const untouchedRow = written.teams.find((t) => t.teamKey === "frc999");
    expect(untouchedRow).toBeDefined();
    const decoded = decodeTeamsRowMetrics(untouchedRow!.metrics as never, written.metricKeys!);
    // Exact, tier included: tiers are carried, never re-ranked, so an
    // untouched row gains and loses no tier.
    expect(decoded.total).toEqual({ value: 10, spread: 1 });

    // And the newly-touched teams acquired a real row too.
    for (const teamKey of ALL_TEAMS) {
      expect(written.teams.some((t) => t.teamKey === teamKey)).toBe(true);
    }
  });

  /**
   * A TOUCHED row must keep the fields the offline publisher owns. The test
   * above proves an UNTOUCHED row survives; this one covers a touched row's
   * own field-by-field rebuild, so a team that played a match keeps its
   * region (and with it its district/state rank scopes) and its per-team
   * consistency figure until the next offline publish.
   */
  it("a TOUCHED team's row keeps its offline-published region fields, and a stale unknown per-team field does not survive", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();

    const teamsKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    await r2.put(
      teamsKey,
      JSON.stringify({
        schemaVersion: 1,
        generation: "gen-0",
        computedAt: "2026-08-01T00:00:00.000Z",
        algorithmId: "opr",
        algorithmVersion: opr.version,
        season: SEASON,
        teams: [
          {
            // frc1 is in RED_TEAMS, so this tick TOUCHES it.
            teamKey: "frc1",
            teamNumber: 1,
            nickname: "Touched Team",
            record: { wins: 2, losses: 0, ties: 0 },
            // A published Sigma entry with a tier, which the live tick does
            // not recompute and must not drop.
            metrics: { total: { value: 10, spread: 1 }, sigma: { value: 3.25, tier: "epic" } },
            eventCount: 1,
            matchCount: 2,
            legacyPerTeamField: 27.5,
            country: "USA",
            stateProv: "CA",
            districtKey: "2026fim",
          },
        ],
      })
    );

    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 0,
      season: SEASON,
      matches: [tbaMatch({ key: "2026casj_qm1", eventKey: "2026casj", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 })],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.globalRebuildRan).toBe(true);

    const teamsPut = r2.puts.filter((p) => p.key === teamsKey).at(-1);
    const written = JSON.parse(teamsPut!.body) as {
      metricKeys: string[];
      teams: { teamKey: string; metrics: unknown; legacyPerTeamField?: number; country?: string; stateProv?: string; districtKey?: string; matchCount: number }[];
    };
    const touched = written.teams.find((t) => t.teamKey === "frc1");
    expect(touched).toBeDefined();
    // The published Sigma entry survives, value and tier.
    expect(decodeTeamsRowMetrics(touched!.metrics as never, written.metricKeys).sigma).toEqual({ value: 3.25, tier: "epic" });

    // A retired or unknown per-team field is stripped on parse and never
    // rewritten, so a stale artifact's value does not ride forward through a
    // live tick.
    expect(touched!, "a live tick must not carry an unknown per-team field forward").not.toHaveProperty("legacyPerTeamField");
    // Publisher-owned: preserved through the tick.
    expect(touched!.country).toBe("USA");
    expect(touched!.stateProv).toBe("CA");
    expect(touched!.districtKey).toBe("2026fim");

    // Tick-owned: still advanced, so the spread cannot be masking stale data.
    expect(touched!.matchCount).toBe(3);
  });
});

/**
 * During a live global rebuild the Teams list must not fall back to a false
 * Common. Full tier re-derivation was measured over the CPU gate, so touched
 * rows carry their published tiers forward (`touchedTeamsRowMetrics`'s doc
 * comment has the numbers).
 */
describe("live Teams-row tiers", () => {
  it("a touched metric keeps the prior row's published tier on the same key, with the fresh value", () => {
    const result = touchedTeamsRowMetrics({ total: { value: 180, tier: "legendary" }, phaseAuto: { value: 20, spread: 1, tier: "rare" } }, {
      total: { value: 190.5, spread: 2 },
      phaseAuto: { value: 22 },
    });
    expect(result.total).toEqual({ value: 190.5, spread: 2, tier: "legendary" });
    expect(result.phaseAuto).toEqual({ value: 22, tier: "rare" });
  });

  it("a key the prior row lacks, or carried without a tier, gets NO tier key — never a written 'common'", () => {
    const result = touchedTeamsRowMetrics({ total: { value: 40 } }, { total: { value: 41 }, phaseTeleop: { value: 7 } });
    expect(result.total).toEqual({ value: 41 });
    expect(result.phaseTeleop).toEqual({ value: 7 });
    expect(JSON.stringify(result)).not.toContain("common");
  });

  it("with no prior row at all, returns the fresh entries untiered", () => {
    expect(touchedTeamsRowMetrics(undefined, { total: { value: 12 } })).toEqual({ total: { value: 12 } });
  });

  it("the prior row's Sigma entry (value and tier) is carried forward unchanged after the fresh entries, and a stale retired consistency entry is not", () => {
    const prior = { total: { value: 100, tier: "epic" as const }, sigma: { value: 3.25, tier: "legendary" as const }, legacyConsistency: { value: 9.5, tier: "rare" as const } };
    const result = touchedTeamsRowMetrics(prior, { total: { value: 101 } });
    expect(result.sigma).toEqual({ value: 3.25, tier: "legendary" });
    expect(result).not.toHaveProperty("legacyConsistency");
    expect(Object.keys(result)).toEqual(["total", "sigma"]);
  });

  it("a Sigma entry is never re-tiered and a fresh Sigma entry wins over the carried one", () => {
    const result = touchedTeamsRowMetrics({ sigma: { value: 3.25, tier: "legendary" } }, { sigma: { value: 4 } });
    expect(result.sigma).toEqual({ value: 4, tier: "legendary" });
  });

  it("never mutates its inputs", () => {
    const prior = { total: { value: 100, tier: "epic" as const } };
    const fresh = { total: { value: 101 } };
    const priorSnapshot = structuredClone(prior);
    const freshSnapshot = structuredClone(fresh);
    touchedTeamsRowMetrics(prior, fresh);
    expect(prior).toEqual(priorSnapshot);
    expect(fresh).toEqual(freshSnapshot);
  });

  it("runTick: every touched row with a prior tier in the WRITTEN teams artifact carries it, and untouched rows keep theirs exactly", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();

    const teamsKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    const priorTiers: Record<string, "rare" | "epic" | "legendary"> = { frc1: "legendary", frc2: "epic", frc4: "rare" };
    await r2.put(
      teamsKey,
      JSON.stringify({
        schemaVersion: 1,
        generation: "gen-0",
        computedAt: "2026-08-01T00:00:00.000Z",
        algorithmId: "opr",
        algorithmVersion: opr.version,
        season: SEASON,
        teams: [
          ...Object.entries(priorTiers).map(([teamKey, tier], i) => ({
            teamKey,
            teamNumber: Number(teamKey.slice(3)),
            nickname: `Touched ${teamKey}`,
            record: { wins: 1, losses: 0, ties: 0 },
            metrics: { total: { value: 50 + i, tier } },
            eventCount: 1,
            matchCount: 1,
          })),
          {
            teamKey: "frc999",
            teamNumber: 999,
            nickname: "Untouched",
            record: { wins: 1, losses: 0, ties: 0 },
            metrics: { total: { value: 77.7, spread: 1, tier: "epic" } },
            eventCount: 1,
            matchCount: 1,
          },
        ],
      })
    );

    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 0,
      season: SEASON,
      matches: [tbaMatch({ key: "2026casj_qm1", eventKey: "2026casj", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 })],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.globalRebuildRan).toBe(true);

    const teamsPut = r2.puts.filter((p) => p.key === teamsKey).at(-1);
    expect(teamsPut).toBeDefined();
    const written = JSON.parse(teamsPut!.body) as { metricKeys: string[]; teams: { teamKey: string; metrics: unknown }[] };
    const decodedByTeam = new Map(written.teams.map((t) => [t.teamKey, decodeTeamsRowMetrics(t.metrics as never, written.metricKeys)]));

    let checked = 0;
    for (const teamKey of ALL_TEAMS) {
      const total = decodedByTeam.get(teamKey)?.total;
      expect(total, `${teamKey} has a live total`).toBeDefined();
      expect(total!.tier, `${teamKey} tier`).toBe(priorTiers[teamKey]);
      if (priorTiers[teamKey] !== undefined) {
        // Fresh value, not the seeded one: the tick really rewrote this row.
        expect(total!.value).not.toBe(50 + Object.keys(priorTiers).indexOf(teamKey));
        checked++;
      }
    }
    expect(checked, "non-vacuous: every seeded touched team was checked").toBe(Object.keys(priorTiers).length);
    expect(decodedByTeam.get("frc999")?.total).toEqual({ value: 77.7, spread: 1, tier: "epic" });
  });
});

describe("live ticks keep the published Sigma entry", () => {
  it("carries the prior Sigma entry forward, as the last key, over a fresh record that lacks it", () => {
    const result = touchedEventTeamMetrics({ total: { value: 10, percentile: 40 }, sigma: { value: 27.8, percentile: 83.2 } }, { total: { value: 12.34 } });
    expect(result).toEqual({ total: { value: 12.34 }, sigma: { value: 27.8, percentile: 83.2 } });
    expect(Object.keys(result)).toEqual(["total", "sigma"]);
  });

  it("when fresh already has a sigma key, the fresh entry wins and nothing is carried", () => {
    const result = touchedEventTeamMetrics({ sigma: { value: 27.8, percentile: 83.2 } }, { sigma: { value: 30 } });
    expect(result).toEqual({ sigma: { value: 30 } });
  });

  it("with prior undefined, the result equals the rounded fresh record", () => {
    expect(touchedEventTeamMetrics(undefined, { total: { value: 12.34 } })).toEqual({ total: { value: 12.34 } });
  });

  it("no key other than sigma is ever carried from prior", () => {
    const result = touchedEventTeamMetrics({ total: { value: 999 }, phaseAuto: { value: 5 }, sigma: { value: 1, percentile: 2 } }, { total: { value: 10 } });
    expect(result).toEqual({ total: { value: 10 }, sigma: { value: 1, percentile: 2 } });
    expect(result).not.toHaveProperty("phaseAuto");
  });

  it("with a live Sigma and no prior Sigma entry: the rounded live value is written, with no percentile", () => {
    const result = touchedEventTeamMetrics(undefined, { total: { value: 12.34 } }, 18.3456);
    expect(result).toEqual({ total: { value: 12.34 }, sigma: { value: 18.35 } });
    expect(result.sigma).not.toHaveProperty("percentile");
    // A prior record that simply has no Sigma entry behaves the same.
    expect(touchedEventTeamMetrics({ total: { value: 10, percentile: 40 } }, { total: { value: 12.34 } }, 18.3456).sigma).toEqual({ value: 18.35 });
  });

  it("with a live Sigma and a prior entry that has a percentile: the publisher's entry is carried unchanged", () => {
    const result = touchedEventTeamMetrics({ sigma: { value: 27.8, percentile: 83.2 } }, { total: { value: 12.34 } }, 18.3456);
    expect(result.sigma).toEqual({ value: 27.8, percentile: 83.2 });
  });

  it("with a live Sigma and a prior entry that has NO percentile (one a tick wrote): the entry is refreshed to the live value", () => {
    const result = touchedEventTeamMetrics({ sigma: { value: 17.1 } }, { total: { value: 12.34 } }, 18.3456);
    expect(result.sigma).toEqual({ value: 18.35 });
  });

  it("with a prior percentile-less entry and NO live Sigma: the entry is carried as it was, never stripped", () => {
    expect(touchedEventTeamMetrics({ sigma: { value: 17.1 } }, { total: { value: 12.34 } }).sigma).toEqual({ value: 17.1 });
  });

  it("a fresh record that already holds a Sigma entry wins over both the prior and the live value", () => {
    expect(touchedEventTeamMetrics({ sigma: { value: 27.8, percentile: 83.2 } }, { sigma: { value: 30 } }, 18.3456)).toEqual({ sigma: { value: 30 } });
  });

  it("runTick: a touched team's seeded event and team-season Sigma entries survive one tick, on both artifacts", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();

    const eventArtifactKey = artifactKey({ page: "event", eventKey: "2026casj", algorithmId: "opr", version: opr.version });
    const seededSigma = { value: 27.8, percentile: 83.2 };
    await r2.put(
      eventArtifactKey,
      JSON.stringify({
        schemaVersion: 1,
        generation: "gen-0",
        computedAt: "2026-08-01T00:00:00.000Z",
        algorithmId: "opr",
        algorithmVersion: opr.version,
        eventKey: "2026casj",
        season: SEASON,
        matches: [],
        upcoming: [],
        teams: [{ teamKey: "frc1", teamNumber: 1, nickname: "Touched", metrics: { total: { value: 50 }, sigma: seededSigma } }],
      })
    );

    const teamArtifactKey = artifactKey({ page: "team", teamKey: "frc1", year: SEASON, algorithmId: "opr", version: opr.version });
    await r2.put(
      teamArtifactKey,
      JSON.stringify({
        schemaVersion: 1,
        generation: "gen-0",
        computedAt: "2026-08-01T00:00:00.000Z",
        algorithmId: "opr",
        algorithmVersion: opr.version,
        teamKey: "frc1",
        teamNumber: 1,
        nickname: "Touched",
        season: SEASON,
        seasonStats: { record: { wins: 0, losses: 0, ties: 0 }, metrics: { total: { value: 50 }, sigma: seededSigma } },
        events: [],
        metricHistory: [],
      })
    );

    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 0,
      season: SEASON,
      matches: [tbaMatch({ key: "2026casj_qm1", eventKey: "2026casj", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 })],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);

    const eventPut = r2.puts.filter((p) => p.key === eventArtifactKey).at(-1);
    expect(eventPut).toBeDefined();
    const writtenEvent = JSON.parse(eventPut!.body) as { teams: { teamKey: string; metrics: Record<string, { value: number; percentile?: number }> }[] };
    const frc1EventRow = writtenEvent.teams.find((t) => t.teamKey === "frc1");
    expect(frc1EventRow?.metrics.sigma).toEqual(seededSigma);
    expect(frc1EventRow?.metrics.total?.value).not.toBe(50); // the fresh value really landed, not the seeded one

    const teamPut = r2.puts.filter((p) => p.key === teamArtifactKey).at(-1);
    expect(teamPut).toBeDefined();
    const writtenTeam = JSON.parse(teamPut!.body) as { seasonStats: { metrics: Record<string, { value: number; percentile?: number }> } };
    expect(writtenTeam.seasonStats.metrics.sigma).toEqual(seededSigma);
  });
});

describe("runTick — official-play scope on the global rebuild feed", () => {
  it("event_type 99 (offseason): the event artifact and every touched team's artifact are written, but no teams/{year} object is written at all", async () => {
    const window: WindowFixture = { eventKey: "2026off", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 99,
      season: SEASON,
      matches: [tbaMatch({ key: "2026off_qm1", eventKey: "2026off", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 })],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026off", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);
    expect(result.globalRebuildRan).toBe(true); // trigger fires (event-boundary), but runs as a legitimate no-op

    const eventPutKey = artifactKey({ page: "event", eventKey: "2026off", algorithmId: "opr", version: opr.version });
    expect(r2.puts.some((p) => p.key === eventPutKey)).toBe(true);
    // The event write is UNCONDITIONAL on event type; only the `teams/{year}` feed
    // below is gated on officialness. It used to also assert the `live` block's rows
    // were non-empty, which quick task 260923-3w6 deleted along with the block.
    expect(EventArtifactSchema.parse(JSON.parse(r2.puts.filter((p) => p.key === eventPutKey).at(-1)!.body)).matches).toHaveLength(1);
    // The per-team artifact write is unconditional too (quick task 260923-3w6):
    // an offseason event is fully visible on its own pages and only stops moving
    // the season leaderboard.
    expect(new Set(r2.puts.filter((p) => p.key.startsWith("v1/team/")).map((p) => p.key))).toEqual(
      new Set(ALL_TEAMS.map((teamKey) => artifactKey({ page: "team", teamKey, year: SEASON, algorithmId: "opr", version: opr.version })))
    );

    const teamsPutKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    expect(r2.puts.some((p) => p.key === teamsPutKey)).toBe(false);
  });

  it("event_type 100 (preseason Week 0): the event artifact is written and no teams/{year} write happens, but nothing FOLDS, so OPR has no live rows to write", async () => {
    const window: WindowFixture = { eventKey: "2026prez", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 100,
      season: SEASON,
      matches: [tbaMatch({ key: "2026prez_qm1", eventKey: "2026prez", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 })],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026prez", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);

    const eventPutKey = artifactKey({ page: "event", eventKey: "2026prez", algorithmId: "opr", version: opr.version });
    expect(r2.puts.some((p) => p.key === eventPutKey)).toBe(true);
    // The event write is UNCONDITIONAL on event type. What differs from an
    // offseason event since quick task 260919-368: a Week 0 match is predicted
    // and never folded (`foldsIntoRatings`). OPR is event-scoped and starts each
    // season empty, so at a preseason event it holds a rating for nobody.
    const written = EventArtifactSchema.parse(JSON.parse(r2.puts.filter((p) => p.key === eventPutKey).at(-1)!.body));
    expect(written.matches.map((m) => m.matchKey)).toEqual(["2026prez_qm1"]);
    // No `live` block, here or anywhere: nothing emits one since 260923-3w6 and
    // the schema stopped declaring the key in 260923-3w7.
    expect(written).not.toHaveProperty("live");
    // No OPR team state was created by the Week 0 match.
    expect([...d1.algorithmState.keys()].filter((k) => k.startsWith("opr::team::"))).toEqual([]);
    // The team ARTIFACT is still written (the match is predicted and published,
    // just never folded), which is the same unconditional rule the event write
    // follows. Quick task 260923-3w6.
    expect(r2.puts.filter((p) => p.key.startsWith("v1/team/"))).toHaveLength(ALL_TEAMS.length);

    const teamsPutKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    expect(r2.puts.some((p) => p.key === teamsPutKey)).toBe(false);
  });

  it("event_type 0 (official): still contributes and still produces the teams/{year} write, byte-equivalent to today's behaviour", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 0,
      season: SEASON,
      matches: [tbaMatch({ key: "2026casj_qm1", eventKey: "2026casj", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 })],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);
    expect(result.globalRebuildRan).toBe(true);

    const teamsPutKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    const teamsPut = r2.puts.find((p) => p.key === teamsPutKey);
    expect(teamsPut).toBeDefined();
    const written = JSON.parse(teamsPut!.body) as { teams: { teamKey: string }[] };
    for (const teamKey of ALL_TEAMS) {
      expect(written.teams.some((t) => t.teamKey === teamKey)).toBe(true);
    }
  });

  it("an unknown event type (-1, event-detail fetch failed) is treated as official -- the teams table is still updated, not silently frozen", async () => {
    const window: WindowFixture = { eventKey: "2026unk", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const matches = [tbaMatch({ key: "2026unk_qm1", eventKey: "2026unk", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 })];
    // Custom fetch stub: the matches endpoint succeeds normally, but the
    // event-detail endpoint (queried separately for `event_type`) always
    // fails -- reproducing `eventType`'s documented `-1` degradation
    // sentinel without a full TbaEventRecord map (which cannot express
    // "matches succeed, detail fails" for the same event key).
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: { headers?: Record<string, string> }) => {
        const u = String(url);
        const quietOfficialData = officialDataStubResponse(u);
        if (quietOfficialData !== undefined) return quietOfficialData;
        if (/\/event\/[^/]+\/matches$/.test(u)) {
          const ifNoneMatch = init?.headers?.["If-None-Match"];
          if (ifNoneMatch) return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
          return { status: 200, ok: true, headers: { get: (name: string) => (name === "etag" ? "etag-1" : null) }, json: async () => matches };
        }
        if (/\/event\/[^/]+$/.test(u)) {
          return { status: 500, ok: false, headers: { get: () => null }, json: async () => ({}) };
        }
        // The roster pass's conditional poll (quick task 260925-uy5), answered 304 by
        // default so every expectation in this file holds unchanged. BEFORE the
        // fallthrough throw, which would otherwise turn one extra request per open
        // window into a per-window `roster-failed` warning.
        if (/\/event\/[^/]+\/teams\/simple$/.test(u)) {
          return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
        }
        throw new Error(`unexpected TBA fetch URL in test stub: ${u}`);
      })
    );

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);

    const teamsPutKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    expect(r2.puts.some((p) => p.key === teamsPutKey)).toBe(true);
  });

  it("with an offseason event live, D1 state still advances and the event cursor still moves -- the same matches are not re-folded on the next tick", async () => {
    const window: WindowFixture = { eventKey: "2026off", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 99,
      season: SEASON,
      matches: [tbaMatch({ key: "2026off_qm1", eventKey: "2026off", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 })],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026off", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);

    expect(d1.eventCursors.get("2026off")?.last_folded_match_key).toBe("2026off_qm1");
    expect(d1.algorithmState.get("opr::team::frc1")).toBeDefined();
    expect(d1.algorithmState.get("opr::event::2026off")).toBeDefined();
  });
});

/**
 * The tick's own poll already carries everything a played row needs beyond the
 * prediction: TBA's reported time, the youtube video key and the score
 * breakdown the actual bonus flags come from. This drives the whole `runTick`
 * path (not the merge in isolation) so the wiring from `processEvent` through
 * `runPhaseBAndReport` to both merges is what is under test — a `playedRowFacts`
 * map that never gets filled fails here while every merge unit test still passes.
 */
describe("runTick — played rows carry the tick's own per-match facts", () => {
  it("writes video, TBA's reported sortTime and null actual RP / bonus flags on both the event row and the team row", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const actualTimeSec = Math.floor(NOW_MS / 1000) - 60;
    const videoKey = "dQw4w9WgXcQ";

    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 0,
      season: SEASON,
      matches: [
        // `tbaMatch` gives every fixture a null `score_breakdown`, so the actual
        // bonus flags must publish an explicit null ("not derivable"), never absence.
        tbaMatch({
          key: "2026casj_qm1",
          eventKey: "2026casj",
          matchNumber: 1,
          redTeams: RED_TEAMS,
          blueTeams: BLUE_TEAMS,
          redScore: 120,
          blueScore: 95,
          actualTimeSec,
          videos: [{ type: "youtube", key: videoKey }],
        }),
        tbaMatch({ key: "2026casj_qm2", eventKey: "2026casj", matchNumber: 2, redTeams: ["frc7", "frc8", "frc9"], blueTeams: ["frc10", "frc11", "frc12"], predictedTimeSec: Math.floor(NOW_MS / 1000) + 3600 }),
      ],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);

    const eventPutKey = artifactKey({ page: "event", eventKey: "2026casj", algorithmId: "opr", version: opr.version });
    const eventPut = r2.puts.filter((p) => p.key === eventPutKey).at(-1);
    expect(eventPut).toBeDefined();
    const eventRow = (JSON.parse(eventPut!.body) as { matches: Record<string, unknown>[] }).matches.find((m) => m.matchKey === "2026casj_qm1");
    expect(eventRow).toBeDefined();
    expect(eventRow!.video).toBe(videoKey);
    expect(eventRow!.sortTime).toBe(actualTimeSec * 1000);
    expect(eventRow!.actualRedRp).toBeNull();
    expect(eventRow!.actualBlueRp).toBeNull();
    expect(eventRow!.actualRedBonusRp).toBeNull();
    expect(eventRow!.actualBlueBonusRp).toBeNull();

    // THE TEAM-ROW HALF OF THIS CLAIM IS BACK HERE (quick task 260923-3w6,
    // reversing 260917-jr4's D-07). Between those tasks the tick wrote no team
    // artifact, so the same fields reached the robot page through the browser
    // deriving a team-shaped row from this very event row; that derivation goes
    // away in 260923-3w7. The tick writes the row itself again, so the claim is
    // asserted directly on the published bytes — which is what it always wanted
    // to assert.
    const teamPutKey = artifactKey({ page: "team", teamKey: "frc1", year: SEASON, algorithmId: "opr", version: opr.version });
    const teamPut = r2.puts.filter((p) => p.key === teamPutKey).at(-1);
    expect(teamPut, "the tick wrote no team artifact for frc1").toBeDefined();
    const teamEvents = (JSON.parse(teamPut!.body) as { events: { eventKey: string; matches: Record<string, unknown>[] }[] }).events;
    const teamRow = teamEvents.find((e) => e.eventKey === "2026casj")!.matches.find((m) => m.matchKey === "2026casj_qm1");
    expect(teamRow, "the team artifact carries no row for the match just folded").toBeDefined();
    expect(teamRow!.video).toBe(videoKey);
    expect(teamRow!.sortTime).toBe(actualTimeSec * 1000);
    expect(teamRow!.actualRedRp).toBeNull();
    expect(teamRow!.actualBlueRp).toBeNull();
    expect(teamRow!.actualRedBonusRp).toBeNull();
    expect(teamRow!.actualBlueBonusRp).toBeNull();
    // The two rows are built from the SAME per-match facts, so the fields they
    // share agree by construction rather than by coincidence.
    expect(eventRow!.redTeams).toContain("frc1");
    expect(teamRow!.redTeams).toEqual(eventRow!.redTeams);
  });
});

// ---------------------------------------------------------------------------
// The bootstrap retry that recovers what the read-side schema parse used to do
// ---------------------------------------------------------------------------

/**
 * WHY THESE TESTS EXIST. Since 260915-t7o's fix F2 the tick reads artifacts
 * through `artifactShapeCheck.ts`'s O(1) structural guard instead of a full
 * `zod` parse. The guard checks only what the merges dereference, so a
 * corruption INSIDE a well-shaped artifact — a `teamNumber` that is a string, a
 * `name` that is a number — now survives the read, rides the merge, and fails
 * `writeArtifactObject`'s schema parse instead.
 *
 * That failure lands inside `runPhaseBAndReport`'s blanket `catch {}`.
 * `TeamSeasonArtifactSchema` has no `.catch` anywhere in it, so without a retry
 * that team would read the SAME corrupt object back and fail identically on
 * every subsequent tick — it would stop publishing permanently. Before F2 the
 * read-side parse rejected the object and the tick bootstrapped over it, which
 * self-heals on the very next tick. `writeArtifactWithBootstrapRetry` moves
 * that same degradation to the new detection point.
 *
 * Each fixture below is chosen to PASS the guard and FAIL the write schema, and
 * each test asserts both halves of that rather than assuming them — if a future
 * guard change starts rejecting one at read time, the non-vacuity assertion
 * fails and says so, instead of the test quietly passing for the wrong reason.
 */
const SEED_STAMP = { generation: "seed-gen", computedAt: "2026-08-01T00:00:00.000Z" };

/** Guard-passing (object, current schemaVersion, `seasonStats.record` an object, `events`/`metricHistory` arrays) but `teamNumber` is a string, which `TeamSeasonArtifactSchema`'s `z.number().int()` rejects at write. */
function guardPassingCorruptTeamArtifact(teamKey: string): string {
  return JSON.stringify({
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: SEED_STAMP.generation,
    computedAt: SEED_STAMP.computedAt,
    algorithmId: "opr",
    algorithmVersion: opr.version,
    teamKey,
    teamNumber: "seventeen",
    nickname: "Corrupted",
    season: SEASON,
    seasonStats: { record: { wins: 1, losses: 0, ties: 0 }, metrics: {} },
    events: [],
    metricHistory: [],
  });
}

/** Guard-passing (`matches`/`upcoming`/`teams` all arrays, current schemaVersion) but `name` is a number, which `z.string().min(1).optional()` rejects at write. */
function guardPassingCorruptEventArtifact(eventKey: string): string {
  return JSON.stringify({
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: SEED_STAMP.generation,
    computedAt: SEED_STAMP.computedAt,
    algorithmId: "opr",
    algorithmVersion: opr.version,
    eventKey,
    season: SEASON,
    name: 42,
    matches: [],
    upcoming: [],
    teams: [],
  });
}

/** The same published body `guardPassingCorruptEventArtifact` starts from, but VALID — a prior tick's own output, for seeding a bad `live` key onto. */
function guardPassingBaseEventArtifact(eventKey: string): string {
  return JSON.stringify({
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: SEED_STAMP.generation,
    computedAt: SEED_STAMP.computedAt,
    algorithmId: "opr",
    algorithmVersion: opr.version,
    eventKey,
    season: SEASON,
    matches: [],
    upcoming: [],
    teams: [],
  });
}

function stubOneLiveEvent(): void {
  vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]])));
}

const LIVE_WINDOW: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 7_200_000 };

const TEAM_PUT_KEY = artifactKey({ page: "team", teamKey: "frc1", year: SEASON, algorithmId: "opr", version: opr.version });
const EVENT_PUT_KEY = artifactKey({ page: "event", eventKey: "2026casj", algorithmId: "opr", version: opr.version });

describe("runTick — a corrupt published artifact retries as a bootstrap instead of blocking forever", () => {
  /**
   * THE TEAM HALF SELF-HEALS AGAIN (quick task 260923-3w6, reversing
   * 260917-jr4's accepted loss). Between those tasks the tick read and wrote no
   * team artifact, so a corrupt team-season artifact stayed corrupt until the next
   * offline republish — a real regression Jacob accepted at the time because it
   * was worth less than 7.6 ms of a 10 ms CPU budget. The per-team write is back,
   * and with it the bootstrap retry: a corrupt body that passes the structural
   * read guard and fails the write schema is republished from scratch on the next
   * tick, exactly as the event artifact already is in the two tests below.
   */
  it("team: a corrupt team artifact is republished as a bootstrap, in one put, with one warn line", async () => {
    const seeded = JSON.parse(guardPassingCorruptTeamArtifact("frc1")) as unknown;
    // Non-vacuity, unchanged from before: this fixture really does pass the
    // read guard and really does fail the write schema.
    expect(checkTeamSeasonArtifactShape(seeded)).toBeDefined();
    expect(() => TeamSeasonArtifactSchema.parse(seeded)).toThrow();

    stubOneLiveEvent();
    const r2 = new FakeR2Bucket();
    const seededBody = guardPassingCorruptTeamArtifact("frc1");
    r2.seed(TEAM_PUT_KEY, seededBody);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Read out of the spy BEFORE it is restored: `mockRestore` resets the mock,
    // which clears `mock.calls` along with the implementation.
    let retryLines: Record<string, unknown>[];
    let result;
    try {
      result = await runTick(makeEnv(makeManifests([LIVE_WINDOW]), new FakeD1Database(), r2), { nowMs: NOW_MS });
      retryLines = warn.mock.calls
        .map((call) => {
          try {
            return JSON.parse(String(call[0])) as Record<string, unknown>;
          } catch {
            return undefined;
          }
        })
        .filter((line): line is Record<string, unknown> => line?.msg === "artifact-write-schema-retry" && line.page === "team");
    } finally {
      warn.mockRestore();
    }

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);

    // ONE put, not two: the failed attempt never reached R2 (validation runs
    // before the put), so the retry is the only object written.
    expect(r2.puts.filter((p) => p.key === TEAM_PUT_KEY)).toHaveLength(1);
    const written = await (await r2.get(TEAM_PUT_KEY))!.text();
    expect(written).not.toBe(seededBody);
    expect(() => TeamSeasonArtifactSchema.parse(JSON.parse(written))).not.toThrow();

    expect(retryLines).toHaveLength(1);
    expect(retryLines[0]!.key).toBe(TEAM_PUT_KEY);
  });

  it("a `live` block left in R2 by an earlier tick is DROPPED, malformed or not, in one put", async () => {
    // Both halves of the old pair, in one case. Quick task 260923-3w6 stopped
    // emitting a `live` block, so the question is no longer "is a corrupt block
    // republished fresh" but "does a block found in R2 ride the spread forward" —
    // and the answer must be no, whatever shape the block is in: the merge
    // destructures the key out and the write-side parse no longer declares it
    // (260923-3w7). Otherwise every event that ever had one would carry it
    // until its next offline republish.
    stubOneLiveEvent();
    const r2 = new FakeR2Bucket();
    r2.seed(EVENT_PUT_KEY, JSON.stringify({ ...(JSON.parse(guardPassingBaseEventArtifact("2026casj")) as object), live: { metricKeys: ["total"], rows: "not an array" } }));
    const result = await runTick(makeEnv(makeManifests([LIVE_WINDOW]), new FakeD1Database(), r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);

    const eventPuts = r2.puts.filter((p) => p.key === EVENT_PUT_KEY);
    expect(eventPuts).toHaveLength(1);
    const published = JSON.parse(eventPuts[0]!.body) as Record<string, unknown>;
    expect(published).not.toHaveProperty("live");
    // Non-vacuity: the tick really did publish this event's fold.
    expect(EventArtifactSchema.parse(published).matches.map((m) => m.matchKey)).toEqual(["2026casj_qm1"]);
  });

  it("a well-formed `live` block is dropped just the same, and so is a `state` block", async () => {
    stubOneLiveEvent();
    const r2 = new FakeR2Bucket();
    r2.seed(
      EVENT_PUT_KEY,
      JSON.stringify({
        ...(JSON.parse(guardPassingBaseEventArtifact("2026casj")) as object),
        live: { metricKeys: ["total"], rows: [{ m: "2026casj_qm0", t: ["frc1"], v: [[40]] }] },
      })
    );
    const result = await runTick(makeEnv(makeManifests([LIVE_WINDOW]), new FakeD1Database(), r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    const published = JSON.parse(r2.puts.filter((p) => p.key === EVENT_PUT_KEY)[0]!.body) as Record<string, unknown>;
    expect(published).not.toHaveProperty("live");
    expect(published).not.toHaveProperty("state");
  });

  it("unparseable event bytes bootstrap the whole artifact rather than failing the event", async () => {
    stubOneLiveEvent();
    const r2 = new FakeR2Bucket();
    r2.seed(EVENT_PUT_KEY, "{not json at all");
    const result = await runTick(makeEnv(makeManifests([LIVE_WINDOW]), new FakeD1Database(), r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);
    const eventPuts = r2.puts.filter((p) => p.key === EVENT_PUT_KEY);
    expect(eventPuts).toHaveLength(1);
    const published = EventArtifactSchema.parse(JSON.parse(eventPuts[0]!.body));
    expect(published.matches.map((m) => m.matchKey)).toEqual(["2026casj_qm1"]);
  });

  it("event: a guard-passing, write-failing event artifact is republished as a valid bootstrap", async () => {
    const seeded = JSON.parse(guardPassingCorruptEventArtifact("2026casj")) as unknown;
    expect(checkLiveEventArtifactShape(seeded)).toBeDefined();
    expect(() => EventArtifactSchema.parse(seeded)).toThrow();

    stubOneLiveEvent();
    const clean = new FakeR2Bucket();
    await runTick(makeEnv(makeManifests([LIVE_WINDOW]), new FakeD1Database(), clean), { nowMs: NOW_MS });

    const r2 = new FakeR2Bucket();
    r2.seed(EVENT_PUT_KEY, guardPassingCorruptEventArtifact("2026casj"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await runTick(makeEnv(makeManifests([LIVE_WINDOW]), new FakeD1Database(), r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    const eventPuts = r2.puts.filter((p) => p.key === EVENT_PUT_KEY);
    expect(eventPuts).toHaveLength(1);
    expect(r2.putCallCount).toBe(clean.putCallCount);

    const published = EventArtifactSchema.parse(JSON.parse(eventPuts[0]!.body));
    expect(published).not.toHaveProperty("name"); // the corrupt numeric `name` is gone, not carried
    expect(published.matches.map((m) => m.matchKey)).toEqual(["2026casj_qm1"]);

    const retryLogs = warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("artifact-write-schema-retry"));
    warn.mockRestore();
    expect(retryLogs).toHaveLength(1);
    expect((JSON.parse(retryLogs[0]!) as Record<string, unknown>).page).toBe("event");
  });

  it("a FAILING PUT is not retried — the retry is for validation failures only, or it would double-consume a subrequest", async () => {
    stubOneLiveEvent();
    const r2 = new FakeR2Bucket();
    r2.rejectPutsWith = new Error("simulated R2 put failure");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await runTick(makeEnv(makeManifests([LIVE_WINDOW]), new FakeD1Database(), r2), { nowMs: NOW_MS });
    const retryLogs = warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("artifact-write-schema-retry"));
    warn.mockRestore();

    // ONE attempt. `writeArtifactObject` consumes the budget BEFORE the put, so
    // a post-consume failure retried would spend a second subrequest on one
    // artifact and break the per-tick accounting `scheduled.rp.test.ts` pins at
    // 64. The consumed-budget check in `writeArtifactWithBootstrapRetry` is the
    // exact witness that distinguishes this case from a validation failure.
    expect(r2.putCallCount).toBe(1);
    expect(retryLogs).toHaveLength(0);
  });

  it("a healthy tick logs no retry at all — the retry is a failure path, not a steady-state cost", async () => {
    stubOneLiveEvent();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await runTick(makeEnv(makeManifests([LIVE_WINDOW]), new FakeD1Database(), new FakeR2Bucket()), { nowMs: NOW_MS });
    const retryLogs = warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("artifact-write-schema-retry"));
    warn.mockRestore();
    expect(retryLogs).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Probe windows for zero-match events (260920-lny). An `inferred: true`
// window's liveness is unproven -- the tick must answer it with one cheap
// conditional TBA request and stop, never the full expensive live path, or
// the 2026-08-29 outage's cause B recurs
// (`.planning/debug/resolved/worker-tick-exceeds-cpu-budget.md`).
// ---------------------------------------------------------------------------

describe("runTick — the tick probes a probe window", () => {
  const PROBE_WINDOW: WindowFixture = { eventKey: "2026probe", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000, inferred: true };

  it("OUTAGE GUARD: a 304 on the only live (probe) window does zero D1 batches and zero R2 puts, never reads the algorithms manifest, and never builds algorithm modules", async () => {
    const manifests = makeManifests([PROBE_WINDOW]);
    const sharedLog: SharedLogEntry[] = [];
    const d1 = new FakeD1Database(sharedLog);
    const r2 = new FakeR2Bucket(sharedLog);
    const fetchMock = vi.fn(async () => ({ status: 304, ok: false, headers: new Map(), json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchMock);

    let constructionCount = 0;
    const { buildAlgorithmModules: realBuildAlgorithmModules } = await import("../src/scheduled.js");
    const countingBuilder = (manifest: Parameters<typeof realBuildAlgorithmModules>[0], ids: Parameters<typeof realBuildAlgorithmModules>[1]) => {
      constructionCount++;
      return realBuildAlgorithmModules(manifest, ids);
    };

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS, buildAlgorithmModules: countingBuilder });

    expect(sharedLog.filter((e) => e.type === "d1-batch")).toHaveLength(0);
    expect(sharedLog.filter((e) => e.type === "r2-put")).toHaveLength(0);
    expect(r2.getCallCount).toBe(1); // only v1/manifest/live-windows.json -- never v1/manifest/algorithms.json
    expect(constructionCount).toBe(0);
    expect(result).toMatchObject({ eventsConsidered: 0, eventsAdvanced: 0, eventsFailed: 0, eventsProbed: 1, eventsPromoted: 0 });
  });

  it("OUTAGE GUARD: an empty match array on the only live (probe) window does zero D1 batches and zero R2 puts", async () => {
    const manifests = makeManifests([PROBE_WINDOW]);
    const sharedLog: SharedLogEntry[] = [];
    const d1 = new FakeD1Database(sharedLog);
    const r2 = new FakeR2Bucket(sharedLog);
    const tbaEvents = new Map([["2026probe", { etag: "probe-etag-1", eventType: 99, season: SEASON, matches: [] as unknown[] }]]);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(sharedLog.filter((e) => e.type === "d1-batch")).toHaveLength(0);
    expect(sharedLog.filter((e) => e.type === "r2-put")).toHaveLength(0);
    expect(r2.getCallCount).toBe(1);
    expect(result).toMatchObject({ eventsConsidered: 0, eventsAdvanced: 0, eventsFailed: 0, eventsProbed: 1, eventsPromoted: 0 });
  });

  it("promotes a probe window that sees a played match: the normal live path runs, exactly one artifact put, and tbaRequests is 2 — the probe's own poll plus the roster poll, never a repeat", async () => {
    const manifests = makeManifests([PROBE_WINDOW]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const record = twoMatchEventRecord("2026probe", "probe-matches-etag-1");

    const fetchMock = vi.fn(async (url: unknown) => {
      const u = String(url);
      const quietOfficialData = officialDataStubResponse(u);
      if (quietOfficialData !== undefined) return quietOfficialData;
      if (u.endsWith("/event/2026probe/matches")) {
        return { status: 200, ok: true, headers: { get: (name: string) => (name === "etag" ? record.etag : name === "last-modified" ? (record.lastModified ?? null) : null) }, json: async () => record.matches };
      }
      // The event-detail fetch 404s and processEvent degrades gracefully
      // (eventType -1, week null): tbaFetch throws BEFORE recording a 404 to
      // the counter, so tbaRequests counts the matches poll and the roster poll
      // and nothing else — proving the probe's own poll was never repeated by
      // processEvent.
      if (u.endsWith("/event/2026probe")) {
        return { status: 404, ok: false, headers: new Map(), json: async () => ({}) };
      }
      // The roster pass's conditional poll (quick task 260925-uy5), answered 304 by
      // default so every expectation in this file holds unchanged. BEFORE the
      // fallthrough throw, which would otherwise turn one extra request per open
      // window into a per-window `roster-failed` warning.
      if (/\/event\/[^/]+\/teams\/simple$/.test(u)) {
        return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
      }
      throw new Error(`unexpected URL in promotion stub: ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);
    expect(result.eventsProbed).toBe(1);
    expect(result.eventsPromoted).toBe(1);
    // THREE: the probe's own matches poll (never repeated by `processEvent`), the
    // roster pass's one conditional poll for this window, a 304 here (quick task
    // 260925-uy5), and the live event pass's rankings poll, which this played
    // match's phase (quals in progress) wants (quick task 261004-uyc plan 02,
    // moved from 2 on purpose). A 304 costs a request, so it counts.
    expect(result.tbaRequests).toBe(3);
    const eventPutKey = artifactKey({ page: "event", eventKey: "2026probe", algorithmId: "opr", version: opr.version });
    const teamsPutKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "opr", version: opr.version });
    // Since quick task 260921-5qw a FIRST fold also writes the event's live roster, the tiny object a
    // robot page finds a promoted event through. It is one object per EVENT, not per algorithm, and it
    // Since 260923-3w4 a tick that touched a team also rebuilds `teams/{year}`,
    // and since 260923-3w6 each touched team gets its own artifact and the event's
    // live roster is no longer written at all.
    const probeTeamPutKeys = ALL_TEAMS.map((teamKey) => artifactKey({ page: "team", teamKey, year: SEASON, algorithmId: "opr", version: opr.version }));
    expect(r2.puts.map((p) => p.key).sort()).toEqual([eventPutKey, teamsPutKey, ...probeTeamPutKeys].sort());
  });

  it("a tick with one foldable window and one probe window still folds the foldable event", async () => {
    const foldableWindow: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([foldableWindow, PROBE_WINDOW]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();

    const fetchMock = vi.fn(async (url: unknown, init?: { headers?: Record<string, string> }) => {
      const u = String(url);
      const quietOfficialData = officialDataStubResponse(u);
      if (quietOfficialData !== undefined) return quietOfficialData;
      if (u.includes("/event/2026probe/")) {
        return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
      }
      const stub = makeTbaFetchStub(new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]]));
      const stubFn = stub as unknown as (url: unknown, init?: { headers?: Record<string, string> }) => Promise<unknown>;
      return stubFn(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsConsidered).toBe(1); // the foldable event only -- a probe is never "considered"
    expect(result.eventsProbed).toBe(1);
    expect(result.eventsPromoted).toBe(0);
    const eventPutKey = artifactKey({ page: "event", eventKey: "2026casj", algorithmId: "opr", version: opr.version });
    expect(r2.puts.some((p) => p.key === eventPutKey)).toBe(true);
  });

  /**
   * REPLACES "BOUND: probes at most MAX_PROBES_PER_TICK, and a tick one cron
   * minute later covers a different rotated slice" (deleted by quick task
   * 260923-3w4 with the cap itself). The old test asserted `eventsProbed` equal
   * to 6 on two consecutive cron minutes over 8 windows, with disjoint slices.
   * The property that matters now is the opposite one, and it is what the cap
   * cost: EVERY open window is answered on EVERY tick, so a just-started event
   * waits one cron minute rather than up to `ceil(n/6)` of them.
   */
  it("UNBOUNDED: probes every open probe window in a single tick, one conditional request each", async () => {
    const probeKeys = Array.from({ length: 40 }, (_, i) => `2026probe${String(i).padStart(2, "0")}`);
    const windows: WindowFixture[] = probeKeys.map((eventKey) => ({ eventKey, season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000, inferred: true }));

    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        const quietOfficialData = officialDataStubResponse(u);
        if (quietOfficialData !== undefined) return quietOfficialData;
        // The roster pass's conditional poll (quick task 260925-uy5), 304 and
        // NOT recorded in `calls` — `calls` is the probe's own per-window
        // request, which is what the equality below is about.
        if (/\/event\/[^/]+\/teams\/simple$/.test(u)) {
          return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
        }
        const m = /\/event\/([^/]+)\/matches$/.exec(u);
        if (!m) throw new Error(`unexpected URL in probe stub: ${u}`);
        calls.push(m[1]!);
        return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
      })
    );

    const tick = await runTick(makeEnv(makeManifests(windows), new FakeD1Database(), new FakeR2Bucket()), { nowMs: NOW_MS });

    expect(tick.eventsProbed).toBe(probeKeys.length);
    expect(tick.eventsFailed).toBe(0);
    // Exactly one TBA request per window, never two, and every window covered.
    expect(calls).toHaveLength(probeKeys.length);
    expect(new Set(calls)).toEqual(new Set(probeKeys));
    // Each term named rather than a re-derived total: 1 live-windows read,
    // 1 roster-pass cursor read for the whole tick, 1 roster poll per window and
    // 2 probe calls per window. Nothing else — a probe-only tick whose rosters
    // all 304 still returns before the algorithms manifest, the module build and
    // the tick-meta read (quick task 260925-uy5). Then 1 + 1: lease acquire, lease
    // release (quick task 261019-oim), one batch for every open window and one
    // release statement, moved on purpose.
    expect(tick.subrequestsUsed).toBe(1 + 1 + probeKeys.length + 2 * probeKeys.length + 1 + 1);
    // And the pass really did answer every window, 304 or not.
    expect(tick.rostersPolled).toBe(probeKeys.length);
    expect(tick.rosterTeamsAppended).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The ingest log (quick task 261004-uyc). A fold writes rows; a 304 writes none;
// a failing log never changes the fold.
// ---------------------------------------------------------------------------

describe("runTick - the ingest log", () => {
  const LOG_WINDOW: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 7_200_000 };
  const POST_RESULT_SEC = Math.floor(NOW_MS / 1000) - 45;

  /** One played match (carrying TBA's two times) and one upcoming, behind a Last-Modified header. */
  function loggedEventRecord(): TbaEventRecord {
    const base = twoMatchEventRecord("2026casj", "etag-1");
    base.lastModified = "Sat, 22 Aug 2026 11:59:20 GMT";
    base.matches[0] = tbaMatch({ key: "2026casj_qm1", eventKey: "2026casj", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: POST_RESULT_SEC - 130, postResultTimeSec: POST_RESULT_SEC });
    return base;
  }

  /** The tick's clock: each reading is one second after the last, so observed < folded < published is strict. */
  function steppingClock(): () => number {
    let t = NOW_MS;
    return () => (t += 1000);
  }

  it("a tick that folds one new match writes one endpoint row (matches) and one match row, both published, plus the event's first phase row", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", loggedEventRecord()]])));

    const result = await runTick(makeEnv(makeManifests([LOG_WINDOW]), d1, r2), { nowMs: NOW_MS, ingestClock: steppingClock() });

    expect(result.eventsAdvanced).toBe(1);
    // endpoint, match, and the first phase the event is seen in (no-schedule to quals-in-progress).
    expect(result.ingestRowsWritten).toBe(3);
    expect(d1.ingestLog.statementCount).toBe(1);
    const [endpoint, match, phaseRow] = d1.ingestLog.rows;
    expect(phaseRow).toMatchObject({ kind: "phase", subject: "quals-in-progress", phase: "quals-in-progress" });
    expect(endpoint!.phase).toBe("quals-in-progress");
    expect(endpoint).toMatchObject({ eventKey: "2026casj", kind: "endpoint", subject: "matches", tbaLastModified: "Sat, 22 Aug 2026 11:59:20 GMT" });
    expect(endpoint!.publishedAt).not.toBeNull();
    expect(match).toMatchObject({ kind: "match", subject: "2026casj_qm1", tbaPostResultTime: POST_RESULT_SEC, tbaActualTime: POST_RESULT_SEC - 130, observedAt: endpoint!.observedAt });
    expect(Date.parse(match!.observedAt)).toBeLessThan(Date.parse(match!.foldedAt!));
    expect(Date.parse(match!.foldedAt!)).toBeLessThan(Date.parse(match!.publishedAt!));

    // The tracer's point: the rows, passed through the report, name the match with a real latency.
    const report = buildLiveReport(d1.ingestLog.rows);
    expect(report.matches).toHaveLength(1);
    expect(report.matches[0]!.matchKey).toBe("2026casj_qm1");
    expect(report.matches[0]!.postToPublishedSeconds).toEqual(expect.any(Number));
  });

  it("a second tick whose every poll answers 304 writes no row and spends no extra subrequest", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", loggedEventRecord()]])));
    await runTick(makeEnv(makeManifests([LOG_WINDOW]), d1, r2), { nowMs: NOW_MS });
    const rowsAfterFirst = d1.ingestLog.rows.length;
    const statementsAfterFirst = d1.ingestLog.statementCount;

    const second = await runTick(makeEnv(makeManifests([LOG_WINDOW]), d1, r2), { nowMs: NOW_MS + 60_000 });

    expect(second.eventsAdvanced).toBe(0);
    expect(second.ingestRowsWritten).toBe(0);
    expect(d1.ingestLog.rows).toHaveLength(rowsAfterFirst);
    expect(d1.ingestLog.statementCount).toBe(statementsAfterFirst);
    // 1 live windows + 1 roster cursors + 1 roster poll + 1 cursor + 1 poll (304)
    // + 1 algorithms manifest + 1 tick state + 1 tick meta: the figure this tick
    // spent before the log existed, plus 1 for the live event pass's rankings poll
    // (quick task 261004-uyc plan 02, moved from 8 on purpose). The stub answers
    // that poll with an empty body, so it writes nothing and logs nothing.
    // MOVED FROM 9 to 11 on purpose by quick task 261019-oim: + 1 lease acquire
    // (one batch over the open window) + 1 lease release. A 304 tick never enters
    // Phase A, so it takes no fold lease.
    expect(second.subrequestsUsed).toBe(11);
  });

  it("with the log's table rejecting every insert the tick still advances and writes the same artifacts", async () => {
    const control = { d1: new FakeD1Database(), r2: new FakeR2Bucket() };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", loggedEventRecord()]])));
    const controlResult = await runTick(makeEnv(makeManifests([LOG_WINDOW]), control.d1, control.r2), { nowMs: NOW_MS });

    const d1 = new FakeD1Database();
    d1.ingestLog.rejectWith = new Error("no such table: ingest_log");
    const r2 = new FakeR2Bucket();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await runTick(makeEnv(makeManifests([LOG_WINDOW]), d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsAdvanced).toBe(controlResult.eventsAdvanced);
    expect(result.eventsFailed).toBe(0);
    expect(result.ingestRowsWritten).toBe(0);
    expect(r2.puts.map((p) => p.key).sort()).toEqual(control.r2.puts.map((p) => p.key).sort());
    expect(d1.algorithmState.size).toBe(control.d1.algorithmState.size);
    const flushWarnings = warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("ingest-log-flush-failed"));
    expect(flushWarnings).toHaveLength(1);
  });

  it("a Phase B write that rejects produces a failure row with subject phase-b and a phase-b-failed warning", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    r2.rejectPutsWith = new Error("simulated R2 put failure");
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", loggedEventRecord()]])));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await runTick(makeEnv(makeManifests([LOG_WINDOW]), d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    const failure = d1.ingestLog.rows.find((row) => row.kind === "failure");
    expect(failure).toMatchObject({ eventKey: "2026casj", subject: "phase-b" });
    expect(failure!.detail).toContain("simulated R2 put failure");
    const lines = warn.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>).filter((line) => line.msg === "phase-b-failed");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ eventKey: "2026casj" });
    // The matches endpoint row is never stamped published when the artifacts did not land.
    expect(d1.ingestLog.rows.find((row) => row.kind === "endpoint")!.publishedAt).toBeNull();
  });
});

describe("runTick - the phase model (quick task 261004-uyc)", () => {
  const PHASE_WINDOW: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 7_200_000 };
  const STATE_KEY = "__live_ingest__:2026casj";

  /** A fake that counts writes to the reserved live ingest state row, and can be told to reject them. */
  class StateWriteCountingD1 extends FakeD1Database {
    stateWrites = 0;
    rejectStateWrites = false;
    override executeWrite(sql: string, args: readonly unknown[]): number {
      if (sql.includes("INSERT INTO event_cursor") && args[0] === STATE_KEY) {
        if (this.rejectStateWrites) throw new Error("D1_ERROR: simulated state write failure");
        this.stateWrites++;
      }
      return super.executeWrite(sql, args);
    }
  }

  it("writes one phase row and one reserved cursor row on the change, and nothing on a repeat of the same phase", async () => {
    const d1 = new StateWriteCountingD1();
    const r2 = new FakeR2Bucket();
    const tbaEvents = new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]]);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents));

    await runTick(makeEnv(makeManifests([PHASE_WINDOW]), d1, r2), { nowMs: NOW_MS });

    expect(d1.stateWrites).toBe(1);
    expect(JSON.parse(d1.eventCursors.get(STATE_KEY)!.last_folded_match_key!)).toMatchObject({ phase: "quals-in-progress" });
    expect(d1.ingestLog.rows.filter((row) => row.kind === "phase")).toHaveLength(1);

    // A new etag with the same two matches: a 200, the same phase.
    tbaEvents.set("2026casj", twoMatchEventRecord("2026casj", "etag-2"));
    await runTick(makeEnv(makeManifests([PHASE_WINDOW]), d1, r2), { nowMs: NOW_MS + 60_000 });

    expect(d1.stateWrites).toBe(1);
    expect(d1.ingestLog.rows.filter((row) => row.kind === "phase")).toHaveLength(1);
    // The matches change itself IS logged: a 200 is a change TBA reported.
    expect(d1.ingestLog.rows.filter((row) => row.kind === "endpoint")).toHaveLength(2);
  });

  it("a 304 tick holds no match list, so it keeps the remembered phase and writes no row and no state", async () => {
    const d1 = new StateWriteCountingD1();
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]])));
    await runTick(makeEnv(makeManifests([PHASE_WINDOW]), d1, r2), { nowMs: NOW_MS });
    const rowsAfterFirst = d1.ingestLog.rows.length;

    const second = await runTick(makeEnv(makeManifests([PHASE_WINDOW]), d1, r2), { nowMs: NOW_MS + 60_000 });

    expect(second.ingestRowsWritten).toBe(0);
    expect(d1.ingestLog.rows).toHaveLength(rowsAfterFirst);
    expect(d1.stateWrites).toBe(1);
  });

  it("a rejecting phase state write is caught, logged as a live-event-pass failure, and the fold outcome is unchanged", async () => {
    const control = new FakeD1Database();
    const controlR2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]])));
    const controlResult = await runTick(makeEnv(makeManifests([PHASE_WINDOW]), control, controlR2), { nowMs: NOW_MS });

    const d1 = new StateWriteCountingD1();
    d1.rejectStateWrites = true;
    const r2 = new FakeR2Bucket();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await runTick(makeEnv(makeManifests([PHASE_WINDOW]), d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(controlResult.eventsAdvanced);
    expect(result.eventsFailed).toBe(0);
    expect(r2.puts.map((p) => p.key).sort()).toEqual(controlR2.puts.map((p) => p.key).sort());
    expect(d1.ingestLog.rows.find((row) => row.kind === "failure")).toMatchObject({ subject: "live-event-pass", eventKey: "2026casj" });
  });
});

// ---------------------------------------------------------------------------
// TBA's own rankings through a real tick (quick task 261004-uyc plan 02): they
// land on the artifact the fold just wrote, and a LATER fold never counts over
// them.
// ---------------------------------------------------------------------------

describe("runTick - TBA's rankings survive the next fold", () => {
  const RANK_WINDOW: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 7_200_000 };

  function rankingsResponse(): unknown {
    return {
      rankings: ALL_TEAMS.map((teamKey, i) => ({
        team_key: teamKey,
        rank: ALL_TEAMS.length - i,
        matches_played: 1,
        dq: 0,
        qual_average: null,
        sort_orders: [2 + i * 0.5, 0],
        extra_stats: [],
        record: { wins: i < 3 ? 1 : 0, losses: i < 3 ? 0 : 1, ties: 0 },
      })),
      sort_order_info: [{ name: "Ranking Score", precision: 2 }],
      extra_stats_info: [],
    };
  }

  /** The base stub, with `/rankings` answered like TBA: a 200 with an ETag, then a 304 for that ETag. */
  function stubWithRankings(events: Map<string, TbaEventRecord>, rankingRequests: (string | undefined)[]): void {
    const base = makeTbaFetchStub(events) as unknown as (url: unknown, init?: { headers?: Record<string, string> }) => Promise<unknown>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: { headers?: Record<string, string> }) => {
        if (/\/event\/[^/]+\/rankings$/.test(String(url))) {
          const ifNoneMatch = init?.headers?.["If-None-Match"];
          rankingRequests.push(ifNoneMatch);
          if (ifNoneMatch === "rank-etag-1") return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
          return { status: 200, ok: true, headers: { get: (name: string) => (name === "etag" ? "rank-etag-1" : null) }, json: async () => rankingsResponse() };
        }
        return base(url, init);
      })
    );
  }

  function eventArtifactOf(r2: FakeR2Bucket): ReturnType<typeof EventArtifactSchema.parse> {
    const key = artifactKey({ page: "event", eventKey: "2026casj", algorithmId: "opr", version: opr.version });
    return EventArtifactSchema.parse(JSON.parse(r2.puts.filter((put) => put.key === key).at(-1)!.body));
  }

  it("tick one folds a qualification match and merges TBA's rankings; tick two folds another and the ranks and the missing marker survive", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const rankingRequests: (string | undefined)[] = [];
    // Every played row reports ranking points, so the COUNTED standings would be
    // fully ranked here: without the official-ranks guard the second fold would
    // overwrite TBA's order with a counted one and stamp the marker.
    const withReportedRp = (match: unknown, red: number, blue: number): unknown => ({ ...(match as Record<string, unknown>), score_breakdown: { red: { rp: red }, blue: { rp: blue } } });
    const firstRecord = twoMatchEventRecord("2026casj", "etag-1");
    firstRecord.matches[0] = withReportedRp(firstRecord.matches[0], 3, 0);
    stubWithRankings(new Map([["2026casj", firstRecord]]), rankingRequests);

    const first = await runTick(makeEnv(makeManifests([RANK_WINDOW]), d1, r2), { nowMs: NOW_MS });

    expect(first.eventsAdvanced).toBe(1);
    expect(first.officialDataPolled).toBe(1);
    expect(first.officialDataWritten).toBe(1);
    const afterFirst = eventArtifactOf(r2);
    expect(afterFirst).not.toHaveProperty("standings");
    expect(afterFirst.teams.find((row) => row.teamKey === "frc6")).toMatchObject({ rank: 1, record: { wins: 0, losses: 1, ties: 0 } });
    expect(afterFirst.teams.find((row) => row.teamKey === "frc1")).toMatchObject({ rank: 6, rp: 2 });

    // Tick two: qm2 is now played too, a fold the counting rule would have turned
    // into a counted standing with a marker.
    const secondRecord = twoMatchEventRecord("2026casj", "etag-2");
    secondRecord.matches[0] = firstRecord.matches[0]!;
    secondRecord.matches[1] = withReportedRp(tbaMatch({ key: "2026casj_qm2", eventKey: "2026casj", matchNumber: 2, redTeams: ["frc7", "frc8", "frc9"], blueTeams: ["frc10", "frc11", "frc12"], redScore: 100, blueScore: 90, actualTimeSec: Math.floor(NOW_MS / 1000) - 10 }), 4, 0);
    stubWithRankings(new Map([["2026casj", secondRecord]]), rankingRequests);
    const second = await runTick(makeEnv(makeManifests([RANK_WINDOW]), d1, r2), { nowMs: NOW_MS + 60_000 });

    expect(second.eventsAdvanced).toBe(1);
    // The remembered ETag is sent, answered 304, and nothing further is written.
    // The second poll is the alliances request: every qualification match is now
    // played, and the stub answers it with an empty body.
    expect(rankingRequests).toEqual([undefined, "rank-etag-1"]);
    expect(second.officialDataPolled).toBe(2);
    expect(second.officialDataWritten).toBe(0);
    const afterSecond = eventArtifactOf(r2);
    expect(afterSecond).not.toHaveProperty("standings");
    expect(afterSecond.matches.map((row) => row.matchKey).sort()).toEqual(["2026casj_qm1", "2026casj_qm2"]);
    expect(afterSecond.teams.filter((row) => row.rank !== undefined).map((row) => [row.teamKey, row.rank]).sort()).toEqual(
      ALL_TEAMS.map((teamKey, i) => [teamKey, ALL_TEAMS.length - i]).sort()
    );
  });

  it("a rankings poll that throws does not change the fold's outcome", async () => {
    const control = { d1: new FakeD1Database(), r2: new FakeR2Bucket() };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]])));
    const controlResult = await runTick(makeEnv(makeManifests([RANK_WINDOW]), control.d1, control.r2), { nowMs: NOW_MS });

    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const base = makeTbaFetchStub(new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]])) as unknown as (url: unknown, init?: { headers?: Record<string, string> }) => Promise<unknown>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: { headers?: Record<string, string> }) => {
        if (/\/rankings$/.test(String(url))) return { status: 500, ok: false, headers: new Map(), json: async () => ({}) };
        return base(url, init);
      })
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await runTick(makeEnv(makeManifests([RANK_WINDOW]), d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(controlResult.eventsAdvanced);
    expect(result.eventsFailed).toBe(0);
    expect(r2.puts.map((p) => p.key).sort()).toEqual(control.r2.puts.map((p) => p.key).sort());
    expect(d1.ingestLog.rows.find((row) => row.kind === "failure")).toMatchObject({ subject: "rankings", eventKey: "2026casj" });
  });
});

// ---------------------------------------------------------------------------
// A bracket row TBA created before its teams are known (quick task 261004-uyc
// plan 02). It must not stop the event's other rows from publishing. A regression
// pin: written first, it PASSED against the unchanged code, so no source moved.
// ---------------------------------------------------------------------------

describe("runTick - an unplayed playoff row with an empty side", () => {
  const BRACKET_WINDOW: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 7_200_000 };

  /** A playoff row shaped like TBA's `/matches` element, with `redKeys` and `blueKeys` as its two sides. */
  function playoffRow(key: string, setNumber: number, matchNumber: number, redKeys: readonly string[], blueKeys: readonly string[], predictedTimeSec: number): unknown {
    return {
      ...(tbaMatch({ key, eventKey: "2026casj", matchNumber, redTeams: redKeys, blueTeams: blueKeys, predictedTimeSec }) as Record<string, unknown>),
      comp_level: "sf",
      set_number: setNumber,
    };
  }

  it("still publishes the event's other upcoming rows and its played rows, and does not fail the event", async () => {
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const record = twoMatchEventRecord("2026casj", "etag-1");
    const soon = Math.floor(NOW_MS / 1000) + 1800;
    record.matches.push(
      // Both sides named: a normal bracket row.
      playoffRow("2026casj_sf1m1", 1, 1, ["frc1", "frc2", "frc3"], ["frc4", "frc5", "frc6"], soon),
      // TBA's placeholder: the next round's row exists before its blue side is decided.
      playoffRow("2026casj_sf3m1", 3, 1, ["frc1", "frc2", "frc3"], [], soon + 600)
    );
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026casj", record]])));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await runTick(makeEnv(makeManifests([BRACKET_WINDOW]), d1, r2), { nowMs: NOW_MS });

    expect(result.eventsFailed).toBe(0);
    expect(result.eventsAdvanced).toBe(1);
    expect(warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("phase-b-failed"))).toEqual([]);
    const key = artifactKey({ page: "event", eventKey: "2026casj", algorithmId: "opr", version: opr.version });
    const written = EventArtifactSchema.parse(JSON.parse(r2.puts.filter((put) => put.key === key).at(-1)!.body));
    expect(written.matches.map((row) => row.matchKey)).toEqual(["2026casj_qm1"]);
    const upcomingKeys = written.upcoming.map((row) => row.matchKey);
    expect(upcomingKeys).toContain("2026casj_qm2");
    expect(upcomingKeys).toContain("2026casj_sf1m1");
    // TBA's placeholder row publishes like any other unplayed row (this probe was
    // written to find out whether an empty side stops the others, and it does not).
    expect(upcomingKeys).toContain("2026casj_sf3m1");
  });
});
