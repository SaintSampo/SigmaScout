/**
 * The tick's artifact merges: read the published object and apply only what this tick changed.
 * The Worker has no corpus, so it never rebuilds.
 */
import { isOfficialEventType } from "../../../packages/core/algorithms/eventTypes.js";
import type { MatchResult, Prediction, TeamMetric } from "../../../packages/core/algorithms/types.js";
import { RP_RULE_MODULES } from "../../../packages/core/rankingPoints/rules.js";
import type { TbaMatch } from "../../../packages/ingest/schemas.js";
import { tbaReportedMatchTimeMs, type CorpusMatch } from "../../../packages/ingest/normalize.js";
import {
  actualBonusFlagsForMatch,
  eventPlayedRow,
  teamSeasonPlayedRow,
  type ActualBonusFlags,
  type ParsedBonusSides,
} from "../../../packages/harness/publishedRows.js";
import { SIGMA_METRIC_KEY } from "../../../packages/harness/sigmaScore.js";
import { PAGE_ARTIFACT_SCHEMA_VERSION, type EventUpcomingMatch, type EventArtifact, type TeamSeasonArtifact, type TeamSeasonMatch } from "../../../packages/harness/pageArtifacts.js";
import { roundMetric } from "../../../packages/harness/rounding.js";
import { withCountedStandings } from "./liveStandings.js";
import { hasOfficialStandings } from "./officialStandings.js";

/** What `playedRowFactsFor` reads off a raw TBA match: `key` to index by, plus the three fields `tbaReportedMatchTimeMs` chains through. */
export type PlayedRowFactsRawMatch = Pick<TbaMatch, "key" | "actual_time" | "predicted_time" | "time">;

/** What `playedRowFactsFor` reads off a newly-folded corpus match: `matchKey` to index by, plus `videoKey` for the published row. */
export type PlayedRowFactsFoldedMatch = Pick<CorpusMatch, "matchKey" | "videoKey">;

/** What `mergeEventArtifact` reads off a still-upcoming match: exactly the schedule fields `buildEventScheduledRow` writes, and nothing an outcome could leak through. */
export type ScheduledMatchFacts = Pick<CorpusMatch, "matchKey" | "compLevel" | "setNumber" | "matchNumber" | "redTeams" | "blueTeams">;

// Rounding duplicates `publish.ts`: that module needs Node and the corpus, so the Worker must never import it.

export function roundTeamMetricRecord(metrics: Record<string, TeamMetric>): Record<string, TeamMetric> {
  const result: Record<string, TeamMetric> = {};
  for (const [key, m] of Object.entries(metrics)) {
    result[key] = { value: roundMetric(m.value), ...(m.spread !== undefined ? { spread: roundMetric(m.spread) } : {}) };
  }
  return result;
}

/** `frc254` to `254`. Fallback only. */
export function fallbackTeamNumber(teamKey: string): number {
  const parsed = Number.parseInt(teamKey.replace(/^frc/, ""), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

// Artifact merge.

export interface Stamp {
  readonly generation: string;
  readonly computedAt: string;
}

/**
 * A played match's Match Band: each side's display variance. Sigma algorithms only. This is not the
 * win odds variance.
 */
export interface MatchBand {
  readonly red?: number;
  readonly blue?: number;
}

/** Facts a played row needs beyond the prediction. The same for every algorithm, so computed once per tick. */
export interface PlayedRowFacts {
  /** TBA's reported time in ms, or `undefined`. Never `normalizeMatch`'s composite guess. */
  readonly reportedSortTime: number | undefined;
  readonly video: string | undefined;
  /** `undefined`: no such property (playoff, or no rule module). `null`: could not be derived. */
  readonly actualBonusFlags: ActualBonusFlags | null | undefined;
}

/**
 * `PlayedRowFacts` per newly folded match key. Indexes `RP_RULE_MODULES` rather than the throwing
 * lookup, so an unregistered season costs the tick nothing.
 */
export function playedRowFactsFor(
  season: number,
  rawMatches: readonly PlayedRowFactsRawMatch[],
  folded: readonly PlayedRowFactsFoldedMatch[],
  results: readonly MatchResult[],
  observedBonusSides: ReadonlyMap<string, ParsedBonusSides> = new Map()
): Map<string, PlayedRowFacts> {
  const rawByKey = new Map(rawMatches.map((m) => [m.key, m]));
  const foldedByKey = new Map(folded.map((m) => [m.matchKey, m]));
  const ruleModule = RP_RULE_MODULES[season];

  const facts = new Map<string, PlayedRowFacts>();
  for (const result of results) {
    const raw = rawByKey.get(result.matchKey);
    const reported = raw === undefined ? null : tbaReportedMatchTimeMs(raw);
    const videoKey = foldedByKey.get(result.matchKey)?.videoKey;
    facts.set(result.matchKey, {
      reportedSortTime: reported === null ? undefined : reported,
      video: videoKey !== null && videoKey !== undefined && videoKey.length > 0 ? videoKey : undefined,
      actualBonusFlags: actualBonusFlagsForMatch(result, ruleModule, observedBonusSides.get(result.matchKey)),
    });
  }
  return facts;
}

/**
 * A still upcoming match as a schedule only row. No production caller: `test/matchSplit.test.ts`
 * uses it to check that both splits keep the schedule fields.
 */
export function buildEventScheduledRow(match: ScheduledMatchFacts, existingSortTime: number | undefined) {
  return {
    matchKey: match.matchKey,
    compLevel: match.compLevel,
    setNumber: match.setNumber,
    matchNumber: match.matchNumber,
    ...(existingSortTime !== undefined ? { sortTime: existingSortTime } : {}),
    redTeams: [...match.redTeams],
    blueTeams: [...match.blueTeams],
  };
}

/**
 * The `sortTime` each upcoming row already publishes. The tick never derives one from TBA's `time`.
 * Read before the merge because pricing the upcoming rows needs it.
 */
export function existingUpcomingSortTimes(existing: EventArtifact | undefined): Map<string, number> {
  const sortTimes = new Map<string, number>();
  for (const row of existing?.upcoming ?? []) {
    if (row.sortTime !== undefined) sortTimes.set(row.matchKey, row.sortTime);
  }
  return sortTimes;
}

/**
 * `{ win, tie }` from the first played prediction with both outcome RP vectors (upcoming rows carry
 * none). A copy of `publish.ts`'s logic, which cannot be imported here.
 */
function findRpOutcomeRp(played: readonly Prediction[]): { win: number; tie: number } | undefined {
  for (const prediction of played) {
    const { redOutcomeRp, blueOutcomeRp } = prediction;
    if (redOutcomeRp !== undefined && blueOutcomeRp !== undefined) {
      return { win: redOutcomeRp[0]!, tie: redOutcomeRp[1]! };
    }
  }
  return undefined;
}

/** One team from TBA's registered roster for an event, with its real number and nickname. */
export interface RosterTeamRow {
  readonly teamKey: string;
  readonly teamNumber: number;
  readonly nickname: string;
}

export interface MergeEventArtifactParams {
  readonly existing: EventArtifact | undefined;
  readonly eventKey: string;
  readonly season: number;
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  /** TBA's `event_type` when this tick fetched it, else `undefined`, never `-1`. */
  readonly eventType: number | undefined;
  readonly newlyFolded: readonly MatchResult[];
  readonly newPredictions: ReadonlyMap<string, Prediction>;
  /** The remaining schedule, already priced by `priceUpcomingRows`. The merge only places these rows. */
  readonly upcoming: readonly EventUpcomingMatch[];
  readonly touchedTeams: readonly string[];
  readonly touchedMetrics: Readonly<Record<string, Record<string, TeamMetric>>>;
  readonly newBands: ReadonlyMap<string, MatchBand>;
  /** Per match facts for the newly folded matches. */
  readonly playedRowFacts: ReadonlyMap<string, PlayedRowFacts>;
  /**
   * The registered roster. Rows are appended only for teams with no row yet and not in
   * `touchedTeams`. Existing rows are never rewritten from here.
   */
  readonly rosterRows?: readonly RosterTeamRow[];
  /**
   * End of tick Sigma for teams that hold a Sigma belief (`scoreFor`, never `sigmaFor`). Absent for
   * OPR and EPA. Written as a value with no percentile, see `touchedEventTeamMetrics`.
   */
  readonly liveSigma?: ReadonlyMap<string, number>;
  readonly stamp: Stamp;
}

/**
 * Merges this tick into an event artifact: replaces newly folded matches, places the priced
 * `upcoming` rows, refreshes touched teams and counts standings if TBA has none yet. With no
 * `existing` it bootstraps a valid but thin artifact.
 *
 * Spread then override, never an allow list: a key the publisher adds later must survive a tick.
 * An allow list once dropped `name` and `alliances` on every tick. Unknown keys are stripped again
 * by the write's schema parse. An owned key the tick may omit must be destructured out of
 * `existing` first, or a stale value survives. `tierCuts` is carried forward on purpose, and it
 * must be declared on the base schema or the write parse strips it.
 */
export function mergeEventArtifact(params: MergeEventArtifactParams): unknown {
  const { existing, eventKey, season, algorithmId, algorithmVersion, eventType, newlyFolded, newPredictions, upcoming, touchedTeams, touchedMetrics, newBands, playedRowFacts, rosterRows, liveSigma, stamp } = params;
  // Destructured out because this merge may omit each one:
  //   `state` and `live`: nothing emits them, so drop any old block.
  //   `standings`: added back only when this merge counted them. A stale marker would claim TBA's
  //   own rows were counted here.
  // Cast to a plain record because `live` is not on the schema.
  const { state: _existingState, live: _existingLive, standings: _existingStandings, ...carriedFromExisting } = (existing ?? {}) as Record<string, unknown>;

  // Read before the filter below: a newly played match's prior `sortTime` is on its published row.
  const upcomingSortTimes = existingUpcomingSortTimes(existing);
  const existingPlayedSortTimes = new Map<string, number>();
  for (const row of existing?.matches ?? []) {
    if (row.sortTime !== undefined) existingPlayedSortTimes.set(row.matchKey, row.sortTime);
  }

  const newMatchKeys = new Set(newlyFolded.map((m) => m.matchKey));
  const preservedMatches = (existing?.matches ?? []).filter((m) => !newMatchKeys.has(m.matchKey));
  const matches = [
    ...preservedMatches,
    ...newlyFolded.map((m) => {
      const facts = playedRowFacts.get(m.matchKey);
      return eventPlayedRow(
        { match: m, prediction: newPredictions.get(m.matchKey)!, matchBand: newBands.get(m.matchKey) },
        {
          // TBA's reported time, else the published value, else no key.
          sortTime: facts?.reportedSortTime ?? existingPlayedSortTimes.get(m.matchKey) ?? upcomingSortTimes.get(m.matchKey),
          video: facts?.video,
          actualBonusFlags: facts?.actualBonusFlags,
        }
      );
    }),
  ];

  // Derived as `publish.ts` does, else the existing value.
  const rpOutcomeRp = findRpOutcomeRp([...newPredictions.values()]) ?? existing?.rpOutcomeRp;

  const resolvedEventType = eventType ?? existing?.eventType;

  const existingTeams = existing?.teams ?? [];
  const touchedSet = new Set(touchedTeams);
  // Touched rows are replaced in place so a tick never reorders the standings. TBA's official
  // `rank`, `record` and `rp` are written by `liveEventPass.ts` and kept; counting below is only a
  // stopgap until TBA publishes rankings.
  const teamsBeforeStandings = [
    ...existingTeams.map((row) =>
      touchedSet.has(row.teamKey)
        ? {
            ...row,
            // Keeps the published Sigma entry; a team with none gets the live value.
            metrics: touchedEventTeamMetrics(row.metrics, touchedMetrics[row.teamKey] ?? {}, liveSigma?.get(row.teamKey)),
          }
        : withLiveSigmaIfMissing(row, liveSigma)
    ),
    // A touched team with no published row yet.
    ...touchedTeams
      .filter((teamKey) => !existingTeams.some((t) => t.teamKey === teamKey))
      .map((teamKey) => ({
        teamKey,
        teamNumber: fallbackTeamNumber(teamKey),
        nickname: "",
        metrics: touchedEventTeamMetrics(undefined, touchedMetrics[teamKey] ?? {}, liveSigma?.get(teamKey)),
      })),
    // Registered but unseen teams go last, sorted by key.
    ...[...(rosterRows ?? [])]
      .filter((row) => !existingTeams.some((t) => t.teamKey === row.teamKey) && !touchedSet.has(row.teamKey))
      .sort((a, b) => (a.teamKey < b.teamKey ? -1 : a.teamKey > b.teamKey ? 1 : 0))
      .map((row) => ({
        teamKey: row.teamKey,
        teamNumber: row.teamNumber,
        nickname: row.nickname,
        metrics: touchedEventTeamMetrics(undefined, touchedMetrics[row.teamKey] ?? {}, liveSigma?.get(row.teamKey)),
      })),
  ];

  // Count standings from the played qualification rows, but never over TBA's own
  // (`hasOfficialStandings`). Returns no marker when there is nothing honest to count.
  const { teams, standings }: { readonly teams: readonly (typeof teamsBeforeStandings)[number][]; readonly standings?: EventArtifact["standings"] } = hasOfficialStandings(existing)
    ? { teams: teamsBeforeStandings }
    : withCountedStandings({ matches, teams: teamsBeforeStandings });

  return {
    ...carriedFromExisting,
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: stamp.generation,
    computedAt: stamp.computedAt,
    algorithmId,
    algorithmVersion,
    eventKey,
    season,
    ...(resolvedEventType !== undefined ? { eventType: resolvedEventType } : {}),
    matches,
    upcoming,
    teams,
    ...(rpOutcomeRp !== undefined ? { rpOutcomeRp } : {}),
    ...(standings !== undefined ? { standings } : {}),
  };
}

/** Replaces rows by `matchKey` in place, or appends. */
function replaceOrAppendRows<Row extends { readonly matchKey: string }>(existing: readonly Row[], newRows: readonly Row[]): Row[] {
  const rows = [...existing];
  for (const row of newRows) {
    const index = rows.findIndex((r) => r.matchKey === row.matchKey);
    if (index === -1) rows.push(row);
    else rows[index] = row;
  }
  return rows;
}

/** Official play only, as in `publish.ts`. Tested per match, so a `-1` event type still counts the match. */
export function incrementRecord(record: { wins: number; losses: number; ties: number }, teamKey: string, match: MatchResult) {
  if (!isOfficialEventType(match.eventType)) return record;
  const onRed = match.redTeams.includes(teamKey);
  const onBlue = match.blueTeams.includes(teamKey);
  if (!onRed && !onBlue) return record;
  const won = (onRed && match.winner === "red") || (onBlue && match.winner === "blue");
  const lost = (onRed && match.winner === "blue") || (onBlue && match.winner === "red");
  const tied = match.winner === "tie";
  return { wins: record.wins + (won ? 1 : 0), losses: record.losses + (lost ? 1 : 0), ties: record.ties + (tied ? 1 : 0) };
}

export interface MergeTeamSeasonArtifactParams {
  readonly existing: TeamSeasonArtifact | undefined;
  readonly teamKey: string;
  readonly season: number;
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  readonly eventKey: string;
  readonly matches: readonly MatchResult[];
  readonly predictions: ReadonlyMap<string, Prediction>;
  readonly metrics: Readonly<Record<string, TeamMetric>>;
  /** Match Band per newly folded match key. */
  readonly bands: ReadonlyMap<string, MatchBand>;
  /**
   * This team's upcoming rows at `eventKey`, from the same priced records as the event artifact, so
   * the two pages agree.
   */
  readonly upcomingRows: readonly TeamSeasonMatch[];
  /** Per match facts for the newly folded matches. */
  readonly playedRowFacts: ReadonlyMap<string, PlayedRowFacts>;
  readonly stamp: Stamp;
  /**
   * End of tick Sigma, used only on new metric history rows. Separate from `metrics` because
   * `seasonStats` keeps the publisher's tiered Sigma.
   */
  readonly sigmaAfterTick: number | undefined;
}

/**
 * Merges this tick's matches at `eventKey` into one team's season artifact: match rows,
 * `seasonStats` and metric history.
 *
 * A played match replaces its unplayed row in place, and the remaining unplayed rows are rewritten
 * from `upcomingRows`. A roster team that played nothing this tick gets no write, so its unplayed
 * rows stay stale until its next match; rewriting every roster team would multiply writes.
 *
 * `matchIndex` on a new history row is its array position. The publisher's season wide index is
 * unknown here, and every consumer uses array position anyway.
 */
export function mergeTeamSeasonArtifact(params: MergeTeamSeasonArtifactParams): unknown {
  const { existing, teamKey, season, algorithmId, algorithmVersion, eventKey, matches, predictions, metrics, bands, playedRowFacts, stamp, sigmaAfterTick, upcomingRows } = params;

  let record = existing?.seasonStats.record ?? { wins: 0, losses: 0, ties: 0 };
  for (const match of matches) record = incrementRecord(record, teamKey, match);

  const existingEvents = existing?.events ?? [];
  const eventIndex = existingEvents.findIndex((e) => e.eventKey === eventKey);
  // Read before the replace below: a match keeps its `sortTime` when TBA reports none.
  const existingRowSortTimes = new Map<string, number>();
  for (const row of eventIndex === -1 ? [] : existingEvents[eventIndex]!.matches) {
    if (row.sortTime !== undefined) existingRowSortTimes.set(row.matchKey, row.sortTime);
  }

  const newRows = matches.map((m) => {
    const facts = playedRowFacts.get(m.matchKey);
    return teamSeasonPlayedRow(
      { match: m, prediction: predictions.get(m.matchKey)!, matchBand: bands.get(m.matchKey) },
      {
        season,
        algorithmId,
        algorithmVersion,
        sortTime: facts?.reportedSortTime ?? existingRowSortTimes.get(m.matchKey),
        video: facts?.video,
      },
      facts?.actualBonusFlags
    );
  });
  // Played rows first, then upcoming, as the publisher orders them.
  const eventRows = [...newRows, ...upcomingRows];
  const events =
    eventIndex === -1
      ? [...existingEvents, { eventKey, eventName: eventKey, startDate: stamp.computedAt.slice(0, 10), matches: eventRows }]
      : existingEvents.map((e, i) => (i === eventIndex ? { ...e, matches: replaceOrAppendRows(e.matches, eventRows) } : e));

  // `sigmaAfterTick` goes last in each new row's metrics. Existing rows are untouched.
  const priorHistoryLength = existing?.metricHistory?.length ?? 0;
  const newMetricHistoryRows = matches.map((m, i) => ({
    matchKey: m.matchKey,
    season,
    eventKey: m.eventKey,
    algorithmId,
    teamKey,
    matchIndex: priorHistoryLength + i,
    metrics: {
      ...roundTeamMetricRecord(metrics),
      ...(sigmaAfterTick !== undefined ? { [SIGMA_METRIC_KEY]: { value: roundMetric(sigmaAfterTick) } } : {}),
    },
  }));

  // The leading spread is required: it keeps publisher owned fields (`ranks`, `robotImageUrl`,
  // `activeYears`). Tick owned fields must be listed below.
  return {
    ...existing,
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: stamp.generation,
    computedAt: stamp.computedAt,
    algorithmId,
    algorithmVersion,
    teamKey,
    teamNumber: existing?.teamNumber ?? fallbackTeamNumber(teamKey),
    nickname: existing?.nickname ?? "",
    season,
    // Spread for the same reason. `metricsBasis` is set here because the tick owns `metrics`.
    // Lost percentiles are accepted: docs/records/live-merges-drop-percentiles.md.
    seasonStats: {
      ...existing?.seasonStats,
      record,
      metrics: touchedEventTeamMetrics(existing?.seasonStats.metrics, metrics),
      metricsBasis: matches.every((m) => isOfficialEventType(m.eventType)) ? ("last-official-match" as const) : ("season-final" as const),
    },
    events,
    metricHistory: [...(existing?.metricHistory ?? []), ...newMetricHistoryRows],
  };
}

/** One published event or team season metric entry. Never a `tier`: that is teams row only. */
type PublishedEventTeamMetric = { value: number; spread?: number; percentile?: number };

/**
 * The metrics the merge writes for a touched team: fresh entries rounded, plus Sigma when the fresh
 * record lacks it:
 *
 *   1. a prior entry with a percentile is the publisher's final, tiered figure: keep it;
 *   2. else write `liveSigma` as a value with no percentile (safe to refresh next tick);
 *   3. else keep the prior entry, so a tick never strips one.
 *
 * Other metrics lose their `percentile` on a live tick, since the Worker has no season pool. The
 * client rebuilds the tier from `tierCuts`, never the number. See
 * docs/records/live-merges-drop-percentiles.md.
 */
export function touchedEventTeamMetrics(
  priorMetrics: Readonly<Record<string, PublishedEventTeamMetric>> | undefined,
  freshMetrics: Readonly<Record<string, TeamMetric>>,
  liveSigma?: number
): Record<string, PublishedEventTeamMetric> {
  const result: Record<string, PublishedEventTeamMetric> = roundTeamMetricRecord(freshMetrics);
  if (SIGMA_METRIC_KEY in result) return result;
  const carried = priorMetrics?.[SIGMA_METRIC_KEY];
  // With a percentile it is the publisher's, and final.
  if (carried !== undefined && carried.percentile !== undefined) {
    result[SIGMA_METRIC_KEY] = carried;
  } else if (liveSigma !== undefined) {
    result[SIGMA_METRIC_KEY] = { value: roundMetric(liveSigma) };
  } else if (carried !== undefined) {
    result[SIGMA_METRIC_KEY] = carried;
  }
  return result;
}

/** An untouched row, returned as is unless it lacks Sigma and the tick holds a live one for the team. */
function withLiveSigmaIfMissing<Row extends { readonly teamKey: string; readonly metrics: Readonly<Record<string, PublishedEventTeamMetric>> }>(
  row: Row,
  liveSigma: ReadonlyMap<string, number> | undefined
): Row {
  if (liveSigma === undefined || SIGMA_METRIC_KEY in row.metrics) return row;
  const sigma = liveSigma.get(row.teamKey);
  if (sigma === undefined) return row;
  return { ...row, metrics: { ...row.metrics, [SIGMA_METRIC_KEY]: { value: roundMetric(sigma) } } };
}
