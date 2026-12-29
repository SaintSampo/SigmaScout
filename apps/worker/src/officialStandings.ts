/**
 * Merges TBA's own rankings and alliances into a live event artifact. The rules mirror `publish.ts`
 * (`eventTeamRankingFields`, the alliances mapper), which the Worker cannot import;
 * `officialStandings.test.ts` holds the two together.
 *
 * Ranks with no `standings` marker are TBA's, and a tick never counts over them.
 *
 * Pure and Worker safe.
 */
import type { EventArtifact } from "../../../packages/harness/pageArtifacts.js";
import { ROUNDING_RULE, roundTo } from "../../../packages/harness/rounding.js";
import { parseAllianceRecord, type NormalizedEventAlliance } from "../../../packages/ingest/alliances.js";
import type { NormalizedEventRanking } from "../../../packages/ingest/rankings.js";

/**
 * Writes TBA's rank, record and `rp` onto the rows it ranks and removes them from the others. A real
 * `rp` of 0 is kept. Ranked teams with no row are not appended. The `standings` marker is dropped.
 */
export function applyOfficialRankings(artifact: EventArtifact, rankings: readonly NormalizedEventRanking[]): EventArtifact {
  const byTeamKey = new Map(rankings.map((ranking) => [ranking.teamKey, ranking]));
  const { standings: _countedMarker, ...withoutMarker } = artifact;
  const teams = artifact.teams.map((row) => {
    const { rank: _rank, record: _record, rp: _rp, ...unranked } = row;
    const ranking = byTeamKey.get(row.teamKey);
    if (ranking === undefined) return unranked;
    return {
      ...unranked,
      rank: ranking.rank,
      record: { wins: ranking.recordWins, losses: ranking.recordLosses, ties: ranking.recordTies },
      ...(ranking.rankingScore !== null ? { rp: roundTo(ranking.rankingScore, ROUNDING_RULE.rankingPoints) } : {}),
    };
  });
  return { ...withoutMarker, teams };
}

/** True when the standings are TBA's own: ranks and no `standings` marker. */
export function hasOfficialStandings(existing: EventArtifact | undefined): boolean {
  if (existing === undefined) return false;
  if (existing.standings !== undefined) return false;
  return existing.teams.some((row) => row.rank !== undefined);
}

/**
 * Writes TBA's alliances by the publisher's rule: `picks` in TBA's order, never truncated (a fourth
 * is the reserve), `name` and `record` only when real. An empty list writes `[]`, meaning the
 * selection was consulted.
 */
export function applyOfficialAlliances(artifact: EventArtifact, alliances: readonly NormalizedEventAlliance[]): EventArtifact {
  return {
    ...artifact,
    alliances: alliances.map((alliance) => {
      const record = alliance.statusRaw === null ? null : parseAllianceRecord(alliance.statusRaw);
      return {
        allianceNumber: alliance.allianceNumber,
        ...(alliance.name !== null && alliance.name.length > 0 ? { name: alliance.name } : {}),
        picks: [...alliance.picks],
        ...(record !== null ? { record } : {}),
      };
    }),
  };
}
