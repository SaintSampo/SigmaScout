/**
 * TBA district, district ranking and award responses to corpus records. Pure.
 * A `null` body and an empty array both give `[]`.
 */
import type { TbaDistrictListElement, TbaDistrictRankingsResponse, TbaEventAwardsResponse } from "./schemas.js";

/** The caller supplies `fetchedAt`. */
export interface NormalizedDistrict {
  districtKey: string;
  year: number;
  abbreviation: string;
  displayName: string;
  dcmpSlots: number | null;
  cmpSlots: number | null;
}

/**
 * `districtKey` is TBA's year prefixed key (`2026fnc`), not the `abbreviation`
 * that `events.district_key` stores. Unpublished slot counts stay `null`, never 0.
 */
export function normalizeDistricts(response: TbaDistrictListElement[] | null): NormalizedDistrict[] {
  if (response === null || response.length === 0) return [];
  return response.map((d) => ({
    districtKey: d.key,
    year: d.year,
    abbreviation: d.abbreviation,
    displayName: d.display_name,
    dcmpSlots: d.official_advancement_counts?.dcmp ?? null,
    cmpSlots: d.official_advancement_counts?.cmp ?? null,
  }));
}

/** The caller supplies `districtKey` and `fetchedAt`. */
export interface NormalizedDistrictRanking {
  teamKey: string;
  rank: number;
  pointTotal: number;
  rookieBonus: number;
  adjustments: number;
  /** TBA's `event_points` array, stored verbatim. */
  eventPointsRaw: string;
}

export function normalizeDistrictRankings(response: TbaDistrictRankingsResponse): NormalizedDistrictRanking[] {
  if (response === null || response.length === 0) return [];
  return response.map((r) => ({
    teamKey: r.team_key,
    rank: r.rank,
    pointTotal: r.point_total,
    rookieBonus: r.rookie_bonus,
    adjustments: r.adjustments,
    eventPointsRaw: JSON.stringify(r.event_points),
  }));
}

/**
 * Award types `qualification.ts` reads: 0 Chairman's / Impact, 1 Winner,
 * 9 Engineering Inspiration, 10 Rookie All Star. Others are dropped here.
 */
export const QUALIFICATION_RELEVANT_AWARD_TYPES: ReadonlySet<number> = new Set([0, 1, 9, 10]);

/** The caller supplies `eventKey`, `year` and `fetchedAt`. */
export interface NormalizedEventAward {
  awardType: number;
  teamKey: string;
}

/** Qualification relevant team awards only. Person recipients (no `team_key`) are skipped. */
export function normalizeEventAwards(response: TbaEventAwardsResponse): NormalizedEventAward[] {
  if (response === null || response.length === 0) return [];
  const result: NormalizedEventAward[] = [];
  for (const award of response) {
    if (!QUALIFICATION_RELEVANT_AWARD_TYPES.has(award.award_type)) continue;
    for (const recipient of award.recipient_list) {
      if (recipient.team_key === null) continue;
      result.push({ awardType: award.award_type, teamKey: recipient.team_key });
    }
  }
  return result;
}
