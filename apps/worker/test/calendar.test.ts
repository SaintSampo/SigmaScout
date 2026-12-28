/**
 * The Worker's own event calendar (`src/calendar.ts`): the pure window plan, the
 * stub body against the publisher's, and whole runs against fakes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { artifactKey } from "../../../packages/harness/pageArtifacts.js";
import { DISTRICT_AWARDS_WATCH_MS, PROBE_WINDOW_LEAD_MS, PROBE_WINDOW_SPAN_MS, type LiveWindowEntry } from "../../../packages/harness/manifestSchemas.js";
import type { CorpusEvent } from "../../../packages/ingest/normalize.js";
import { planCalendar, refreshCalendar } from "../src/calendar.js";
import { ALGORITHMS_MANIFEST_KEY, LIVE_WINDOWS_MANIFEST_KEY } from "../src/liveWindows.js";
import type { Env } from "../src/env.js";

const NOW_MS = Date.parse("2026-03-01T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function event(eventKey: string, startDate: string, overrides: Partial<CorpusEvent & { tbaDistrictKey: string | null }> = {}): CorpusEvent & { tbaDistrictKey: string | null } {
  return { eventKey, year: 2026, eventType: 0, isOffseason: false, startDate, name: `${eventKey} name`, week: 1, country: "USA", stateProv: "CA", districtKey: null, tbaDistrictKey: null, ...overrides };
}

function probe(eventKey: string, startDate: string, overrides: Partial<LiveWindowEntry> = {}): LiveWindowEntry {
  const midnight = Date.parse(startDate);
  return { eventKey, season: 2026, startMs: midnight - PROBE_WINDOW_LEAD_MS, endMs: midnight + PROBE_WINDOW_SPAN_MS, inferred: true, districtKey: null, ...overrides };
}

describe("planCalendar", () => {
  it("adds a probe window for a listed event that has none, and nothing for one already over", () => {
    const plan = planCalendar([], [event("2026new", "2026-03-10"), event("2026old", "2026-02-01")], 2026, NOW_MS);
    expect(plan.added).toEqual(["2026new"]);
    expect(plan.windows).toEqual([probe("2026new", "2026-03-10")]);
  });

  it("moves a probe window whose event changed date and leaves an unchanged one alone", () => {
    const plan = planCalendar([probe("2026a", "2026-03-10"), probe("2026b", "2026-03-12")], [event("2026a", "2026-03-17"), event("2026b", "2026-03-12")], 2026, NOW_MS);
    expect(plan).toMatchObject({ added: [], moved: ["2026a"], removed: [], pruned: 0 });
    expect(plan.windows).toEqual([probe("2026a", "2026-03-17"), probe("2026b", "2026-03-12")]);
  });

  it("drops a probe window TBA no longer lists, but never a measured window or another season's", () => {
    const measured: LiveWindowEntry = { eventKey: "2026played", season: 2026, startMs: NOW_MS - DAY_MS, endMs: NOW_MS + DAY_MS, inferred: false, districtKey: null };
    const otherSeason = probe("2027future", "2027-03-01", { season: 2027 });
    const plan = planCalendar([probe("2026gone", "2026-03-10"), measured, otherSeason], [event("2026kept", "2026-03-20")], 2026, NOW_MS);
    expect(plan.removed).toEqual(["2026gone"]);
    expect(plan.windows.map((w) => w.eventKey)).toEqual(["2026kept", "2026played", "2027future"]);
  });

  it("prunes a closed window, keeps a closed district window through its awards watch, and does not add either back", () => {
    const closed = probe("2026closed", "2026-02-20");
    const districtClosed = probe("2026dist", "2026-02-25", { districtKey: "2026pnw", endMs: NOW_MS - DISTRICT_AWARDS_WATCH_MS + 1 });
    const districtGone = probe("2026distold", "2026-02-20", { districtKey: "2026pnw" });
    const listed = [event("2026closed", "2026-02-20"), event("2026dist", "2026-02-25"), event("2026distold", "2026-02-20")];
    const plan = planCalendar([closed, districtClosed, districtGone], listed, 2026, NOW_MS);
    expect(plan.pruned).toBe(2);
    expect(plan.added).toEqual([]);
    expect(plan.windows.map((w) => w.eventKey)).toEqual(["2026dist"]);
  });

  it("takes TBA's district key only when a current window already carries it", () => {
    const current = [probe("2026pnwa", "2026-03-05", { districtKey: "2026pnw" })];
    const listed = [event("2026pnwa", "2026-03-05"), event("2026pnwb", "2026-03-12", { tbaDistrictKey: "2026pnw" }), event("2026xyz", "2026-03-12", { tbaDistrictKey: "2026unbuilt" })];
    const plan = planCalendar(current, listed, 2026, NOW_MS);
    expect(plan.windows.find((w) => w.eventKey === "2026pnwb")!.districtKey).toBe("2026pnw");
    expect(plan.windows.find((w) => w.eventKey === "2026xyz")!.districtKey).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Whole runs
// ---------------------------------------------------------------------------

class FakeBucket {
  readonly store = new Map<string, { body: string; etag: string }>();
  puts: string[] = [];
  /** Runs once, just before the next manifest put lands: models a publish in between. */
  beforeManifestPut: (() => void) | undefined;
  #version = 0;

  seed(key: string, value: unknown): void {
    this.store.set(key, { body: JSON.stringify(value), etag: `etag-${++this.#version}` });
  }

  json(key: string): any {
    return JSON.parse(this.store.get(key)!.body);
  }

  async get(key: string): Promise<{ etag: string; text(): Promise<string> } | null> {
    const object = this.store.get(key);
    return object === undefined ? null : { etag: object.etag, text: async () => object.body };
  }

  async put(key: string, body: string, options?: { onlyIf?: { etagMatches?: string } }): Promise<object | null> {
    if (key === LIVE_WINDOWS_MANIFEST_KEY && this.beforeManifestPut !== undefined) {
      this.beforeManifestPut();
      this.beforeManifestPut = undefined;
    }
    const wanted = options?.onlyIf?.etagMatches;
    if (wanted !== undefined && this.store.get(key)?.etag !== wanted) return null;
    this.store.set(key, { body, etag: `etag-${++this.#version}` });
    this.puts.push(key);
    return {};
  }
}

const ALGORITHMS = [
  { id: "opr", version: "6.0.0+baseline", codeVersion: "6.0.0", paramSetName: "baseline" },
  { id: "spr", version: "12.0.0+baseline", codeVersion: "12.0.0", paramSetName: "baseline" },
];
const TIER_CUTS = { total: { cuts: [10, 20, 30] } };
const eventKeyOf = (eventKey: string, algorithm: { id: string; version: string }) => artifactKey({ page: "event", eventKey, algorithmId: algorithm.id, version: algorithm.version });
const listKeyOf = (algorithm: { id: string; version: string }) => artifactKey({ page: "events", year: 2026, algorithmId: algorithm.id, version: algorithm.version });

function listRow(eventKey: string, playedMatchCount: number) {
  return { eventKey, name: eventKey, eventType: 0, isOffseason: false, startDate: "2026-02-20", week: 0, teamCount: 0, matchCount: playedMatchCount, playedMatchCount, country: null, stateProv: null, districtKey: null };
}

/** A published 2026: one played event that carries tier cuts, one event already on the calendar. */
function publishedBucket(): FakeBucket {
  const bucket = new FakeBucket();
  bucket.seed(ALGORITHMS_MANIFEST_KEY, { schemaVersion: 1, generation: "gen-1", computedAt: "2026-02-01T00:00:00.000Z", algorithms: ALGORITHMS, stateSeason: 2026 });
  bucket.seed(LIVE_WINDOWS_MANIFEST_KEY, { schemaVersion: 1, generation: "gen-1", computedAt: "2026-02-01T00:00:00.000Z", windows: [probe("2026known", "2026-03-10")] });
  for (const algorithm of ALGORITHMS) {
    const preamble = { schemaVersion: 1, generation: "gen-1", computedAt: "2026-02-01T00:00:00.000Z", algorithmId: algorithm.id, algorithmVersion: algorithm.version };
    bucket.seed(listKeyOf(algorithm), { ...preamble, season: 2026, events: [listRow("2026played", 40), listRow("2026known", 0)] });
    bucket.seed(eventKeyOf("2026played", algorithm), { ...preamble, eventKey: "2026played", season: 2026, matches: [], upcoming: [], teams: [], tierCuts: TIER_CUTS });
  }
  return bucket;
}

function tbaEvent(key: string, startDate: string) {
  return { key, name: `${key} name`, year: 2026, event_type: 0, start_date: startDate, week: 2, country: "USA", state_prov: "WA", district: null };
}

function stubTba(events: unknown, status = 200): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) => {
      if (!String(url).endsWith("/events/2026")) throw new Error(`unexpected TBA URL: ${String(url)}`);
      return { status, ok: status === 200, headers: { get: () => null }, json: async () => events };
    })
  );
}

const envOf = (bucket: FakeBucket): Env => ({ DB: undefined as unknown, ARTIFACTS: bucket as unknown, TBA_API_KEY: "test-key", TBA_BASE_URL: "https://tba.example.invalid/api/v3", LIVE_ALGORITHM_IDS: "opr,spr" }) as Env;
const LISTED = [tbaEvent("2026played", "2026-02-20"), tbaEvent("2026known", "2026-03-10"), tbaEvent("2026new", "2026-03-19")];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("refreshCalendar", () => {
  it("gives a new event a window, a stub page per algorithm with the season's tier cuts, and an Events list row", async () => {
    const bucket = publishedBucket();
    stubTba(LISTED);
    vi.spyOn(console, "log").mockImplementation(() => {});

    const result = await refreshCalendar(envOf(bucket), { nowMs: NOW_MS });

    expect(result).toMatchObject({ season: 2026, added: ["2026new"], moved: [], removed: [], stubsWritten: 2, listRowsAdded: 2, manifestWritten: true });
    const manifest = bucket.json(LIVE_WINDOWS_MANIFEST_KEY);
    expect(manifest.generation).toBe("gen-1");
    expect(manifest.windows).toEqual([probe("2026known", "2026-03-10"), probe("2026new", "2026-03-19")]);
    for (const algorithm of ALGORITHMS) {
      expect(bucket.json(eventKeyOf("2026new", algorithm))).toMatchObject({ eventKey: "2026new", name: "2026new name", startDate: "2026-03-19", location: "WA, USA", week: 2, generation: "gen-1", matches: [], teams: [], tierCuts: TIER_CUTS });
      const list = bucket.json(listKeyOf(algorithm));
      expect(list.computedAt).toBe("2026-02-01T00:00:00.000Z");
      expect(list.events.map((row: { eventKey: string }) => row.eventKey)).toEqual(["2026played", "2026known", "2026new"]);
      expect(list.events[2]).toMatchObject({ name: "2026new name", startDate: "2026-03-19", stateProv: "WA", matchCount: 0, playedMatchCount: 0 });
    }
    // Stub pages land before the manifest that makes their event watchable.
    expect(bucket.puts.at(-1)).toBe(LIVE_WINDOWS_MANIFEST_KEY);
  });

  it("adds no Events list row for an event TBA still lists but that has no window", async () => {
    const bucket = publishedBucket();
    stubTba([...LISTED, tbaEvent("2026neverran", "2026-01-20")]);
    vi.spyOn(console, "log").mockImplementation(() => {});

    await refreshCalendar(envOf(bucket), { nowMs: NOW_MS });

    const rows = bucket.json(listKeyOf(ALGORITHMS[0]!)).events.map((row: { eventKey: string }) => row.eventKey);
    expect(rows).not.toContain("2026neverran");
  });

  it("writes nothing on a second run", async () => {
    const bucket = publishedBucket();
    stubTba(LISTED);
    vi.spyOn(console, "log").mockImplementation(() => {});
    await refreshCalendar(envOf(bucket), { nowMs: NOW_MS });
    bucket.puts = [];

    const result = await refreshCalendar(envOf(bucket), { nowMs: NOW_MS + 60 * 60 * 1000 });

    expect(result).toMatchObject({ added: [], stubsWritten: 0, listRowsAdded: 0, manifestWritten: false });
    expect(bucket.puts).toEqual([]);
  });

  it("never overwrites a page that is already there", async () => {
    const bucket = publishedBucket();
    const promoted = { schemaVersion: 1, generation: "gen-1", computedAt: "x", algorithmId: "spr", algorithmVersion: ALGORITHMS[1]!.version, eventKey: "2026new", season: 2026, name: "kept", matches: [], upcoming: [], teams: [] };
    bucket.seed(eventKeyOf("2026new", ALGORITHMS[1]!), promoted);
    stubTba(LISTED);
    vi.spyOn(console, "log").mockImplementation(() => {});

    const result = await refreshCalendar(envOf(bucket), { nowMs: NOW_MS });

    expect(result!.stubsWritten).toBe(1);
    expect(bucket.json(eventKeyOf("2026new", ALGORITHMS[1]!)).name).toBe("kept");
  });

  it("leaves the manifest alone when a publish replaced it mid-run", async () => {
    const bucket = publishedBucket();
    stubTba(LISTED);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const republished = { schemaVersion: 1, generation: "gen-2", computedAt: "2026-03-01T12:00:00.000Z", windows: [] };
    bucket.beforeManifestPut = () => bucket.seed(LIVE_WINDOWS_MANIFEST_KEY, republished);

    const result = await refreshCalendar(envOf(bucket), { nowMs: NOW_MS });

    expect(result!.manifestWritten).toBe(false);
    expect(bucket.json(LIVE_WINDOWS_MANIFEST_KEY)).toEqual(republished);
  });

  it.each([
    ["TBA fails", () => stubTba({}, 500)],
    ["TBA lists no events", () => stubTba([])],
  ])("writes nothing and does not throw when %s", async (_name, arrange) => {
    const bucket = publishedBucket();
    arrange();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await refreshCalendar(envOf(bucket), { nowMs: NOW_MS })).toBeUndefined();

    expect(bucket.puts).toEqual([]);
    expect(JSON.parse(errorSpy.mock.calls[0]![0] as string)).toMatchObject({ msg: "calendar", ok: false });
  });
});
