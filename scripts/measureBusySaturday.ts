/**
 * Runs the real Worker tick over one simulated busy Saturday, on this machine, with no network.
 *
 *   npx tsx scripts/measureBusySaturday.ts [--date YYYY-MM-DD] [--max-minutes N] [--out path] [--real-throttle]
 *
 * The corpus supplies the day. R2 is an in-memory map, D1 is an in-memory SQLite with the Worker's
 * own migrations, and TBA is a `fetch` stub that shows each match once the simulated clock passes
 * its recorded time. `runTick` itself is untouched.
 *
 * Local wall time is not Cloudflare wall time: every subrequest answers at once here. Counts are
 * the result; the Cloudflare times in the summary are estimates from a stated formula.
 *
 * The Worker is loaded by a runtime `import()` and typed by hand, because its sources need
 * workers-types and the root tsc program has none.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import Database from "better-sqlite3";
import { openCorpus, openCorpusReadOnly, selectMatchesChronological, type Corpus } from "../packages/ingest/db.js";
import { buildAlgorithmsManifest, buildLiveWindowsManifest } from "../packages/harness/manifests.js";
import { publishSeasons, resolvePublishAlgorithms } from "../packages/harness/publish.js";
import { composeYear } from "../packages/harness/publishDistricts.js";
import { THROTTLE_INTERVAL_MS } from "../packages/ingest/tbaClient.js";
import { isLiveAt, type LiveWindowsManifest } from "../packages/wire/manifestSchemas.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SEASON = 2026;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** A "day" runs 05:00 UTC to 05:00 UTC, so one Saturday holds Europe's morning and Hawaii's evening. */
const DAY_START_UTC_HOUR = 5;
/** The publish that wrote the live windows is taken to be this long before the day: the Monday. */
const MANIFEST_AGE_MS = 5 * 24 * HOUR_MS;
/** Regional, district, district championship and its divisions. */
const REGULAR_SEASON_EVENT_TYPES = [0, 1, 2, 5];
const ALLIANCES_AFTER_LAST_QUAL_MS = 20 * MINUTE_MS;
const AWARDS_AFTER_LAST_MATCH_MS = 30 * MINUTE_MS;
/** The two latencies the Cloudflare estimate is given for. */
const ASSUMED_LATENCIES_MS = [50, 150];
const TBA_BASE_URL = "https://tba.local.invalid/api/v3";
const LIVE_WINDOWS_KEY = "v1/manifest/live-windows.json";
const ALGORITHMS_KEY = "v1/manifest/algorithms.json";

// The Worker, typed by hand.

type TickResult = Readonly<Record<string, number | boolean>>;
interface TickModule {
  runTick(env: unknown, deps?: { nowMs?: number }): Promise<TickResult>;
  EVENT_CONCURRENCY: number;
}

// In-memory R2

class MemoryR2 {
  readonly store = new Map<string, { body: string; etag: string }>();
  gets = 0;
  puts = 0;
  bytesPut = 0;
  /** Puts that landed since the last `resetCounts`. */
  landed: { key: string; bytes: number }[] = [];
  #version = 0;

  seed(key: string, body: string): void {
    this.#version += 1;
    this.store.set(key, { body, etag: `etag-${this.#version}` });
  }

  async get(key: string): Promise<{ etag: string; httpEtag: string; text(): Promise<string> } | null> {
    this.gets++;
    const object = this.store.get(key);
    if (object === undefined) return null;
    return { etag: object.etag, httpEtag: `"${object.etag}"`, text: async () => object.body };
  }

  async put(key: string, body: string, options?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } }): Promise<{ key: string } | null> {
    this.puts++;
    const onlyIf = options?.onlyIf;
    if (onlyIf !== undefined) {
      const current = this.store.get(key)?.etag;
      if (onlyIf.etagMatches !== undefined && onlyIf.etagMatches !== current) return null;
      if (onlyIf.etagDoesNotMatch === "*" && current !== undefined) return null;
    }
    const bytes = Buffer.byteLength(body, "utf8");
    this.bytesPut += bytes;
    this.landed.push({ key, bytes });
    this.seed(key, body);
    return { key };
  }

  resetCounts(): void {
    this.gets = 0;
    this.puts = 0;
    this.bytesPut = 0;
    this.landed = [];
  }
}

// D1 over an in-memory SQLite

type SqlValue = string | number | null;

class SqliteD1Statement {
  constructor(
    private readonly d1: SqliteD1,
    readonly sql: string,
    readonly args: readonly unknown[]
  ) {}
  bind(...args: unknown[]): SqliteD1Statement {
    return new SqliteD1Statement(this.d1, this.sql, args);
  }
  async all<T = unknown>(): Promise<{ results: T[]; success: true; meta: { changes: number } }> {
    this.d1.calls++;
    return this.d1.execute(this) as { results: T[]; success: true; meta: { changes: number } };
  }
  async first<T = unknown>(): Promise<T | null> {
    this.d1.calls++;
    return (this.d1.execute(this).results[0] as T | undefined) ?? null;
  }
  async run(): Promise<{ results: unknown[]; success: true; meta: { changes: number } }> {
    this.d1.calls++;
    return this.d1.execute(this);
  }
}

/** Enough of the D1 binding for the tick, running the Worker's real SQL on a real SQLite. */
class SqliteD1 {
  readonly db = new Database(":memory:");
  /** Round trips: one per statement run alone, one per batch. */
  calls = 0;
  batches = 0;
  statements = 0;
  readonly #prepared = new Map<string, Database.Statement>();

  constructor() {
    const dir = join(REPO_ROOT, "apps", "worker", "migrations");
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".sql")).sort()) this.db.exec(readFileSync(join(dir, file), "utf8"));
  }

  prepare(sql: string): SqliteD1Statement {
    return new SqliteD1Statement(this, sql, []);
  }

  async batch(statements: readonly SqliteD1Statement[]): Promise<{ results: unknown[]; success: true; meta: { changes: number } }[]> {
    this.calls++;
    this.batches++;
    return this.db.transaction(() => statements.map((statement) => this.execute(statement)))();
  }

  execute(statement: SqliteD1Statement): { results: unknown[]; success: true; meta: { changes: number } } {
    this.statements++;
    let prepared = this.#prepared.get(statement.sql);
    if (prepared === undefined) {
      prepared = this.db.prepare(statement.sql);
      this.#prepared.set(statement.sql, prepared);
    }
    const values = statement.args.map((arg): SqlValue => {
      if (arg === undefined) throw new Error("D1 refuses an undefined bind value");
      return typeof arg === "boolean" ? (arg ? 1 : 0) : (arg as SqlValue);
    });
    // better-sqlite3 reads `?1` as a named parameter called "1".
    const bound: unknown[] = /\?\d/.test(statement.sql) ? [Object.fromEntries(values.map((value, index) => [String(index + 1), value]))] : values;
    if (prepared.reader) return { results: prepared.all(...bound), success: true, meta: { changes: 0 } };
    return { results: [], success: true, meta: { changes: prepared.run(...bound).changes } };
  }

  resetCounts(): void {
    this.calls = 0;
    this.batches = 0;
    this.statements = 0;
  }
}

// The day

interface DayChoice {
  readonly date: string;
  readonly dayStartMs: number;
  readonly dayEndMs: number;
  readonly qualEventCount: number;
  readonly qualMatchCount: number;
  readonly candidates: readonly { date: string; events: number; qualMatches: number }[];
}

function dayStartOf(date: string): number {
  const ms = Date.parse(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) throw new Error(`--date "${date}" is not a YYYY-MM-DD date`);
  return ms + DAY_START_UTC_HOUR * HOUR_MS;
}

function chooseDay(corpus: Corpus, override: string | undefined): DayChoice {
  const candidates = corpus
    .prepare(
      `SELECT date((m.sort_time - ${DAY_START_UTC_HOUR * HOUR_MS}) / 1000, 'unixepoch') AS date,
              COUNT(DISTINCT m.event_key) AS events, COUNT(*) AS qualMatches
       FROM matches m JOIN events e ON e.event_key = m.event_key
       WHERE e.year = ? AND e.event_type IN (${REGULAR_SEASON_EVENT_TYPES.join(",")}) AND m.comp_level = 'qm' AND m.winner IS NOT NULL
       GROUP BY date ORDER BY events DESC, date ASC`
    )
    .all(SEASON) as { date: string; events: number; qualMatches: number }[];
  const chosen = override === undefined ? candidates[0] : (candidates.find((c) => c.date === override) ?? { date: override, events: 0, qualMatches: 0 });
  if (chosen === undefined) throw new Error(`the corpus holds no played ${SEASON} qualification match`);
  const dayStartMs = dayStartOf(chosen.date);
  return { date: chosen.date, dayStartMs, dayEndMs: dayStartMs + 24 * HOUR_MS, qualEventCount: chosen.events, qualMatchCount: chosen.qualMatches, candidates: candidates.slice(0, 5) };
}

// The morning's corpus

function columnsOf(db: Corpus, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((row) => row.name);
}

/** Copies the rows `where` selects. `overrides` replaces a column's value with a SQL expression. */
function copyRows(source: Corpus, target: Corpus, table: string, where: string, params: readonly SqlValue[], overrides: Readonly<Record<string, string>> = {}): number {
  const targetColumns = new Set(columnsOf(target, table));
  const columns = columnsOf(source, table).filter((name) => targetColumns.has(name));
  const select = columns.map((name) => (overrides[name] !== undefined ? `${overrides[name]} AS ${name}` : `t.${name} AS ${name}`)).join(", ");
  const rows = source.prepare(`SELECT ${select} FROM ${table} t WHERE ${where}`).all(...params) as Record<string, SqlValue>[];
  const insert = target.prepare(`INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((name) => `@${name}`).join(", ")})`);
  target.transaction(() => {
    for (const row of rows) insert.run(row);
  })();
  return rows.length;
}

const UNPLAYED_OVERRIDES: Readonly<Record<string, string>> = {
  winner: "NULL",
  winner_imputed: "0",
  red_score: "NULL",
  blue_score: "NULL",
  red_rp_earned: "NULL",
  blue_rp_earned: "NULL",
  has_score_breakdown: "0",
  score_breakdown_raw: "NULL",
  replayed: "0",
  replay_detected_at: "NULL",
  video_key: "NULL",
};

interface MorningCorpus {
  readonly db: Corpus;
  /** Built from the corpus as it stood `MANIFEST_AGE_MS` before the day. */
  readonly liveWindows: LiveWindowsManifest;
}

/**
 * The season up to the morning: every match before `dayStartMs` as played, and the later
 * qualification matches of events that start before `dayEndMs` as a posted schedule.
 */
function buildMorningCorpus(source: Corpus, path: string, day: DayChoice, generation: string): MorningCorpus {
  const db = openCorpus(path);
  db.pragma("foreign_keys = OFF");
  const inSeason = `t.event_key IN (SELECT event_key FROM events WHERE year = ${SEASON})`;
  const played = `${inSeason} AND t.winner IS NOT NULL`;
  const manifestAtMs = day.dayStartMs - MANIFEST_AGE_MS;
  const finished = `t.event_key IN (SELECT m.event_key FROM matches m JOIN events e ON e.event_key = m.event_key WHERE e.year = ${SEASON} AND m.winner IS NOT NULL GROUP BY m.event_key HAVING MAX(m.sort_time) < ${day.dayStartMs})`;
  const started = `t.event_key IN (SELECT m.event_key FROM matches m JOIN events e ON e.event_key = m.event_key WHERE e.year = ${SEASON} AND m.winner IS NOT NULL GROUP BY m.event_key HAVING MIN(m.sort_time) < ${day.dayEndMs})`;

  copyRows(source, db, "teams", "1 = 1", []);
  copyRows(source, db, "events", "t.year = ?", [SEASON]);
  copyRows(source, db, "districts", "t.year = ?", [SEASON]);
  copyRows(source, db, "district_rankings", "t.district_key IN (SELECT district_key FROM districts WHERE year = ?)", [SEASON]);
  copyRows(source, db, "event_teams", inSeason, []);
  copyRows(source, db, "team_media", "t.year = ?", [SEASON]);
  for (const table of ["event_rankings", "event_alliances", "event_awards", "event_awards_all"]) copyRows(source, db, table, finished, []);

  copyRows(source, db, "matches", `${played} AND t.sort_time < ?`, [manifestAtMs]);
  const manifestAt = new Date(manifestAtMs).toISOString();
  const liveWindows = buildLiveWindowsManifest(db, { seasons: [SEASON], generation, computedAt: manifestAt });

  copyRows(source, db, "matches", `${played} AND t.sort_time >= ? AND t.sort_time < ?`, [manifestAtMs, day.dayStartMs]);
  copyRows(source, db, "matches", `${played} AND ${started} AND t.comp_level = 'qm' AND t.sort_time >= ?`, [day.dayStartMs], UNPLAYED_OVERRIDES);
  return { db, liveWindows };
}

// TBA from the corpus

interface StubMatch {
  readonly key: string;
  readonly sortMs: number;
  readonly isQual: boolean;
  readonly playedJson: string;
  readonly unplayedJson: string;
  readonly red: readonly string[];
  readonly blue: readonly string[];
  readonly winner: string;
  readonly redScore: number;
  readonly blueScore: number;
  readonly redRp: number;
  readonly blueRp: number;
}

interface StubEvent {
  readonly detailJson: string;
  readonly rosterJson: string;
  readonly matches: readonly StubMatch[];
  /** Qualification rows show from the start of the run. False for an event that starts after the day. */
  readonly schedulePosted: boolean;
  readonly alliancesAtMs: number;
  readonly alliancesJson: string;
  readonly awardsAtMs: number;
  readonly awardsJson: string;
  matchesCache?: { version: string; body: string };
  rankingsCache?: { version: string; body: string };
}

interface MatchRow {
  match_key: string;
  comp_level: string;
  match_number: number;
  set_number: number;
  sort_time: number;
  red_teams: string;
  blue_teams: string;
  red_surrogates: string;
  blue_surrogates: string;
  red_dqs: string;
  blue_dqs: string;
  winner: string;
  red_score: number | null;
  blue_score: number | null;
  red_rp_earned: number | null;
  blue_rp_earned: number | null;
  has_score_breakdown: number;
  score_breakdown_raw: string | null;
}

class CorpusTba {
  nowMs = 0;
  /** Requests by endpoint and status since the last `resetCounts`. */
  requests = new Map<string, number>();
  readonly #events = new Map<string, StubEvent | null>();
  readonly #districts = new Map<string, string | null>();

  constructor(
    private readonly corpus: Corpus,
    private readonly day: DayChoice
  ) {}

  resetCounts(): void {
    this.requests = new Map();
  }

  #event(eventKey: string): StubEvent | null {
    const cached = this.#events.get(eventKey);
    if (cached !== undefined) return cached;
    const built = this.#loadEvent(eventKey);
    this.#events.set(eventKey, built);
    return built;
  }

  #loadEvent(eventKey: string): StubEvent | null {
    const info = this.corpus.prepare(`SELECT event_key, year, event_type, start_date, name, week, country, state_prov FROM events WHERE event_key = ?`).get(eventKey) as
      | { event_key: string; year: number; event_type: number; start_date: string; name: string | null; week: number | null; country: string | null; state_prov: string | null }
      | undefined;
    if (info === undefined) return null;
    const rows = this.corpus
      .prepare(
        `SELECT match_key, comp_level, match_number, set_number, sort_time, red_teams, blue_teams, red_surrogates, blue_surrogates, red_dqs, blue_dqs,
                winner, red_score, blue_score, red_rp_earned, blue_rp_earned, has_score_breakdown, score_breakdown_raw
         FROM matches WHERE event_key = ? AND winner IS NOT NULL ORDER BY sort_time ASC, match_key ASC`
      )
      .all(eventKey) as MatchRow[];

    const matches = rows.map((row): StubMatch => {
      const seconds = Math.round(row.sort_time / 1000);
      const alliance = (teams: string, surrogates: string, dqs: string, score: number | null) => ({ team_keys: JSON.parse(teams), surrogate_team_keys: JSON.parse(surrogates), dq_team_keys: JSON.parse(dqs), score });
      const base = { key: row.match_key, event_key: eventKey, comp_level: row.comp_level, set_number: row.set_number, match_number: row.match_number, predicted_time: null };
      const playedBody = {
        ...base,
        time: seconds,
        actual_time: seconds,
        winning_alliance: row.winner === "red" || row.winner === "blue" ? row.winner : "",
        alliances: { red: alliance(row.red_teams, row.red_surrogates, row.red_dqs, row.red_score), blue: alliance(row.blue_teams, row.blue_surrogates, row.blue_dqs, row.blue_score) },
        score_breakdown: row.has_score_breakdown === 1 && row.score_breakdown_raw !== null ? JSON.parse(row.score_breakdown_raw) : null,
      };
      const unplayedBody = {
        ...base,
        time: seconds,
        actual_time: null,
        winning_alliance: "",
        alliances: { red: alliance(row.red_teams, row.red_surrogates, row.red_dqs, null), blue: alliance(row.blue_teams, row.blue_surrogates, row.blue_dqs, null) },
        score_breakdown: null,
      };
      return {
        key: row.match_key,
        sortMs: row.sort_time,
        isQual: row.comp_level === "qm",
        playedJson: JSON.stringify(playedBody),
        unplayedJson: JSON.stringify(unplayedBody),
        red: JSON.parse(row.red_teams) as string[],
        blue: JSON.parse(row.blue_teams) as string[],
        winner: row.winner,
        redScore: row.red_score ?? 0,
        blueScore: row.blue_score ?? 0,
        redRp: row.red_rp_earned ?? 0,
        blueRp: row.blue_rp_earned ?? 0,
      };
    });

    const qualTimes = matches.filter((m) => m.isQual).map((m) => m.sortMs);
    const playoffTimes = matches.filter((m) => !m.isQual).map((m) => m.sortMs);
    const lastQualMs = qualTimes.length > 0 ? Math.max(...qualTimes) : Number.NEGATIVE_INFINITY;
    const firstPlayoffMs = playoffTimes.length > 0 ? Math.min(...playoffTimes) : Number.POSITIVE_INFINITY;
    const lastMatchMs = matches.length > 0 ? Math.max(...matches.map((m) => m.sortMs)) : Number.POSITIVE_INFINITY;
    const firstMatchMs = matches.length > 0 ? Math.min(...matches.map((m) => m.sortMs)) : Number.POSITIVE_INFINITY;
    const alliancesAtMs = Math.min(lastQualMs + ALLIANCES_AFTER_LAST_QUAL_MS, firstPlayoffMs - MINUTE_MS);

    const alliances = (this.corpus.prepare(`SELECT name, picks, declines, status_raw FROM event_alliances WHERE event_key = ? ORDER BY alliance_number ASC`).all(eventKey) as { name: string | null; picks: string; declines: string; status_raw: string | null }[]).map(
      (row) => ({ name: row.name, picks: JSON.parse(row.picks), declines: JSON.parse(row.declines), ...(row.status_raw !== null ? { status: JSON.parse(row.status_raw) } : {}) })
    );

    const awards = new Map<number, { name: string; award_type: number; event_key: string; year: number; recipient_list: { team_key: string | null; awardee: string | null }[] }>();
    for (const row of this.corpus.prepare(`SELECT award_type, award_index, team_key, awardee, name, year FROM event_awards_all WHERE event_key = ? ORDER BY award_index ASC, recipient_index ASC`).all(eventKey) as {
      award_type: number;
      award_index: number;
      team_key: string | null;
      awardee: string | null;
      name: string;
      year: number;
    }[]) {
      const award = awards.get(row.award_index) ?? { name: row.name, award_type: row.award_type, event_key: eventKey, year: row.year, recipient_list: [] };
      award.recipient_list.push({ team_key: row.team_key, awardee: row.awardee });
      awards.set(row.award_index, award);
    }

    const rosterKeys = new Set((this.corpus.prepare(`SELECT team_key FROM event_teams WHERE event_key = ?`).all(eventKey) as { team_key: string }[]).map((row) => row.team_key));
    for (const match of matches) for (const teamKey of [...match.red, ...match.blue]) rosterKeys.add(teamKey);
    const teamRow = this.corpus.prepare(`SELECT team_number, nickname FROM teams WHERE team_key = ?`);
    const roster = [...rosterKeys].sort().flatMap((teamKey) => {
      const team = teamRow.get(teamKey) as { team_number: number; nickname: string | null } | undefined;
      return team === undefined ? [] : [{ key: teamKey, team_number: team.team_number, nickname: team.nickname }];
    });

    return {
      detailJson: JSON.stringify({ key: eventKey, name: info.name ?? eventKey, year: info.year, event_type: info.event_type, start_date: info.start_date, week: info.week, country: info.country, state_prov: info.state_prov }),
      rosterJson: JSON.stringify(roster),
      matches,
      schedulePosted: firstMatchMs < this.day.dayEndMs,
      alliancesAtMs,
      alliancesJson: alliances.length > 0 ? JSON.stringify(alliances) : "null",
      awardsAtMs: lastMatchMs + AWARDS_AFTER_LAST_MATCH_MS,
      awardsJson: JSON.stringify([...awards.values()]),
    };
  }

  #matches(event: StubEvent): { version: string; body: string } {
    let played = 0;
    const parts: string[] = [];
    for (const match of event.matches) {
      if (match.sortMs <= this.nowMs) {
        played++;
        parts.push(match.playedJson);
      } else if (match.isQual ? event.schedulePosted : this.nowMs >= event.alliancesAtMs) {
        parts.push(match.unplayedJson);
      }
    }
    const version = `${played}.${parts.length}`;
    if (event.matchesCache?.version !== version) event.matchesCache = { version, body: `[${parts.join(",")}]` };
    return event.matchesCache;
  }

  /** Standings from the played qualification matches: ranking score, then average score, then team key. */
  #rankings(event: StubEvent): { version: string; body: string } {
    const playedQuals = event.matches.filter((m) => m.isQual && m.sortMs <= this.nowMs);
    const version = String(playedQuals.length);
    if (event.rankingsCache?.version === version) return event.rankingsCache;
    const rows = new Map<string, { played: number; wins: number; losses: number; ties: number; rp: number; score: number }>();
    for (const match of playedQuals) {
      for (const side of ["red", "blue"] as const) {
        for (const teamKey of match[side]) {
          const row = rows.get(teamKey) ?? { played: 0, wins: 0, losses: 0, ties: 0, rp: 0, score: 0 };
          row.played++;
          if (match.winner === side) row.wins++;
          else if (match.winner === "tie") row.ties++;
          else row.losses++;
          row.rp += side === "red" ? match.redRp : match.blueRp;
          row.score += side === "red" ? match.redScore : match.blueScore;
          rows.set(teamKey, row);
        }
      }
    }
    const ranked = [...rows.entries()]
      .map(([teamKey, row]) => ({ teamKey, row, rankingScore: row.rp / row.played, average: row.score / row.played }))
      .sort((a, b) => b.rankingScore - a.rankingScore || b.average - a.average || (a.teamKey < b.teamKey ? -1 : 1));
    const body =
      ranked.length === 0
        ? "null"
        : JSON.stringify({
            rankings: ranked.map((entry, index) => ({
              rank: index + 1,
              team_key: entry.teamKey,
              matches_played: entry.row.played,
              dq: 0,
              qual_average: null,
              sort_orders: [Math.round(entry.rankingScore * 100) / 100, Math.round(entry.average * 100) / 100],
              extra_stats: [entry.row.rp],
              record: { wins: entry.row.wins, losses: entry.row.losses, ties: entry.row.ties },
            })),
            sort_order_info: [
              { name: "Ranking Score", precision: 2 },
              { name: "Avg Match", precision: 2 },
            ],
            extra_stats_info: [{ name: "Total Ranking Points", precision: 0 }],
          });
    event.rankingsCache = { version, body };
    return event.rankingsCache;
  }

  /** The season's final standings, served unchanged all day. */
  #districtRankings(districtKey: string): string | null {
    const cached = this.#districts.get(districtKey);
    if (cached !== undefined) return cached;
    const rows = this.corpus.prepare(`SELECT team_key, rank, point_total, rookie_bonus, adjustments, event_points_raw FROM district_rankings WHERE district_key = ? ORDER BY rank ASC, team_key ASC`).all(districtKey) as {
      team_key: string;
      rank: number;
      point_total: number;
      rookie_bonus: number;
      adjustments: number;
      event_points_raw: string;
    }[];
    const body = rows.length === 0 ? null : JSON.stringify(rows.map((row) => ({ team_key: row.team_key, rank: row.rank, point_total: row.point_total, rookie_bonus: row.rookie_bonus, adjustments: row.adjustments, event_points: JSON.parse(row.event_points_raw) })));
    this.#districts.set(districtKey, body);
    return body;
  }

  #answer(endpoint: string, ifNoneMatch: string | undefined, etag: string, body: string): Response {
    const status = ifNoneMatch === etag ? 304 : 200;
    this.requests.set(`${endpoint} ${status}`, (this.requests.get(`${endpoint} ${status}`) ?? 0) + 1);
    if (status === 304) return new Response(null, { status: 304, headers: { etag } });
    return new Response(body, { status: 200, headers: { etag, "content-type": "application/json" } });
  }

  #missing(endpoint: string): Response {
    this.requests.set(`${endpoint} 404`, (this.requests.get(`${endpoint} 404`) ?? 0) + 1);
    return new Response("not found", { status: 404 });
  }

  readonly fetch = async (input: unknown, init?: { headers?: Record<string, string> }): Promise<Response> => {
    const url = String(input);
    if (!url.startsWith(TBA_BASE_URL)) throw new Error(`measureBusySaturday: refusing a request that is not the TBA stub: ${url.slice(0, 80)}`);
    const path = url.slice(TBA_BASE_URL.length);
    const ifNoneMatch = init?.headers?.["If-None-Match"];

    const district = /^\/district\/([^/]+)\/rankings$/.exec(path);
    if (district) {
      const body = this.#districtRankings(district[1]!);
      return body === null ? this.#missing("district-rankings") : this.#answer("district-rankings", ifNoneMatch, `"dr-${district[1]}"`, body);
    }

    const eventPath = /^\/event\/([^/]+)(\/matches|\/teams\/simple|\/rankings|\/alliances|\/awards)?$/.exec(path);
    if (!eventPath) throw new Error(`measureBusySaturday: the tick asked TBA for a path the stub does not serve: ${path}`);
    const eventKey = eventPath[1]!;
    const event = this.#event(eventKey);
    switch (eventPath[2]) {
      case undefined:
        return event === null ? this.#missing("event") : this.#answer("event", ifNoneMatch, `"ev-${eventKey}"`, event.detailJson);
      case "/matches": {
        if (event === null) return this.#missing("matches");
        const { version, body } = this.#matches(event);
        return this.#answer("matches", ifNoneMatch, `"m-${eventKey}-${version}"`, body);
      }
      case "/teams/simple":
        return event === null ? this.#missing("roster") : this.#answer("roster", ifNoneMatch, `"ro-${eventKey}"`, event.rosterJson);
      case "/rankings": {
        if (event === null) return this.#missing("rankings");
        const { version, body } = this.#rankings(event);
        return this.#answer("rankings", ifNoneMatch, `"rk-${eventKey}-${version}"`, body);
      }
      case "/alliances": {
        if (event === null) return this.#missing("alliances");
        const posted = this.nowMs >= event.alliancesAtMs;
        return this.#answer("alliances", ifNoneMatch, `"al-${eventKey}-${posted ? 1 : 0}"`, posted ? event.alliancesJson : "null");
      }
      default: {
        if (event === null) return this.#missing("awards");
        const posted = this.nowMs >= event.awardsAtMs;
        return this.#answer("awards", ifNoneMatch, `"aw-${eventKey}-${posted ? 1 : 0}"`, posted ? event.awardsJson : "[]");
      }
    }
  };
}

// Console capture

class LogCapture {
  readonly counts = new Map<string, number>();
  readonly samples = new Map<string, string[]>();
  failures = 0;
  readonly #real = { log: console.log, warn: console.warn, error: console.error };

  #note(level: "log" | "warn" | "error", args: readonly unknown[]): void {
    const text = args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" ");
    let msg = "(text)";
    try {
      const parsed = JSON.parse(text) as { msg?: unknown };
      if (typeof parsed.msg === "string") msg = parsed.msg;
    } catch {
      // A plain line.
    }
    const failed = level !== "log" || msg.endsWith("-failed");
    if (failed) this.failures++;
    const key = `${level} ${msg}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    if (failed) {
      const kept = this.samples.get(key) ?? [];
      if (kept.length < 3) kept.push(text.slice(0, 500));
      this.samples.set(key, kept);
    }
  }

  start(): void {
    console.log = (...args: unknown[]) => this.#note("log", args);
    console.warn = (...args: unknown[]) => this.#note("warn", args);
    console.error = (...args: unknown[]) => this.#note("error", args);
  }

  stop(): void {
    console.log = this.#real.log;
    console.warn = this.#real.warn;
    console.error = this.#real.error;
  }
}

// Numbers

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}

function spread(values: readonly number[]): { median: number; p90: number; max: number } {
  return { median: quantile(values, 0.5), p90: quantile(values, 0.9), max: values.length === 0 ? 0 : Math.max(...values) };
}

interface TickRecord {
  readonly index: number;
  readonly at: string;
  readonly wallMs: number;
  readonly threw?: string;
  readonly result: TickResult;
  readonly openWindows: number;
  readonly d1Calls: number;
  readonly d1Batches: number;
  readonly d1Statements: number;
  readonly r2Gets: number;
  readonly r2Puts: number;
  readonly r2BytesPut: number;
  readonly r2PutsByKind: Readonly<Record<string, number>>;
  readonly r2BytesByKind: Readonly<Record<string, number>>;
  readonly tbaByEndpoint: Readonly<Record<string, number>>;
  readonly matchesRevealed: number;
  readonly matchesFolded: number;
  readonly matchesPublished: number;
  /** TBA throttle waits the run skipped, unless `--real-throttle`. */
  readonly throttleWaitSkippedMs: number;
  readonly failureLines: number;
}

function num(result: TickResult, field: string): number {
  const value = result[field];
  return typeof value === "number" ? value : 0;
}

/**
 * Two bounds on a tick's Cloudflare wall time, from counts and an assumed latency per subrequest.
 * `low` is local compute plus every subrequest at the tick's event concurrency. `high` keeps TBA's
 * requests one throttle interval apart and runs every other subrequest one after another.
 */
function estimateCloudflareMs(tick: TickRecord, latencyMs: number, concurrency: number): { low: number; high: number } {
  const subrequests = num(tick.result, "subrequestsUsed");
  const tba = num(tick.result, "tbaRequests");
  const compute = tick.wallMs;
  return {
    low: Math.round(compute + (subrequests * latencyMs) / concurrency),
    high: Math.round(compute + tba * Math.max(THROTTLE_INTERVAL_MS, latencyMs) + (subrequests - tba) * latencyMs),
  };
}

function putKind(key: string): string {
  const parts = key.split("/");
  return parts[0] === "v1" ? (parts[1] ?? "other") : "other";
}

function gitState(): { commit: string; dirty: boolean } {
  try {
    const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "apps/worker/src", "packages"], { cwd: REPO_ROOT, encoding: "utf8" }).trim().length > 0;
    return { commit, dirty };
  } catch {
    return { commit: "unknown", dirty: false };
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { date: { type: "string" }, "max-minutes": { type: "string" }, out: { type: "string" }, "real-throttle": { type: "boolean" }, corpus: { type: "string" } },
  });
  const maxMinutes = values["max-minutes"] === undefined ? undefined : Number.parseInt(values["max-minutes"], 10);
  if (maxMinutes !== undefined && !(maxMinutes > 0)) throw new Error(`--max-minutes must be a positive integer`);
  const realThrottle = values["real-throttle"] === true;

  const say = (line: string): void => void process.stdout.write(`${line}\n`);
  const source = openCorpusReadOnly(resolve(REPO_ROOT, values.corpus ?? "data/corpus.sqlite"));
  const day = chooseDay(source, values.date);
  say(`day: ${day.date} (05:00 UTC to 05:00 UTC), ${day.qualEventCount} regular season events played qualification matches, ${day.qualMatchCount} qualification matches`);
  if (day.qualEventCount < 30) say(`note: fewer than 30 events; this is the busiest day the corpus has${values.date === undefined ? "" : " for --date"}`);

  const dayMatches = source
    .prepare(
      `SELECT m.match_key AS matchKey, m.event_key AS eventKey, m.sort_time AS sortMs FROM matches m JOIN events e ON e.event_key = m.event_key
       WHERE e.year = ? AND e.event_type NOT IN (99, 100) AND m.winner IS NOT NULL AND m.sort_time >= ? AND m.sort_time < ? ORDER BY m.sort_time ASC, m.match_key ASC`
    )
    .all(SEASON, day.dayStartMs, day.dayEndMs) as { matchKey: string; eventKey: string; sortMs: number }[];
  if (dayMatches.length === 0) throw new Error(`no official ${SEASON} match was played on ${day.date}`);
  const dayEventKeys = [...new Set(dayMatches.map((m) => m.eventKey))].sort();
  const simStartMs = Math.floor((dayMatches[0]!.sortMs - 30 * MINUTE_MS) / MINUTE_MS) * MINUTE_MS;
  const simEndMs = Math.ceil((dayMatches[dayMatches.length - 1]!.sortMs + 30 * MINUTE_MS) / MINUTE_MS) * MINUTE_MS;
  const totalMinutes = (simEndMs - simStartMs) / MINUTE_MS + 1;
  const minutesToRun = Math.min(totalMinutes, maxMinutes ?? totalMinutes);
  say(`events with any match that day: ${dayEventKeys.length}; matches: ${dayMatches.length}; run: ${new Date(simStartMs).toISOString()} to ${new Date(simEndMs).toISOString()} (${totalMinutes} ticks${minutesToRun < totalMinutes ? `, stopping after ${minutesToRun}` : ""})`);

  // Setup: the morning's corpus, published into the fakes with no upload.
  const setupStart = performance.now();
  const tempDir = mkdtempSync(join(tmpdir(), "sigmascout-busy-saturday-"));
  const generation = `busy-saturday-${day.date}`;
  const computedAt = new Date(day.dayStartMs).toISOString();
  const r2 = new MemoryR2();
  const d1 = new SqliteD1();
  let liveWindows: LiveWindowsManifest;
  let cursorsAdded = 0;
  const realLog = console.log;
  try {
    const morning = buildMorningCorpus(source, join(tempDir, "corpus.sqlite"), day, generation);
    liveWindows = morning.liveWindows;
    // The publisher writes its D1 seed under `reports/publish` of the working directory. Run it from
    // the temp folder so an operator's real seed files are never overwritten.
    const previousCwd = process.cwd();
    process.chdir(tempDir);
    console.log = () => undefined;
    try {
      await publishSeasons(morning.db, {
        seasons: [SEASON],
        algorithms: resolvePublishAlgorithms(undefined),
        bucket: "local-measurement",
        dryRun: true,
        preScheduleFromSeason: SEASON + 1000,
        generation,
        computedAt,
        artifactSink: (_kind, key, body) => r2.seed(key, body),
        asOfSink: (_family, key, body) => r2.seed(key, body),
      });
      const districts = composeYear(morning.db, SEASON, generation, computedAt);
      r2.seed(districts.indexKey, JSON.stringify(districts.indexArtifact));
      for (const district of districts.detailArtifacts) r2.seed(district.key, JSON.stringify(district.artifact));
    } finally {
      console.log = realLog;
      process.chdir(previousCwd);
    }
    r2.seed(LIVE_WINDOWS_KEY, JSON.stringify({ ...liveWindows, computedAt }));
    r2.seed(ALGORITHMS_KEY, JSON.stringify(buildAlgorithmsManifest({ generation, computedAt, stateSeason: SEASON })));

    const seedDir = join(tempDir, "reports", "publish");
    const seedFiles = readdirSync(seedDir).filter((name) => name.startsWith("seed-") && name.endsWith(".sql"));
    for (const file of [...seedFiles.filter((name) => name !== "seed-cursors.sql"), "seed-cursors.sql"]) d1.db.exec(readFileSync(join(seedDir, file), "utf8"));

    // The seed holds a cursor only for events the morning's own windows name. The Worker would hold
    // one for every event it folded, and without it a probe window would fold a finished event again.
    const lastPlayed = new Map<string, string>();
    for (const match of selectMatchesChronological(morning.db, { year: SEASON })) lastPlayed.set(match.eventKey, match.matchKey);
    const addCursor = d1.db.prepare(`INSERT OR IGNORE INTO event_cursor (event_key, tba_etag, last_folded_match_key, last_polled_at, last_advanced_at) VALUES (?, NULL, ?, ?, ?)`);
    for (const [eventKey, matchKey] of lastPlayed) cursorsAdded += addCursor.run(eventKey, matchKey, computedAt, computedAt).changes;
    morning.db.close();
  } finally {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 });
  }
  const setupMs = Math.round(performance.now() - setupStart);
  say(`setup: ${r2.store.size} objects seeded, ${(d1.db.prepare(`SELECT COUNT(*) AS n FROM algorithm_state`).get() as { n: number }).n} state rows, ${cursorsAdded} cursors added, ${liveWindows.windows.length} windows, ${Math.round(setupMs / 1000)} s`);

  const worker = (await import(pathToFileURL(join(REPO_ROOT, "apps", "worker", "src", "scheduled.ts")).href)) as TickModule;
  const concurrency = worker.EVENT_CONCURRENCY;
  const tba = new CorpusTba(source, day);
  // `LIVE_ALGORITHM_IDS` as `apps/worker/wrangler.toml` sets it.
  const env = { DB: d1, ARTIFACTS: r2, TBA_API_KEY: "local-measurement-key", TBA_BASE_URL, LIVE_ALGORITHM_IDS: "opr,epa,spr" };
  globalThis.fetch = tba.fetch as unknown as typeof fetch;

  // The TBA client waits out a 100 ms gap between requests. Against a stub that answers at once the
  // run would mostly sleep, so the wait is skipped and counted, and the estimate adds it back.
  let throttleWaitSkippedMs = 0;
  const realSetTimeout = globalThis.setTimeout;
  if (!realThrottle) {
    globalThis.setTimeout = ((handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (typeof delay === "number" && delay > 0 && delay <= THROTTLE_INTERVAL_MS) {
        throttleWaitSkippedMs += delay;
        // Not a zero timer: Windows rounds those up by several milliseconds each.
        return setImmediate(handler, ...args) as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(handler, delay, ...args);
    }) as typeof setTimeout;
  }

  const logs = new LogCapture();
  const revealQueue = dayMatches.filter((m) => m.sortMs <= simEndMs);
  let revealIndex = 0;
  /** Revealed, not yet in the SPR event page: match key to reveal time. */
  const pending = new Map<string, { eventKey: string; sortMs: number }>();
  const lagMinutes: number[] = [];
  let lastIngestId = 0;
  const foldedSince = d1.db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(id), ?) AS maxId FROM ingest_log WHERE kind = 'match' AND id > ?`);

  const runOne = async (index: number, nowMs: number): Promise<TickRecord> => {
    tba.nowMs = nowMs;
    tba.resetCounts();
    r2.resetCounts();
    d1.resetCounts();
    throttleWaitSkippedMs = 0;
    const failuresBefore = logs.failures;
    let revealed = 0;
    while (revealIndex < revealQueue.length && revealQueue[revealIndex]!.sortMs <= nowMs) {
      const match = revealQueue[revealIndex++]!;
      pending.set(match.matchKey, { eventKey: match.eventKey, sortMs: match.sortMs });
      revealed++;
    }

    let result: TickResult = {};
    let threw: string | undefined;
    const start = performance.now();
    try {
      result = await worker.runTick(env, { nowMs });
    } catch (error) {
      threw = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      logs.failures++;
    }
    const wallMs = Math.round(performance.now() - start);

    const folded = foldedSince.get(lastIngestId, lastIngestId) as { n: number; maxId: number };
    lastIngestId = folded.maxId;

    // A match is published once the SPR event page written this tick lists it as played.
    let published = 0;
    const eventsWritten = new Set(r2.landed.flatMap(({ key }) => (/^v1\/event\/([^/]+)\/spr@/.exec(key)?.[1] ?? [])));
    const pendingEvents = new Set([...pending.values()].map((p) => p.eventKey).filter((eventKey) => eventsWritten.has(eventKey)));
    for (const eventKey of pendingEvents) {
      const key = [...r2.store.keys()].find((candidate) => candidate.startsWith(`v1/event/${eventKey}/spr@`));
      if (key === undefined) continue;
      const playedKeys = new Set((JSON.parse(r2.store.get(key)!.body) as { matches: { matchKey: string }[] }).matches.map((row) => row.matchKey));
      for (const [matchKey, info] of pending) {
        if (info.eventKey !== eventKey || !playedKeys.has(matchKey)) continue;
        lagMinutes.push((nowMs - info.sortMs) / MINUTE_MS);
        pending.delete(matchKey);
        published++;
      }
    }

    const putsByKind: Record<string, number> = {};
    const bytesByKind: Record<string, number> = {};
    for (const { key, bytes } of r2.landed) {
      putsByKind[putKind(key)] = (putsByKind[putKind(key)] ?? 0) + 1;
      bytesByKind[putKind(key)] = (bytesByKind[putKind(key)] ?? 0) + bytes;
    }
    return {
      index,
      at: new Date(nowMs).toISOString(),
      wallMs,
      ...(threw !== undefined ? { threw } : {}),
      result,
      openWindows: liveWindows.windows.filter((w) => isLiveAt(w, nowMs)).length,
      d1Calls: d1.calls,
      d1Batches: d1.batches,
      d1Statements: d1.statements,
      r2Gets: r2.gets,
      r2Puts: r2.puts,
      r2BytesPut: r2.bytesPut,
      r2PutsByKind: putsByKind,
      r2BytesByKind: bytesByKind,
      tbaByEndpoint: Object.fromEntries([...tba.requests.entries()].sort()),
      matchesRevealed: revealed,
      matchesFolded: folded.n,
      matchesPublished: published,
      throttleWaitSkippedMs: Math.round(throttleWaitSkippedMs),
      failureLines: logs.failures - failuresBefore,
    };
  };

  logs.start();
  const runStart = performance.now();
  let warmUp: TickRecord;
  const ticks: TickRecord[] = [];
  try {
    // One tick before the run takes the first poll of every endpoint, which no mid day tick pays.
    warmUp = await runOne(-1, simStartMs - MINUTE_MS);
    for (let i = 0; i < minutesToRun; i++) {
      const tick = await runOne(i, simStartMs + i * MINUTE_MS);
      ticks.push(tick);
      if (i % 30 === 0 || tick.wallMs > 5000) {
        say(`  ${tick.at.slice(11, 16)} tick ${i + 1}/${minutesToRun}: ${tick.wallMs} ms, ${num(tick.result, "subrequestsUsed")} subrequests, ${tick.matchesFolded} folded, ${pending.size} waiting, ${Math.round((performance.now() - runStart) / 1000)} s elapsed`);
      }
    }
  } finally {
    logs.stop();
    globalThis.setTimeout = realSetTimeout;
  }

  // Summary
  const folding = ticks.filter((tick) => tick.matchesFolded > 0);
  const busiest = [...ticks].sort((a, b) => num(b.result, "subrequestsUsed") - num(a.result, "subrequestsUsed"))[0]!;
  const medianSubrequests = quantile(folding.map((tick) => num(tick.result, "subrequestsUsed")), 0.5);
  const medianTick = [...folding].sort((a, b) => Math.abs(num(a.result, "subrequestsUsed") - medianSubrequests) - Math.abs(num(b.result, "subrequestsUsed") - medianSubrequests))[0];
  const estimateFor = (tick: TickRecord | undefined) =>
    tick === undefined ? undefined : Object.fromEntries(ASSUMED_LATENCIES_MS.map((latency) => [`${latency}ms`, estimateCloudflareMs(tick, latency, concurrency)]));
  const sumOf = (field: string): number => ticks.reduce((total, tick) => total + num(tick.result, field), 0);
  const putsByKind: Record<string, number> = {};
  const bytesByKind: Record<string, number> = {};
  const tbaByEndpoint: Record<string, number> = {};
  for (const tick of ticks) {
    for (const [kind, count] of Object.entries(tick.r2PutsByKind)) putsByKind[kind] = (putsByKind[kind] ?? 0) + count;
    for (const [kind, bytes] of Object.entries(tick.r2BytesByKind)) bytesByKind[kind] = (bytesByKind[kind] ?? 0) + bytes;
    for (const [endpoint, count] of Object.entries(tick.tbaByEndpoint)) tbaByEndpoint[endpoint] = (tbaByEndpoint[endpoint] ?? 0) + count;
  }

  const summary = {
    ticksTotal: ticks.length,
    ticksFolding: folding.length,
    ticksThrew: ticks.filter((tick) => tick.threw !== undefined).length,
    openWindows: spread(ticks.map((tick) => tick.openWindows)),
    allTicks: {
      wallMs: spread(ticks.map((tick) => tick.wallMs)),
      subrequests: spread(ticks.map((tick) => num(tick.result, "subrequestsUsed"))),
      tbaRequests: spread(ticks.map((tick) => num(tick.result, "tbaRequests"))),
    },
    foldingTicks: {
      wallMs: spread(folding.map((tick) => tick.wallMs)),
      subrequests: spread(folding.map((tick) => num(tick.result, "subrequestsUsed"))),
      tbaRequests: spread(folding.map((tick) => num(tick.result, "tbaRequests"))),
      r2Gets: spread(folding.map((tick) => tick.r2Gets)),
      r2Puts: spread(folding.map((tick) => tick.r2Puts)),
      r2BytesPut: spread(folding.map((tick) => tick.r2BytesPut)),
      d1Calls: spread(folding.map((tick) => tick.d1Calls)),
      d1Statements: spread(folding.map((tick) => tick.d1Statements)),
      matchesFolded: spread(folding.map((tick) => tick.matchesFolded)),
      eventsAdvanced: spread(folding.map((tick) => num(tick.result, "eventsAdvanced"))),
    },
    totals: {
      matchesRevealed: ticks.reduce((total, tick) => total + tick.matchesRevealed, 0),
      matchesFolded: ticks.reduce((total, tick) => total + tick.matchesFolded, 0),
      matchesPublished: ticks.reduce((total, tick) => total + tick.matchesPublished, 0),
      matchesNeverPublished: pending.size,
      subrequests: sumOf("subrequestsUsed"),
      tbaRequests: sumOf("tbaRequests"),
      r2PutsByKind: putsByKind,
      r2BytesByKind: bytesByKind,
      d1Calls: ticks.reduce((total, tick) => total + tick.d1Calls, 0),
      r2Gets: ticks.reduce((total, tick) => total + tick.r2Gets, 0),
      r2Puts: ticks.reduce((total, tick) => total + tick.r2Puts, 0),
      tbaByEndpoint,
    },
    lagMinutes: { ...spread(lagMinutes), over1: lagMinutes.filter((lag) => lag > 1).length, over2: lagMinutes.filter((lag) => lag > 2).length },
    failures: {
      eventsFailed: sumOf("eventsFailed"),
      districtsFailed: sumOf("districtsFailed"),
      eventsSkippedInFlight: sumOf("eventsSkippedInFlight"),
      failureLines: ticks.reduce((total, tick) => total + tick.failureLines, 0),
      byLine: Object.fromEntries([...logs.counts.entries()].filter(([key]) => !key.startsWith("log ") || key.endsWith("-failed")).sort()),
      samples: Object.fromEntries(logs.samples),
    },
    logLines: Object.fromEntries([...logs.counts.entries()].sort()),
    busiestTick: busiest,
    medianFoldingTick: medianTick,
    estimate: {
      formula: "low = local wall ms + subrequests x latency / concurrency; high = local wall ms + TBA requests x max(throttle, latency) + other subrequests x latency",
      concurrency,
      tbaThrottleMs: THROTTLE_INTERVAL_MS,
      medianFoldingTick: estimateFor(medianTick),
      busiestTick: estimateFor(busiest),
    },
  };

  const report = {
    command: `npx tsx scripts/measureBusySaturday.ts ${process.argv.slice(2).join(" ")}`.trim(),
    git: gitState(),
    day: { date: day.date, dayStart: computedAt, qualEventCount: day.qualEventCount, qualMatchCount: day.qualMatchCount, eventsWithAnyMatch: dayEventKeys.length, eventKeys: dayEventKeys, candidates: day.candidates },
    run: { simStart: new Date(simStartMs).toISOString(), simEnd: new Date(simEndMs).toISOString(), ticksPlanned: totalMinutes, ticksRun: ticks.length, realThrottle, setupMs, runMs: Math.round(performance.now() - runStart) },
    setup: { objectsSeeded: r2.store.size, windows: liveWindows.windows.length, probeWindows: liveWindows.windows.filter((w) => w.inferred).length, cursorsAdded },
    summary,
    warmUpTick: warmUp,
    ticks,
  };
  const outPath = resolve(REPO_ROOT, values.out ?? join("reports", `busy-saturday-${day.date}.json`));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 1)}\n`, "utf8");

  const line = (label: string, s: { median: number; p90: number; max: number }): string => `  ${label.padEnd(18)} median ${s.median}  p90 ${s.p90}  max ${s.max}`;
  say(`\nticks: ${summary.ticksTotal}, folding: ${summary.ticksFolding}, threw: ${summary.ticksThrew}; open windows median ${summary.openWindows.median}, max ${summary.openWindows.max}`);
  say(`warm-up tick (not counted): ${warmUp.wallMs} ms, ${num(warmUp.result, "subrequestsUsed")} subrequests, ${warmUp.r2Puts} R2 puts`);
  say(`folding ticks:`);
  say(line("local wall ms", summary.foldingTicks.wallMs));
  say(line("subrequests", summary.foldingTicks.subrequests));
  say(line("TBA requests", summary.foldingTicks.tbaRequests));
  say(line("R2 gets", summary.foldingTicks.r2Gets));
  say(line("R2 puts", summary.foldingTicks.r2Puts));
  say(line("D1 calls", summary.foldingTicks.d1Calls));
  say(line("matches folded", summary.foldingTicks.matchesFolded));
  say(`all ticks:`);
  say(line("subrequests", summary.allTicks.subrequests));
  say(line("TBA requests", summary.allTicks.tbaRequests));
  say(`matches: ${summary.totals.matchesRevealed} revealed, ${summary.totals.matchesFolded} folded, ${summary.totals.matchesPublished} published, ${summary.totals.matchesNeverPublished} never published`);
  say(`lag in simulated minutes: median ${summary.lagMinutes.median.toFixed(2)}, max ${summary.lagMinutes.max.toFixed(2)}, over one minute ${summary.lagMinutes.over1}`);
  say(`failures: eventsFailed ${summary.failures.eventsFailed}, districtsFailed ${summary.failures.districtsFailed}, failure lines ${summary.failures.failureLines} ${JSON.stringify(summary.failures.byLine)}`);
  say(`busiest tick ${busiest.at}: ${JSON.stringify({ ...busiest, result: busiest.result })}`);
  say(`estimated Cloudflare wall ms (an estimate, not a measurement): ${JSON.stringify(summary.estimate)}`);
  say(`report: ${outPath}`);
  source.close();
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  });
}
