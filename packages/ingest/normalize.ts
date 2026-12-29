/**
 * TBA event and match to corpus rows. `score_breakdown` is stored verbatim and
 * a missing one stays `null`, never zeros.
 */
import type { CompLevel } from "../core/algorithms/types.js";
import type { TbaEvent, TbaMatch } from "./schemas.js";

export interface CorpusEvent {
  eventKey: string;
  year: number;
  eventType: number;
  isOffseason: boolean;
  startDate: string;
  /** TBA's event name, never the key. */
  name: string;
  /** Competition week; `null` for offseason and preseason. */
  week: number | null;
  country: string | null;
  stateProv: string | null;
  /**
   * The short district abbreviation (`ne`, `fim`), not the year prefixed
   * `district.key`, so district filters survive a year change.
   */
  districtKey: string | null;
}

export interface CorpusMatch {
  matchKey: string;
  eventKey: string;
  compLevel: CompLevel;
  matchNumber: number;
  setNumber: number;
  sortTime: number;
  redTeams: string[];
  blueTeams: string[];
  redSurrogates: string[];
  blueSurrogates: string[];
  redDqs: string[];
  blueDqs: string[];
  winner: "red" | "blue" | "tie" | null;
  winnerImputed: boolean;
  redScore: number | null;
  blueScore: number | null;
  redRpEarned: number | null;
  blueRpEarned: number | null;
  hasScoreBreakdown: boolean;
  scoreBreakdownRaw: string | null;
  /** See `extractVideoKey`. */
  videoKey: string | null;
}

const OFFSEASON_EVENT_TYPE = 99;

/** Play order of comp levels. The one definition; `publish.ts` imports it. */
export const COMP_LEVEL_PLAY_ORDER: Record<CompLevel, number> = { qm: 0, ef: 1, qf: 2, sf: 3, f: 4 };

export function normalizeEvent(event: TbaEvent): CorpusEvent {
  return {
    eventKey: event.key,
    year: event.year,
    eventType: event.event_type,
    isOffseason: event.event_type === OFFSEASON_EVENT_TYPE,
    startDate: event.start_date,
    name: event.name,
    // Absent and `null` are stored the same.
    week: event.week ?? null,
    country: event.country ?? null,
    stateProv: event.state_prov ?? null,
    districtKey: event.district?.abbreviation ?? null,
  };
}

/**
 * The time TBA reports, in epoch milliseconds: actual, else predicted, else
 * scheduled, else `null`. The live Worker publishes only this.
 */
export function tbaReportedMatchTimeMs(match: Pick<TbaMatch, "actual_time" | "predicted_time" | "time">): number | null {
  const t = match.actual_time ?? match.predicted_time ?? match.time;
  return t != null ? t * 1000 : null;
}

/**
 * Match order within one event, the same as `selectMatchesChronological`'s
 * `ORDER BY`. The offline publisher and the Worker must agree, because the
 * fold cursor (`last_folded_match_key`) depends on this order: a tie broken two
 * ways drops or double applies a match.
 */
export function compareCorpusMatchOrder(
  a: Pick<CorpusMatch, "sortTime" | "compLevel" | "setNumber" | "matchNumber" | "matchKey">,
  b: Pick<CorpusMatch, "sortTime" | "compLevel" | "setNumber" | "matchNumber" | "matchKey">
): number {
  if (a.sortTime !== b.sortTime) return a.sortTime - b.sortTime;
  const aRank = COMP_LEVEL_PLAY_ORDER[a.compLevel];
  const bRank = COMP_LEVEL_PLAY_ORDER[b.compLevel];
  if (aRank !== bRank) return aRank - bRank;
  if (a.setNumber !== b.setNumber) return a.setNumber - b.setNumber;
  if (a.matchNumber !== b.matchNumber) return a.matchNumber - b.matchNumber;
  return a.matchKey.localeCompare(b.matchKey);
}

function matchSortTime(match: TbaMatch, eventStartDate: string): number {
  const reported = tbaReportedMatchTimeMs(match);
  if (reported !== null) return reported;
  const playOrder = COMP_LEVEL_PLAY_ORDER[match.comp_level];
  return Date.parse(eventStartDate) + playOrder * 1_000_000 + match.match_number * 1_000;
}

/** Played means both scores are non null and non negative (TBA uses `null` or `-1`). Cheaper than `normalizeMatch`. */
export function isPlayed(match: TbaMatch): boolean {
  const { red, blue } = match.alliances;
  return red.score != null && red.score >= 0 && blue.score != null && blue.score >= 0;
}

/**
 * What ordering and splitting needs from a raw match, without normalizing it.
 *
 * `played` must stay equal to `normalizeMatch(m).winner !== null`, or a played
 * match is treated as upcoming and never folded. `normalize.test.ts` checks.
 */
export interface MatchOrderFacts {
  readonly matchKey: string;
  readonly compLevel: CompLevel;
  readonly setNumber: number;
  readonly matchNumber: number;
  readonly sortTime: number;
  readonly played: boolean;
}

export function matchOrderFacts(match: TbaMatch, eventStartDate: string): MatchOrderFacts {
  return {
    matchKey: match.key,
    compLevel: match.comp_level,
    setNumber: match.set_number,
    matchNumber: match.match_number,
    sortTime: matchSortTime(match, eventStartDate),
    played: isPlayed(match),
  };
}

/**
 * The key of the first youtube video anywhere in `videos`, or `null`. Stored
 * verbatim, timestamp suffix included; the client parser validates it.
 */
function extractVideoKey(videos: TbaMatch["videos"]): string | null {
  if (videos == null) return null;
  for (const video of videos) {
    if (video.type === "youtube" && video.key.length > 0) return video.key;
  }
  return null;
}

/**
 * TBA's `rp` (or legacy `tba_rpEarned`). Non integers become `null`: some
 * offseason games (`2024orbb`) report values such as 32.5 that are not RP.
 */
function extractRp(breakdown: unknown, color: "red" | "blue"): number | null {
  if (typeof breakdown !== "object" || breakdown === null) return null;
  const colorBreakdown = (breakdown as Record<string, unknown>)[color];
  if (typeof colorBreakdown !== "object" || colorBreakdown === null) return null;
  const fields = colorBreakdown as Record<string, unknown>;
  const rp = fields["rp"] ?? fields["tba_rpEarned"];
  return typeof rp === "number" && Number.isInteger(rp) ? rp : null;
}

export function normalizeMatch(match: TbaMatch, eventStartDate: string): CorpusMatch {
  const played = isPlayed(match);
  const redScore = played ? match.alliances.red.score : null;
  const blueScore = played ? match.alliances.blue.score : null;

  let winner: "red" | "blue" | "tie" | null = null;
  let winnerImputed = false;
  if (played) {
    if (match.winning_alliance === "red" || match.winning_alliance === "blue") {
      winner = match.winning_alliance;
    } else if (redScore === blueScore) {
      winner = "tie";
    } else {
      // Empty `winning_alliance` on a non tied match is a reporting gap. Derive
      // the winner, or the match drops out of `selectMatchesChronological`.
      winner = redScore! > blueScore! ? "red" : "blue";
      winnerImputed = true;
    }
  }

  const hasScoreBreakdown = match.score_breakdown != null;
  const redRpEarned = hasScoreBreakdown ? extractRp(match.score_breakdown, "red") : null;
  const blueRpEarned = hasScoreBreakdown ? extractRp(match.score_breakdown, "blue") : null;

  return {
    matchKey: match.key,
    eventKey: match.event_key,
    compLevel: match.comp_level,
    matchNumber: match.match_number,
    setNumber: match.set_number,
    sortTime: matchSortTime(match, eventStartDate),
    redTeams: match.alliances.red.team_keys,
    blueTeams: match.alliances.blue.team_keys,
    redSurrogates: match.alliances.red.surrogate_team_keys,
    blueSurrogates: match.alliances.blue.surrogate_team_keys,
    redDqs: match.alliances.red.dq_team_keys,
    blueDqs: match.alliances.blue.dq_team_keys,
    winner,
    winnerImputed,
    redScore,
    blueScore,
    redRpEarned,
    blueRpEarned,
    hasScoreBreakdown,
    scoreBreakdownRaw: hasScoreBreakdown ? JSON.stringify(match.score_breakdown) : null,
    videoKey: extractVideoKey(match.videos),
  };
}

/** A stored match's score fields, for `detectReplay`. */
export interface ExistingMatchScoreFields {
  winner: "red" | "blue" | "tie" | null;
  redScore: number | null;
  blueScore: number | null;
  scoreBreakdownRaw: string | null;
  replayed: boolean;
  replayDetectedAt: string | null;
}

/** An incoming match's score fields. */
export interface IncomingMatchScoreFields {
  winner: "red" | "blue" | "tie" | null;
  redScore: number | null;
  blueScore: number | null;
  scoreBreakdownRaw: string | null;
}

export interface ReplayDetectionResult {
  replayed: boolean;
  replayDetectedAt: string | null;
}

/**
 * TBA has no replay flag, so it is derived: a stored match with a winner whose
 * winner, scores or breakdown change. The flag is sticky. `upsertMatch` calls
 * this so no caller can skip it.
 */
export function detectReplay(
  existing: ExistingMatchScoreFields | undefined,
  incoming: IncomingMatchScoreFields,
  now: string
): ReplayDetectionResult {
  if (existing === undefined) {
    return { replayed: false, replayDetectedAt: null };
  }

  const wasComplete = existing.winner !== null;
  const scoreBearingFieldsChanged =
    existing.winner !== incoming.winner ||
    existing.redScore !== incoming.redScore ||
    existing.blueScore !== incoming.blueScore ||
    existing.scoreBreakdownRaw !== incoming.scoreBreakdownRaw;

  const isNewReplay = wasComplete && incoming.winner !== null && scoreBearingFieldsChanged;
  if (isNewReplay) {
    return { replayed: true, replayDetectedAt: now };
  }

  // Sticky: keep what was already recorded.
  return { replayed: existing.replayed, replayDetectedAt: existing.replayDetectedAt };
}
