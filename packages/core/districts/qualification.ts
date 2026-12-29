/**
 * Which TBA award types grant an advancement slot at each tier ("district"
 * feeds the DCMP, "dcmp" feeds the FIRST Championship). The rule is the same
 * for 2019 to 2026; only the name of award type 0 changed in 2023.
 */

/** Same vocabulary as `pointModel.ts`'s `DistrictTier`. */
export type AwardTier = "district" | "dcmp";

/** TBA award_type values read here. */
export const AWARD_TYPE_IMPACT = 0;
export const AWARD_TYPE_WINNER = 1;
export const AWARD_TYPE_ENGINEERING_INSPIRATION = 9;
export const AWARD_TYPE_ROOKIE_ALL_STAR = 10;

/**
 * Slot granting awards at a district event: Impact only. EI and Rookie All Star
 * there are invites to compete at the DCMP and use no slot.
 */
export const DISTRICT_TIER_CONSUMING_AWARD_TYPES: ReadonlySet<number> = new Set([AWARD_TYPE_IMPACT]);

/** District event invites: shown, but no slot and not removed from the points pool. */
export const DISTRICT_TIER_AWARD_ONLY_TYPES: ReadonlySet<number> = new Set([
  AWARD_TYPE_ENGINEERING_INSPIRATION,
  AWARD_TYPE_ROOKIE_ALL_STAR,
]);

/** At the District Championship all four take a Championship slot. */
export const DCMP_TIER_CONSUMING_AWARD_TYPES: ReadonlySet<number> = new Set([
  AWARD_TYPE_IMPACT,
  AWARD_TYPE_WINNER,
  AWARD_TYPE_ENGINEERING_INSPIRATION,
  AWARD_TYPE_ROOKIE_ALL_STAR,
]);

/** The slot granting award types for `tier`, the one source for every caller. */
export function consumingAwardTypesForTier(tier: AwardTier): ReadonlySet<number> {
  return tier === "district" ? DISTRICT_TIER_CONSUMING_AWARD_TYPES : DCMP_TIER_CONSUMING_AWARD_TYPES;
}

/** True when `awardType` is shown at `tier`'s tab. Winner is not relevant at a district event. */
export function isQualificationRelevantAward(awardType: number, tier: AwardTier): boolean {
  if (tier === "dcmp") return DCMP_TIER_CONSUMING_AWARD_TYPES.has(awardType);
  return DISTRICT_TIER_CONSUMING_AWARD_TYPES.has(awardType) || DISTRICT_TIER_AWARD_ONLY_TYPES.has(awardType);
}

/** The part of the artifact's event rows that `eventTierByKey` reads. */
export interface EventTierRow {
  readonly eventKey: string;
  readonly tier: AwardTier;
}

/**
 * `eventKey -> tier` from every team's rows, so an award at an event the winner
 * has no row for still resolves. An `eventPoints` row wins over a
 * `remainingEvents` row.
 */
export function eventTierByKey(
  teams: readonly { readonly eventPoints: readonly EventTierRow[]; readonly remainingEvents: readonly EventTierRow[] }[]
): Map<string, AwardTier> {
  const tiers = new Map<string, AwardTier>();
  for (const team of teams) {
    for (const row of team.eventPoints) tiers.set(row.eventKey, row.tier);
    for (const row of team.remainingEvents) if (!tiers.has(row.eventKey)) tiers.set(row.eventKey, row.tier);
  }
  return tiers;
}

/** True for a district event invite, which grants no slot. */
export function isAwardOnly(awardType: number, tier: AwardTier): boolean {
  return tier === "district" && DISTRICT_TIER_AWARD_ONLY_TYPES.has(awardType);
}

/** Thrown for an award type with no display label. */
export class UnknownAwardTypeError extends Error {
  constructor(awardType: number) {
    super(
      `qualification: no declared display label for award_type ${awardType} -- this module only labels the four qualification-relevant types (0, 1, 9, 10); a caller should have filtered upstream (packages/ingest/districts.ts's QUALIFICATION_RELEVANT_AWARD_TYPES)`
    );
    this.name = "UnknownAwardTypeError";
  }
}

/** The display label: "Chairman's Award" before 2023, "FIRST Impact Award" after. Uses `award_type`, never TBA's name string. */
export function awardDisplayName(awardType: number, season: number): string {
  switch (awardType) {
    case AWARD_TYPE_IMPACT:
      return season >= 2023 ? "FIRST Impact Award" : "Chairman's Award";
    case AWARD_TYPE_WINNER:
      return "Winner";
    case AWARD_TYPE_ENGINEERING_INSPIRATION:
      return "Engineering Inspiration";
    case AWARD_TYPE_ROOKIE_ALL_STAR:
      return "Rookie All Star";
    default:
      throw new UnknownAwardTypeError(awardType);
  }
}

/**
 * District years the points model does not apply to. 2025 FIRST South Carolina
 * issued five named invitations instead. Not carried to any other year.
 */
const SPECIAL_ALLOCATION_DISTRICTS: ReadonlySet<string> = new Set(["2025fsc"]);

/** A "not modeled" note for such a district year, or `null`. */
export function specialAllocationNote(districtKey: string): string | null {
  return SPECIAL_ALLOCATION_DISTRICTS.has(districtKey) ? "special allocation, not modeled" : null;
}
