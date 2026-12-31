/** Fixtures the `runTick` tests share: the env, the live windows manifest, TBA matches and a TBA fetch stub. */
import { vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../../src/env.js";
import type { FakeD1Database } from "./fakeD1.js";
import type { FakeR2Bucket } from "./fakeR2.js";
import { officialDataStubResponse } from "./officialDataStubs.js";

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
  actualTimeSec?: number;
  postResultTimeSec?: number;
  predictedTimeSec?: number;
  winningAlliance?: "red" | "blue" | "";
  videos?: readonly { type: string; key: string }[];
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
      red: { team_keys: f.redTeams ?? RED_TEAMS, surrogate_team_keys: [], dq_team_keys: [], score: f.redScore ?? null },
      blue: { team_keys: f.blueTeams ?? BLUE_TEAMS, surrogate_team_keys: [], dq_team_keys: [], score: f.blueScore ?? null },
    },
    ...(f.videos !== undefined ? { videos: f.videos } : {}),
    score_breakdown: null,
  };
}

export interface TbaEventRecord {
  matches: unknown[];
  etag: string;
  lastModified?: string;
  eventType: number;
  season: number;
}

const EMPTY = (status: number) => ({ status, ok: false, headers: new Map(), json: async () => ({}) });

/** A `fetch` that serves each event's matches (honouring `If-None-Match`) and its detail, and 304s its roster. */
export function makeTbaFetchStub(events: Map<string, TbaEventRecord>): ReturnType<typeof vi.fn> {
  return vi.fn(async (url: unknown, init?: { headers?: Record<string, string> }) => {
    const u = String(url);
    const quietOfficialData = officialDataStubResponse(u);
    if (quietOfficialData !== undefined) return quietOfficialData;

    const matchesMatch = /\/event\/([^/]+)\/matches$/.exec(u);
    if (matchesMatch) {
      const record = events.get(matchesMatch[1]!);
      if (!record) return EMPTY(404);
      const ifNoneMatch = init?.headers?.["If-None-Match"];
      if (ifNoneMatch && ifNoneMatch === record.etag) return EMPTY(304);
      return { status: 200, ok: true, headers: { get: (name: string) => (name === "etag" ? record.etag : name === "last-modified" ? (record.lastModified ?? null) : null) }, json: async () => record.matches };
    }

    const detailMatch = /\/event\/([^/]+)$/.exec(u);
    if (detailMatch) {
      const eventKey = detailMatch[1]!;
      const record = events.get(eventKey);
      if (!record) return EMPTY(404);
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ key: eventKey, name: eventKey, year: record.season, event_type: record.eventType, start_date: "2026-08-01" }) };
    }

    if (/\/event\/[^/]+\/teams\/simple$/.test(u)) return EMPTY(304);
    throw new Error(`unexpected TBA fetch URL in test stub: ${u}`);
  });
}
