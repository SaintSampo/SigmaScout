/**
 * The only module that writes the corpus. TBA has no "replayed" field, so
 * `upsertMatch` reads the stored row and calls `detectReplay` before every
 * write; callers cannot bypass it.
 */
import Database from "better-sqlite3";
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
// `URL` is imported so it matches `fileURLToPath`'s type under the Worker's
// tsconfig, where `@cloudflare/workers-types` declares a different global `URL`.
import { fileURLToPath, URL } from "node:url";
import type { CompLevel, MatchResult, UpcomingMatch } from "../core/algorithms/types.js";
import { parseAllianceRecord } from "../ingest/alliances.js";
import { OFFSEASON_EVENT_TYPE, PRESEASON_EVENT_TYPE } from "../core/algorithms/eventTypes.js";
import {
  detectReplay,
  type CorpusEvent,
  type CorpusMatch,
  type ExistingMatchScoreFields,
} from "../ingest/normalize.js";

/**
 * The SQL form of `isOfficialEventType`: neither offseason (99) nor Week 0 (100).
 * `is_offseason` is not this; it covers type 99 only.
 */
export const OFFICIAL_EVENT_SQL = `e.event_type NOT IN (${OFFSEASON_EVENT_TYPE}, ${PRESEASON_EVENT_TYPE})`;

export type Corpus = InstanceType<typeof Database>;

const SCHEMA_PATH = fileURLToPath(new URL("./schema.sql", import.meta.url));

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but we may not signal it.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Single writer lock: `<path>.lock` holds the owner PID. A lock whose PID is dead
 * is reclaimed. Every acquisition goes through the atomic `wx` create, so two
 * callers cannot both win.
 */
function acquireWriteLock(lockPath: string): void {
  try {
    writeFileSync(lockPath, String(process.pid), { flag: "wx" });
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
      throw err;
    }
    // Held or left behind: check whether the owner is alive.
  }

  const ownerPid = Number(readFileSync(lockPath, "utf8").trim());
  if (Number.isFinite(ownerPid) && isProcessAlive(ownerPid)) {
    // Show the lock's age: Windows recycles PIDs, so an old lock may be stale.
    let lockedSince = "unknown time";
    try {
      lockedSince = statSync(lockPath).mtime.toISOString();
    } catch {
      // Lock vanished; the error below still stands.
    }
    throw new Error(
      `Corpus is already open for writing by process ${ownerPid} (lock file: ${lockPath}, created ${lockedSince}). ` +
        `Wait for it to finish, or delete the lock file if you are certain that process is gone. ` +
        `Note: if that PID belongs to an unrelated process (OS PID reuse), the lock is stale despite this message.`
    );
  }
  // Stale lock. Unlink and retry the `wx` create rather than overwrite, so two
  // reclaimers cannot both win.
  try {
    unlinkSync(lockPath);
  } catch (unlinkErr) {
    // ENOENT: someone else unlinked it first; the retry sorts it out.
    if ((unlinkErr as NodeJS.ErrnoException).code !== "ENOENT") {
      throw unlinkErr;
    }
  }
  acquireWriteLock(lockPath);
}

/**
 * True when `matches` has `winner_imputed`. `CREATE TABLE IF NOT EXISTS` never
 * migrates an older database.
 */
export function hasWinnerImputedColumn(db: Corpus): boolean {
  const columns = db.prepare(`PRAGMA table_info(matches)`).all() as { name: string }[];
  return columns.some((column) => column.name === "winner_imputed");
}

/** Event columns added by `ALTER TABLE` when missing, with their SQL types. */
const EVENT_LOCATION_COLUMNS: readonly [string, string][] = [
  ["name", "TEXT"],
  ["week", "INTEGER"],
  ["country", "TEXT"],
  ["state_prov", "TEXT"],
  ["district_key", "TEXT"],
];

/** True when `events` has all of `EVENT_LOCATION_COLUMNS`. */
export function hasEventLocationColumns(db: Corpus): boolean {
  const columns = db.prepare(`PRAGMA table_info(events)`).all() as { name: string }[];
  const existing = new Set(columns.map((column) => column.name));
  return EVENT_LOCATION_COLUMNS.every(([name]) => existing.has(name));
}

/** `event_rankings` columns added when missing. */
const EVENT_RANKING_RECORD_COLUMNS: readonly [string, string][] = [
  ["record_wins", "INTEGER"],
  ["record_losses", "INTEGER"],
  ["record_ties", "INTEGER"],
  ["ranking_score", "REAL"],
];

/** True when `event_rankings` has all of them. */
export function hasEventRankingRecordColumns(db: Corpus): boolean {
  const columns = db.prepare(`PRAGMA table_info(event_rankings)`).all() as { name: string }[];
  const existing = new Set(columns.map((column) => column.name));
  return EVENT_RANKING_RECORD_COLUMNS.every(([name]) => existing.has(name));
}

const MATCH_VIDEO_COLUMNS: readonly [string, string][] = [["video_key", "TEXT"]];

/** True when `matches` has `video_key`. */
export function hasMatchVideoColumn(db: Corpus): boolean {
  const columns = db.prepare(`PRAGMA table_info(matches)`).all() as { name: string }[];
  const existing = new Set(columns.map((column) => column.name));
  return MATCH_VIDEO_COLUMNS.every(([name]) => existing.has(name));
}

const TEAM_ROOKIE_YEAR_COLUMNS: readonly [string, string][] = [["rookie_year", "INTEGER"]];

/** True when `teams` has `rookie_year`. */
export function hasTeamRookieYearColumn(db: Corpus): boolean {
  const columns = db.prepare(`PRAGMA table_info(teams)`).all() as { name: string }[];
  const existing = new Set(columns.map((column) => column.name));
  return TEAM_ROOKIE_YEAR_COLUMNS.every(([name]) => existing.has(name));
}

export function openCorpus(path: string): Corpus {
  mkdirSync(dirname(path), { recursive: true });
  const lockPath = `${path}.lock`;
  acquireWriteLock(lockPath);

  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  // A match written before its event row fails here instead of vanishing from
  // inner joins at read time.
  db.pragma("foreign_keys = ON");
  db.exec(readFileSync(SCHEMA_PATH, "utf8"));

  const originalClose = db.close.bind(db);
  db.close = function close(this: Corpus) {
    try {
      unlinkSync(lockPath);
    } catch {
      // Already gone.
    }
    return originalClose();
  } as Corpus["close"];

  if (!hasWinnerImputedColumn(db)) {
    // Release the lock before throwing so the next open is not blocked.
    db.close();
    throw new Error(
      `Corpus at ${path} predates the winner_imputed column. ` +
        `schema.sql is applied with CREATE TABLE IF NOT EXISTS, so an existing database is never migrated. ` +
        `Delete ${path} along with its -wal and -shm siblings and re-run pnpm ingest — ` +
        `the corpus is gitignored and disposable by design.`
    );
  }

  // The migrations below only add nullable source columns, where NULL is already
  // right. `winner_imputed` above is derived, so it needs a rebuild. Do not grow
  // this into a general migration framework.
  if (!hasEventLocationColumns(db)) {
    const columns = db.prepare(`PRAGMA table_info(events)`).all() as { name: string }[];
    const existing = new Set(columns.map((column) => column.name));
    for (const [name, sqlType] of EVENT_LOCATION_COLUMNS) {
      if (!existing.has(name)) {
        db.exec(`ALTER TABLE events ADD COLUMN ${name} ${sqlType}`);
      }
    }
    if (!hasEventLocationColumns(db)) {
      // Guards against a bug in the ALTER loop.
      db.close();
      throw new Error(
        `Additive migration for events table location columns at ${path} did not complete — ` +
          `hasEventLocationColumns still returns false after running every missing ALTER TABLE.`
      );
    }
  }

  if (!hasEventRankingRecordColumns(db)) {
    const columns = db.prepare(`PRAGMA table_info(event_rankings)`).all() as { name: string }[];
    const existing = new Set(columns.map((column) => column.name));
    for (const [name, sqlType] of EVENT_RANKING_RECORD_COLUMNS) {
      if (!existing.has(name)) {
        db.exec(`ALTER TABLE event_rankings ADD COLUMN ${name} ${sqlType}`);
      }
    }
    if (!hasEventRankingRecordColumns(db)) {
      db.close();
      throw new Error(
        `Additive migration for event_rankings record/ranking-score columns at ${path} did not complete — ` +
          `hasEventRankingRecordColumns still returns false after running every missing ALTER TABLE.`
      );
    }
  }

  if (!hasMatchVideoColumn(db)) {
    const columns = db.prepare(`PRAGMA table_info(matches)`).all() as { name: string }[];
    const existing = new Set(columns.map((column) => column.name));
    for (const [name, sqlType] of MATCH_VIDEO_COLUMNS) {
      if (!existing.has(name)) {
        db.exec(`ALTER TABLE matches ADD COLUMN ${name} ${sqlType}`);
      }
    }
    if (!hasMatchVideoColumn(db)) {
      db.close();
      throw new Error(
        `Additive migration for matches table video_key column at ${path} did not complete — ` +
          `hasMatchVideoColumn still returns false after running every missing ALTER TABLE.`
      );
    }
  }

  if (!hasTeamRookieYearColumn(db)) {
    const columns = db.prepare(`PRAGMA table_info(teams)`).all() as { name: string }[];
    const existing = new Set(columns.map((column) => column.name));
    for (const [name, sqlType] of TEAM_ROOKIE_YEAR_COLUMNS) {
      if (!existing.has(name)) {
        db.exec(`ALTER TABLE teams ADD COLUMN ${name} ${sqlType}`);
      }
    }
    if (!hasTeamRookieYearColumn(db)) {
      db.close();
      throw new Error(
        `Additive migration for teams table rookie_year column at ${path} did not complete — ` +
          `hasTeamRookieYearColumn still returns false after running every missing ALTER TABLE.`
      );
    }
  }

  return db;
}

/** Read only: no lock, no schema apply, and the file must exist. Writes fail in SQLite. */
export function openCorpusReadOnly(path: string): Corpus {
  return new Database(path, { readonly: true, fileMustExist: true });
}

export interface CorpusTeam {
  teamKey: string;
  teamNumber: number;
  nickname: string | null;
  /** TBA's `rookie_year`. Omitted or null stores NULL. */
  rookieYear?: number | null;
}

export function upsertTeam(db: Corpus, team: CorpusTeam): void {
  db.prepare(
    `INSERT INTO teams (team_key, team_number, nickname, rookie_year)
     VALUES (@teamKey, @teamNumber, @nickname, @rookieYear)
     ON CONFLICT(team_key) DO UPDATE SET
       team_number = excluded.team_number,
       nickname = excluded.nickname,
       -- Plain assignment, never COALESCE: a team TBA now reports as null
       -- must read back null rather than silently retaining a stale value.
       rookie_year = excluded.rookie_year`
  ).run({
    teamKey: team.teamKey,
    teamNumber: team.teamNumber,
    nickname: team.nickname,
    rookieYear: team.rookieYear ?? null,
  });
}

export function upsertEvent(db: Corpus, event: CorpusEvent): void {
  db.prepare(
    `INSERT INTO events (event_key, year, event_type, is_offseason, start_date, name, week, country, state_prov, district_key)
     VALUES (@eventKey, @year, @eventType, @isOffseason, @startDate, @name, @week, @country, @stateProv, @districtKey)
     ON CONFLICT(event_key) DO UPDATE SET
       year = excluded.year,
       event_type = excluded.event_type,
       is_offseason = excluded.is_offseason,
       start_date = excluded.start_date,
       name = excluded.name,
       week = excluded.week,
       country = excluded.country,
       state_prov = excluded.state_prov,
       district_key = excluded.district_key`
  ).run({
    eventKey: event.eventKey,
    year: event.year,
    eventType: event.eventType,
    isOffseason: event.isOffseason ? 1 : 0,
    startDate: event.startDate,
    name: event.name,
    week: event.week,
    country: event.country,
    stateProv: event.stateProv,
    districtKey: event.districtKey,
  });
}

export type ExistingMatchScore = ExistingMatchScoreFields;

interface ExistingMatchScoreRow {
  winner: string | null;
  red_score: number | null;
  blue_score: number | null;
  score_breakdown_raw: string | null;
  replayed: number;
  replay_detected_at: string | null;
}

/** The stored score fields for a match, or undefined. */
export function selectExistingMatch(db: Corpus, matchKey: string): ExistingMatchScore | undefined {
  const row = db
    .prepare(
      `SELECT winner, red_score, blue_score, score_breakdown_raw, replayed, replay_detected_at
       FROM matches WHERE match_key = ?`
    )
    .get(matchKey) as ExistingMatchScoreRow | undefined;
  if (row === undefined) return undefined;
  return {
    winner: row.winner as "red" | "blue" | "tie" | null,
    redScore: row.red_score,
    blueScore: row.blue_score,
    scoreBreakdownRaw: row.score_breakdown_raw,
    replayed: row.replayed === 1,
    replayDetectedAt: row.replay_detected_at,
  };
}

export function upsertMatch(db: Corpus, match: CorpusMatch): void {
  const existing = selectExistingMatch(db, match.matchKey);
  const { replayed, replayDetectedAt } = detectReplay(
    existing,
    {
      winner: match.winner,
      redScore: match.redScore,
      blueScore: match.blueScore,
      scoreBreakdownRaw: match.scoreBreakdownRaw,
    },
    new Date().toISOString()
  );

  db.prepare(
    `INSERT INTO matches (
       match_key, event_key, comp_level, match_number, set_number, sort_time,
       red_teams, blue_teams, red_surrogates, blue_surrogates, red_dqs, blue_dqs,
       winner, winner_imputed, red_score, blue_score, red_rp_earned, blue_rp_earned,
       has_score_breakdown, score_breakdown_raw, replayed, replay_detected_at, video_key
     ) VALUES (
       @matchKey, @eventKey, @compLevel, @matchNumber, @setNumber, @sortTime,
       @redTeams, @blueTeams, @redSurrogates, @blueSurrogates, @redDqs, @blueDqs,
       @winner, @winnerImputed, @redScore, @blueScore, @redRpEarned, @blueRpEarned,
       @hasScoreBreakdown, @scoreBreakdownRaw, @replayed, @replayDetectedAt, @videoKey
     )
     ON CONFLICT(match_key) DO UPDATE SET
       comp_level = excluded.comp_level,
       match_number = excluded.match_number,
       set_number = excluded.set_number,
       sort_time = excluded.sort_time,
       red_teams = excluded.red_teams,
       blue_teams = excluded.blue_teams,
       red_surrogates = excluded.red_surrogates,
       blue_surrogates = excluded.blue_surrogates,
       red_dqs = excluded.red_dqs,
       blue_dqs = excluded.blue_dqs,
       winner = excluded.winner,
       winner_imputed = excluded.winner_imputed,
       red_score = excluded.red_score,
       blue_score = excluded.blue_score,
       red_rp_earned = excluded.red_rp_earned,
       blue_rp_earned = excluded.blue_rp_earned,
       has_score_breakdown = excluded.has_score_breakdown,
       score_breakdown_raw = excluded.score_breakdown_raw,
       replayed = excluded.replayed,
       replay_detected_at = excluded.replay_detected_at,
       video_key = excluded.video_key`
  ).run({
    matchKey: match.matchKey,
    eventKey: match.eventKey,
    compLevel: match.compLevel,
    matchNumber: match.matchNumber,
    setNumber: match.setNumber,
    sortTime: match.sortTime,
    redTeams: JSON.stringify(match.redTeams),
    blueTeams: JSON.stringify(match.blueTeams),
    redSurrogates: JSON.stringify(match.redSurrogates),
    blueSurrogates: JSON.stringify(match.blueSurrogates),
    redDqs: JSON.stringify(match.redDqs),
    blueDqs: JSON.stringify(match.blueDqs),
    winner: match.winner,
    winnerImputed: match.winnerImputed ? 1 : 0,
    redScore: match.redScore,
    blueScore: match.blueScore,
    redRpEarned: match.redRpEarned,
    blueRpEarned: match.blueRpEarned,
    hasScoreBreakdown: match.hasScoreBreakdown ? 1 : 0,
    scoreBreakdownRaw: match.scoreBreakdownRaw,
    replayed: replayed ? 1 : 0,
    replayDetectedAt,
    videoKey: match.videoKey,
  });
}

interface MatchRow {
  match_key: string;
  event_key: string;
  comp_level: string;
  match_number: number;
  set_number: number;
  red_teams: string;
  blue_teams: string;
  red_surrogates: string;
  blue_surrogates: string;
  red_dqs: string;
  blue_dqs: string;
  winner: string | null;
  red_score: number | null;
  blue_score: number | null;
  red_rp_earned: number | null;
  blue_rp_earned: number | null;
  has_score_breakdown: number;
  score_breakdown_raw: string | null;
  event_type: number;
  /** `events.week`, 0 indexed; NULL for championship, preseason and offseason events. */
  week: number | null;
}

export interface ChronologicalQueryOptions {
  /** Restrict to a single event. */
  eventKey?: string;
  /** Restrict to a single season. */
  year?: number;
  /** Drop offseason (99) and Week 0 (100) matches. The default for anything feeding ratings or scoring. */
  excludeOffseason?: boolean;
}

/**
 * Played matches only (a winner is recorded). `sort_time` collides across events,
 * so ties break on event_key, comp level, set and match number to give a total
 * order.
 */
export function selectMatchesChronological(
  db: Corpus,
  options: ChronologicalQueryOptions = {}
): MatchResult[] {
  const clauses: string[] = ["m.winner IS NOT NULL"];
  const params: Record<string, string | number> = {};

  if (options.eventKey !== undefined) {
    clauses.push("m.event_key = @eventKey");
    params["eventKey"] = options.eventKey;
  }
  if (options.year !== undefined) {
    clauses.push("e.year = @year");
    params["year"] = options.year;
  }
  if (options.excludeOffseason === true) {
    clauses.push(OFFICIAL_EVENT_SQL);
  }

  const rows = db
    .prepare(
      `SELECT m.match_key, m.event_key, m.comp_level, m.match_number, m.set_number,
              m.red_teams, m.blue_teams, m.red_surrogates, m.blue_surrogates,
              m.red_dqs, m.blue_dqs,
              m.winner, m.red_score, m.blue_score, m.red_rp_earned, m.blue_rp_earned,
              m.has_score_breakdown, m.score_breakdown_raw, e.event_type, e.week
       FROM matches m
       JOIN events e ON e.event_key = m.event_key
       WHERE ${clauses.join(" AND ")}
       ORDER BY
         m.sort_time ASC,
         m.event_key ASC,
         CASE m.comp_level
           WHEN 'qm' THEN 0 WHEN 'ef' THEN 1 WHEN 'qf' THEN 2 WHEN 'sf' THEN 3 WHEN 'f' THEN 4
           ELSE 5
         END ASC,
         m.set_number ASC,
         m.match_number ASC`
    )
    .all(params) as MatchRow[];

  return rows.map((row) => ({
    matchKey: row.match_key,
    eventKey: row.event_key,
    compLevel: row.comp_level as CompLevel,
    setNumber: row.set_number,
    matchNumber: row.match_number,
    redTeams: JSON.parse(row.red_teams) as string[],
    blueTeams: JSON.parse(row.blue_teams) as string[],
    redSurrogates: JSON.parse(row.red_surrogates) as string[],
    blueSurrogates: JSON.parse(row.blue_surrogates) as string[],
    redDqs: JSON.parse(row.red_dqs) as string[],
    blueDqs: JSON.parse(row.blue_dqs) as string[],
    winner: row.winner as "red" | "blue" | "tie",
    redScore: row.red_score ?? 0,
    blueScore: row.blue_score ?? 0,
    redRpEarned: row.red_rp_earned,
    blueRpEarned: row.blue_rp_earned,
    hasScoreBreakdown: row.has_score_breakdown === 1,
    scoreBreakdownRaw: row.score_breakdown_raw,
    eventType: row.event_type,
    week: row.week ?? null,
  }));
}

interface ScheduledMatchRow {
  match_key: string;
  event_key: string;
  comp_level: string;
  match_number: number;
  set_number: number;
  red_teams: string;
  blue_teams: string;
  red_surrogates: string;
  blue_surrogates: string;
  event_type: number;
  /** See `MatchRow.week`. */
  week: number | null;
}

/** Same options as `ChronologicalQueryOptions`. */
export type ScheduledMatchQueryOptions = ChronologicalQueryOptions;

/**
 * The unplayed counterpart of `selectMatchesChronological`, in the same order.
 * Result columns are never selected, so an algorithm cannot leak them.
 */
export function selectScheduledMatches(
  db: Corpus,
  options: ScheduledMatchQueryOptions = {}
): UpcomingMatch[] {
  const clauses: string[] = ["m.winner IS NULL"];
  const params: Record<string, string | number> = {};

  if (options.eventKey !== undefined) {
    clauses.push("m.event_key = @eventKey");
    params["eventKey"] = options.eventKey;
  }
  if (options.year !== undefined) {
    clauses.push("e.year = @year");
    params["year"] = options.year;
  }
  if (options.excludeOffseason === true) {
    clauses.push(OFFICIAL_EVENT_SQL);
  }

  const rows = db
    .prepare(
      `SELECT m.match_key, m.event_key, m.comp_level, m.match_number, m.set_number,
              m.red_teams, m.blue_teams, m.red_surrogates, m.blue_surrogates,
              e.event_type, e.week
       FROM matches m
       JOIN events e ON e.event_key = m.event_key
       WHERE ${clauses.join(" AND ")}
       ORDER BY
         m.sort_time ASC,
         m.event_key ASC,
         CASE m.comp_level
           WHEN 'qm' THEN 0 WHEN 'ef' THEN 1 WHEN 'qf' THEN 2 WHEN 'sf' THEN 3 WHEN 'f' THEN 4
           ELSE 5
         END ASC,
         m.set_number ASC,
         m.match_number ASC`
    )
    .all(params) as ScheduledMatchRow[];

  return rows.map((row) => ({
    matchKey: row.match_key,
    eventKey: row.event_key,
    compLevel: row.comp_level as CompLevel,
    setNumber: row.set_number,
    matchNumber: row.match_number,
    redTeams: JSON.parse(row.red_teams) as string[],
    blueTeams: JSON.parse(row.blue_teams) as string[],
    redSurrogates: JSON.parse(row.red_surrogates) as string[],
    blueSurrogates: JSON.parse(row.blue_surrogates) as string[],
    eventType: row.event_type,
    week: row.week ?? null,
  }));
}

/** Matches with no event row. `integrity.test.ts` asserts 0. */
export function selectOrphanMatchCount(db: Corpus): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) as n FROM matches m
       LEFT JOIN events e ON e.event_key = m.event_key
       WHERE e.event_key IS NULL`
    )
    .get() as { n: number };
  return row.n;
}

/** Winners derived from scores. Valid data, so tests report it and never assert it. */
export function selectImputedWinnerCount(db: Corpus): number {
  const row = db.prepare(`SELECT COUNT(*) as n FROM matches WHERE winner_imputed = 1`).get() as { n: number };
  return row.n;
}

export function readEtag(db: Corpus, url: string): string | undefined {
  const row = db.prepare(`SELECT etag FROM http_cache WHERE url = ?`).get(url) as
    | { etag: string }
    | undefined;
  return row?.etag;
}

export function writeEtag(db: Corpus, url: string, etag: string): void {
  db.prepare(
    `INSERT INTO http_cache (url, etag, fetched_at) VALUES (@url, @etag, @fetchedAt)
     ON CONFLICT(url) DO UPDATE SET etag = excluded.etag, fetched_at = excluded.fetched_at`
  ).run({ url, etag, fetchedAt: new Date().toISOString() });
}

export interface IngestRunRecord {
  runId: string;
  startedAt: string;
  finishedAt: string | null;
  seasonStart: number;
  seasonEnd: number;
  requestCount: number;
  cacheHitCount: number;
  completed: boolean;
}

/** Upserts an ingest run. Each call is durable, so an interrupted run leaves a partial record. */
export function recordIngestRun(db: Corpus, run: IngestRunRecord): void {
  db.prepare(
    `INSERT INTO ingest_runs (
       run_id, started_at, finished_at, season_start, season_end,
       request_count, cache_hit_count, completed
     ) VALUES (
       @runId, @startedAt, @finishedAt, @seasonStart, @seasonEnd,
       @requestCount, @cacheHitCount, @completed
     )
     ON CONFLICT(run_id) DO UPDATE SET
       finished_at = excluded.finished_at,
       request_count = excluded.request_count,
       cache_hit_count = excluded.cache_hit_count,
       completed = excluded.completed`
  ).run({
    runId: run.runId,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    seasonStart: run.seasonStart,
    seasonEnd: run.seasonEnd,
    requestCount: run.requestCount,
    cacheHitCount: run.cacheHitCount,
    completed: run.completed ? 1 : 0,
  });
}

interface IngestRunRow {
  run_id: string;
  started_at: string;
  finished_at: string | null;
  season_start: number;
  season_end: number;
  request_count: number;
  cache_hit_count: number;
  completed: number;
}

/** Runs never marked complete. */
export function findIncompleteIngestRuns(db: Corpus): IngestRunRecord[] {
  const rows = db
    .prepare(`SELECT * FROM ingest_runs WHERE completed = 0 ORDER BY started_at ASC`)
    .all() as IngestRunRow[];
  return rows.map((row) => ({
    runId: row.run_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    seasonStart: row.season_start,
    seasonEnd: row.season_end,
    requestCount: row.request_count,
    cacheHitCount: row.cache_hit_count,
    completed: row.completed === 1,
  }));
}

export interface CorpusTeamMedia {
  teamKey: string;
  year: number;
  /** NULL means "checked, none found". */
  imageUrl: string | null;
  mediaType: string | null;
  fetchedAt: string;
}

/** Upserts a team's photo answer. A null `imageUrl` is written, so the team is not checked again. */
export function upsertTeamMedia(db: Corpus, media: CorpusTeamMedia): void {
  db.prepare(
    `INSERT INTO team_media (team_key, year, image_url, media_type, fetched_at)
     VALUES (@teamKey, @year, @imageUrl, @mediaType, @fetchedAt)
     ON CONFLICT(team_key, year) DO UPDATE SET
       image_url = excluded.image_url,
       media_type = excluded.media_type,
       fetched_at = excluded.fetched_at`
  ).run({
    teamKey: media.teamKey,
    year: media.year,
    imageUrl: media.imageUrl,
    mediaType: media.mediaType,
    fetchedAt: media.fetchedAt,
  });
}

interface TeamMediaRow {
  team_key: string;
  image_url: string | null;
  media_type: string | null;
}

/** A season's team media by team key. */
export function selectTeamMediaForYear(
  db: Corpus,
  year: number
): Map<string, { imageUrl: string | null; mediaType: string | null }> {
  const rows = db
    .prepare(`SELECT team_key, image_url, media_type FROM team_media WHERE year = ?`)
    .all(year) as TeamMediaRow[];
  const result = new Map<string, { imageUrl: string | null; mediaType: string | null }>();
  for (const row of rows) {
    result.set(row.team_key, { imageUrl: row.image_url, mediaType: row.media_type });
  }
  return result;
}

export interface CorpusEventRanking {
  eventKey: string;
  teamKey: string;
  rank: number;
  totalTeams: number;
  fetchedAt: string;
  /** `record` and `sort_orders[0]` from TBA. Omitting one writes NULL over the old value. */
  recordWins?: number | null;
  recordLosses?: number | null;
  recordTies?: number | null;
  rankingScore?: number | null;
}

/** Upserts one team's standing at one event. */
export function upsertEventRanking(db: Corpus, ranking: CorpusEventRanking): void {
  db.prepare(
    `INSERT INTO event_rankings (event_key, team_key, rank, total_teams, fetched_at, record_wins, record_losses, record_ties, ranking_score)
     VALUES (@eventKey, @teamKey, @rank, @totalTeams, @fetchedAt, @recordWins, @recordLosses, @recordTies, @rankingScore)
     ON CONFLICT(event_key, team_key) DO UPDATE SET
       rank = excluded.rank,
       total_teams = excluded.total_teams,
       fetched_at = excluded.fetched_at,
       record_wins = excluded.record_wins,
       record_losses = excluded.record_losses,
       record_ties = excluded.record_ties,
       ranking_score = excluded.ranking_score`
  ).run({
    eventKey: ranking.eventKey,
    teamKey: ranking.teamKey,
    rank: ranking.rank,
    totalTeams: ranking.totalTeams,
    fetchedAt: ranking.fetchedAt,
    recordWins: ranking.recordWins ?? null,
    recordLosses: ranking.recordLosses ?? null,
    recordTies: ranking.recordTies ?? null,
    rankingScore: ranking.rankingScore ?? null,
  });
}

interface EventRankingRow {
  event_key: string;
  team_key: string;
  rank: number;
  total_teams: number;
  record_wins: number | null;
  record_losses: number | null;
  record_ties: number | null;
  ranking_score: number | null;
}

/**
 * A season's event rankings, `event_key -> team_key`. Callers look up by key,
 * never by position.
 */
export function selectEventRankingsForSeason(
  db: Corpus,
  season: number
): Map<
  string,
  Map<
    string,
    {
      rank: number;
      totalTeams: number;
      recordWins: number | null;
      recordLosses: number | null;
      recordTies: number | null;
      rankingScore: number | null;
    }
  >
> {
  const rows = db
    .prepare(
      `SELECT er.event_key, er.team_key, er.rank, er.total_teams,
              er.record_wins, er.record_losses, er.record_ties, er.ranking_score
       FROM event_rankings er
       JOIN events e ON e.event_key = er.event_key
       WHERE e.year = ?`
    )
    .all(season) as EventRankingRow[];
  const result = new Map<
    string,
    Map<
      string,
      {
        rank: number;
        totalTeams: number;
        recordWins: number | null;
        recordLosses: number | null;
        recordTies: number | null;
        rankingScore: number | null;
      }
    >
  >();
  for (const row of rows) {
    if (!result.has(row.event_key)) result.set(row.event_key, new Map());
    result.get(row.event_key)!.set(row.team_key, {
      rank: row.rank,
      totalTeams: row.total_teams,
      recordWins: row.record_wins,
      recordLosses: row.record_losses,
      recordTies: row.record_ties,
      rankingScore: row.ranking_score,
    });
  }
  return result;
}

export interface CorpusEventAlliance {
  eventKey: string;
  allianceNumber: number;
  name: string | null;
  picks: string[];
  declines: string[];
  statusRaw: string | null;
  fetchedAt: string;
}

/** `record` is derived from `status_raw`; `declines` is not read. */
export interface EventAllianceSelection {
  allianceNumber: number;
  name: string | null;
  picks: string[];
  /**
   * Playoff record. `null` for any missing or unreadable status, never a made up
   * 0-0-0.
   */
  record: { wins: number; losses: number; ties: number } | null;
}

// Lives in `alliances.ts` so the Worker can use it without `better-sqlite3`.
export { parseAllianceRecord };

/** Upserts one playoff alliance. */
export function upsertEventAlliance(db: Corpus, alliance: CorpusEventAlliance): void {
  db.prepare(
    `INSERT INTO event_alliances (event_key, alliance_number, name, picks, declines, status_raw, fetched_at)
     VALUES (@eventKey, @allianceNumber, @name, @picks, @declines, @statusRaw, @fetchedAt)
     ON CONFLICT(event_key, alliance_number) DO UPDATE SET
       name = excluded.name,
       picks = excluded.picks,
       declines = excluded.declines,
       status_raw = excluded.status_raw,
       fetched_at = excluded.fetched_at`
  ).run({
    eventKey: alliance.eventKey,
    allianceNumber: alliance.allianceNumber,
    name: alliance.name,
    picks: JSON.stringify(alliance.picks),
    declines: JSON.stringify(alliance.declines),
    statusRaw: alliance.statusRaw,
    fetchedAt: alliance.fetchedAt,
  });
}

interface EventAllianceRow {
  event_key: string;
  alliance_number: number;
  name: string | null;
  picks: string;
  status_raw: string | null;
}

/**
 * A season's alliances by event, ordered by alliance number (seed order is part
 * of the contract). Events with none are absent.
 */
export function selectEventAlliancesForSeason(
  db: Corpus,
  season: number
): Map<string, EventAllianceSelection[]> {
  const rows = db
    .prepare(
      `SELECT ea.event_key, ea.alliance_number, ea.name, ea.picks, ea.status_raw
       FROM event_alliances ea
       JOIN events e ON e.event_key = ea.event_key
       WHERE e.year = ?
       ORDER BY ea.event_key, ea.alliance_number`
    )
    .all(season) as EventAllianceRow[];
  const result = new Map<string, EventAllianceSelection[]>();
  for (const row of rows) {
    if (!result.has(row.event_key)) result.set(row.event_key, []);
    result.get(row.event_key)!.push({
      allianceNumber: row.alliance_number,
      name: row.name,
      picks: JSON.parse(row.picks) as string[],
      record: parseAllianceRecord(row.status_raw),
    });
  }
  return result;
}

export interface SelectTeamKeysForYearOptions {
  /** Drop matches from unofficial events. */
  excludeOffseason?: boolean;
  /**
   * Events to skip. The publisher passes cancelled events so the year dropdown
   * never offers a year whose team page it does not write.
   */
  excludeEventKeys?: ReadonlySet<string>;
}

interface TeamKeysRow {
  event_key: string;
  red_teams: string;
  blue_teams: string;
}

/** Sorted team keys on any match, played or scheduled, in a season. */
export function selectTeamKeysForYear(
  db: Corpus,
  year: number,
  options: SelectTeamKeysForYearOptions = {}
): string[] {
  const clauses: string[] = ["e.year = @year"];
  const params: Record<string, string | number> = { year };

  if (options.excludeOffseason === true) {
    clauses.push(OFFICIAL_EVENT_SQL);
  }

  const rows = db
    .prepare(
      `SELECT m.event_key, m.red_teams, m.blue_teams
       FROM matches m
       JOIN events e ON e.event_key = m.event_key
       WHERE ${clauses.join(" AND ")}`
    )
    .all(params) as TeamKeysRow[];

  const teamKeys = new Set<string>();
  for (const row of rows) {
    if (options.excludeEventKeys?.has(row.event_key) === true) continue;
    for (const key of JSON.parse(row.red_teams) as string[]) teamKeys.add(key);
    for (const key of JSON.parse(row.blue_teams) as string[]) teamKeys.add(key);
  }
  return [...teamKeys].sort();
}

interface CorpusSeasonRow {
  year: number;
}

export interface CorpusDistrict {
  /** TBA's year prefixed key, e.g. "2026fnc". Not the same as `events.district_key`. */
  districtKey: string;
  year: number;
  abbreviation: string;
  displayName: string;
  /** NULL when TBA published no count, never a guessed 0. */
  dcmpSlots: number | null;
  cmpSlots: number | null;
  fetchedAt: string;
}

/** Upserts one district year. */
export function upsertDistrict(db: Corpus, district: CorpusDistrict): void {
  db.prepare(
    `INSERT INTO districts (district_key, year, abbreviation, display_name, dcmp_slots, cmp_slots, fetched_at)
     VALUES (@districtKey, @year, @abbreviation, @displayName, @dcmpSlots, @cmpSlots, @fetchedAt)
     ON CONFLICT(district_key) DO UPDATE SET
       year = excluded.year,
       abbreviation = excluded.abbreviation,
       display_name = excluded.display_name,
       dcmp_slots = excluded.dcmp_slots,
       cmp_slots = excluded.cmp_slots,
       fetched_at = excluded.fetched_at`
  ).run({
    districtKey: district.districtKey,
    year: district.year,
    abbreviation: district.abbreviation,
    displayName: district.displayName,
    dcmpSlots: district.dcmpSlots,
    cmpSlots: district.cmpSlots,
    fetchedAt: district.fetchedAt,
  });
}

/**
 * Removes districts TBA no longer lists, with their rankings. TBA can re-key one
 * after the season (Texas 2026), which would publish twice.
 */
export function deleteDistrictsNotListed(db: Corpus, year: number, listedKeys: readonly string[]): string[] {
  const listed = new Set(listedKeys);
  const stale = selectDistrictsForYear(db, year)
    .map((d) => d.districtKey)
    .filter((key) => !listed.has(key));
  for (const key of stale) {
    db.prepare(`DELETE FROM district_rankings WHERE district_key = ?`).run(key);
    db.prepare(`DELETE FROM districts WHERE district_key = ?`).run(key);
  }
  return stale;
}

interface DistrictRow {
  district_key: string;
  year: number;
  abbreviation: string;
  display_name: string;
  dcmp_slots: number | null;
  cmp_slots: number | null;
  fetched_at: string;
}

/** Every stored district for a season. */
export function selectDistrictsForYear(db: Corpus, year: number): CorpusDistrict[] {
  const rows = db
    .prepare(
      `SELECT district_key, year, abbreviation, display_name, dcmp_slots, cmp_slots, fetched_at
       FROM districts WHERE year = ?`
    )
    .all(year) as DistrictRow[];
  return rows.map((row) => ({
    districtKey: row.district_key,
    year: row.year,
    abbreviation: row.abbreviation,
    displayName: row.display_name,
    dcmpSlots: row.dcmp_slots,
    cmpSlots: row.cmp_slots,
    fetchedAt: row.fetched_at,
  }));
}

export interface CorpusDistrictRanking {
  districtKey: string;
  teamKey: string;
  rank: number;
  pointTotal: number;
  rookieBonus: number;
  adjustments: number;
  /** TBA's `event_points`, verbatim JSON. The publisher parses it. */
  eventPointsRaw: string;
  fetchedAt: string;
}

/** Upserts one team's district ranking. */
export function upsertDistrictRanking(db: Corpus, ranking: CorpusDistrictRanking): void {
  db.prepare(
    `INSERT INTO district_rankings (district_key, team_key, rank, point_total, rookie_bonus, adjustments, event_points_raw, fetched_at)
     VALUES (@districtKey, @teamKey, @rank, @pointTotal, @rookieBonus, @adjustments, @eventPointsRaw, @fetchedAt)
     ON CONFLICT(district_key, team_key) DO UPDATE SET
       rank = excluded.rank,
       point_total = excluded.point_total,
       rookie_bonus = excluded.rookie_bonus,
       adjustments = excluded.adjustments,
       event_points_raw = excluded.event_points_raw,
       fetched_at = excluded.fetched_at`
  ).run({
    districtKey: ranking.districtKey,
    teamKey: ranking.teamKey,
    rank: ranking.rank,
    pointTotal: ranking.pointTotal,
    rookieBonus: ranking.rookieBonus,
    adjustments: ranking.adjustments,
    eventPointsRaw: ranking.eventPointsRaw,
    fetchedAt: ranking.fetchedAt,
  });
}

interface DistrictRankingRow {
  district_key: string;
  team_key: string;
  rank: number;
  point_total: number;
  rookie_bonus: number;
  adjustments: number;
  event_points_raw: string;
  fetched_at: string;
}

/** A district's rankings by rank. */
export function selectDistrictRankings(db: Corpus, districtKey: string): CorpusDistrictRanking[] {
  const rows = db
    .prepare(
      `SELECT district_key, team_key, rank, point_total, rookie_bonus, adjustments, event_points_raw, fetched_at
       FROM district_rankings WHERE district_key = ? ORDER BY rank ASC`
    )
    .all(districtKey) as DistrictRankingRow[];
  return rows.map((row) => ({
    districtKey: row.district_key,
    teamKey: row.team_key,
    rank: row.rank,
    pointTotal: row.point_total,
    rookieBonus: row.rookie_bonus,
    adjustments: row.adjustments,
    eventPointsRaw: row.event_points_raw,
    fetchedAt: row.fetched_at,
  }));
}

export interface CorpusEventTeam {
  eventKey: string;
  teamKey: string;
  fetchedAt: string;
}

/** Upserts one registration: the only way to know a team has an event ahead. */
export function upsertEventTeam(db: Corpus, eventTeam: CorpusEventTeam): void {
  db.prepare(
    `INSERT INTO event_teams (event_key, team_key, fetched_at)
     VALUES (@eventKey, @teamKey, @fetchedAt)
     ON CONFLICT(event_key, team_key) DO UPDATE SET
       fetched_at = excluded.fetched_at`
  ).run({ eventKey: eventTeam.eventKey, teamKey: eventTeam.teamKey, fetchedAt: eventTeam.fetchedAt });
}

interface EventTeamRow {
  event_key: string;
  team_key: string;
}

/** Registrations by event key. Events with none are absent. */
export function selectEventTeamsForEvents(db: Corpus, eventKeys: string[]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (eventKeys.length === 0) return result;
  const placeholders = eventKeys.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT event_key, team_key FROM event_teams WHERE event_key IN (${placeholders})`)
    .all(...eventKeys) as EventTeamRow[];
  for (const row of rows) {
    if (!result.has(row.event_key)) result.set(row.event_key, []);
    result.get(row.event_key)!.push(row.team_key);
  }
  return result;
}

export interface CorpusEventAward {
  eventKey: string;
  awardType: number;
  teamKey: string;
  year: number;
  fetchedAt: string;
}

/** Upserts one award recipient. */
export function upsertEventAward(db: Corpus, award: CorpusEventAward): void {
  db.prepare(
    `INSERT INTO event_awards (event_key, award_type, team_key, year, fetched_at)
     VALUES (@eventKey, @awardType, @teamKey, @year, @fetchedAt)
     ON CONFLICT(event_key, award_type, team_key) DO UPDATE SET
       year = excluded.year,
       fetched_at = excluded.fetched_at`
  ).run({
    eventKey: award.eventKey,
    awardType: award.awardType,
    teamKey: award.teamKey,
    year: award.year,
    fetchedAt: award.fetchedAt,
  });
}

interface EventAwardRow {
  event_key: string;
  award_type: number;
  team_key: string;
  year: number;
  fetched_at: string;
}

/** Awards by event key. Events with none are absent. */
export function selectEventAwardsForEvents(db: Corpus, eventKeys: string[]): Map<string, CorpusEventAward[]> {
  const result = new Map<string, CorpusEventAward[]>();
  if (eventKeys.length === 0) return result;
  const placeholders = eventKeys.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT event_key, award_type, team_key, year, fetched_at FROM event_awards WHERE event_key IN (${placeholders})`
    )
    .all(...eventKeys) as EventAwardRow[];
  for (const row of rows) {
    if (!result.has(row.event_key)) result.set(row.event_key, []);
    result.get(row.event_key)!.push({
      eventKey: row.event_key,
      awardType: row.award_type,
      teamKey: row.team_key,
      year: row.year,
      fetchedAt: row.fetched_at,
    });
  }
  return result;
}

/**
 * A row of the unfiltered `event_awards_all` table. `teamKey` and `awardee` are
 * nullable as in TBA. The index fields are positional (see `schema.sql`).
 */
export interface CorpusEventAwardAll {
  eventKey: string;
  awardType: number;
  awardIndex: number;
  recipientIndex: number;
  teamKey: string | null;
  awardee: string | null;
  name: string;
  year: number;
  fetchedAt: string;
}

/**
 * Replaces one event's rows in one transaction. Delete then insert, not upsert:
 * the key is positional, so a shrunken award list would leave stale rows that
 * look real.
 */
export function replaceEventAwardsAll(
  db: Corpus,
  eventKey: string,
  rows: readonly Omit<CorpusEventAwardAll, "eventKey">[]
): void {
  const deleteStmt = db.prepare(`DELETE FROM event_awards_all WHERE event_key = ?`);
  const insertStmt = db.prepare(
    `INSERT INTO event_awards_all
       (event_key, award_type, award_index, recipient_index, team_key, awardee, name, year, fetched_at)
     VALUES (@eventKey, @awardType, @awardIndex, @recipientIndex, @teamKey, @awardee, @name, @year, @fetchedAt)`
  );
  const replace = db.transaction((toInsert: readonly Omit<CorpusEventAwardAll, "eventKey">[]) => {
    deleteStmt.run(eventKey);
    for (const row of toInsert) {
      insertStmt.run({
        eventKey,
        awardType: row.awardType,
        awardIndex: row.awardIndex,
        recipientIndex: row.recipientIndex,
        teamKey: row.teamKey,
        awardee: row.awardee,
        name: row.name,
        year: row.year,
        fetchedAt: row.fetchedAt,
      });
    }
  });
  replace(rows);
}

interface EventAwardAllRow {
  event_key: string;
  award_type: number;
  award_index: number;
  recipient_index: number;
  team_key: string | null;
  awardee: string | null;
  name: string;
  year: number;
  fetched_at: string;
}

/** A season's award rows in a fixed order. `year` is stored on the row, so no join is needed. */
export function selectEventAwardsAllForYear(db: Corpus, year: number): CorpusEventAwardAll[] {
  const rows = db
    .prepare(
      `SELECT event_key, award_type, award_index, recipient_index, team_key, awardee, name, year, fetched_at
       FROM event_awards_all WHERE year = ?
       ORDER BY event_key ASC, award_index ASC, recipient_index ASC`
    )
    .all(year) as EventAwardAllRow[];
  return rows.map((row) => ({
    eventKey: row.event_key,
    awardType: row.award_type,
    awardIndex: row.award_index,
    recipientIndex: row.recipient_index,
    teamKey: row.team_key,
    awardee: row.awardee,
    name: row.name,
    year: row.year,
    fetchedAt: row.fetched_at,
  }));
}

/**
 * Seasons with official matches. The source for `corpusSeasons`: eligibility
 * comes from the data, not from a `--seasons` range.
 */
export function selectCorpusSeasons(db: Corpus): number[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT e.year AS year
       FROM matches m
       JOIN events e ON e.event_key = m.event_key
       WHERE ${OFFICIAL_EVENT_SQL}
       ORDER BY e.year ASC`
    )
    .all() as CorpusSeasonRow[];
  return rows.map((row) => row.year);
}
