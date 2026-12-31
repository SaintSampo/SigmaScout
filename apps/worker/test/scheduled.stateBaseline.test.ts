/**
 * Quick task 260920-q75: the tick refuses to fold against stale D1 state, and
 * its match order agrees with the offline publisher's own total order.
 *
 * Drives `runTick` with injected fakes for D1/R2/KV and a stubbed `fetch` —
 * no network, no wrangler. Fakes are deliberately duplicated from
 * `scheduled.test.ts` rather than shared, following this directory's
 * established convention (see `scheduled.replay.test.ts`'s header for the
 * reasoning): independent fakes make a real divergence detectable rather than
 * tautological.
 *
 * Every bullet in this quick task's PLAN.md Task 1 `<behavior>` block has a
 * test below, in the same order the block lists them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { runTick } from "../src/scheduled.js";
import { LIVE_WINDOWS_MANIFEST_KEY, ALGORITHMS_MANIFEST_KEY } from "../src/liveWindows.js";
import { artifactKey, asOfIndexKey, asOfLogKey, asOfSeasonKey } from "../../../packages/harness/pageArtifacts.js";
import { spr } from "../../../packages/core/algorithms/spr.js";
import { TICK_META_EVENT_KEY } from "../../../packages/harness/stateBaseline.js";
import { seedStateBaselineMarkers } from "./support/stateBaseline.js";
import type { Env } from "../src/env.js";
import type { D1Database } from "@cloudflare/workers-types";
import { officialDataStubResponse } from "./support/officialDataStubs.js";
import { FakeD1Database } from "./support/fakeD1.js";
import { FakeR2Bucket } from "./support/fakeR2.js";

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

// THE FAKE KV BINDING IS GONE (quick task 260923-3w4): the Worker reads both
// manifests straight from R2, so every `makeEnv` below seeds them into the R2
// fake instead of into a second store that production never wrote to.

function makeEnv(manifests: Map<string, string>, d1: FakeD1Database, r2: FakeR2Bucket, liveAlgorithmIds = "spr"): Env {
  for (const [key, body] of manifests) r2.seed(key, body);
  return { DB: d1 as unknown as D1Database, ARTIFACTS: r2 as unknown, TBA_API_KEY: "test-key", TBA_BASE_URL: "https://tba.example.invalid/api/v3", LIVE_ALGORITHM_IDS: liveAlgorithmIds } as Env;
}

// ---------------------------------------------------------------------------
// Manifest / TBA fixtures
// ---------------------------------------------------------------------------

/** The one algorithms-manifest generation every fixture below publishes, unless a test deliberately wants a different one. */
const MANIFEST_GENERATION = "gen-1";
/** A generation that is deliberately NOT `MANIFEST_GENERATION` — a stale marker. */
const STALE_GENERATION = "gen-0";

interface WindowFixture {
  eventKey: string;
  season: number;
  startMs: number;
  endMs: number;
  inferred?: boolean;
}

function liveWindowsManifest(windows: readonly WindowFixture[]): string {
  return JSON.stringify({
    schemaVersion: 1,
    generation: MANIFEST_GENERATION,
    computedAt: "2026-08-22T00:00:00.000Z",
    windows: windows.map((w) => ({ ...w, inferred: w.inferred ?? false })),
  });
}

function algorithmsManifest(): string {
  return JSON.stringify({
    schemaVersion: 1,
    generation: MANIFEST_GENERATION,
    computedAt: "2026-08-22T00:00:00.000Z",
    algorithms: [{ id: "spr", version: spr.version, codeVersion: spr.version.split("+")[0]!, paramSetName: spr.version.split("+")[1] ?? "baseline" }],
  });
}

function makeManifests(windows: readonly WindowFixture[]): Map<string, string> {
  return new Map([
    [LIVE_WINDOWS_MANIFEST_KEY, liveWindowsManifest(windows)],
    [ALGORITHMS_MANIFEST_KEY, algorithmsManifest()],
  ]);
}

/** Seeds `d1` with a state-baseline marker for `spr` at `MANIFEST_GENERATION` — the healthy control-arm state every OTHER test file in this directory defaults to, opted into explicitly here. */
function seedHealthyMarker(d1: FakeD1Database): void {
  seedStateBaselineMarkers(d1.eventCursors, ["spr"], MANIFEST_GENERATION);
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
const NOW_SEC = Math.floor(NOW_MS / 1000);
const SEASON = 2026;
const EVENT_KEY = "2026casj";
const RED_TEAMS = ["frc1", "frc2", "frc3"];
const BLUE_TEAMS = ["frc4", "frc5", "frc6"];
const WINDOW: WindowFixture = { eventKey: EVENT_KEY, season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };
const PROBE_WINDOW: WindowFixture = { eventKey: "2026probe", season: SEASON, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000, inferred: true };

/** One played match plus one upcoming match at a different pair of teams — mirrors `scheduled.test.ts`'s identically-named helper. */
function twoMatchEventRecord(eventKey: string, etag: string): TbaEventRecord {
  return {
    etag,
    eventType: 0,
    season: SEASON,
    matches: [
      tbaMatch({ key: `${eventKey}_qm1`, eventKey, matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: NOW_SEC - 60 }),
      tbaMatch({ key: `${eventKey}_qm2`, eventKey, matchNumber: 2, redTeams: ["frc7", "frc8", "frc9"], blueTeams: ["frc10", "frc11", "frc12"], predictedTimeSec: NOW_SEC + 3600 }),
    ],
  };
}

/** Three played matches, all before `NOW_MS`, at the SAME roster — the fixture the cursor-anchor tests fold against. */
function threeMatchEventRecord(eventKey: string, etag: string): TbaEventRecord {
  return {
    etag,
    eventType: 0,
    season: SEASON,
    matches: [
      tbaMatch({ key: `${eventKey}_qm1`, eventKey, matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 100, blueScore: 50, actualTimeSec: NOW_SEC - 180 }),
      tbaMatch({ key: `${eventKey}_qm2`, eventKey, matchNumber: 2, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 90, blueScore: 60, actualTimeSec: NOW_SEC - 120 }),
      tbaMatch({ key: `${eventKey}_qm3`, eventKey, matchNumber: 3, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 80, blueScore: 70, actualTimeSec: NOW_SEC - 60 }),
    ],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests — one per `<behavior>` bullet, in PLAN.md order
// ---------------------------------------------------------------------------

describe("runTick — state-generation marker equals the manifest generation (control arm)", () => {
  it("behaves exactly as today: folds, one D1 batch, one R2 put, stateGenerationMismatch false", async () => {
    const manifests = makeManifests([WINDOW]);
    const d1 = new FakeD1Database({ seedMarkers: [] });
    seedHealthyMarker(d1);
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([[EVENT_KEY, twoMatchEventRecord(EVENT_KEY, "etag-1")]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);
    expect(result.stateGenerationMismatch).toBe(false);
    expect(d1.batchCallCount).toBe(1);
    const eventPutKey = artifactKey({ page: "event", eventKey: EVENT_KEY, algorithmId: "spr", version: spr.version });
    const teamsPutKey = artifactKey({ page: "teams", year: SEASON, algorithmId: "spr", version: spr.version });
    // Since quick task 260923-3w4 a tick that touched a team ALSO rebuilds
    // `teams/{year}`, every tick, instead of on a ten-minute interval — so the
    // Teams page is a cron minute behind rather than up to ten.
    //
    // Since quick task 260923-3w6 each touched team gets its own artifact too, so
    // the write set is enumerated as the three fixed keys PLUS one per team rather
    // than as a closed list.
    const teamPutKeys = [...RED_TEAMS, ...BLUE_TEAMS].map((teamKey) => artifactKey({ page: "team", teamKey, year: SEASON, algorithmId: "spr", version: spr.version }));
    // Since quick task 261005-5g0 an SPR fold also writes the event's as-of INDEX
    // and LOG and the season's as-of object, each named here.
    const asOfParams = { algorithmId: "spr", version: spr.version };
    const asOfPutKeys = [asOfIndexKey({ eventKey: EVENT_KEY, ...asOfParams }), asOfLogKey({ eventKey: EVENT_KEY, ...asOfParams }), asOfSeasonKey({ season: SEASON, ...asOfParams })];
    expect(r2.puts.map((p) => p.key).sort()).toEqual([eventPutKey, teamsPutKey, ...teamPutKeys, ...asOfPutKeys].sort());
  });
});

describe("runTick — state-generation marker differs from the manifest generation", () => {
  it("zero D1 batches, zero R2 puts, no cursor write, no global rebuild, no tick-meta write, stateGenerationMismatch true, one console.warn line", async () => {
    const manifests = makeManifests([WINDOW]);
    const d1 = new FakeD1Database({ seedMarkers: [] });
    seedStateBaselineMarkers(d1.eventCursors, ["spr"], STALE_GENERATION);
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([[EVENT_KEY, twoMatchEventRecord(EVENT_KEY, "etag-1")]])));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // "no global rebuild ran" is a genuine assertion about the mismatch return:
    // the mismatch returns BEFORE the rebuild call, which quick task 260923-3w4
    // made unconditional, so there is no interval left for it to hide behind.
    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result).toMatchObject({
      eventsConsidered: 0,
      eventsAdvanced: 0,
      eventsPromoted: 0,
      globalRebuildRan: false,
      stateGenerationMismatch: true,
    });
    expect(d1.batchCallCount).toBe(0);
    expect(r2.putCallCount).toBe(0);
    // The cursor for the live event was never touched, and the tick-meta
    // sentinel was never written.
    expect(d1.eventCursors.has(EVENT_KEY)).toBe(false);
    expect(d1.eventCursors.has(TICK_META_EVENT_KEY)).toBe(false);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(warnSpy.mock.calls[0]![0] as string) as { msg: string; manifestGeneration: string; markers: Record<string, string | null> };
    expect(logged.msg).toBe("state-generation-mismatch");
    expect(logged.manifestGeneration).toBe(MANIFEST_GENERATION);
    expect(logged.markers).toEqual({ spr: STALE_GENERATION });
  });
});

describe("runTick — state-generation marker row absent entirely (today's live D1 bootstrap state)", () => {
  it("identical to the mismatch case: stateGenerationMismatch true, zero D1 batches, zero R2 puts", async () => {
    const manifests = makeManifests([WINDOW]);
    const d1 = new FakeD1Database({ seedMarkers: [] }); // no marker seeded at all
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([[EVENT_KEY, twoMatchEventRecord(EVENT_KEY, "etag-1")]])));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.stateGenerationMismatch).toBe(true);
    expect(result.eventsAdvanced).toBe(0);
    expect(d1.batchCallCount).toBe(0);
    expect(r2.putCallCount).toBe(0);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(warnSpy.mock.calls[0]![0] as string) as { markers: Record<string, string | null> };
    // Absent renders as `null`, never `undefined` (which JSON.stringify would drop).
    expect(logged.markers).toEqual({ spr: null });
  });
});

describe("runTick — probes still run under a mismatch", () => {
  it("eventsProbed above zero, eventsPromoted zero, and a promoted event is NOT folded", async () => {
    const manifests = makeManifests([PROBE_WINDOW]);
    const d1 = new FakeD1Database({ seedMarkers: [] }); // no marker: every tick this tick would attempt is a mismatch
    const r2 = new FakeR2Bucket();
    const record = twoMatchEventRecord("2026probe", "probe-etag-1");
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([["2026probe", record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsProbed).toBe(1);
    expect(result.eventsPromoted).toBe(0);
    expect(result.stateGenerationMismatch).toBe(true);
    // The probe's own poll happened (that is what "still run" means) but the
    // promoted event was never fed into processEvent: no fold, no put.
    expect(r2.putCallCount).toBe(0);
    expect(d1.batchCallCount).toBe(0);
  });
});

describe("runTick — cursor ahead of nothing (a seeded cursor at the offline run's last match)", () => {
  it("exactly the matches after the cursor reach update(), no more and no fewer", async () => {
    const manifests = makeManifests([WINDOW]);
    const d1 = new FakeD1Database({ seedMarkers: [] });
    seedHealthyMarker(d1);
    // The offline run's own last folded match was qm1; TBA now reports qm1
    // (already folded) plus two more (qm2, qm3).
    d1.eventCursors.set(EVENT_KEY, { event_key: EVENT_KEY, tba_etag: null, last_folded_match_key: `${EVENT_KEY}_qm1`, last_polled_at: null, last_advanced_at: null });
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([[EVENT_KEY, threeMatchEventRecord(EVENT_KEY, "etag-1")]])));
    const updateSpy = vi.spyOn(spr, "update");

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(updateSpy).toHaveBeenCalledTimes(2);
    const foldedKeys = updateSpy.mock.calls.map((call) => (call[1] as { matchKey: string }).matchKey);
    expect(foldedKeys).toEqual([`${EVENT_KEY}_qm2`, `${EVENT_KEY}_qm3`]);
    expect(d1.eventCursors.get(EVENT_KEY)?.last_folded_match_key).toBe(`${EVENT_KEY}_qm3`);
  });
});

describe("runTick — cursor equal to what state already contains (the incident's other direction)", () => {
  it("folds nothing and issues no D1 batch, where the same fixture with a null cursor would refold every match", async () => {
    const manifests = makeManifests([WINDOW]);
    const record = threeMatchEventRecord(EVENT_KEY, "etag-1");

    // Arm 1: cursor already at the last match.
    const seededD1 = new FakeD1Database({ seedMarkers: [] });
    seedHealthyMarker(seededD1);
    seededD1.eventCursors.set(EVENT_KEY, { event_key: EVENT_KEY, tba_etag: null, last_folded_match_key: `${EVENT_KEY}_qm3`, last_polled_at: null, last_advanced_at: null });
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([[EVENT_KEY, record]])));
    const seededUpdateSpy = vi.spyOn(spr, "update");
    const seededResult = await runTick(makeEnv(manifests, seededD1, new FakeR2Bucket()), { nowMs: NOW_MS });
    expect(seededResult.eventsAdvanced).toBe(0);
    expect(seededD1.batchCallCount).toBe(0);
    expect(seededUpdateSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    seededUpdateSpy.mockRestore();

    // Arm 2 (contrast): the identical fixture, no cursor at all — refolds everything.
    const nullCursorD1 = new FakeD1Database({ seedMarkers: [] });
    seedHealthyMarker(nullCursorD1);
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([[EVENT_KEY, record]])));
    const nullCursorUpdateSpy = vi.spyOn(spr, "update");
    const nullCursorResult = await runTick(makeEnv(makeManifests([WINDOW]), nullCursorD1, new FakeR2Bucket()), { nowMs: NOW_MS });
    expect(nullCursorResult.eventsAdvanced).toBe(1);
    expect(nullCursorUpdateSpy).toHaveBeenCalledTimes(3);
  });
});

describe("runTick — two played matches tied on sortTime", () => {
  it("the Worker's ordered match list follows the corpus ORDER BY chain (comp level, set number, match number), never TBA's array order", async () => {
    const manifests = makeManifests([WINDOW]);
    const d1 = new FakeD1Database({ seedMarkers: [] });
    seedHealthyMarker(d1);
    const r2 = new FakeR2Bucket();
    const tiedSec = NOW_SEC - 60;
    // TBA's array lists matchNumber 2 BEFORE matchNumber 1, both at the exact
    // same actual_time (a genuine tie). A stable sort on sortTime alone would
    // keep this array order and fold matchNumber 2 last; the corpus's own
    // total order (matchNumber ascending, once sortTime and comp level tie)
    // folds matchNumber 1 first and matchNumber 2 last regardless — the
    // SAME answer here, which is the point: the assertion below only
    // distinguishes the two if the fixture is read correctly, so it is
    // pinned by explicit reasoning, not by accident.
    const record: TbaEventRecord = {
      etag: "tie-etag",
      eventType: 0,
      season: SEASON,
      matches: [
        tbaMatch({ key: `${EVENT_KEY}_qm2`, eventKey: EVENT_KEY, matchNumber: 2, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 90, blueScore: 60, actualTimeSec: tiedSec }),
        tbaMatch({ key: `${EVENT_KEY}_qm1`, eventKey: EVENT_KEY, matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 100, blueScore: 50, actualTimeSec: tiedSec }),
      ],
    };
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([[EVENT_KEY, record]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    // The corpus's own total order (matchNumber ascending on a tie) says the
    // LAST folded match is matchNumber 2, regardless of TBA's array position.
    expect(d1.eventCursors.get(EVENT_KEY)?.last_folded_match_key).toBe(`${EVENT_KEY}_qm2`);
  });
});

describe("runTick — the nothing-live tick and the probe-only tick issue the same number of D1 statements as before this task", () => {
  it("the nothing-live tick makes zero D1 calls", async () => {
    const manifests = makeManifests([]);
    const d1 = new FakeD1Database({ seedMarkers: [] });
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", vi.fn());

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.stateGenerationMismatch).toBe(false);
    expect(d1.selectCallCount).toBe(0);
    expect(d1.batchCallCount).toBe(0);
  });

  it("a probe-only tick that sees a 304 makes exactly TWO cursor reads — runProbes' own and the roster pass's — and no D1 write", async () => {
    const manifests = makeManifests([PROBE_WINDOW]);
    const d1 = new FakeD1Database({ seedMarkers: [] });
    const r2 = new FakeR2Bucket();
    const fetchMock = vi.fn(async () => ({ status: 304, ok: false, headers: new Map(), json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result).toMatchObject({ eventsProbed: 1, eventsPromoted: 0, stateGenerationMismatch: false });
    // TWO reads, each named: `eventPreflight`'s own cursor read (pre-existing,
    // unrelated to this task's `readTickState`) and the roster pass's ONE
    // multi-key `readEventCursors` over every open window (quick task
    // 260925-uy5). Never the tick-meta/baseline read — a probe-only tick whose
    // roster poll 304s still returns before that, which is what keeps
    // `r2.putCallCount` at zero below.
    expect(d1.selectCallCount).toBe(2);
    expect(d1.batchCallCount).toBe(0);
    expect(r2.putCallCount).toBe(0);
  });
});

describe("runTick — an event of another season than the state in D1", () => {
  const NEXT_SEASON_KEY = "2027casj";
  const NEXT_SEASON_WINDOW: WindowFixture = { eventKey: NEXT_SEASON_KEY, season: 2027, startMs: NOW_MS - 3_600_000, endMs: NOW_MS + 3_600_000 };

  it("is refused and logged, with no state write and no put, while an event of the state's season still folds", async () => {
    const manifests = makeManifests([WINDOW, NEXT_SEASON_WINDOW]);
    const d1 = new FakeD1Database({ seedMarkers: [] });
    seedHealthyMarker(d1);
    const r2 = new FakeR2Bucket();
    vi.stubGlobal(
      "fetch",
      makeTbaFetchStub(
        new Map([
          [EVENT_KEY, twoMatchEventRecord(EVENT_KEY, "etag-1")],
          [NEXT_SEASON_KEY, twoMatchEventRecord(NEXT_SEASON_KEY, "etag-2")],
        ])
      )
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(1);
    expect(d1.eventCursors.has(EVENT_KEY)).toBe(true);
    expect(d1.eventCursors.has(NEXT_SEASON_KEY)).toBe(false);
    expect(r2.puts.filter((p) => p.key.includes(NEXT_SEASON_KEY) || p.key.includes("2027"))).toEqual([]);
    const refused = errorSpy.mock.calls.map((call) => JSON.parse(call[0] as string) as { msg: string }).filter((line) => line.msg === "state-season-mismatch");
    expect(refused).toEqual([{ msg: "state-season-mismatch", eventKey: NEXT_SEASON_KEY, eventSeason: 2027, stateSeason: 2026 }]);
  });

  it("folds once the manifest says the state belongs to that season", async () => {
    const manifests = makeManifests([NEXT_SEASON_WINDOW]);
    manifests.set(ALGORITHMS_MANIFEST_KEY, JSON.stringify({ ...JSON.parse(algorithmsManifest()), stateSeason: 2027 }));
    const d1 = new FakeD1Database({ seedMarkers: [] });
    seedHealthyMarker(d1);
    const r2 = new FakeR2Bucket();
    vi.stubGlobal("fetch", makeTbaFetchStub(new Map([[NEXT_SEASON_KEY, twoMatchEventRecord(NEXT_SEASON_KEY, "etag-1")]])));

    const result = await runTick(makeEnv(manifests, d1, r2), { nowMs: NOW_MS });

    expect(result.eventsAdvanced).toBe(1);
    expect(result.eventsFailed).toBe(0);
  });
});
