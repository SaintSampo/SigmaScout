/**
 * TBA `/event/{key}/rankings` to per team records. A `null` body and empty
 * `rankings` both give `[]`.
 *
 * `sort_orders` names vary by season. Position 0 is checked to be "Ranking
 * Score" before it is read; the check and the read stay in one function.
 */
import type { TbaEventRankingsResponse } from "./schemas.js";

/** TBA's name for the ranking score at `sort_order_info[0]`. */
export const RANKING_SCORE_SORT_ORDER_NAME = "Ranking Score";

/** Position of the ranking score in `sort_orders`. */
export const RANKING_SCORE_SORT_ORDER_INDEX = 0;

/** TBA's ranking score vocabulary has moved. */
export class RankingScoreSortOrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RankingScoreSortOrderError";
  }
}

export interface NormalizedEventRanking {
  teamKey: string;
  rank: number;
  totalTeams: number;
  /** TBA's own record, never counted from matches: it accounts for DQs and surrogates. */
  recordWins: number;
  recordLosses: number;
  recordTies: number;
  /** `null` when `sort_orders` is null or too short. Never 0. */
  rankingScore: number | null;
}

/** `totalTeams` is the size of the ranked pool. `eventKey` only names the event in errors. */
export function normalizeEventRankings(
  response: TbaEventRankingsResponse | null,
  eventKey: string
): NormalizedEventRanking[] {
  // Stays before the guard: an empty event is never failed for vocabulary.
  if (response === null || response.rankings.length === 0) return [];

  const observedName = response.sort_order_info[RANKING_SCORE_SORT_ORDER_INDEX]?.name;
  if (observedName !== RANKING_SCORE_SORT_ORDER_NAME) {
    const observedDescription = observedName === undefined ? "<absent — sort_order_info has no entry at this index>" : observedName;
    throw new RankingScoreSortOrderError(
      `Event ${eventKey}: TBA's ranking-score sort-order vocabulary has moved. ` +
        `Expected sort_order_info[${RANKING_SCORE_SORT_ORDER_INDEX}].name === "${RANKING_SCORE_SORT_ORDER_NAME}", ` +
        `observed ${observedDescription}. Refusing to store a ranking-score value read from an unasserted ` +
        `position — a human must confirm TBA's new vocabulary before this pipeline reads it again.`
    );
  }

  const totalTeams = response.rankings.length;
  return response.rankings.map((r) => ({
    teamKey: r.team_key,
    rank: r.rank,
    totalTeams,
    recordWins: r.record.wins,
    recordLosses: r.record.losses,
    recordTies: r.record.ties,
    // `?? null` also matters because better-sqlite3 rejects `undefined`. No
    // rounding here; that happens at publish (`rounding.ts`).
    rankingScore: r.sort_orders?.[RANKING_SCORE_SORT_ORDER_INDEX] ?? null,
  }));
}
