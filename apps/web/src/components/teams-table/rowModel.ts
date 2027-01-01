/**
 * Rows, ranking, win rate and sort for the Teams table, over the published
 * `TeamsArtifact`. The wire's positional metrics are already decoded by
 * `TeamsArtifactSchema`. No React or TanStack imports.
 */
import type { TeamsArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { SIGMA_METRIC_KEY } from "../../../../../packages/harness/sigmaScore.js";
import { compareTeamsByTotal } from "../../../../../packages/harness/teamRanks.js";
import { withDerivedGroupMetrics } from "../../lib/metricGroups.js";
import { isRealTeamKey } from "../../../../../packages/client/teamKey.js";
import type { Tier } from "../../lib/tiers.js";

export type TeamRecord = TeamsArtifact["teams"][number]["record"];
export type TeamMetrics = TeamsArtifact["teams"][number]["metrics"];
export type SortDirection = "asc" | "desc";

/** `rank` is set once from the total and kept when sorting by another column. It uses the same comparator as the published World rank. */
export interface TeamRow {
  teamKey: string;
  teamNumber: number;
  nickname: string;
    /** State or province code, else country. */
  region?: string;
  record: TeamRecord;
  /** Events the team is in this season. */
  eventCount?: number;
    /** 0 to 1, or `null` with no matches. */
  winRate: number | null;
    /** As published; a missing key stays missing. */
  metrics: TeamMetrics;
    /** The only value shown as `±` beside Total. The metrics' own `spread` must never be shown. */
  sigmaScore?: number;
    /** Published tier, never derived from the score. Undefined means unranked. */
  sigmaTier?: Tier;
  rank: number;
}

/** Win fraction, or `null` with no matches. */
export function winRate(record: TeamRecord): number | null {
  const totalMatches = record.wins + record.losses + record.ties;
  if (totalMatches === 0) return null;
  return record.wins / totalMatches;
}

/** The tie break shared by ranking and sorting, so order is stable. */
function byTeamNumberAscending(a: { teamNumber: number }, b: { teamNumber: number }): number {
  return a.teamNumber - b.teamNumber;
}

/** Sort key for win rate, which is not in `metrics`. */
export const WIN_RATE_SORT_KEY = "winRate";

/** Sort key for the event count, which is not in `metrics`. */
export const EVENT_COUNT_SORT_KEY = "eventCount";

function deriveSigmaTier(entry: { tier?: "rare" | "epic" | "legendary" } | undefined): Tier | undefined {
  if (entry === undefined) return undefined;
  return entry.tier ?? "common";
}

function sortValueFor(row: TeamRow, key: string): number | undefined {
  if (key === WIN_RATE_SORT_KEY) {
    return row.winRate ?? undefined;
  }
  if (key === EVENT_COUNT_SORT_KEY) {
    return row.eventCount;
  }
  return row.metrics[key]?.value;
}

export function buildTeamRows(artifact: TeamsArtifact, algorithmId: string): TeamRow[] {
  void algorithmId; // kept for symmetry with buildColumns
    // Drop fake team keys (see `isRealTeamKey`) before ranking, or they push real teams down.
  const unranked = artifact.teams.filter((team) => isRealTeamKey(team.teamKey)).map((team) => ({
    teamKey: team.teamKey,
    teamNumber: team.teamNumber,
    nickname: team.nickname,
        // `stateProv` also holds numbers and long names; only a two letter code fits.
    region: team.stateProv !== undefined && /^[A-Za-z]{2}$/.test(team.stateProv) ? team.stateProv : team.country,
    record: team.record,
    eventCount: team.eventCount,
    winRate: winRate(team.record),
        // A present `sigma` entry with no tier means Common. With no entry (a live
        // row has no percentiles) both stay undefined; do not default to Common.
    sigmaScore: team.metrics[SIGMA_METRIC_KEY]?.value,
    sigmaTier: deriveSigmaTier(team.metrics[SIGMA_METRIC_KEY]),
    metrics: withDerivedGroupMetrics(team.metrics, artifact.season),
  }));

  const ranked = [...unranked].sort(compareTeamsByTotal);

  return ranked.map((row, index) => ({ ...row, rank: index + 1 }));
}

/** Rows missing the key sort last in both directions; ties break by team number. */
export function sortTeamRows(rows: readonly TeamRow[], key: string, direction: SortDirection): TeamRow[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const valueA = sortValueFor(a, key);
    const valueB = sortValueFor(b, key);
    if (valueA === undefined && valueB === undefined) return byTeamNumberAscending(a, b);
    if (valueA === undefined) return 1;
    if (valueB === undefined) return -1;
    if (valueA !== valueB) return sign * (valueA - valueB);
    return byTeamNumberAscending(a, b);
  });
}
