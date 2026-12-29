/**
 * What is specific to District Championship events in the award slate. The
 * shared model is in `awardSlate.ts`.
 *
 * Roles: `single` gives the qualifying awards (Impact, Engineering Inspiration,
 * Rookie All Star) and the 5 point awards; `division` gives 5 point awards only;
 * `finals` gives the qualifying awards only; `wholeChampionship` is the
 * simulated bake standing for a whole championship.
 *
 * Qualifying counts are the mean of `dcmpAwardCountDistribution` (the champ
 * draws' model, so the two agree) times the event's share. 5 point counts are
 * the declared types' measured DCMP tier counts at the role.
 *
 * Never import `locks.ts`: the slate prices cells only (a source test pins it).
 */
import {
  awardSlateTables,
  declaredSlotCounts,
  MissingSlateProfileError,
  slateAwardOutcomeOdds,
  UnknownAwardSlateSeasonError,
  waterFill,
  weakestRule,
  DCMP_TIER_AWARD_SLATE_SEASONS,
  type AwardSlateExpected,
  type AwardSlateInput,
  type AwardSlateRole,
  type SlateAssignment,
  type SlateCountRule,
  type SlateEligibility,
} from "./awardSlate.js";
import { dcmpEligibilityChance, type DcmpAwardEligibility } from "./dcmpAwardEligibility.js";
import { champCutoffTuning, dcmpAwardCountDistribution, dcmpAwardCounts, type ChampCutoffSetting } from "./hypotheticalDcmp.js";

// Re exports, so importers need only this module.
export { MissingSlateProfileError, slateAwardOutcomeOdds, waterFill };
/** The DCMP tier's registered seasons, from the one model's table keys. */
export const DCMP_AWARD_SLATE_SEASONS: readonly number[] = DCMP_TIER_AWARD_SLATE_SEASONS;
/** The one model's unregistered season error; the web's `instanceof` catches keep working. */
export const UnknownDcmpAwardSlateSeasonError = UnknownAwardSlateSeasonError;
export type UnknownDcmpAwardSlateSeasonError = UnknownAwardSlateSeasonError;
/** A DCMP tier event's slate is the one model's slate with a DCMP role. */
export type DcmpAwardSlateInput = AwardSlateInput;
export type DcmpSlateAssignment = SlateAssignment;
export type DcmpSlateEligibility = SlateEligibility;

/** What one DCMP tier event gives (see the module header). */
export type DcmpSlateRole = Exclude<AwardSlateRole, "district">;

/** The role a real DCMP tier key can take. */
export type DcmpEventRole = Exclude<DcmpSlateRole, "wholeChampionship">;

/**
 * Each key's role by key structure, within one district's DCMP keys: a division
 * is another key plus digits, a finals key has a division child, anything else
 * is single.
 */
export function dcmpEventRoles(keys: readonly string[]): Map<string, DcmpEventRole> {
  const set = new Set(keys);
  const isChildOf = (child: string, parent: string): boolean =>
    child.length > parent.length && child.startsWith(parent) && /^\d+$/.test(child.slice(parent.length));
  const out = new Map<string, DcmpEventRole>();
  for (const key of keys) {
    if ([...set].some((other) => other !== key && isChildOf(key, other))) out.set(key, "division");
    else if ([...set].some((other) => other !== key && isChildOf(other, key))) out.set(key, "finals");
    else out.set(key, "single");
  }
  return out;
}

/** Thrown when a slate is asked for an event key that is not one of the district's DCMP tier keys. */
export class UnknownDcmpSlateTargetError extends Error {
  constructor(eventKey: string, keys: readonly string[]) {
    super(`dcmpAwardSlate: ${eventKey} is not one of the district's DCMP tier keys (${keys.join(", ") || "none"})`);
    this.name = "UnknownDcmpSlateTargetError";
  }
}

export interface BuildDcmpAwardSlateInput {
  readonly season: number;
  readonly districtKey: string;
  /** TBA's published `cmpSlots`; the champ draws' own fallback is 0. */
  readonly cmpSlots: number;
  /** The district's DCMP tier event keys. */
  readonly dcmpEventKeys: readonly string[];
  readonly target: { readonly eventKey: string } | "wholeChampionship";
  /** `dcmpAwardEligibility`'s output at the position, the same the champ draws read. */
  readonly eligibility: DcmpAwardEligibility;
  /** The champ cutoff setting; the season's own walk forward selection when absent. */
  readonly setting?: ChampCutoffSetting;
}

function meanOf(weights: readonly number[]): number {
  let total = 0;
  let mass = 0;
  weights.forEach((weight, count) => {
    total += weight * count;
    mass += weight;
  });
  return mass > 0 ? total / mass : 0;
}

/** Builds one DCMP tier event's slate. */
export function buildDcmpAwardSlate(input: BuildDcmpAwardSlateInput): AwardSlateInput {
  // The season must be registered at the DCMP tier: never a borrowed season.
  awardSlateTables(input.season, "dcmp");
  const roles = dcmpEventRoles(input.dcmpEventKeys);
  let role: DcmpSlateRole;
  if (input.target === "wholeChampionship") role = "wholeChampionship";
  else {
    const found = roles.get(input.target.eventKey);
    if (found === undefined) throw new UnknownDcmpSlateTargetError(input.target.eventKey, input.dcmpEventKeys);
    role = found;
  }

  const setting = input.setting ?? champCutoffTuning(input.season).setting;
  const distribution = dcmpAwardCountDistribution(input.season, input.districtKey, input.cmpSlots, setting.countMode);
  const championships = Math.max(1, [...roles.values()].filter((entry) => entry === "single" || entry === "finals").length);
  const share = role === "division" ? 0 : role === "wholeChampionship" ? 1 : 1 / championships;

  // 5 point counts at each role this event stands for.
  const countRoles: DcmpEventRole[] =
    role === "wholeChampionship"
      ? (() => {
          const judgedKeys = [...roles.values()].filter((entry): entry is "single" | "division" => entry === "single" || entry === "division");
          return judgedKeys.length === 0 ? ["single"] : judgedKeys;
        })()
      : [role];
  let judgedRookie = 0;
  let judged = 0;
  const judgedRules: SlateCountRule[] = [];
  const newAwardTypes = new Set<number>();
  for (const countRole of countRoles) {
    const sums = declaredSlotCounts(input.season, "dcmp", countRole, { skipQualifying: true });
    judgedRookie += sums.expected.judgedRookie;
    judged += sums.expected.judged;
    judgedRules.push(...sums.judgedRules);
    for (const type of sums.newAwardTypes) newAwardTypes.add(type);
  }

  const teamKeys = new Set<string>();
  for (const entry of input.eligibility) {
    for (const candidate of entry.candidates) teamKeys.add(candidate.teamKey);
    for (const event of entry.pendingEvents) for (const entrant of event.entrants) teamKeys.add(entrant.teamKey);
  }
  const eligibility: SlateEligibility[] = [];
  for (const teamKey of [...teamKeys].sort()) {
    const chances = {
      teamKey,
      impact: dcmpEligibilityChance(input.eligibility, teamKey, 0),
      engineeringInspiration: dcmpEligibilityChance(input.eligibility, teamKey, 9),
      rookieAllStar: dcmpEligibilityChance(input.eligibility, teamKey, 10),
    };
    if (chances.impact > 0 || chances.engineeringInspiration > 0 || chances.rookieAllStar > 0) eligibility.push(chances);
  }

  const expected: AwardSlateExpected = {
    impact: meanOf(distribution[0]) * share,
    engineeringInspiration: meanOf(distribution[9]) * share,
    rookieAllStar: meanOf(distribution[10]) * share,
    judgedRookie,
    judged,
  };
  return {
    role,
    expected,
    sources: {
      counts: dcmpAwardCounts(input.season, input.districtKey, input.cmpSlots).source,
      judged: weakestRule(judgedRules),
      ...(newAwardTypes.size > 0 ? { newAwardTypes: [...newAwardTypes].sort((a, b) => a - b) } : {}),
    },
    eligibility,
  };
}
