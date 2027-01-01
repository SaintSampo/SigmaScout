/**
 * SPR data loading. Matches come from `packages/ingest/db.ts`'s
 * `selectMatchesChronological`, so SPR is scored on the same population and order as
 * every other algorithm (official play only). Nothing fitted in `packages/harness`
 * is imported here.
 */
import { OFFICIAL_EVENT_SQL, openCorpusReadOnly, selectMatchesChronological } from "../ingest/db.js";

export interface BprMatch {
  matchKey: string;
  eventKey: string;
  year: number;
  compLevel: string;
  sortTime: number;
  /** TBA competition week, 0-indexed (week 0 is "Week 1"); null for champs. */
  week: number | null;
  redTeams: string[];
  blueTeams: string[];
  /** Alliance score minus foul and adjust points. */
  redOut: number;
  blueOut: number;
  /** Raw score, kept so the correction itself can be ablated. */
  redRaw: number;
  blueRaw: number;
  /** Foul points *awarded to* this alliance, i.e. conceded by the opponent. */
  redFoul: number;
  blueFoul: number;
  /** TBA `adjustPoints`: a scorekeeper correction tied to no robot. */
  redAdjust: number;
  blueAdjust: number;
  winner: "red" | "blue" | "tie";
  /** A match with a surrogate on either alliance is not scored, but still updates the model. */
  redSurrogates: string[];
  blueSurrogates: string[];
  /** TBA `dq_team_keys`. */
  redDqs: string[];
  blueDqs: string[];
  /** TBA event type. 2, 3 and 4 are the championship levels. */
  eventType: number;
}

/**
 * Must match `correctionsOf` in `packages/core/algorithms/spr.ts` (checked by
 * `scoringTarget.test.ts`). A malformed breakdown yields zeros, never a skipped match.
 */
export interface ScoreCorrections {
  readonly redFoul: number;
  readonly blueFoul: number;
  readonly redAdjust: number;
  readonly blueAdjust: number;
}

const ZERO_CORRECTIONS: ScoreCorrections = { redFoul: 0, blueFoul: 0, redAdjust: 0, blueAdjust: 0 };

function numberField(alliance: Record<string, unknown>, field: string): number {
  const v = alliance[field];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function allianceFields(parsed: unknown, side: "red" | "blue"): Record<string, unknown> | null {
  if (parsed === null || typeof parsed !== "object") return null;
  const alliance = (parsed as Record<string, unknown>)[side];
  return alliance !== null && typeof alliance === "object" ? (alliance as Record<string, unknown>) : null;
}

export function correctionsOf(raw: string | null): ScoreCorrections {
  if (raw === null) return ZERO_CORRECTIONS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return ZERO_CORRECTIONS;
  }
  const red = allianceFields(parsed, "red");
  const blue = allianceFields(parsed, "blue");
  return {
    redFoul: red ? numberField(red, "foulPoints") : 0,
    blueFoul: blue ? numberField(blue, "foulPoints") : 0,
    redAdjust: red ? numberField(red, "adjustPoints") : 0,
    blueAdjust: blue ? numberField(blue, "adjustPoints") : 0,
  };
}

interface EventRow {
  event_key: string;
  year: number;
  week: number | null;
}

interface SortRow {
  match_key: string;
  sort_time: number;
}

/** Data oddities are counted, not filtered: the selector reads a null score as 0. */
export interface LoadDiagnostics {
  /** Matches with a winner but a null red or blue score. Expected: 0. */
  nullScoreWithWinner: number;
}

let lastDiagnostics: LoadDiagnostics = { nullScoreWithWinner: 0 };

/** Diagnostics from the most recent `loadMatches` call. */
export function loadDiagnostics(): LoadDiagnostics {
  return lastDiagnostics;
}

/**
 * Every played official match in the selector's order. Do not re-sort by match key:
 * that would put `qm10` before `qm9`.
 */
export function loadMatches(corpusPath: string): BprMatch[] {
  const db = openCorpusReadOnly(corpusPath);
  try {
    const rows = selectMatchesChronological(db, { excludeOffseason: true });

    const events = new Map<string, { year: number; week: number | null }>();
    for (const e of db
      .prepare<[], EventRow>(`select event_key, year, week from events`)
      .all()) {
      events.set(e.event_key, { year: e.year, week: e.week });
    }

    const sortTimes = new Map<string, number>();
    for (const s of db
      .prepare<[], SortRow>(`select match_key, sort_time from matches`)
      .all()) {
      sortTimes.set(s.match_key, s.sort_time);
    }

    // Counted, never filtered. See LoadDiagnostics.
    const nullScoreWithWinner = (
      db
        .prepare<[], { c: number }>(
          `select count(*) as c
             from matches m
             join events e using(event_key)
            where ${OFFICIAL_EVENT_SQL}
              and m.winner is not null
              and (m.red_score is null or m.blue_score is null)`,
        )
        .get() ?? { c: 0 }
    ).c;
    lastDiagnostics = { nullScoreWithWinner };

    const out: BprMatch[] = [];
    for (const r of rows) {
      const meta = events.get(r.eventKey);
      if (meta === undefined) {
        // Unreachable: the selector inner-joins events, so every row has one.
        throw new Error(`bpr/data: no events row for ${r.eventKey}`);
      }
      const { redFoul, blueFoul, redAdjust, blueAdjust } = correctionsOf(r.scoreBreakdownRaw);
      out.push({
        matchKey: r.matchKey,
        eventKey: r.eventKey,
        year: meta.year,
        compLevel: r.compLevel,
        sortTime: sortTimes.get(r.matchKey) ?? 0,
        week: meta.week,
        redTeams: [...r.redTeams],
        blueTeams: [...r.blueTeams],
        redOut: r.redScore - redFoul - redAdjust,
        blueOut: r.blueScore - blueFoul - blueAdjust,
        redRaw: r.redScore,
        blueRaw: r.blueScore,
        redFoul,
        blueFoul,
        redAdjust,
        blueAdjust,
        winner: r.winner,
        redSurrogates: [...r.redSurrogates],
        blueSurrogates: [...r.blueSurrogates],
        redDqs: [...r.redDqs],
        blueDqs: [...r.blueDqs],
        eventType: r.eventType,
      });
    }
    return out;
  } finally {
    db.close();
  }
}

/** A surrogate-affected match is excluded from scoring. Shared so every caller uses one rule. */
export function isSurrogateAffected(m: BprMatch): boolean {
  return m.redSurrogates.length > 0 || m.blueSurrogates.length > 0;
}
