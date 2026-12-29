/**
 * Checks that the tracked `LIVE_ALGORITHM_IDS` in `wrangler.toml` is the tier
 * that folds, that only that tier folds, and the three bad config behaviours
 * (default with a warning, throw, throw). The fold expectations come from the
 * tracked value, so narrowing or widening it fails here.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  runTick,
  buildAlgorithmModules,
  parseLiveAlgorithmIds,
  DEFAULT_LIVE_ALGORITHM_IDS,
  UnknownLiveAlgorithmIdError,
  EmptyLiveAlgorithmTierError,
  EVENT_SCOPED_ALGORITHM_IDS,
} from "../src/scheduled.js";
import { LIVE_WINDOWS_MANIFEST_KEY, ALGORITHMS_MANIFEST_KEY } from "../src/liveWindows.js";
import { artifactKey, asOfIndexKey, asOfLogKey } from "../../../packages/harness/pageArtifacts.js";
import { AlgorithmsManifestSchema } from "../../../packages/harness/manifestSchemas.js";
import { spr } from "../../../packages/core/algorithms/spr.js";
import { opr } from "../../../packages/core/algorithms/opr.js";
import { epa } from "../../../packages/core/algorithms/epa.js";
import { DEMO_PSEUDO_TEAM_KEY } from "../../../packages/core/algorithms/demoTeams.js";
import { readSigmaBeliefs, serializeState, withSigmaBeliefs } from "../../../packages/harness/stateSnapshot.js";
import { PUBLISHED_ALGORITHM_IDS } from "../../../packages/harness/publishedAlgorithms.js";
import { seedStateBaselineMarkers } from "./support/stateBaseline.js";
import type { Env } from "../src/env.js";
import type { D1Database } from "@cloudflare/workers-types";
import { IngestLogFakeStore, isIngestLogSql } from "./support/ingestLogFake.js";
import { EventLeaseFakeStore, isEventLeaseSql } from "./support/eventLeaseFake.js";
import { officialDataStubResponse } from "./support/officialDataStubs.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** Reads `KEY = "value"` from `wrangler.toml`, skipping comment lines first so one cannot satisfy the match. */
function extractVarsValue(tomlContent: string, key: string): string | null {
  const assignment = new RegExp(`^${key}\\s*=\\s*"([^"]*)"`);
  for (const rawLine of tomlContent.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("#")) continue; // drop comment lines before matching
    const match = assignment.exec(line);
    if (match) return match[1]!;
  }
  return null;
}

const WRANGLER_TOML_PATH = resolve(__dirname, "../wrangler.toml");

/** The value a `wrangler deploy` from this repo ships. */
function trackedLiveAlgorithmIdsRaw(): string {
  const raw = extractVarsValue(readFileSync(WRANGLER_TOML_PATH, "utf-8"), "LIVE_ALGORITHM_IDS");
  expect(raw, `LIVE_ALGORITHM_IDS not found in ${WRANGLER_TOML_PATH}'s [vars] block`).not.toBeNull();
  return raw!;
}

/** Parsed with the Worker's own parser. */
function trackedLiveAlgorithmIds(): string[] {
  return parseLiveAlgorithmIds(trackedLiveAlgorithmIdsRaw());
}

// Fakes are copied from `scheduled.test.ts`, not shared, so a real divergence can show.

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
  batchCallCount = 0;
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
    this.batchCallCount++;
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
      this.eventCursors.set(eventKey!, {
        event_key: eventKey!,
        tba_etag: tbaEtag ?? null,
        last_folded_match_key: lastFoldedMatchKey ?? null,
        last_polled_at: lastPolledAt ?? null,
        last_advanced_at: lastAdvancedAt ?? null,
      });
      return 1;
    }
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
  putCallCount = 0;
  puts: { key: string; body: string }[] = [];
  private readonly store = new Map<string, string>();

  async put(key: string, body: string): Promise<void> {
    this.putCallCount++;
    this.puts.push({ key, body });
    this.store.set(key, body);
  }

  async get(key: string): Promise<FakeR2Object | null> {
    const value = this.store.get(key);
    return value === undefined ? null : new FakeR2Object(value);
  }

  /** Preloads an object. Not counted in `puts`, which counts only what the tick wrote. */
  seed(key: string, body: string): void {
    this.store.set(key, body);
  }
}

function makeEnv(manifests: Map<string, string>, d1: FakeD1Database, r2: FakeR2Bucket, liveAlgorithmIds?: string): Env {
  for (const [key, body] of manifests) r2.seed(key, body);
  return {
    DB: d1 as unknown as D1Database,
    ARTIFACTS: r2 as unknown,
    TBA_API_KEY: "test-key",
    TBA_BASE_URL: "https://tba.example.invalid/api/v3",
    LIVE_ALGORITHM_IDS: liveAlgorithmIds,
  } as Env;
}

interface WindowFixture {
  eventKey: string;
  season: number;
  startMs: number;
  endMs: number;
}

function liveWindowsManifest(windows: readonly WindowFixture[]): string {
  return JSON.stringify({
    schemaVersion: 1,
    generation: "gen-1",
    computedAt: "2026-08-22T00:00:00.000Z",
    windows: windows.map((w) => ({ ...w, inferred: false })),
  });
}

// Versions come from the modules, never literals: artifact keys use `algorithm.version`.
const PREMIER_TEST_VERSION = spr.version;

const MODULE_VERSION_BY_ID: Readonly<Record<string, string>> = { opr: opr.version, epa: epa.version, spr: spr.version };

function testVersionFor(algorithmId: string): string {
  const version = MODULE_VERSION_BY_ID[algorithmId];
  expect(version, `no module version known for algorithm id "${algorithmId}"`).toBeDefined();
  return version!;
}

function algorithmsManifest(ids: readonly string[] = ["opr"]): string {
  const algorithms = ids.map((id) => {
    const version = testVersionFor(id);
    return { id, version, codeVersion: version.split("+")[0]!, paramSetName: version.split("+")[1] ?? "baseline" };
  });
  return JSON.stringify({ schemaVersion: 1, generation: "gen-1", computedAt: "2026-08-22T00:00:00.000Z", algorithms });
}

function makeManifests(windows: readonly WindowFixture[], algorithmIds: readonly string[] = ["opr", "epa", "spr"]): Map<string, string> {
  return (
    new Map([
      [LIVE_WINDOWS_MANIFEST_KEY, liveWindowsManifest(windows)],
      [ALGORITHMS_MANIFEST_KEY, algorithmsManifest(algorithmIds)],
    ])
  );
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
  predictedTimeSec?: number;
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
    winning_alliance: played ? (f.redScore! > f.blueScore! ? "red" : f.blueScore! > f.redScore! ? "blue" : "") : "",
    alliances: {
      red: { team_keys: f.redTeams, surrogate_team_keys: [], dq_team_keys: [], score: f.redScore ?? null },
      blue: { team_keys: f.blueTeams, surrogate_team_keys: [], dq_team_keys: [], score: f.blueScore ?? null },
    },
    score_breakdown: null,
  };
}

interface TbaEventRecord {
  matches: unknown[];
  etag: string;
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
      return { status: 200, ok: true, headers: { get: (name: string) => (name === "etag" ? record.etag : null) }, json: async () => record.matches };
    }

    const detailMatch = /\/event\/([^/]+)$/.exec(u);
    if (detailMatch) {
      const eventKey = detailMatch[1]!;
      const record = events.get(eventKey);
      if (!record) return { status: 404, ok: false, headers: new Map(), json: async () => ({}) };
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ key: eventKey, name: eventKey, year: record.season, event_type: record.eventType, start_date: "2026-08-01" }) };
    }

    // The roster poll, answered 304. Must come before the fallthrough throw.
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

/** One played match plus one unplayed "upcoming" match at a DIFFERENT pair of teams (mirrors `scheduled.test.ts`'s identically-named helper). */
function twoMatchEventRecord(eventKey: string, etag: string): TbaEventRecord {
  return {
    etag,
    eventType: 0,
    season: SEASON,
    matches: [
      tbaMatch({ key: `${eventKey}_qm1`, eventKey, matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 }),
      tbaMatch({ key: `${eventKey}_qm2`, eventKey, matchNumber: 2, redTeams: ["frc7", "frc8", "frc9"], blueTeams: ["frc10", "frc11", "frc12"], predictedTimeSec: Math.floor(NOW_MS / 1000) + 3600 }),
    ],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("liveAlgorithmTier — an idle-but-considered tick's subrequest count", () => {
  /**
   * `subrequestsUsed` is how an operator reads an event weekend, so catch an
   * added round trip. Ten: live windows manifest, lease acquire, cursor read for
   * all windows, roster poll (304), algorithms manifest, tick meta read, event
   * cursor read, match poll (304), tick meta write, lease release.
   */
  it("a tick that considers one live event and finds it unchanged spends exactly ten subrequests", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window], ["spr"]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const fetchMock = vi.fn(async (url: unknown) => {
      const u = String(url);
      const quietOfficialData = officialDataStubResponse(u);
      if (quietOfficialData !== undefined) return quietOfficialData;
      if (/\/event\/[^/]+\/matches$/.test(u)) {
        return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
      }
      // The roster poll, answered 304. Must come before the fallthrough throw.
      if (/\/event\/[^/]+\/teams\/simple$/.test(u)) {
        return { status: 304, ok: false, headers: new Map(), json: async () => ({}) };
      }
      throw new Error(`unexpected TBA fetch URL in test stub: ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const env = makeEnv(manifests, d1, r2, "spr");

    const result = await runTick(env, { nowMs: NOW_MS });

    expect(result.eventsFailed).toBe(0);
    expect(result.subrequestsUsed).toBe(10);
  });
});

describe("liveAlgorithmTier — the tracked live tier, pinned by equality", () => {
  /** A raw string equality on purpose: a looser check would pass a narrowing that froze opr and epa. */
  it('wrangler.toml\'s LIVE_ALGORITHM_IDS is exactly "opr,epa,spr"', () => {
    expect(trackedLiveAlgorithmIdsRaw()).toBe("opr,epa,spr");
  });

  it("the tracked tier is the WHOLE published set, in PUBLISHED_ALGORITHM_IDS display order", () => {
    expect(trackedLiveAlgorithmIds()).toEqual([...PUBLISHED_ALGORITHM_IDS]);
  });

  /** A narrower default would let a deploy that lost the var silently freeze some algorithms. */
  it("DEFAULT_LIVE_ALGORITHM_IDS equals the tracked value, so a deploy that drops the var cannot narrow the tier", () => {
    expect([...DEFAULT_LIVE_ALGORITHM_IDS]).toEqual(trackedLiveAlgorithmIds());
  });
});

describe("liveAlgorithmTier — with the TRACKED tier, every published algorithm folds (quick task 260923-3w8)", () => {
  const EVENT_KEY = "2026casj";

  /** One advancing tick at an official event, driven by the tracked tier. */
  async function runTrackedTick(): Promise<{ ids: string[]; d1: FakeD1Database; r2: FakeR2Bucket }> {
    const ids = trackedLiveAlgorithmIds();
    const window: WindowFixture = { eventKey: EVENT_KEY, season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([[EVENT_KEY, twoMatchEventRecord(EVENT_KEY, "etag-1")]])));
    const result = await runTick(makeEnv(makeManifests([window], ids), d1, r2, trackedLiveAlgorithmIdsRaw()), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);
    return { ids, d1, r2 };
  }

  /** Which algorithms wrote state, and which scope kinds. */
  function scopeKindsById(d1: FakeD1Database): Map<string, Set<string>> {
    const byId = new Map<string, Set<string>>();
    for (const key of d1.algorithmState.keys()) {
      const [algorithmId, scopeKind] = key.split("::");
      if (!byId.has(algorithmId!)) byId.set(algorithmId!, new Set());
      byId.get(algorithmId!)!.add(scopeKind!);
    }
    return byId;
  }

  it("a bracket placeholder row with an empty side stops no tracked algorithm's other rows from publishing (quick task 261004-uyc plan 02)", async () => {
    const ids = trackedLiveAlgorithmIds();
    const window: WindowFixture = { eventKey: EVENT_KEY, season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const record = twoMatchEventRecord(EVENT_KEY, "etag-1");
    const soon = Math.floor(NOW_MS / 1000) + 1800;
    const asPlayoff = (key: string, setNumber: number, redKeys: readonly string[], blueKeys: readonly string[], predicted: number): unknown => ({
      ...(tbaMatch({ key, eventKey: EVENT_KEY, matchNumber: 1, redTeams: redKeys, blueTeams: blueKeys, predictedTimeSec: predicted }) as Record<string, unknown>),
      comp_level: "sf",
      set_number: setNumber,
    });
    record.matches.push(asPlayoff(`${EVENT_KEY}_sf1m1`, 1, RED_TEAMS, BLUE_TEAMS, soon), asPlayoff(`${EVENT_KEY}_sf3m1`, 3, RED_TEAMS, [], soon + 600));
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([[EVENT_KEY, record]])));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await runTick(makeEnv(makeManifests([window], ids), d1, r2, trackedLiveAlgorithmIdsRaw()), { nowMs: NOW_MS });

    expect(result.eventsFailed).toBe(0);
    expect(result.eventsAdvanced).toBe(1);
    for (const id of ids) {
      const puts = r2.puts.filter((put) => put.key.startsWith(`v1/event/${EVENT_KEY}/${id}@`));
      expect(puts.length, `${id}: no event artifact written`).toBeGreaterThan(0);
      const written = JSON.parse(puts.at(-1)!.body) as { matches: { matchKey: string }[]; upcoming: { matchKey: string }[] };
      expect(written.matches.map((row) => row.matchKey), id).toEqual([`${EVENT_KEY}_qm1`]);
      expect(written.upcoming.map((row) => row.matchKey), id).toEqual(expect.arrayContaining([`${EVENT_KEY}_qm2`, `${EVENT_KEY}_sf1m1`]));
    }
  });

  it("every tracked id writes league and team state, and exactly the event-scoped ones write an event row", async () => {
    const { ids, d1 } = await runTrackedTick();
    const byId = scopeKindsById(d1);

    // Set equality: a tracked id that did not fold fails, and so does an extra one.
    expect([...byId.keys()].sort()).toEqual([...ids].sort());

    for (const id of ids) {
      expect(byId.get(id), `${id}: no league row`).toContain("league");
      expect(byId.get(id), `${id}: no team rows`).toContain("team");
      // OPR's event row matters: without loading it first, the fold would
      // overwrite the event's history. A written row proves the round trip.
      expect(byId.get(id)!.has("event"), `${id}: event-scope row presence`).toBe(EVENT_SCOPED_ALGORITHM_IDS.has(id));
    }

    // The fold reached every played team for every tracked id.
    for (const id of ids) {
      for (const teamKey of ALL_TEAMS) {
        expect(d1.algorithmState.has(`${id}::team::${teamKey}`), `${id}: no state row for ${teamKey}`).toBe(true);
      }
    }
  });

  it("every tracked id gets its own event artifact, a team artifact per played team, and a teams/{year} rebuild", async () => {
    const { ids, r2 } = await runTrackedTick();
    const written = new Set(r2.puts.map((p) => p.key));

    for (const id of ids) {
      const version = testVersionFor(id);
      expect(written.has(artifactKey({ page: "event", eventKey: EVENT_KEY, algorithmId: id, version })), `${id}: no event artifact`).toBe(true);
      // This event is official, so the season feed moves.
      expect(written.has(artifactKey({ page: "teams", year: SEASON, algorithmId: id, version })), `${id}: no teams/${SEASON} rebuild`).toBe(true);
    }

    // Team artifacts: exactly played teams times tracked ids.
    expect(new Set(r2.puts.filter((p) => p.key.startsWith("v1/team/")).map((p) => p.key))).toEqual(
      new Set(ids.flatMap((id) => ALL_TEAMS.map((teamKey) => artifactKey({ page: "team", teamKey, year: SEASON, algorithmId: id, version: testVersionFor(id) }))))
    );

    // One event artifact per tracked id, plus SPR's as-of INDEX and LOG.
    expect(new Set(r2.puts.filter((p) => p.key.includes(EVENT_KEY)).map((p) => p.key))).toEqual(
      new Set([
        ...ids.map((id) => artifactKey({ page: "event", eventKey: EVENT_KEY, algorithmId: id, version: testVersionFor(id) })),
        asOfIndexKey({ eventKey: EVENT_KEY, algorithmId: "spr", version: testVersionFor("spr") }),
        asOfLogKey({ eventKey: EVENT_KEY, algorithmId: "spr", version: testVersionFor("spr") }),
      ])
    );
  });
});

describe("liveAlgorithmTier — a NARROWED tier folds only its own members", () => {
  /** With the tracked tier equal to the published set, only a strict subset proves the tier is honoured. */
  it("with a three-entry algorithms manifest and LIVE_ALGORITHM_IDS=spr, an advancing tick writes only spr artifacts/state and touches no opr/epa artifact or algorithm_state row", async () => {
    const window: WindowFixture = { eventKey: "2026casj", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const manifests = makeManifests([window], ["opr", "epa", "spr"]);
    const d1 = new FakeD1Database();
    const r2 = new FakeR2Bucket();
    const tbaEvents = new Map([["2026casj", twoMatchEventRecord("2026casj", "etag-1")]]);
    vi.stubGlobal("fetch", makeTbaFetchStub(tbaEvents));
    const env = makeEnv(manifests, d1, r2, "spr");

    const result = await runTick(env, { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);

    // FakeD1Database.algorithmState keys are `${algorithmId}::${scopeKind}::${scopeKey}`.
    const stateAlgorithmIds = new Set([...d1.algorithmState.keys()].map((k) => k.split("::")[0]));
    expect(stateAlgorithmIds.has("spr")).toBe(true);
    expect(stateAlgorithmIds.has("opr")).toBe(false);
    expect(stateAlgorithmIds.has("epa")).toBe(false);

    // artifactKey's shape ends every path segment with `{algorithmId}@{version}.json`.
    expect(r2.puts.some((p) => p.key.includes("/spr@"))).toBe(true);
    expect(r2.puts.some((p) => p.key.includes("/opr@"))).toBe(false);
    expect(r2.puts.some((p) => p.key.includes("/epa@"))).toBe(false);

    const premierEventKey = artifactKey({ page: "event", eventKey: "2026casj", algorithmId: "spr", version: PREMIER_TEST_VERSION });
    expect(r2.puts.some((p) => p.key === premierEventKey)).toBe(true);

    // Team artifacts for the narrowed tier only.
    expect(new Set(r2.puts.filter((p) => p.key.startsWith("v1/team/")).map((p) => p.key))).toEqual(
      new Set(ALL_TEAMS.map((teamKey) => artifactKey({ page: "team", teamKey, year: SEASON, algorithmId: "spr", version: PREMIER_TEST_VERSION })))
    );

    // One event artifact for the narrowed tier, plus SPR's as-of INDEX and LOG.
    expect(new Set(r2.puts.filter((p) => p.key.includes("2026casj")).map((p) => p.key))).toEqual(
      new Set([
        premierEventKey,
        asOfIndexKey({ eventKey: "2026casj", algorithmId: "spr", version: PREMIER_TEST_VERSION }),
        asOfLogKey({ eventKey: "2026casj", algorithmId: "spr", version: PREMIER_TEST_VERSION }),
      ])
    );
  });
});

describe("liveAlgorithmTier — a demo match resumes the state the offline publisher seeded (quick task 260918-wfc)", () => {
  const DEMO_KEY = "frc9985";
  const SEEDED_MEAN_WEIGHT = 50;

  /** One tick over one played match whose red alliance holds a demo robot, against a D1 seeded with `pseudoMuL` on SPR's pseudo-team row. */
  async function runDemoTick(pseudoMuL: number): Promise<FakeD1Database> {
    const state = spr.initState([...ALL_TEAMS, DEMO_PSEUDO_TEAM_KEY]) as unknown as { teams: Map<string, { muL: number }> };
    state.teams.get(DEMO_PSEUDO_TEAM_KEY)!.muL = pseudoMuL;
    const seeded = withSigmaBeliefs(
      serializeState("spr", spr.version, state as never, { generation: "gen-1", computedAt: "2026-08-22T00:00:00.000Z" }),
      new Map([[DEMO_KEY, { meanWeight: SEEDED_MEAN_WEIGHT, mean: 4, varWeight: SEEDED_MEAN_WEIGHT, sumSquares: 900, talent: 60 }]])
    );
    const d1 = new FakeD1Database();
    for (const row of seeded) {
      d1.algorithmState.set(`${row.algorithmId}::${row.scopeKind}::${row.scopeKey}`, {
        algorithm_id: row.algorithmId,
        algorithm_version: row.algorithmVersion,
        scope_kind: row.scopeKind,
        scope_key: row.scopeKey,
        state_json: row.stateJson,
        generation: row.generation,
        computed_at: row.computedAt,
      });
    }
    const window: WindowFixture = { eventKey: "2026demo", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType: 99,
      season: SEASON,
      matches: [
        tbaMatch({
          key: "2026demo_qm1",
          eventKey: "2026demo",
          matchNumber: 1,
          redTeams: ["frc1", "frc2", DEMO_KEY],
          blueTeams: BLUE_TEAMS,
          redScore: 120,
          blueScore: 95,
          actualTimeSec: Math.floor(NOW_MS / 1000) - 60,
        }),
      ],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026demo", record]])));
    const result = await runTick(makeEnv(makeManifests([window], ["spr"]), d1, new FakeR2Bucket(), "spr"), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);
    return d1;
  }

  function pseudoMuLAfter(d1: FakeD1Database): number {
    const row = d1.algorithmState.get(`spr::team::${DEMO_PSEUDO_TEAM_KEY}`);
    expect(row, "the tick wrote no pseudo-team row").toBeDefined();
    return (JSON.parse(row!.state_json) as { muL: number }).muL;
  }

  it("the demo robot's Sigma belief is RESUMED and written back, not restarted from the prior", async () => {
    const d1 = await runDemoTick(0);
    const row = d1.algorithmState.get(`spr::team::${DEMO_KEY}`);
    expect(row, "the demo robot's passenger-only row is gone after the tick").toBeDefined();
    const belief = readSigmaBeliefs([
      { algorithmId: "spr", algorithmVersion: spr.version, scopeKind: "team", scopeKey: DEMO_KEY, stateJson: row!.state_json, generation: row!.generation, computedAt: row!.computed_at },
    ]).get(DEMO_KEY);
    expect(belief).toBeDefined();
    // A restarted belief would read 1; a resumed one stays near the seeded 50.
    expect(belief!.meanWeight).toBeGreaterThan(SEEDED_MEAN_WEIGHT / 2);
    // The row holds passengers only: the raw demo key never becomes an SPR team.
    expect(Object.keys(JSON.parse(row!.state_json) as object).every((key) => key.startsWith("sigmascout"))).toBe(true);
  });

  it("SPR's pseudo-team row is READ: two ticks differing only in its seeded rating end at different ratings", async () => {
    // If the selection never names the pseudo-team key, both ticks price the
    // demo robot from a fresh pseudo team and write back the same number.
    const low = pseudoMuLAfter(await runDemoTick(0));
    const high = pseudoMuLAfter(await runDemoTick(40));
    expect(high).not.toBe(low);
    expect(high).toBeGreaterThan(low);
  });
});

describe("liveAlgorithmTier — a preseason Week 0 match is priced and never folded (quick task 260919-368)", () => {
  /** One tick over one played match at an event of `eventType`, against a D1 seeded with a plain SPR state for the six teams. Returns the seed and what D1 holds afterwards. */
  async function runTickAt(eventType: number): Promise<{ seeded: Map<string, string>; after: Map<string, string>; r2: FakeR2Bucket }> {
    const rows = serializeState("spr", spr.version, spr.initState([...ALL_TEAMS]) as never, { generation: "gen-1", computedAt: "2026-08-22T00:00:00.000Z" });
    const d1 = new FakeD1Database();
    const seeded = new Map<string, string>();
    for (const row of rows) {
      const key = `${row.algorithmId}::${row.scopeKind}::${row.scopeKey}`;
      seeded.set(key, row.stateJson);
      d1.algorithmState.set(key, {
        algorithm_id: row.algorithmId,
        algorithm_version: row.algorithmVersion,
        scope_kind: row.scopeKind,
        scope_key: row.scopeKey,
        state_json: row.stateJson,
        generation: row.generation,
        computed_at: row.computedAt,
      });
    }
    const window: WindowFixture = { eventKey: "2026week0", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const record: TbaEventRecord = {
      etag: "etag-1",
      eventType,
      season: SEASON,
      matches: [
        tbaMatch({ key: "2026week0_qm1", eventKey: "2026week0", matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 150, blueScore: 40, actualTimeSec: Math.floor(NOW_MS / 1000) - 60 }),
      ],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026week0", record]])));
    const r2 = new FakeR2Bucket();
    const result = await runTick(makeEnv(makeManifests([window], ["spr"]), d1, r2, "spr"), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);
    return { seeded, after: new Map([...d1.algorithmState].map(([key, row]) => [key, row.state_json])), r2 };
  }

  it("type 100: every seeded SPR row is byte-identical after the tick and no Sigma or RP belief appears, yet the match is on the event page with a prediction", async () => {
    const { seeded, after, r2 } = await runTickAt(100);
    expect([...after.keys()].sort()).toEqual([...seeded.keys()].sort());
    // The tick always stamps league passengers, so they are set aside and checked empty below.
    const levelOne = (stateJson: string): Record<string, unknown> =>
      Object.fromEntries(Object.entries(JSON.parse(stateJson) as Record<string, unknown>).filter(([key]) => !key.startsWith("sigmascout")));
    for (const [key, stateJson] of seeded) expect(levelOne(after.get(key)!), key).toEqual(levelOne(stateJson));
    // No per-team belief of either kind was created.
    for (const [key, stateJson] of after) {
      if (key.startsWith("spr::team::")) expect(Object.keys(JSON.parse(stateJson) as object).filter((k) => k.startsWith("sigmascout")), key).toEqual([]);
    }
    // And what the league row gained has observed nothing.
    const league = JSON.parse(after.get("spr::league::league")!) as {
      sigmascoutSigmaPopulation?: { count: number };
      sigmascoutRpMeanShift?: { variables: Record<string, { count: number }> };
    };
    expect(league.sigmascoutSigmaPopulation?.count ?? 0).toBe(0);
    expect(Object.values(league.sigmascoutRpMeanShift?.variables ?? {}).map((v) => v.count)).toEqual(
      Object.values(league.sigmascoutRpMeanShift?.variables ?? {}).map(() => 0)
    );

    const eventKey = artifactKey({ page: "event", eventKey: "2026week0", algorithmId: "spr", version: PREMIER_TEST_VERSION });
    const body = JSON.parse(r2.puts.filter((p) => p.key === eventKey).at(-1)!.body) as { matches: { matchKey: string; pRedWin?: number }[] };
    expect(body.matches.map((m) => m.matchKey)).toEqual(["2026week0_qm1"]);
    expect(body.matches[0]!.pRedWin).toBeTypeOf("number");
  });

  it("the SAME match at an official event and at an offseason event DOES fold, so the type 100 result above is the rule and not an inert fixture", async () => {
    for (const eventType of [0, 99]) {
      const { seeded, after } = await runTickAt(eventType);
      const moved = [...seeded].filter(([key, stateJson]) => after.get(key) !== stateJson).map(([key]) => key);
      expect(moved, `event type ${eventType}`).toContain("spr::league::league");
      expect(moved.filter((key) => key.startsWith("spr::team::")), `event type ${eventType}`).toHaveLength(ALL_TEAMS.length);
    }
  });
});

describe("liveAlgorithmTier — a promoted event's upcoming match is priced by the tick itself (quick task 260923-3w6)", () => {
  const UPCOMING_TEAMS = ["frc7", "frc8", "frc9", "frc10", "frc11", "frc12"];
  /** frc12 has no row in D1: a rookie. Everyone else is seeded. */
  const SEEDED_TEAMS = [...ALL_TEAMS, ...UPCOMING_TEAMS.filter((t) => t !== "frc12")];

  function seededD1(): FakeD1Database {
    const d1 = new FakeD1Database();
    for (const row of serializeState("spr", spr.version, spr.initState([...SEEDED_TEAMS]) as never, { generation: "gen-1", computedAt: "2026-08-22T00:00:00.000Z" })) {
      d1.algorithmState.set(`${row.algorithmId}::${row.scopeKind}::${row.scopeKey}`, {
        algorithm_id: row.algorithmId,
        algorithm_version: row.algorithmVersion,
        scope_kind: row.scopeKind,
        scope_key: row.scopeKey,
        state_json: row.stateJson,
        generation: row.generation,
        computed_at: row.computedAt,
      });
    }
    return d1;
  }

  interface PublishedEvent {
    readonly state?: unknown;
    readonly upcoming: Record<string, unknown>[];
  }

  function publishedEvent(r2: FakeR2Bucket, eventKey: string): PublishedEvent {
    const key = artifactKey({ page: "event", eventKey, algorithmId: "spr", version: PREMIER_TEST_VERSION });
    const put = r2.puts.filter((p) => p.key === key).at(-1);
    expect(put, "the tick wrote no event artifact").toBeDefined();
    return JSON.parse(put!.body) as PublishedEvent;
  }

  it("no published artifact at all: the first fold prices the still-upcoming match itself and writes no state block", async () => {
    const window: WindowFixture = { eventKey: "2026promo", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const d1 = seededD1();
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026promo", twoMatchEventRecord("2026promo", "etag-1")]])));

    const result = await runTick(makeEnv(makeManifests([window], ["spr"]), d1, r2, "spr"), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);

    // Upcoming matches are priced directly, with no publish behind the event.
    const artifact = publishedEvent(r2, "2026promo");
    expect(artifact).not.toHaveProperty("state");
    expect(artifact.upcoming.map((row) => row.matchKey)).toEqual(["2026promo_qm2"]);
    const qm2 = artifact.upcoming[0]!;
    expect(qm2.pRedWin, "the upcoming match was not priced").toBeTypeOf("number");
    expect(qm2.predictedRedScore).toBeTypeOf("number");
    // Nobody on qm2 has played, so no band and no RP, as the publisher does.
    expect(qm2).not.toHaveProperty("redMatchBandVariance");
    expect(qm2).not.toHaveProperty("redRpPmf");
  });

  /** OPR must also create its event row on the first tick, or its ratings are silently rebuilt from one tick's matches. */
  it("a promoted event bootstraps for EVERY tracked id: an event artifact with a priced upcoming row, no state block", async () => {
    const ids = trackedLiveAlgorithmIds();
    const window: WindowFixture = { eventKey: "2026promo", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const d1 = new FakeD1Database();
    for (const id of ids) {
      const module = id === "opr" ? opr : id === "epa" ? epa : spr;
      for (const row of serializeState(id, module.version, module.initState([...SEEDED_TEAMS]) as never, { generation: "gen-1", computedAt: "2026-08-22T00:00:00.000Z" })) {
        d1.algorithmState.set(`${row.algorithmId}::${row.scopeKind}::${row.scopeKey}`, {
          algorithm_id: row.algorithmId,
          algorithm_version: row.algorithmVersion,
          scope_kind: row.scopeKind,
          scope_key: row.scopeKey,
          state_json: row.stateJson,
          generation: row.generation,
          computed_at: row.computedAt,
        });
      }
    }
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026promo", twoMatchEventRecord("2026promo", "etag-1")]])));

    const result = await runTick(makeEnv(makeManifests([window], ids), d1, r2, trackedLiveAlgorithmIdsRaw()), { nowMs: NOW_MS });
    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);

    for (const id of ids) {
      const key = artifactKey({ page: "event", eventKey: "2026promo", algorithmId: id, version: testVersionFor(id) });
      const put = r2.puts.filter((p) => p.key === key).at(-1);
      expect(put, `${id}: the tick wrote no event artifact for the promoted event`).toBeDefined();
      const artifact = JSON.parse(put!.body) as { state?: unknown; upcoming: Record<string, unknown>[] };
      expect(artifact, id).not.toHaveProperty("state");
      expect(artifact.upcoming.map((row) => row.matchKey), id).toEqual(["2026promo_qm2"]);
      expect(artifact.upcoming[0]!.pRedWin, `${id}: the upcoming match was not priced`).toBeTypeOf("number");
      expect(artifact.upcoming[0]!.predictedRedScore, id).toBeTypeOf("number");
    }

    // Each event scoped id has its event row after the first tick.
    for (const id of ids.filter((candidate) => EVENT_SCOPED_ALGORITHM_IDS.has(candidate))) {
      expect(d1.algorithmState.has(`${id}::event::2026promo`), `${id} wrote no per-event row for the promoted event`).toBe(true);
    }
  });

  it("one D1 state read per tick, and it covers the remaining schedule's teams — including the rookie with no row", async () => {
    const window: WindowFixture = { eventKey: "2026promo", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const d1 = seededD1();
    const r2 = new FakeR2Bucket();
    const selects = vi.spyOn(d1, "executeSelect");
    const stateReadCalls = () => selects.mock.calls.filter(([sql]) => String(sql).includes("FROM algorithm_state"));

    const first = twoMatchEventRecord("2026promo", "etag-1");
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026promo", first]])));
    await runTick(makeEnv(makeManifests([window], ["spr"]), d1, r2, "spr"), { nowMs: NOW_MS });
    // One statement: the fold's read also carries the scheduled teams.
    expect(stateReadCalls()).toHaveLength(1);
    // qm1's six plus qm2's six, frc12 included though D1 has no row for it.
    const boundKeys = stateReadCalls()[0]![1] as readonly unknown[];
    for (const teamKey of [...ALL_TEAMS, ...UPCOMING_TEAMS]) {
      expect(boundKeys, `${teamKey} was not in the state read`).toContain(teamKey);
    }

    // A third match is played by the ORIGINAL six teams; qm2 is still upcoming.
    const second: TbaEventRecord = {
      ...first,
      etag: "etag-2",
      matches: [...first.matches, tbaMatch({ key: "2026promo_qm3", eventKey: "2026promo", matchNumber: 3, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 99, blueScore: 101, actualTimeSec: Math.floor(NOW_MS / 1000) - 30 })],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026promo", second]])));
    const result = await runTick(makeEnv(makeManifests([window], ["spr"]), d1, r2, "spr"), { nowMs: NOW_MS + 60_000 });
    expect(result.eventsAdvanced).toBe(1);
    expect(stateReadCalls()).toHaveLength(2);
    expect(publishedEvent(r2, "2026promo")).not.toHaveProperty("state");
  });

  it("a promoted event reaches a robot page through the TEAM's own artifact, which is what replaced the live roster", async () => {
    // The robot page finds a team's events in its season file, so the tick must
    // write that file and name the event.
    const window: WindowFixture = { eventKey: "2026promo", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
    const d1 = seededD1();
    const r2 = new FakeR2Bucket();
    const env = () => makeEnv(makeManifests([window], ["spr"]), d1, r2, "spr");

    const first = twoMatchEventRecord("2026promo", "etag-1");
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026promo", first]])));
    await runTick(env(), { nowMs: NOW_MS });

    // Spelled as a concatenation so the literal does not appear in source.
    expect(r2.puts.filter((p) => p.key.startsWith("v1/" + "live-roster" + "/"))).toEqual([]);

    // Each team that played has an artifact naming the event.
    for (const teamKey of ALL_TEAMS) {
      const put = r2.puts.filter((p) => p.key === artifactKey({ page: "team", teamKey, year: SEASON, algorithmId: "spr", version: PREMIER_TEST_VERSION })).at(-1);
      expect(put, `${teamKey}: no team artifact`).toBeDefined();
      const events = (JSON.parse(put!.body) as { events: { eventKey: string }[] }).events;
      expect(events.map((e) => e.eventKey), teamKey).toContain("2026promo");
    }

    // A team only on the schedule has played nothing, so it gets no write.
    for (const teamKey of UPCOMING_TEAMS) {
      const key = artifactKey({ page: "team", teamKey, year: SEASON, algorithmId: "spr", version: PREMIER_TEST_VERSION });
      expect(r2.puts.some((p) => p.key === key), `${teamKey} has not played and must not be written`).toBe(false);
    }

    // A thirteenth team appears, plays, and gets its own artifact.
    const second: TbaEventRecord = { ...first, etag: "etag-2", matches: [...first.matches, tbaMatch({ key: "2026promo_qm3", eventKey: "2026promo", matchNumber: 3, redTeams: ["frc13", "frc8", "frc9"], blueTeams: ["frc10", "frc11", "frc12"], redScore: 99, blueScore: 101, actualTimeSec: Math.floor(NOW_MS / 1000) - 30 })] };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026promo", second]])));
    await runTick(env(), { nowMs: NOW_MS + 60_000 });
    const rookieKey = artifactKey({ page: "team", teamKey: "frc13", year: SEASON, algorithmId: "spr", version: PREMIER_TEST_VERSION });
    const rookiePut = r2.puts.filter((p) => p.key === rookieKey).at(-1);
    expect(rookiePut, "frc13 played and got no team artifact").toBeDefined();
    expect((JSON.parse(rookiePut!.body) as { events: { eventKey: string }[] }).events.map((e) => e.eventKey)).toContain("2026promo");
  });

});

describe("liveAlgorithmTier — the three decided misconfiguration behaviors", () => {
  it("unset or empty defaults to spr and emits a structured live-tier-defaulted warn line", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    // An earlier spy on `console.warn` is never restored, so clear before counting.
    warnSpy.mockClear();
    try {
      expect(parseLiveAlgorithmIds(undefined)).toEqual([...DEFAULT_LIVE_ALGORITHM_IDS]);
      expect(parseLiveAlgorithmIds("")).toEqual([...DEFAULT_LIVE_ALGORITHM_IDS]);
      expect(parseLiveAlgorithmIds("  ,  ,")).toEqual([...DEFAULT_LIVE_ALGORITHM_IDS]);
      expect(warnSpy).toHaveBeenCalledTimes(3);
      for (const call of warnSpy.mock.calls) {
        const parsed = JSON.parse(call[0] as string) as { msg: string; ids: string[] };
        expect(parsed.msg).toBe("live-tier-defaulted");
        expect(parsed.ids).toEqual([...DEFAULT_LIVE_ALGORITHM_IDS]);
      }
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("an id not in PUBLISHED_ALGORITHM_IDS throws UnknownLiveAlgorithmIdError naming the accepted ids", () => {
    expect(() => parseLiveAlgorithmIds("sigma7")).toThrow(UnknownLiveAlgorithmIdError);
    expect(() => parseLiveAlgorithmIds("opr,sigma7")).toThrow(/sigma7/);
  });

  it("accepts the current premier id (spr) and rejects the retired premier id (bpr)", () => {
    expect(parseLiveAlgorithmIds("spr")).toEqual(["spr"]);
    expect(() => parseLiveAlgorithmIds("bpr")).toThrow(UnknownLiveAlgorithmIdError);
    expect(() => parseLiveAlgorithmIds("bpr")).toThrow(/bpr/);
  });

  it("the accepted-ids message lists all three published ids, joined from the imported constant", () => {
    let message = "";
    try {
      parseLiveAlgorithmIds("sigma7");
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("accepted: opr, epa, spr");
  });

  it("the retired pre-rename id (sigma1) is still rejected, not silently folded", () => {
    expect(() => parseLiveAlgorithmIds("sigma1")).toThrow(UnknownLiveAlgorithmIdError);
  });

  it("a live id absent from the algorithms manifest, leaving the filtered module map empty, throws EmptyLiveAlgorithmTierError", () => {
    const manifest = AlgorithmsManifestSchema.parse(JSON.parse(algorithmsManifest(["opr"]))); // manifest publishes ONLY opr
    expect(() => buildAlgorithmModules(manifest, ["spr"])).toThrow(EmptyLiveAlgorithmTierError);
  });
});

/** A silent fallthrough would fold live events with the wrong model. */
describe("buildAlgorithmModules — no silent Sigma1 fallthrough", () => {
  function manifestOf(ids: readonly string[]) {
    return {
      schemaVersion: 1,
      generation: "g",
      computedAt: "2026-09-08T00:00:00.000Z",
      algorithms: ids.map((id) => ({ id, version: "1.0.0+baseline", codeVersion: "1.0.0", paramSetName: "baseline" })),
    } as unknown as Parameters<typeof buildAlgorithmModules>[0];
  }

  it("builds a REAL BPR module for a spr live tier, not a Sigma1 module wearing BPR's id", () => {
    const modules = buildAlgorithmModules(manifestOf(["spr"]), ["spr"]);
    const module = modules.get("spr");
    expect(module).toBeDefined();
    expect(module).toBe(spr);
    expect(module!.id).toBe("spr");
  });

  it("throws on an id it does not recognise rather than constructing something plausible", () => {
    expect(() => buildAlgorithmModules(manifestOf(["mystery"]), ["mystery"])).toThrow(UnknownLiveAlgorithmIdError);
  });

  it("throws on the retired vpr id rather than building any module for it", () => {
    expect(() => buildAlgorithmModules(manifestOf(["vpr"]), ["vpr"])).toThrow(UnknownLiveAlgorithmIdError);
  });

  it("still builds opr, epa and spr as their own modules", () => {
    const modules = buildAlgorithmModules(manifestOf(["opr", "epa", "spr"]), ["opr", "epa", "spr"]);
    expect(modules.get("opr")).toBe(opr);
    expect(modules.get("epa")).toBe(epa);
    expect(modules.get("spr")?.id).toBe("spr");
  });
});
