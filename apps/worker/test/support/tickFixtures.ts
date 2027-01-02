/** Fixtures the `runTick` tests share: the clock, the env, the two manifests, TBA matches and a TBA fetch stub. */
import { vi, type Mock } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../../src/env.js";
import { LIVE_WINDOWS_MANIFEST_KEY, ALGORITHMS_MANIFEST_KEY } from "../../src/liveWindows.js";
import type { FakeD1Database } from "./fakeD1.js";
import type { FakeR2Bucket } from "./fakeR2.js";
import { officialDataStubResponse } from "./officialDataStubs.js";

export const SEASON = 2026;
/** The tick's clock, unless a file needs another minute of the hour. */
export const NOW_MS = Date.parse("2026-08-22T12:00:00.000Z");
export const RED_TEAMS = ["frc1", "frc2", "frc3"];
export const BLUE_TEAMS = ["frc4", "frc5", "frc6"];

/** Seeds the manifests into R2 and returns an env over the two fakes. */
export function tickEnv(manifests: Map<string, string>, d1: FakeD1Database, r2: FakeR2Bucket, liveAlgorithmIds: string | undefined): Env {
  for (const [key, body] of manifests) r2.seed(key, body);
  return { DB: d1 as unknown as D1Database, ARTIFACTS: r2 as unknown, TBA_API_KEY: "test-key", TBA_BASE_URL: "https://tba.example.invalid/api/v3", LIVE_ALGORITHM_IDS: liveAlgorithmIds } as Env;
}

export interface WindowFixture {
  eventKey: string;
  season: number;
  startMs: number;
  endMs: number;
  inferred?: boolean;
  districtKey?: string | null;
}

/** A window open from an hour before `nowMs` to an hour after. */
export function openWindow(eventKey: string, extra: Partial<WindowFixture> = {}, nowMs: number = NOW_MS): WindowFixture {
  return { eventKey, season: SEASON, startMs: nowMs - 3_600_000, endMs: nowMs + 3_600_000, ...extra };
}

export function liveWindowsManifest(windows: readonly WindowFixture[]): string {
  return JSON.stringify({
    schemaVersion: 1,
    generation: "gen-1",
    computedAt: "2026-08-22T00:00:00.000Z",
    windows: windows.map((w) => ({
      eventKey: w.eventKey,
      season: w.season,
      startMs: w.startMs,
      endMs: w.endMs,
      inferred: w.inferred ?? false,
      ...(w.districtKey === undefined ? {} : { districtKey: w.districtKey }),
    })),
  });
}

/** An algorithm as the manifest names it. A module (`opr`, `spr`) fits; so does a literal, because the tick builds its keys from the live modules and never from these versions. */
export interface ManifestAlgorithm {
  readonly id: string;
  readonly version: string;
}

/** All three algorithms, at versions that are deliberately not the modules' own: a tick that keyed an artifact by the manifest would write where no test reads. */
export const THREE_ALGORITHMS: readonly ManifestAlgorithm[] = [
  { id: "opr", version: "3.0.0+baseline" },
  { id: "epa", version: "1.0.0+baseline" },
  { id: "spr", version: "2.0.0+test" },
];

export function algorithmsManifest(algorithms: readonly ManifestAlgorithm[], generation = "gen-1"): string {
  return JSON.stringify({
    schemaVersion: 1,
    generation,
    computedAt: "2026-08-22T00:00:00.000Z",
    algorithms: algorithms.map(({ id, version }) => ({ id, version, codeVersion: version.split("+")[0]!, paramSetName: version.split("+")[1] ?? "baseline" })),
  });
}

/** Both manifests, keyed as the Worker reads them from R2. */
export function tickManifests(windows: readonly WindowFixture[], algorithms: readonly ManifestAlgorithm[], generation?: string): Map<string, string> {
  return new Map([
    [LIVE_WINDOWS_MANIFEST_KEY, liveWindowsManifest(windows)],
    [ALGORITHMS_MANIFEST_KEY, algorithmsManifest(algorithms, generation)],
  ]);
}

export interface TbaMatchFixture {
  key: string;
  eventKey: string;
  compLevel?: "qm" | "sf" | "f";
  setNumber?: number;
  matchNumber: number;
  redTeams?: readonly string[];
  blueTeams?: readonly string[];
  redScore?: number | null;
  blueScore?: number | null;
  redDqs?: readonly string[];
  blueDqs?: readonly string[];
  actualTimeSec?: number;
  postResultTimeSec?: number;
  predictedTimeSec?: number;
  winningAlliance?: "red" | "blue" | "";
  videos?: readonly { type: string; key: string }[];
  scoreBreakdown?: unknown;
}

/** A match in TBA's wire shape. Played when both scores are given. */
export function tbaMatch(f: TbaMatchFixture): unknown {
  const played = f.redScore != null && f.blueScore != null;
  return {
    key: f.key,
    event_key: f.eventKey,
    comp_level: f.compLevel ?? "qm",
    set_number: f.setNumber ?? 1,
    match_number: f.matchNumber,
    time: null,
    predicted_time: f.predictedTimeSec ?? null,
    actual_time: f.actualTimeSec ?? null,
    ...(f.postResultTimeSec !== undefined ? { post_result_time: f.postResultTimeSec } : {}),
    winning_alliance: f.winningAlliance ?? (played ? (f.redScore! > f.blueScore! ? "red" : f.blueScore! > f.redScore! ? "blue" : "") : ""),
    alliances: {
      red: { team_keys: f.redTeams ?? RED_TEAMS, surrogate_team_keys: [], dq_team_keys: f.redDqs ?? [], score: f.redScore ?? null },
      blue: { team_keys: f.blueTeams ?? BLUE_TEAMS, surrogate_team_keys: [], dq_team_keys: f.blueDqs ?? [], score: f.blueScore ?? null },
    },
    ...(f.videos !== undefined ? { videos: f.videos } : {}),
    score_breakdown: f.scoreBreakdown ?? null,
  };
}

export interface TbaEventRecord {
  matches: unknown[];
  etag: string;
  lastModified?: string;
  eventType: number;
  season: number;
  /** Answer the matches poll with a 200 even when the request's ETag matches. */
  alwaysFresh?: boolean;
}

/** One played match and one upcoming match at a different pair of alliances, so the event is not complete and only the first six teams are touched. */
export function twoMatchEventRecord(eventKey: string, etag: string, nowMs: number = NOW_MS): TbaEventRecord {
  const nowSec = Math.floor(nowMs / 1000);
  return {
    etag,
    eventType: 0,
    season: SEASON,
    matches: [
      tbaMatch({ key: `${eventKey}_qm1`, eventKey, matchNumber: 1, redTeams: RED_TEAMS, blueTeams: BLUE_TEAMS, redScore: 120, blueScore: 95, actualTimeSec: nowSec - 60 }),
      tbaMatch({ key: `${eventKey}_qm2`, eventKey, matchNumber: 2, redTeams: ["frc7", "frc8", "frc9"], blueTeams: ["frc10", "frc11", "frc12"], predictedTimeSec: nowSec + 3600 }),
    ],
  };
}

export type TbaFetch = (url: unknown, init?: { headers?: Record<string, string> }) => Promise<unknown>;

/** A response with this status and no body, which is how TBA answers a 304 and how a stub models a failure. */
export function emptyResponse(status: number) {
  return { status, ok: false, headers: new Map(), json: async () => ({}) };
}

/**
 * A `fetch` that serves each event's matches (honouring `If-None-Match`) and its detail, and 304s its roster.
 * Pass a function in place of the map when the answer changes between ticks.
 */
export function makeTbaFetchStub(events: Map<string, TbaEventRecord> | ((eventKey: string) => TbaEventRecord | undefined)): Mock<TbaFetch> {
  const recordOf = typeof events === "function" ? events : (eventKey: string) => events.get(eventKey);
  return vi.fn<TbaFetch>(async (url, init) => {
    const u = String(url);
    const quietOfficialData = officialDataStubResponse(u);
    if (quietOfficialData !== undefined) return quietOfficialData;

    const matchesMatch = /\/event\/([^/]+)\/matches$/.exec(u);
    if (matchesMatch) {
      const record = recordOf(matchesMatch[1]!);
      if (!record) return emptyResponse(404);
      const ifNoneMatch = init?.headers?.["If-None-Match"];
      if (ifNoneMatch && ifNoneMatch === record.etag && record.alwaysFresh !== true) return emptyResponse(304);
      return { status: 200, ok: true, headers: { get: (name: string) => (name === "etag" ? record.etag : name === "last-modified" ? (record.lastModified ?? null) : null) }, json: async () => record.matches };
    }

    const detailMatch = /\/event\/([^/]+)$/.exec(u);
    if (detailMatch) {
      const eventKey = detailMatch[1]!;
      const record = recordOf(eventKey);
      if (!record) return emptyResponse(404);
      // `name` is required by `tbaEventSchema`; without it the detail parse fails and the event type degrades to -1.
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ key: eventKey, name: eventKey, year: record.season, event_type: record.eventType, start_date: "2026-08-01" }) };
    }

    if (/\/event\/[^/]+\/teams\/simple$/.test(u)) return emptyResponse(304);
    throw new Error(`unexpected TBA fetch URL in test stub: ${u}`);
  });
}
