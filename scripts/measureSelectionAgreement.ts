/**
 * Measures how well the draft selection model agrees with real alliance selection.
 *
 * Captain rule: at each alliance's turn the captain is the highest ranked team not yet allied.
 * Pick rule: greedy by the published SPR `total` at the end of qualifications, which is the
 * number the browser reads. "The eight best ranked teams are the captains" is only a scored
 * baseline and never filters an event, because it rarely matches the real set.
 *
 * Teacher forced: each turn sees the real draft so far and predicts one pick, so one miss does
 * not spoil later turns. Each figure is shown with its coin floor.
 *
 * The captain half needs no replay, so it runs over a wider window than the pick half.
 *
 * Read only corpus, no network, no credentials.
 *
 * Usage:
 *   npx tsx scripts/measureSelectionAgreement.ts [--captain-seasons 2023-2026] [--seasons 2026] [--warmup-from 2026] [--json]
 *   pnpm measure:selection-agreement
 */

import { pathToFileURL } from "node:url";
import {
  openCorpusReadOnly,
  selectEventAlliancesForSeason,
  selectEventRankingsForSeason,
  type Corpus,
  type EventAllianceSelection,
} from "../packages/ingest/db.js";
import { replayPublishedSprSnapshots } from "./publishedSprSnapshots.js";
import { parseSeasons } from "./scriptHelpers.js";

const CORPUS_PATH = "data/corpus.sqlite";

/** The alliance count this measurement scores. Everything else is counted out under its own name. */
export const SCORED_ALLIANCE_COUNT = 8;

// Recorded constants: the output of MEASURED_COMMAND. Do not edit them by hand;
// rerun the command. `measureSelectionAgreement.test.ts` checks them against the corpus.

/** Captain window: no replay, so the full range is cheap. */
export const MEASURED_CAPTAIN_WINDOW = "2023-2026";
/** Pick order window: needs a replay, so narrow enough for the 30 s test timeout. */
export const MEASURED_PICK_ORDER_WINDOW = "2026";
export const MEASURED_PICK_ORDER_WARMUP_FROM = 2026;
export const MEASURED_COMMAND =
  "npx tsx scripts/measureSelectionAgreement.ts --captain-seasons 2023-2026 --seasons 2026 --warmup-from 2026";
export const MEASURED_DATE = "2026-12-28";

export const MEASURED_EIGHT_ALLIANCE_EVENTS = 491;
/** Events scored by the captain arms. */
export const MEASURED_USABLE_EVENTS = 485;
/** Events excluded because a rostered alliance team has no `event_rankings` row. */
export const MEASURED_EVENTS_WITH_UNRANKED_ROSTER_TEAM = 6;
export const MEASURED_EXCLUDED_EVENT_KEYS: readonly string[] = [
  "2023gaalb",
  "2024vapor",
  "2025ncash",
  "2026mefal",
  "2026txfor",
  "2026txmca",
];
export const MEASURED_CAPTAIN_SLOTS = 3880;
export const MEASURED_PROGRESSIVE_CORRECT_SLOTS = 3879;
export const MEASURED_PROGRESSIVE_PERFECT_EVENTS = 484;
export const MEASURED_PROGRESSIVE_MISSES: readonly string[] = ["2026milac alliance 8"];
/** Over the same usable events. */
export const MEASURED_NAIVE_CORRECT_SLOTS = 976;
/** Events where the naive captain set equals the real one (a different denominator). */
export const MEASURED_NAIVE_SET_EQUAL_EVENTS = 3;
export const MEASURED_NAIVE_SET_EQUALITY_DENOMINATOR = 491;

export const MEASURED_PICK_TURNS = 2256;
export const MEASURED_FIRST_PICK_TURNS = 1128;
export const MEASURED_SECOND_PICK_TURNS = 1128;
export const MEASURED_EXACT_AGREEMENT = 0.3390957446808511;
export const MEASURED_TOP3_AGREEMENT = 0.6263297872340425;
export const MEASURED_FIRST_PICK_EXACT_AGREEMENT = 0.44858156028368795;
export const MEASURED_SECOND_PICK_EXACT_AGREEMENT = 0.2296099290780142;
/** Mean 1 based position of the real pick in the model's ordering. */
export const MEASURED_MEAN_MODEL_RANK = 3.920656028368794;
export const MEASURED_MEDIAN_MODEL_RANK = 2;
export const MEASURED_P90_MODEL_RANK = 10;
/** Coin floor: the mean of `1 / availableCount`. */
export const MEASURED_POOLED_COIN_FLOOR = 0.05901808119368394;
export const MEASURED_FIRST_PICK_COIN_FLOOR = 0.03949582708257352;
export const MEASURED_SECOND_PICK_COIN_FLOOR = 0.07854033530479476;
export const MEASURED_FIRST_PICK_TOP3_AGREEMENT = 0.7544326241134752;
export const MEASURED_SECOND_PICK_TOP3_AGREEMENT = 0.49822695035460995;
export const MEASURED_PICK_ORDER_EVENTS_SCORED = 141;
/** Dropped from the pick half only: a rostered team had no published `total` at the boundary. */
export const MEASURED_EVENTS_WITHOUT_BOUNDARY_SPR = 3;
/** Mean of `1 / unalliedCount` over captain turns. */
export const MEASURED_CAPTAIN_COIN_FLOOR = 0.03751894072315206;

// Pure helpers.

/** One draft turn. Round 1 is the first pick, round 2 the second. */
export interface DraftTurn {
  readonly round: 1 | 2;
  readonly allianceNumber: number;
}

/**
 * Serpentine order: round one over alliances ascending, then round two descending, so the last
 * alliance picks first in round two.
 */
export function draftTurns(allianceCount: number): DraftTurn[] {
  const turns: DraftTurn[] = [];
  for (let n = 1; n <= allianceCount; n++) turns.push({ round: 1, allianceNumber: n });
  for (let n = allianceCount; n >= 1; n--) turns.push({ round: 2, allianceNumber: n });
  return turns;
}

/** Each alliance's real captain (`picks[0]`), whatever its rank. */
export function captainsFromRealAlliances(alliances: readonly EventAllianceSelection[]): (string | undefined)[] {
  return alliances.map((alliance) => alliance.picks[0]);
}

/** The unallied team with the best rank, or `undefined` if none. */
export function progressiveCaptainFor(
  rankByTeam: ReadonlyMap<string, number>,
  allied: ReadonlySet<string>
): string | undefined {
  let best: string | undefined;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const [teamKey, rank] of rankByTeam) {
    if (allied.has(teamKey)) continue;
    if (rank < bestRank || (rank === bestRank && best !== undefined && teamKey < best)) {
      best = teamKey;
      bestRank = rank;
    }
  }
  return best;
}

/** Baseline: ranks 1 through `allianceCount`. */
export function naiveTopEightCaptains(
  rankByTeam: ReadonlyMap<string, number>,
  allianceCount: number
): (string | undefined)[] {
  const byRank = [...rankByTeam.entries()].sort((a, b) => (a[1] === b[1] ? (a[0] < b[0] ? -1 : 1) : a[1] - b[1]));
  return Array.from({ length: allianceCount }, (_, i) => byRank[i]?.[0]);
}

/** Available teams by `total` descending, ties by team key so runs are reproducible. */
export function modelOrderingAtTurn(
  available: readonly string[],
  totalByTeam: ReadonlyMap<string, number>
): string[] {
  return [...available].sort((a, b) => {
    const ta = totalByTeam.get(a) ?? Number.NEGATIVE_INFINITY;
    const tb = totalByTeam.get(b) ?? Number.NEGATIVE_INFINITY;
    if (ta === tb) return a < b ? -1 : a > b ? 1 : 0;
    return tb - ta;
  });
}

/** 1 based position of the real pick, or `undefined` if it was not available. */
export function modelRankOfRealPick(ordering: readonly string[], realPick: string): number | undefined {
  const index = ordering.indexOf(realPick);
  return index === -1 ? undefined : index + 1;
}

export interface TurnResult {
  readonly eventKey: string;
  readonly season: number;
  readonly round: 1 | 2;
  readonly allianceNumber: number;
  readonly modelRank: number;
  readonly availableCount: number;
}

/** `undefined` for an empty set. */
export function exactAgreement(results: readonly TurnResult[]): number | undefined {
  if (results.length === 0) return undefined;
  let hits = 0;
  for (const r of results) if (r.modelRank === 1) hits++;
  return hits / results.length;
}

/** `undefined` for an empty set. */
export function top3Agreement(results: readonly TurnResult[]): number | undefined {
  if (results.length === 0) return undefined;
  let hits = 0;
  for (const r of results) if (r.modelRank <= 3) hits++;
  return hits / results.length;
}

export function coinBaselineForTurn(availableCount: number): number {
  if (!Number.isFinite(availableCount) || availableCount <= 0) return 0;
  return 1 / availableCount;
}

/** Mean of the per turn floors; `undefined` for an empty set. */
export function pooledCoinFloor(results: readonly TurnResult[]): number | undefined {
  if (results.length === 0) return undefined;
  let sum = 0;
  for (const r of results) sum += coinBaselineForTurn(r.availableCount);
  return sum / results.length;
}

export interface RankStats {
  readonly mean: number;
  readonly median: number;
  readonly p90: number;
}

/** `undefined` for an empty set. */
export function modelRankStats(results: readonly TurnResult[]): RankStats | undefined {
  if (results.length === 0) return undefined;
  const sorted = results.map((r) => r.modelRank).sort((a, b) => a - b);
  const n = sorted.length;
  let sum = 0;
  for (const v of sorted) sum += v;
  const median = n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
  const p90Index = Math.min(n - 1, Math.max(0, Math.ceil(0.9 * n) - 1));
  return { mean: sum / n, median, p90: sorted[p90Index]! };
}

/** Named counters. None of them drops an event because of how its captains rank. */
export interface SelectionCensus {
  eventsConsideredCaptainWindow: number;
  eventsConsideredPickOrderWindow: number;
  eventsNotEightAlliance: number;
  eventsWithUnrankedRosterTeam: number;
  alliancesWithUnrankedCaptain: number;
  alliancesMissingFirstPick: number;
  secondPickTurnsAbsent: number;
  eventsWithoutBoundarySpr: number;
  turnsUnmodelled: number;
  captainEventsScored: number;
  pickOrderEventsScored: number;
}

export function emptyCensus(): SelectionCensus {
  return {
    eventsConsideredCaptainWindow: 0,
    eventsConsideredPickOrderWindow: 0,
    eventsNotEightAlliance: 0,
    eventsWithUnrankedRosterTeam: 0,
    alliancesWithUnrankedCaptain: 0,
    alliancesMissingFirstPick: 0,
    secondPickTurnsAbsent: 0,
    eventsWithoutBoundarySpr: 0,
    turnsUnmodelled: 0,
    captainEventsScored: 0,
    pickOrderEventsScored: 0,
  };
}

export interface CaptainSlotResult {
  readonly eventKey: string;
  readonly season: number;
  readonly allianceNumber: number;
  readonly realCaptain: string;
  readonly progressivePrediction: string | undefined;
  readonly naivePrediction: string | undefined;
  readonly unalliedCount: number;
  readonly realCaptainRank: number;
  readonly progressivePredictionRank: number | undefined;
  readonly naivePredictionRank: number | undefined;
}

/**
 * Walks one event's alliances: predict the captain, compare, then mark the real `picks[0]` and
 * `picks[1]` allied. Both arms are scored on the same walk.
 */
export function scoreEventCaptains(
  eventKey: string,
  season: number,
  alliances: readonly EventAllianceSelection[],
  rankByTeam: ReadonlyMap<string, number>,
  census: SelectionCensus
): CaptainSlotResult[] {
  const naive = naiveTopEightCaptains(rankByTeam, alliances.length);
  const allied = new Set<string>();
  const results: CaptainSlotResult[] = [];

  for (let i = 0; i < alliances.length; i++) {
    const alliance = alliances[i]!;
    const realCaptain = alliance.picks[0];
    if (realCaptain === undefined) continue;

    const realCaptainRank = rankByTeam.get(realCaptain);
    if (realCaptainRank === undefined) census.alliancesWithUnrankedCaptain++;

    let unalliedCount = 0;
    for (const teamKey of rankByTeam.keys()) if (!allied.has(teamKey)) unalliedCount++;

    const progressivePrediction = progressiveCaptainFor(rankByTeam, allied);
    results.push({
      eventKey,
      season,
      allianceNumber: alliance.allianceNumber,
      realCaptain,
      progressivePrediction,
      naivePrediction: naive[i],
      unalliedCount,
      realCaptainRank: realCaptainRank ?? Number.NaN,
      progressivePredictionRank: progressivePrediction === undefined ? undefined : rankByTeam.get(progressivePrediction),
      naivePredictionRank: naive[i] === undefined ? undefined : rankByTeam.get(naive[i]!),
    });

    // Commit the real picks, never the model's, and only after comparing.
    allied.add(realCaptain);
    const firstPick = alliance.picks[1];
    if (firstPick === undefined) census.alliancesMissingFirstPick++;
    else allied.add(firstPick);
  }

  return results;
}

/**
 * Teams already taken at one turn.
 *
 * Round one, alliance `n`: captains 1 through `n` and first picks 1 through `n - 1`. Later
 * captains are still available, since they are not decided yet.
 *
 * Round two, alliance `n`: all captains, all first picks, and the second picks of the alliances
 * above `n`.
 */
export function committedAtTurn(alliances: readonly EventAllianceSelection[], turn: DraftTurn): Set<string> {
  const committed = new Set<string>();
  const n = turn.allianceNumber;
  const count = alliances.length;

  if (turn.round === 1) {
    for (let i = 0; i < n; i++) {
      const captain = alliances[i]?.picks[0];
      if (captain !== undefined) committed.add(captain);
    }
    for (let i = 0; i < n - 1; i++) {
      const firstPick = alliances[i]?.picks[1];
      if (firstPick !== undefined) committed.add(firstPick);
    }
    return committed;
  }

  for (let i = 0; i < count; i++) {
    const captain = alliances[i]?.picks[0];
    if (captain !== undefined) committed.add(captain);
    const firstPick = alliances[i]?.picks[1];
    if (firstPick !== undefined) committed.add(firstPick);
  }
  for (let i = count - 1; i >= n; i--) {
    const secondPick = alliances[i]?.picks[2];
    if (secondPick !== undefined) committed.add(secondPick);
  }
  return committed;
}

/** Round one scores `picks[1]`, round two `picks[2]`. The captain is never scored. */
export function realPickAtTurn(alliances: readonly EventAllianceSelection[], turn: DraftTurn): string | undefined {
  const alliance = alliances[turn.allianceNumber - 1];
  if (alliance === undefined) return undefined;
  return turn.round === 1 ? alliance.picks[1] : alliance.picks[2];
}

/** Scores one event's pick order. */
export function scoreEventPickOrder(
  eventKey: string,
  season: number,
  alliances: readonly EventAllianceSelection[],
  candidatePool: readonly string[],
  totalByTeam: ReadonlyMap<string, number>,
  census: SelectionCensus
): TurnResult[] {
  const results: TurnResult[] = [];
  for (const turn of draftTurns(alliances.length)) {
    const realPick = realPickAtTurn(alliances, turn);
    if (realPick === undefined) {
      // The captain half counts the same condition, over its own window, so this counter
      // is a sum of both.
      if (turn.round === 2) census.secondPickTurnsAbsent++;
      else census.alliancesMissingFirstPick++;
      continue;
    }
    const committed = committedAtTurn(alliances, turn);
    const available = candidatePool.filter((teamKey) => !committed.has(teamKey));
    const ordering = modelOrderingAtTurn(available, totalByTeam);
    const modelRank = modelRankOfRealPick(ordering, realPick);
    if (modelRank === undefined) {
      census.turnsUnmodelled++;
      continue;
    }
    results.push({ eventKey, season, round: turn.round, allianceNumber: turn.allianceNumber, modelRank, availableCount: available.length });
  }
  return results;
}

// Corpus reads.

interface DistrictEventRow {
  event_key: string;
  year: number;
}

/**
 * Every district event of a season, by `district_key`. Not `event_type == 1`: district
 * championships and their divisions run the same draft.
 */
export function selectDistrictEventKeys(db: Corpus, season: number): string[] {
  const rows = db
    .prepare(`SELECT event_key, year FROM events WHERE year = ? AND district_key IS NOT NULL ORDER BY event_key`)
    .all(season) as DistrictEventRow[];
  return rows.map((r) => r.event_key);
}

// The measurement.

export interface CaptainHalfResult {
  readonly slots: CaptainSlotResult[];
  readonly perfectEventsProgressive: number;
  readonly usableEvents: number;
  readonly excludedEventKeys: string[];
  readonly naiveSetEqualEvents: number;
  readonly naiveSetEqualityDenominator: number;
}

/** Reads only `event_alliances` and `event_rankings`. */
export function measureCaptainHalf(db: Corpus, seasons: readonly number[], census: SelectionCensus): CaptainHalfResult {
  const slots: CaptainSlotResult[] = [];
  const excludedEventKeys: string[] = [];
  let perfectEventsProgressive = 0;
  let usableEvents = 0;
  let naiveSetEqualEvents = 0;
  let naiveSetEqualityDenominator = 0;

  for (const season of [...seasons].sort((a, b) => a - b)) {
    const alliancesByEvent = selectEventAlliancesForSeason(db, season);
    const rankingsByEvent = selectEventRankingsForSeason(db, season);
    for (const eventKey of selectDistrictEventKeys(db, season)) {
      const alliances = alliancesByEvent.get(eventKey);
      if (alliances === undefined) continue;
      census.eventsConsideredCaptainWindow++;
      if (alliances.length !== SCORED_ALLIANCE_COUNT) {
        census.eventsNotEightAlliance++;
        continue;
      }

      const rankRows = rankingsByEvent.get(eventKey) ?? new Map();
      const rankByTeam = new Map<string, number>();
      for (const [teamKey, row] of rankRows) rankByTeam.set(teamKey, row.rank);

      // Set equality counts every eight alliance event, including ones excluded below.
      naiveSetEqualityDenominator++;
      const realCaptainSet = new Set(captainsFromRealAlliances(alliances).filter((t): t is string => t !== undefined));
      const naiveSet = new Set(naiveTopEightCaptains(rankByTeam, SCORED_ALLIANCE_COUNT).filter((t): t is string => t !== undefined));
      if (
        realCaptainSet.size === SCORED_ALLIANCE_COUNT &&
        naiveSet.size === SCORED_ALLIANCE_COUNT &&
        [...realCaptainSet].every((t) => naiveSet.has(t))
      ) {
        naiveSetEqualEvents++;
      }

      // The rank rules cannot be scored if a rostered team has no rank.
      const rosterTeams = alliances.flatMap((a) => a.picks);
      if (rosterTeams.some((teamKey) => !rankByTeam.has(teamKey))) {
        census.eventsWithUnrankedRosterTeam++;
        excludedEventKeys.push(eventKey);
        continue;
      }

      const eventSlots = scoreEventCaptains(eventKey, season, alliances, rankByTeam, census);
      slots.push(...eventSlots);
      usableEvents++;
      census.captainEventsScored++;
      if (eventSlots.every((slot) => slot.progressivePrediction === slot.realCaptain)) perfectEventsProgressive++;
    }
  }

  return { slots, perfectEventsProgressive, usableEvents, excludedEventKeys, naiveSetEqualityDenominator, naiveSetEqualEvents };
}

/** Each team's published `total` after its last qualification match at each event. */
export function boundaryTotalsByEvent(
  db: Corpus,
  seasons: readonly number[],
  warmupFrom: number | undefined
): Map<string, Map<string, number>> {
  return boundaryTotalsFromRatings(boundaryRatingsByEvent(db, seasons, warmupFrom));
}

/** One team's published SPR at the end of qualifications. */
export interface BoundaryRating {
  readonly total: number;
  readonly sigma: number | undefined;
}

/** `total` and `sigma` after the last qualification match; only finite totals are kept. */
export function boundaryRatingsByEvent(
  db: Corpus,
  seasons: readonly number[],
  warmupFrom: number | undefined
): Map<string, Map<string, BoundaryRating>> {
  const byEvent = new Map<string, Map<string, BoundaryRating>>();
  replayPublishedSprSnapshots(db, { seasons, warmupFrom }, (row) => {
    if (row.match.compLevel !== "qm") return;
    let forEvent = byEvent.get(row.match.eventKey);
    if (forEvent === undefined) {
      forEvent = new Map();
      byEvent.set(row.match.eventKey, forEvent);
    }
    for (const [teamKey, snapshot] of row.after) {
      if (snapshot.total !== undefined && Number.isFinite(snapshot.total)) {
        forEvent.set(teamKey, { total: snapshot.total, sigma: snapshot.sigma });
      }
    }
  });
  return byEvent;
}

/** The `total` part of `boundaryRatingsByEvent`. */
export function boundaryTotalsFromRatings(
  ratings: ReadonlyMap<string, ReadonlyMap<string, BoundaryRating>>
): Map<string, Map<string, number>> {
  const byEvent = new Map<string, Map<string, number>>();
  for (const [eventKey, forEvent] of ratings) {
    const totals = new Map<string, number>();
    for (const [teamKey, rating] of forEvent) totals.set(teamKey, rating.total);
    byEvent.set(eventKey, totals);
  }
  return byEvent;
}

export interface PickOrderHalfResult {
  readonly turns: TurnResult[];
  readonly eventsScored: number;
}

/** Needs the replay. Pass `precomputedBoundary` to skip it. */
export function measurePickOrderHalf(
  db: Corpus,
  seasons: readonly number[],
  warmupFrom: number | undefined,
  census: SelectionCensus,
  precomputedBoundary?: ReadonlyMap<string, ReadonlyMap<string, number>>
): PickOrderHalfResult {
  const boundary = precomputedBoundary ?? boundaryTotalsByEvent(db, seasons, warmupFrom);
  const turns: TurnResult[] = [];
  let eventsScored = 0;

  for (const season of [...seasons].sort((a, b) => a - b)) {
    const alliancesByEvent = selectEventAlliancesForSeason(db, season);
    const rankingsByEvent = selectEventRankingsForSeason(db, season);
    for (const eventKey of selectDistrictEventKeys(db, season)) {
      const alliances = alliancesByEvent.get(eventKey);
      if (alliances === undefined) continue;
      census.eventsConsideredPickOrderWindow++;
      if (alliances.length !== SCORED_ALLIANCE_COUNT) continue;

      const rankRows = rankingsByEvent.get(eventKey) ?? new Map();
      const candidatePool = [...rankRows.keys()];
      const totalByTeam = boundary.get(eventKey) ?? new Map<string, number>();

      // A missing total drops the event from this half only. Never substitute a default:
      // that would be a different model.
      const rosterTeams = alliances.flatMap((a) => a.picks);
      if (candidatePool.length === 0 || rosterTeams.some((teamKey) => !totalByTeam.has(teamKey))) {
        census.eventsWithoutBoundarySpr++;
        continue;
      }

      turns.push(...scoreEventPickOrder(eventKey, season, alliances, candidatePool, totalByTeam, census));
      eventsScored++;
      census.pickOrderEventsScored++;
    }
  }

  return { turns, eventsScored };
}

// Reporting.

function share(value: number | undefined): string {
  return value === undefined || !Number.isFinite(value) ? "n/a" : `${(value * 100).toFixed(2)}%`;
}

function num(value: number | undefined, digits = 3): string {
  return value === undefined || !Number.isFinite(value) ? "n/a" : value.toFixed(digits);
}

function meanAbsoluteRankError(slots: readonly CaptainSlotResult[], arm: "progressive" | "naive"): number | undefined {
  let sum = 0;
  let n = 0;
  for (const slot of slots) {
    const predictedRank = arm === "progressive" ? slot.progressivePredictionRank : slot.naivePredictionRank;
    if (predictedRank === undefined || !Number.isFinite(slot.realCaptainRank)) continue;
    sum += Math.abs(predictedRank - slot.realCaptainRank);
    n++;
  }
  return n === 0 ? undefined : sum / n;
}

function armCorrect(slots: readonly CaptainSlotResult[], arm: "progressive" | "naive"): number {
  let correct = 0;
  for (const slot of slots) {
    const prediction = arm === "progressive" ? slot.progressivePrediction : slot.naivePrediction;
    if (prediction === slot.realCaptain) correct++;
  }
  return correct;
}

function captainFloor(slots: readonly CaptainSlotResult[]): number | undefined {
  if (slots.length === 0) return undefined;
  let sum = 0;
  for (const slot of slots) sum += slot.unalliedCount > 0 ? 1 / slot.unalliedCount : 0;
  return sum / slots.length;
}

export function progressiveMisses(slots: readonly CaptainSlotResult[]): string[] {
  return slots
    .filter((slot) => slot.progressivePrediction !== slot.realCaptain)
    .map((slot) => `${slot.eventKey} alliance ${slot.allianceNumber}`);
}

function reportCaptainBlock(captain: CaptainHalfResult, census: SelectionCensus): void {
  console.log(`══ CAPTAIN BLOCK ══ window ${MEASURED_CAPTAIN_WINDOW}`);
  const bySeason = new Map<number, CaptainSlotResult[]>();
  for (const slot of captain.slots) {
    if (!bySeason.has(slot.season)) bySeason.set(slot.season, []);
    bySeason.get(slot.season)!.push(slot);
  }
  console.log(`   season   arm              correct / slots      mean |rank error|   floor`);
  for (const season of [...bySeason.keys()].sort((a, b) => a - b)) {
    const slots = bySeason.get(season)!;
    for (const arm of ["progressive", "naive"] as const) {
      const correct = armCorrect(slots, arm);
      console.log(
        `   ${String(season).padEnd(8)} ${arm.padEnd(16)} ${String(correct).padStart(5)} / ${String(slots.length).padStart(5)}   ` +
          `${share(correct / slots.length).padStart(8)}   ${num(meanAbsoluteRankError(slots, arm), 2).padStart(8)}   ${share(captainFloor(slots))}`
      );
    }
  }
  for (const arm of ["progressive", "naive"] as const) {
    const correct = armCorrect(captain.slots, arm);
    console.log(
      `   POOLED   ${arm.padEnd(16)} ${String(correct).padStart(5)} / ${String(captain.slots.length).padStart(5)}   ` +
        `${share(correct / captain.slots.length).padStart(8)}   ${num(meanAbsoluteRankError(captain.slots, arm), 2).padStart(8)}   ${share(
          captainFloor(captain.slots)
        )}`
    );
  }
  console.log(`   progressive PERFECT EVENTS: ${captain.perfectEventsProgressive} of ${captain.usableEvents} usable events`);
  console.log(
    `   naive SET EQUALITY: ${captain.naiveSetEqualEvents} of ${captain.naiveSetEqualityDenominator} eight-alliance district events ` +
      `(a DIFFERENT denominator from the per-slot figure above — ${captain.usableEvents} usable events)`
  );
  const misses = progressiveMisses(captain.slots);
  console.log(`   progressive MISSES (${misses.length}): ${misses.join(", ") || "none"}`);
  console.log(
    `   EXCLUDED (${census.eventsWithUnrankedRosterTeam} events, a rostered alliance team with no event_rankings row): ${
      captain.excludedEventKeys.join(", ") || "none"
    }`
  );
  console.log("");
}

function reportPickOrderBlock(pick: PickOrderHalfResult): void {
  console.log(`══ PICK-ORDER BLOCK ══ window ${MEASURED_PICK_ORDER_WINDOW}, warmup from ${MEASURED_PICK_ORDER_WARMUP_FROM}`);
  const rounds: Array<[string, TurnResult[]]> = [
    ["first pick", pick.turns.filter((t) => t.round === 1)],
    ["second pick", pick.turns.filter((t) => t.round === 2)],
    ["POOLED", pick.turns],
  ];
  console.log(`   bucket        turns    exact     top-3     mean rank   median   p90    coin floor`);
  for (const [label, turns] of rounds) {
    const stats = modelRankStats(turns);
    console.log(
      `   ${label.padEnd(12)} ${String(turns.length).padStart(6)}   ${share(exactAgreement(turns)).padStart(7)}   ` +
        `${share(top3Agreement(turns)).padStart(7)}   ${num(stats?.mean, 2).padStart(9)}   ${num(stats?.median, 1).padStart(6)}   ` +
        `${num(stats?.p90, 1).padStart(5)}   ${share(pooledCoinFloor(turns))}`
    );
  }
  console.log(`   events scored: ${pick.eventsScored}`);
  console.log("");
}

function reportCensus(census: SelectionCensus): void {
  console.log(`══ CENSUS ══`);
  for (const [key, value] of Object.entries(census)) console.log(`   ${key.padEnd(34)} ${value}`);
  console.log(`   NO counter above removes an event on the basis of how its captains rank.`);
  console.log("");
}

function reportPracticalAnswer(captain: CaptainHalfResult, pick: PickOrderHalfResult): void {
  const progressiveCorrect = armCorrect(captain.slots, "progressive");
  const naiveCorrect = armCorrect(captain.slots, "naive");
  const first = pick.turns.filter((t) => t.round === 1);
  const second = pick.turns.filter((t) => t.round === 2);
  const pooledStats = modelRankStats(pick.turns);
  const floor = pooledCoinFloor(pick.turns);
  const exact = exactAgreement(pick.turns);

  console.log(`══ PRACTICAL ANSWER ══`);
  console.log(
    `   The progressive captain rule — at each alliance's turn, the captain is the highest-ranked team\n` +
      `   not yet allied — names the team that really was the captain ${share(progressiveCorrect / captain.slots.length)} of the time\n` +
      `   (${progressiveCorrect} of ${captain.slots.length} slots across ${captain.usableEvents} events), against ${share(
        naiveCorrect / captain.slots.length
      )} for the naive rule\n` +
      `   "the captains are the eight best-ranked teams" on the SAME slots. The naive rule reproduces the\n` +
      `   whole real captain SET at ${captain.naiveSetEqualEvents} of ${captain.naiveSetEqualityDenominator} events, which is why it is carried here as a labelled\n` +
      `   baseline and never as a filter.\n` +
      `\n` +
      `   Greedy by published SPR picks the team a real alliance picked ${share(exact)} of the time, pooled over\n` +
      `   ${pick.turns.length} turns, against a no-information floor of ${share(floor)}. The real pick typically sits at\n` +
      `   position ${num(pooledStats?.median, 1)} in the model's list (mean ${num(pooledStats?.mean, 2)}, ninth decile ${num(pooledStats?.p90, 1)}).\n` +
      `   FIRST and SECOND picks behave differently: ${share(exactAgreement(first))} exact on first picks (${first.length} turns)\n` +
      `   against ${share(exactAgreement(second))} on second picks (${second.length} turns), with floors of ${share(
        pooledCoinFloor(first)
      )} and ${share(pooledCoinFloor(second))}.\n` +
      `   Reported in whichever direction they came out.`
  );
  console.log("");
}

function flagValue(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const captainSeasons = parseSeasons(flagValue(args, "--captain-seasons") ?? MEASURED_CAPTAIN_WINDOW);
  const pickSeasons = parseSeasons(flagValue(args, "--seasons") ?? MEASURED_PICK_ORDER_WINDOW);
  const warmupSpec = flagValue(args, "--warmup-from") ?? String(MEASURED_PICK_ORDER_WARMUP_FROM);
  const parsedWarmup = Number.parseInt(warmupSpec, 10);
  const warmupFrom = Number.isFinite(parsedWarmup) ? parsedWarmup : undefined;
  const asJson = args.includes("--json");

  if (!asJson) {
    console.log(`SELECTION AGREEMENT — the progressive captain rule and greedy-by-SPR pick order, against the real draft.`);
    console.log(`captain window:    ${captainSeasons.join(", ")} (no SPR, no replay)`);
    console.log(`pick-order window: ${pickSeasons.join(", ")}, warmup from ${warmupFrom ?? "none"}`);
    console.log(`scope:             district events (non-null district_key) with exactly ${SCORED_ALLIANCE_COUNT} alliances`);
    console.log(`teacher forcing:   every turn sees the REAL draft state so far and predicts exactly one pick`);
    console.log(`credential:        none. Read-only corpus, no network request, no environment variable.`);
    console.log(``);
  }

  const db = openCorpusReadOnly(CORPUS_PATH);
  try {
    const census = emptyCensus();
    const captain = measureCaptainHalf(db, captainSeasons, census);
    const pick = measurePickOrderHalf(db, pickSeasons, warmupFrom, census);

    if (asJson) {
      console.log(
        JSON.stringify(
          {
            command: MEASURED_COMMAND,
            date: MEASURED_DATE,
            captainWindow: captainSeasons,
            pickOrderWindow: pickSeasons,
            warmupFrom,
            captain: {
              slots: captain.slots.length,
              progressiveCorrect: armCorrect(captain.slots, "progressive"),
              naiveCorrect: armCorrect(captain.slots, "naive"),
              perfectEvents: captain.perfectEventsProgressive,
              usableEvents: captain.usableEvents,
              excludedEventKeys: captain.excludedEventKeys,
              naiveSetEqualEvents: captain.naiveSetEqualEvents,
              naiveSetEqualityDenominator: captain.naiveSetEqualityDenominator,
              misses: progressiveMisses(captain.slots),
              floor: captainFloor(captain.slots),
            },
            pickOrder: {
              turns: pick.turns.length,
              firstPickTurns: pick.turns.filter((t) => t.round === 1).length,
              secondPickTurns: pick.turns.filter((t) => t.round === 2).length,
              exact: exactAgreement(pick.turns),
              top3: top3Agreement(pick.turns),
              firstPickExact: exactAgreement(pick.turns.filter((t) => t.round === 1)),
              secondPickExact: exactAgreement(pick.turns.filter((t) => t.round === 2)),
              firstPickTop3: top3Agreement(pick.turns.filter((t) => t.round === 1)),
              secondPickTop3: top3Agreement(pick.turns.filter((t) => t.round === 2)),
              rankStats: modelRankStats(pick.turns),
              coinFloor: pooledCoinFloor(pick.turns),
              firstPickFloor: pooledCoinFloor(pick.turns.filter((t) => t.round === 1)),
              secondPickFloor: pooledCoinFloor(pick.turns.filter((t) => t.round === 2)),
              eventsScored: pick.eventsScored,
            },
            census,
          },
          null,
          2
        )
      );
      return;
    }

    reportCaptainBlock(captain, census);
    reportPickOrderBlock(pick);
    reportCensus(census);
    reportPracticalAnswer(captain, pick);
  } finally {
    db.close();
  }
}

// Run `main()` only as the entry point, so tests can import the helpers.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error("measure:selection-agreement failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
