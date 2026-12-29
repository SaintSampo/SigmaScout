/**
 * The roster-only season path (quick task 261024-lfa): a season the site lists for its events and
 * rosters before its game rules exist (2027 until January 2027). End to end on a temp corpus with one
 * played 2026 regional and two 2027 events, one with a registered roster and one without.
 *
 *   - No algorithm carries state into the roster-only season (EPA's carry would throw at
 *     `componentMapForSeason(2027)`).
 *   - It publishes, per algorithm, one events list, a teams list of the signed up teams, one event
 *     artifact per event and one team page per signed up team, each rated from the last game season.
 *   - It publishes one roster file per district and the districts index, with no points.
 *   - It publishes no compare file, presim sidecar or as-of object.
 *   - The D1 seed stays the last game season's state, and no live window names a roster-only season.
 *   - A run made only of roster-only seasons writes no manifest and no seed.
 *   - A roster-only season with a played match refuses the publish before anything uploads.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openCorpus, upsertDistrict, upsertDistrictRanking, upsertEvent, upsertEventTeam, upsertMatch, upsertTeam, type Corpus } from "../corpus/db.js";
import type { CorpusEvent, CorpusMatch } from "../ingest/normalize.js";
import type { AlgorithmModule } from "../core/algorithms/types.js";
import { opr } from "../core/algorithms/opr.js";
import { epa } from "../core/algorithms/epa.js";
import { spr } from "../core/algorithms/spr.js";
import { BREAKDOWN_REGISTERED_SEASONS, componentMapForSeason } from "../core/algorithms/breakdown/index.js";
import { parseSeasonsRange, publishSeasons, type PublishSeasonsOptions } from "./publish.js";
import { buildLiveWindowsManifest } from "./manifests.js";
import { isRosterOnlySeason, NEWEST_GAME_SEASON, selectRosterOnlySeasons } from "./rosterOnlySeason.js";
import { DistrictRosterArtifactSchema, DistrictsIndexArtifactSchema, TeamSeasonArtifactSchema, TeamsArtifactSchema } from "./pageArtifacts.js";
import type { StateRow } from "./stateSnapshot.js";

vi.mock("./r2Client.js", () => ({
  putObject: vi.fn(async () => undefined),
  getObject: vi.fn(async () => ""),
}));
import { putObject } from "./r2Client.js";
const capturedSeedRows = vi.hoisted(() => new Map<string, readonly unknown[]>());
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
import { emitCursorSeedSql, emitSeedSql } from "./seedSql.js";

const COMPUTED_AT = "2026-10-24T00:00:00.000Z";
const TEAMS_2026 = ["frc1", "frc2", "frc3", "frc4", "frc5", "frc6", "frc7", "frc8", "frc9"];
/** Inserted out of number order, and chosen so a string sort (118, 1678, 254, 33) differs from a numeric one. */
const ROSTER_2027 = ["frc254", "frc1678", "frc33", "frc118"];
const ROSTER_2027_BY_NUMBER = ["frc33", "frc118", "frc254", "frc1678"];

function event(eventKey: string, year: number, startDate: string, overrides: Partial<CorpusEvent> = {}): CorpusEvent {
  return {
    eventKey,
    year,
    eventType: 0,
    isOffseason: false,
    startDate,
    name: `${eventKey} name`,
    week: 1,
    country: null,
    stateProv: null,
    districtKey: null,
    ...overrides,
  };
}

function match(eventKey: string, i: number, sortTime: number, red: string[], blue: string[], redScore: number, blueScore: number): CorpusMatch {
  return {
    matchKey: `${eventKey}_qm${i + 1}`,
    eventKey,
    compLevel: "qm",
    matchNumber: i + 1,
    setNumber: 1,
    sortTime,
    redTeams: red,
    blueTeams: blue,
    redSurrogates: [],
    blueSurrogates: [],
    redDqs: [],
    blueDqs: [],
    winner: redScore > blueScore ? "red" : redScore < blueScore ? "blue" : "tie",
    winnerImputed: false,
    redScore,
    blueScore,
    redRpEarned: null,
    blueRpEarned: null,
    hasScoreBreakdown: false,
    scoreBreakdownRaw: null,
    videoKey: null,
  };
}

/** One 2026 regional: a deterministic round-robin of 12 played qualification matches over nine teams. */
function seed2026(db: Corpus): void {
  upsertEvent(db, event("2026test", 2026, "2026-03-01"));
  const start = Date.parse("2026-03-01T15:00:00Z");
  for (let i = 0; i < 12; i++) {
    const pick = (k: number): string => TEAMS_2026[(i * 4 + k * 2 + (i % 3)) % TEAMS_2026.length]!;
    const red = [pick(0), pick(1), pick(2)];
    const blue = TEAMS_2026.filter((t) => !red.includes(t)).slice(i % 4, (i % 4) + 3);
    const strength = (team: string): number => Number(team.slice(3)) * 9 + ((i * 13 + 2026) % 17);
    upsertMatch(
      db,
      match("2026test", i, start + i * 1_000, red, blue, red.reduce((s, t) => s + strength(t), 0), blue.reduce((s, t) => s + strength(t), 0))
    );
  }
}

/** Two 2027 events with no matches: a regional with a registered roster (plus a demo key) and a DCMP with none. */
function seed2027(db: Corpus): void {
  upsertEvent(db, event("2027abca", 2027, "2027-03-05", { name: "Alberta Regional", week: 0 }));
  upsertEvent(db, event("2027micmp", 2027, "2027-04-01", { name: "Michigan Championship", eventType: 2, week: 5, districtKey: "fim" }));
  const nicknames: Record<string, string> = { frc254: "The Cheesy Poofs", frc1678: "Citrus Circuits", frc33: "Killer Bees", frc118: "Robonauts" };
  for (const teamKey of ROSTER_2027) {
    upsertTeam(db, { teamKey, teamNumber: Number(teamKey.slice(3)), nickname: nicknames[teamKey]!, rookieYear: null });
    upsertEventTeam(db, { eventKey: "2027abca", teamKey, fetchedAt: COMPUTED_AT });
  }
  upsertEventTeam(db, { eventKey: "2027abca", teamKey: "frc9999", fetchedAt: COMPUTED_AT });
}

const ALGORITHMS: readonly AlgorithmModule<any>[] = [opr, epa, spr];

function baseOptions(overrides: Partial<PublishSeasonsOptions> = {}): PublishSeasonsOptions {
  return {
    seasons: [2026, 2027],
    algorithms: ALGORITHMS,
    bucket: "roster-only-test-never-uploaded",
    generation: "roster-only-test",
    computedAt: COMPUTED_AT,
    // Keeps 2026 fast and makes 2027 presim-eligible, so "no 2027 sidecar" is a real assertion.
    preScheduleFromSeason: 2027,
    ...overrides,
  };
}

function putKeys(): string[] {
  return vi.mocked(putObject).mock.calls.map((call) => call[1] as string);
}

describe("publishSeasons roster-only season", () => {
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    vi.mocked(putObject).mockClear();
    vi.mocked(emitSeedSql).mockClear();
    vi.mocked(emitCursorSeedSql).mockClear();
    capturedSeedRows.clear();
    capturedCursorSeedCalls.length = 0;
    dir = mkdtempSync(join(tmpdir(), "sigmascout-roster-only-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    seed2026(db);
    seed2027(db);
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("carries no algorithm state into the roster-only season", async () => {
    const carrySpy = vi.fn(epa.carrySeason!);
    const epaSpy: AlgorithmModule<any> = { ...epa, carrySeason: carrySpy };
    await publishSeasons(db, baseOptions({ algorithms: [opr, epaSpy, spr], dryRun: true, skipState: true }));
    expect(carrySpy).not.toHaveBeenCalled();
  });

  it("publishes per algorithm a 2027 events list, a teams list of the signed up teams and a roster event page per event", async () => {
    const bodies = new Map<string, string>();
    await publishSeasons(
      db,
      baseOptions({
        dryRun: true,
        skipState: true,
        artifactSink: (_kind, key, body) => {
          bodies.set(key, body);
        },
      })
    );
    for (const algorithm of ALGORITHMS) {
      const stamp = `${algorithm.id}@${algorithm.version}`;
      const eventsBody = bodies.get(`v1/events/2027/${stamp}.json`);
      expect(eventsBody, `events list for ${stamp}`).toBeDefined();
      const events = JSON.parse(eventsBody!).events as Record<string, unknown>[];
      expect(events.map((e) => e.eventKey)).toEqual(["2027abca", "2027micmp"]);
      const abca = events[0]!;
      const micmp = events[1]!;
      expect(abca).toMatchObject({ name: "Alberta Regional", week: 0, startDate: "2027-03-05", districtKey: null, teamCount: 4, matchCount: 0, playedMatchCount: 0 });
      expect(micmp).toMatchObject({ name: "Michigan Championship", week: 5, startDate: "2027-04-01", districtKey: "fim", teamCount: 0, matchCount: 0, playedMatchCount: 0 });

      const abcaBody = bodies.get(`v1/event/2027abca/${stamp}.json`);
      expect(abcaBody, `2027abca event page for ${stamp}`).toBeDefined();
      const abcaPage = JSON.parse(abcaBody!) as { teams: { teamKey: string; teamNumber: number; nickname: string; metrics: object }[]; matches: unknown[]; upcoming: unknown[]; name: string };
      expect(abcaPage.teams.map((t) => t.teamKey)).toEqual(ROSTER_2027_BY_NUMBER);
      expect(abcaPage.teams.map((t) => t.teamNumber)).toEqual([33, 118, 254, 1678]);
      expect(abcaPage.teams.find((t) => t.teamKey === "frc254")!.nickname).toBe("The Cheesy Poofs");
      for (const t of abcaPage.teams) expect(t.metrics).toEqual({});
      expect(abcaPage.matches).toEqual([]);
      expect(abcaPage.upcoming).toEqual([]);
      expect(abcaPage.name).toBe("Alberta Regional");

      const micmpBody = bodies.get(`v1/event/2027micmp/${stamp}.json`);
      expect(micmpBody, `2027micmp event page for ${stamp}`).toBeDefined();
      expect(JSON.parse(micmpBody!).teams).toEqual([]);

      const teamsBody = bodies.get(`v1/teams/2027/${stamp}.json`);
      expect(teamsBody, `teams list for ${stamp}`).toBeDefined();
      const teams = TeamsArtifactSchema.parse(JSON.parse(teamsBody!));
      expect(teams.teams.map((row) => row.teamKey)).toEqual(ROSTER_2027_BY_NUMBER);
      // None of them played in 2026, so none has a rating to carry.
      for (const row of teams.teams) expect(row).toMatchObject({ metrics: {}, eventCount: 1, matchCount: 0, record: { wins: 0, losses: 0, ties: 0 } });
    }
  });

  it("rates a returning team from its final 2026 teams row, on the teams list, the event page and its team page", async () => {
    upsertEventTeam(db, { eventKey: "2027abca", teamKey: "frc5", fetchedAt: COMPUTED_AT });
    upsertEventTeam(db, { eventKey: "2027micmp", teamKey: "frc5", fetchedAt: COMPUTED_AT });
    const bodies = new Map<string, string>();
    await publishSeasons(db, baseOptions({ dryRun: true, skipState: true, artifactSink: (_kind, key, body) => void bodies.set(key, body) }));
    for (const algorithm of ALGORITHMS) {
      const stamp = `${algorithm.id}@${algorithm.version}`;
      const final2026 = TeamsArtifactSchema.parse(JSON.parse(bodies.get(`v1/teams/2026/${stamp}.json`)!)).teams.find((row) => row.teamKey === "frc5")!;
      const expected = Object.fromEntries(Object.entries(final2026.metrics).filter(([key]) => key === "total" || key === "sigma"));
      expect(expected.total, `${stamp} has a 2026 Total to carry`).toBeDefined();

      const teams = TeamsArtifactSchema.parse(JSON.parse(bodies.get(`v1/teams/2027/${stamp}.json`)!));
      expect(teams.ratingsSeason).toBe(2026);
      expect(teams.teams.find((row) => row.teamKey === "frc5")).toMatchObject({ metrics: expected, eventCount: 2 });

      const eventPage = JSON.parse(bodies.get(`v1/event/2027abca/${stamp}.json`)!) as { ratingsSeason: number; teams: { teamKey: string; metrics: object }[] };
      expect(eventPage.ratingsSeason).toBe(2026);
      expect(eventPage.teams.find((row) => row.teamKey === "frc5")!.metrics).toEqual(expected);

      const teamPage = TeamSeasonArtifactSchema.parse(JSON.parse(bodies.get(`v1/team/frc5/2027/${stamp}.json`)!));
      expect(teamPage).toMatchObject({ ratingsSeason: 2026, season: 2027, metricHistory: [], seasonStats: { metrics: expected, record: { wins: 0, losses: 0, ties: 0 } } });
      expect(teamPage.events).toEqual([
        { eventKey: "2027abca", eventName: "Alberta Regional", startDate: "2027-03-05", matches: [] },
        { eventKey: "2027micmp", eventName: "Michigan Championship", startDate: "2027-04-01", matches: [] },
      ]);
      // Two seasons is too narrow a run to know a team's history, so no list is claimed.
      expect(teamPage.activeYears).toBeUndefined();

      const rookiePage = TeamSeasonArtifactSchema.parse(JSON.parse(bodies.get(`v1/team/frc254/2027/${stamp}.json`)!));
      expect(rookiePage.seasonStats.metrics).toEqual({});
    }
  });

  it("reads the ratings through loadPriorTeams when the run does not replay the last game season", async () => {
    upsertEventTeam(db, { eventKey: "2027abca", teamKey: "frc5", fetchedAt: COMPUTED_AT });
    const live = new Map<string, string>();
    await publishSeasons(db, baseOptions({ seasons: [2026], dryRun: true, skipState: true, artifactSink: (_kind, key, body) => void live.set(key, body) }));
    const asked: string[] = [];
    const bodies = new Map<string, string>();
    await publishSeasons(
      db,
      baseOptions({
        seasons: [2027],
        dryRun: true,
        artifactSink: (_kind, key, body) => void bodies.set(key, body),
        loadPriorTeams: async ({ season, algorithmId, version }) => {
          asked.push(`${season}/${algorithmId}@${version}`);
          return TeamsArtifactSchema.parse(JSON.parse(live.get(`v1/teams/${season}/${algorithmId}@${version}.json`)!));
        },
      })
    );
    expect(asked).toEqual(ALGORITHMS.map((a) => `2026/${a.id}@${a.version}`));
    const stamp = `spr@${spr.version}`;
    const teams = TeamsArtifactSchema.parse(JSON.parse(bodies.get(`v1/teams/2027/${stamp}.json`)!));
    expect(teams.ratingsSeason).toBe(2026);
    expect(teams.teams.find((row) => row.teamKey === "frc5")!.metrics.total).toBeDefined();
  });

  it("publishes each district's teams, events and slots with no points, and the districts index", async () => {
    upsertDistrict(db, { districtKey: "2027fim", year: 2027, abbreviation: "fim", displayName: "FIRST in Michigan", dcmpSlots: 0, cmpSlots: 0, fetchedAt: COMPUTED_AT });
    upsertEvent(db, event("2027miket", 2027, "2027-03-12", { name: "Kettering District", eventType: 1, week: 2, districtKey: "fim" }));
    for (const [rank, teamKey] of ["frc5", "frc33"].entries()) {
      upsertDistrictRanking(db, { districtKey: "2027fim", teamKey, rank: rank + 1, pointTotal: 0, rookieBonus: 0, adjustments: 0, eventPointsRaw: "[]", fetchedAt: COMPUTED_AT });
    }
    upsertEventTeam(db, { eventKey: "2027miket", teamKey: "frc5", fetchedAt: COMPUTED_AT });
    const files = new Map<string, string>();
    await publishSeasons(db, baseOptions({ dryRun: true, skipState: true, districtSink: (key, body) => void files.set(key, body) }));

    expect([...files.keys()].sort()).toEqual(["v1/district-roster/2027fim.json", "v1/districts/2027.json"]);
    const roster = DistrictRosterArtifactSchema.parse(JSON.parse(files.get("v1/district-roster/2027fim.json")!));
    // TBA's 0 means not published yet. The Championship count comes from FIRST's own table.
    expect(roster).toMatchObject({ year: 2027, displayName: "FIRST in Michigan", dcmpSlots: null, cmpSlots: 85, ratingsSeason: 2026 });
    expect(roster.events).toEqual([
      { eventKey: "2027miket", name: "Kettering District", startDate: "2027-03-12", week: 2, tier: "district" },
      { eventKey: "2027micmp", name: "Michigan Championship", startDate: "2027-04-01", week: 5, tier: "dcmp" },
    ]);
    expect(roster.teams.map((team) => team.teamKey)).toEqual(["frc5", "frc33"]);
    expect(roster.teams[0]!.eventKeys).toEqual(["2027miket"]);
    expect(Object.keys(roster.teams[0]!.ratings).sort()).toEqual(["epa", "opr", "spr"]);
    expect(roster.teams[1]).toMatchObject({ eventKeys: [], ratings: {} });

    const index = DistrictsIndexArtifactSchema.parse(JSON.parse(files.get("v1/districts/2027.json")!));
    expect(index.districts).toEqual([
      { districtKey: "2027fim", abbreviation: "fim", displayName: "FIRST in Michigan", dcmpSlots: null, cmpSlots: 85, teamCount: 2, eventCount: 2 },
    ]);
  });

  it("publishes a team page per signed up team and no compare file, presim sidecar or as-of object for the roster-only season", async () => {
    await publishSeasons(db, baseOptions({ dryRun: false, skipState: true }));
    const keys = putKeys();
    // Non-vacuity: the run uploaded 2026 objects and 2027 event pages through this mock.
    expect(keys.some((k) => /^v1\/team\/frc1\/2026\//.test(k))).toBe(true);
    expect(keys.some((k) => k.startsWith("v1/event/2027abca/"))).toBe(true);
    expect(keys.filter((k) => /\/team\/[^/]+\/2027\//.test(k)).length).toBe(ROSTER_2027.length * ALGORITHMS.length);
    expect(keys).not.toContain("v1/compare/2027.json");
    expect(keys.filter((k) => /^v1\/presim\/2027/.test(k))).toEqual([]);
    expect(keys.filter((k) => /^v1\/asof-(season|start)\/2027\//.test(k))).toEqual([]);
    expect(keys.filter((k) => /^v1\/asof(-log)?\/2027/.test(k))).toEqual([]);
  });

  it("seeds D1 from 2026 and lists no 2027 live window when the run ends at 2027", async () => {
    const summary = await publishSeasons(db, baseOptions({ dryRun: false, skipState: false }));

    const seedRows = capturedSeedRows.get(spr.id) as readonly StateRow[] | undefined;
    expect(seedRows).toBeDefined();
    expect(seedRows!.filter((r) => r.scopeKind === "team").map((r) => r.scopeKey).sort()).toEqual([...TEAMS_2026].sort());
    expect(vi.mocked(emitCursorSeedSql)).toHaveBeenCalledTimes(1);
    expect(summary.seedFiles.length).toBeGreaterThan(0);

    const liveWindowsCall = vi.mocked(putObject).mock.calls.find((call) => call[1] === "v1/manifest/live-windows.json");
    expect(liveWindowsCall).toBeDefined();
    const manifest = JSON.parse(liveWindowsCall![2] as string) as { windows: { season: number }[] };
    expect(manifest.windows.filter((w) => w.season === 2027)).toEqual([]);

    const direct = buildLiveWindowsManifest(db, { seasons: [2026, 2027], generation: "g", computedAt: COMPUTED_AT });
    expect(direct.windows.filter((w) => w.season === 2027)).toEqual([]);
  });

  it("writes no manifest and no seed when every season in the run is roster-only, even without skipState", async () => {
    const summary = await publishSeasons(db, baseOptions({ seasons: [2027], dryRun: false }));
    expect(putKeys().filter((k) => k.startsWith("v1/manifest/"))).toEqual([]);
    expect(vi.mocked(emitSeedSql)).not.toHaveBeenCalled();
    expect(vi.mocked(emitCursorSeedSql)).not.toHaveBeenCalled();
    expect(summary.manifestKeys).toEqual([]);
    expect(summary.seedFiles).toEqual([]);
    // Non-vacuity: the 2027 objects themselves were still written.
    expect(putKeys()).toContain(`v1/events/2027/${spr.id}@${spr.version}.json`);
  });

  it("refuses the publish before anything uploads when a roster-only season has a played match", async () => {
    upsertMatch(db, match("2027abca", 0, Date.parse("2027-03-05T15:00:00Z"), ["frc254", "frc1678", "frc33"], ["frc118", "frc1", "frc2"], 50, 40));
    const sink = vi.fn();
    await expect(publishSeasons(db, baseOptions({ dryRun: false, skipState: false, artifactSink: sink }))).rejects.toThrow(/2027.*played|played.*2027/);
    expect(vi.mocked(putObject)).not.toHaveBeenCalled();
    expect(sink).not.toHaveBeenCalled();
  });
});

/**
 * The January state: a season whose game rules are registered and whose events have rosters, before
 * its first match. 2025 stands in for the played season and 2026 for the new one, because both have
 * rules. The run must finish, and its seed must be the new season's starting state.
 */
describe("publishSeasons game season with no matches yet", () => {
  const ROSTER = ["frc1", "frc2", "frc3", "frc10"];
  let dir: string;
  let db: Corpus;

  beforeEach(() => {
    vi.mocked(putObject).mockClear();
    vi.mocked(emitSeedSql).mockClear();
    vi.mocked(emitCursorSeedSql).mockClear();
    capturedSeedRows.clear();
    capturedCursorSeedCalls.length = 0;
    dir = mkdtempSync(join(tmpdir(), "sigmascout-empty-season-"));
    db = openCorpus(join(dir, "corpus.sqlite"));
    upsertEvent(db, event("2025test", 2025, "2025-03-01"));
    const start = Date.parse("2025-03-01T15:00:00Z");
    for (let i = 0; i < 12; i++) {
      const pick = (k: number): string => TEAMS_2026[(i * 4 + k * 2 + (i % 3)) % TEAMS_2026.length]!;
      const red = [pick(0), pick(1), pick(2)];
      const blue = TEAMS_2026.filter((t) => !red.includes(t)).slice(i % 4, (i % 4) + 3);
      const strength = (team: string): number => Number(team.slice(3)) * 9 + ((i * 13) % 17);
      upsertMatch(db, match("2025test", i, start + i * 1_000, red, blue, red.reduce((sum, t) => sum + strength(t), 0), blue.reduce((sum, t) => sum + strength(t), 0)));
    }
    upsertEvent(db, event("2026abca", 2026, "2026-03-05", { name: "Alberta Regional" }));
    for (const teamKey of ROSTER) {
      upsertTeam(db, { teamKey, teamNumber: Number(teamKey.slice(3)), nickname: teamKey, rookieYear: null });
      upsertEventTeam(db, { eventKey: "2026abca", teamKey, fetchedAt: COMPUTED_AT });
    }
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const JANUARY = "2026-01-10T00:00:00.000Z";
  const januaryRun = (overrides: Partial<PublishSeasonsOptions> = {}): PublishSeasonsOptions =>
    baseOptions({ seasons: [2025, 2026], preScheduleFromSeason: 2026, computedAt: JANUARY, dryRun: false, skipState: false, ...overrides });
  const manifestBody = (key: string): Record<string, unknown> => JSON.parse(vi.mocked(putObject).mock.calls.findLast((call) => call[1] === key)![2] as string);

  it("finishes, carries state in, and seeds the new season with every event waiting at no folded match", async () => {
    const carrySpy = vi.fn(epa.carrySeason!);
    await publishSeasons(db, januaryRun({ algorithms: [opr, { ...epa, carrySeason: carrySpy }, spr] }));

    expect(carrySpy).toHaveBeenCalledTimes(1);
    expect(manifestBody("v1/manifest/algorithms.json").stateSeason).toBe(2026);
    expect(manifestBody("v1/manifest/live-windows.json").windows).toMatchObject([{ eventKey: "2026abca", season: 2026, inferred: true }]);
    expect(capturedCursorSeedCalls).toMatchObject([{ cursors: [{ eventKey: "2026abca", lastFoldedMatchKey: null }] }]);
    // The seed is the played season's teams, carried across the boundary.
    const seedRows = capturedSeedRows.get(spr.id) as readonly StateRow[];
    expect(seedRows.filter((r) => r.scopeKind === "team").map((r) => r.scopeKey).sort()).toEqual([...TEAMS_2026].sort());
  });

  it("publishes each event's page with its roster and an empty teams list, compare file and events list", async () => {
    await publishSeasons(db, januaryRun());
    const keys = putKeys();
    expect(keys).toContain("v1/compare/2026.json");
    for (const algorithm of ALGORITHMS) {
      const stamp = `${algorithm.id}@${algorithm.version}`;
      expect(keys).toContain(`v1/teams/2026/${stamp}.json`);
      expect(keys).toContain(`v1/events/2026/${stamp}.json`);
      const page = manifestBody(`v1/event/2026abca/${stamp}.json`) as { name: string; matches: unknown[]; upcoming: unknown[]; teams: { teamKey: string }[] };
      expect(page.name).toBe("Alberta Regional");
      expect(page.matches).toEqual([]);
      expect(page.upcoming).toEqual([]);
      expect(page.teams.map((t) => t.teamKey).sort()).toEqual([...ROSTER].sort());
    }
    expect(keys.filter((k) => /^v1\/team\/[^/]+\/2026\//.test(k))).toEqual([]);
  });

  it("still finishes when the season's only played matches are Week 0", async () => {
    upsertEvent(db, event("2026week0", 2026, "2026-02-14", { eventType: 100, week: null }));
    for (let i = 0; i < 4; i++) {
      upsertMatch(db, match("2026week0", i, Date.parse("2026-02-14T15:00:00Z") + i * 1_000, ["frc1", "frc2", "frc3"], ["frc4", "frc5", "frc6"], 50 + i, 40));
    }
    await publishSeasons(db, januaryRun({ computedAt: "2026-02-15T00:00:00.000Z" }));
    expect(putKeys()).toContain("v1/compare/2026.json");
    expect(manifestBody("v1/manifest/algorithms.json").stateSeason).toBe(2026);
  });

});

describe("isRosterOnlySeason", () => {
  it("is false for every registered game season and for 2021, true for the season after the newest", () => {
    for (const season of BREAKDOWN_REGISTERED_SEASONS) expect(isRosterOnlySeason(season), `season ${season}`).toBe(false);
    expect(isRosterOnlySeason(2021)).toBe(false);
    expect(NEWEST_GAME_SEASON).toBe(Math.max(...BREAKDOWN_REGISTERED_SEASONS));
    expect(isRosterOnlySeason(NEWEST_GAME_SEASON + 1)).toBe(true);
    expect(selectRosterOnlySeasons(parseSeasonsRange("2016-2020,2022-2027"))).toEqual([2027]);
    // The registry stays strict: no 2027 entry was added to make the path work.
    expect(() => componentMapForSeason(2027)).toThrow();
  });
});

/**
 * The one command Jacob runs to refresh and publish the roster-only season, then read it back
 * (quick task 261024-lfa). Pinned to `publish:seasons` so the two cannot drift: the publish step's spec
 * must equal publish:seasons' spec, and the years the ingest step names must be exactly that spec's
 * roster-only seasons.
 */
describe("package.json publish:roster-seasons", () => {
  function scripts(): Record<string, string> {
    const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    return (JSON.parse(raw) as { scripts: Record<string, string> }).scripts;
  }

  it("ingests exactly the roster-only seasons of publish:seasons, publishes only them, then reads them back", () => {
    const all = scripts();
    const script = all["publish:roster-seasons"];
    const seasonsScript = all["publish:seasons"];
    expect(script, "publish:roster-seasons must exist in package.json").toBeDefined();
    expect(seasonsScript).toBeDefined();
    const seasonsSpec = /--seasons\s+(\S+)/.exec(seasonsScript!)![1]!;
    const parsedSeasons = parseSeasonsRange(seasonsSpec);

    expect(script).toContain("--roster-seasons-only");
    expect(script).toContain("--include-offseason");
    expect(script).not.toContain("--write-budget");

    const specs = [...script!.matchAll(/--seasons\s+(\S+)/g)].map((m) => m[1]!);
    expect(specs.length, "the publish and the verify step each carry --seasons").toBe(2);
    for (const spec of specs) expect(parseSeasonsRange(spec)).toEqual(parsedSeasons);

    const ingestYears = new Set<number>();
    for (const m of script!.matchAll(/--year\s+(\d{4})(?!\S)/g)) ingestYears.add(Number(m[1]));
    for (const m of script!.matchAll(/--years\s+(\d{4})-(\d{4})(?!\S)/g)) {
      for (let y = Number(m[1]); y <= Number(m[2]); y++) ingestYears.add(y);
    }
    const rosterOnly = selectRosterOnlySeasons(parsedSeasons);
    expect(
      rosterOnly.length,
      "publish:seasons has no roster-only season left: that season's game rules are registered, so delete or retarget publish:roster-seasons"
    ).toBeGreaterThan(0);
    expect([...ingestYears].sort((a, b) => a - b)).toEqual(rosterOnly);

    const steps = script!.split("&&").map((s) => s.trim());
    const publishIdx = steps.findIndex((s) => s.includes("packages/harness/publish.ts"));
    const verifyIdx = steps.findIndex((s) => s.includes("scripts/verifyRosterSeason.ts"));
    expect(publishIdx).toBeGreaterThanOrEqual(0);
    expect(verifyIdx, "the read-back runs after the publish").toBeGreaterThan(publishIdx);
    for (const step of steps.filter((s) => s.includes("packages/ingest/cli.ts") || s.includes("packages/harness/publish.ts"))) {
      expect(step, `credentials come from --env-file: ${step}`).toContain("--env-file=.env");
    }
    expect(steps[verifyIdx], "the read-back is credential-free").not.toContain("--env-file");
  });
});
