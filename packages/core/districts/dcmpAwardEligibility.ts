/**
 * Who can win a District Championship's Impact, Engineering Inspiration or
 * Rookie All Star award at one position in a season. The champ cutoff draws, the
 * DCMP award slate and district award eligibility all read this module, so
 * they cannot disagree.
 *
 * Per award type:
 *  - a team holding the award at a district event whose awards are final has
 *    chance 1 (DCMP winners almost always won it at a district event);
 *  - a team entered at district events still open has chance
 *    `1 - prod (1 - w / W)` over them, `w` its weight and `W` the entrants' sum,
 *    matching what the champ draws do;
 *  - every other team has 0. A DCMP award never makes a team eligible.
 *
 * Weights are the one award model's class lifts, at the DCMP tier for a holder
 * and the district tier for an entrant. A season with no slate tables weighs 1
 * inside the award's audience and 0 outside. A team already holding the award
 * weighs 0 at open events: no team wins it twice at district events in a season.
 *
 * Never import `locks.ts`: no award prediction may reach a Locked verdict (a
 * source test pins this). Output is plain data, since it crosses `postMessage`.
 */
import { hasAwardSlateTables, inSlotAudience, slateEntrantWeight, TYPE_SLOT, type AwardSlateTier } from "./awardSlate.js";
import { DCMP_DRAWN_AWARD_TYPES, type DcmpDrawnAwardType } from "./hypotheticalDcmp.js";
import type { DistrictAwardProfile } from "./ledgerSimulation.js";

/** One team as the eligibility rule reads it. */
export interface DcmpEligibilityTeam {
  readonly teamKey: string;
  readonly rookie: boolean;
  /** Every award the team holds this season, at any event; only district tier events in the set count. */
  readonly heldAwards: readonly { readonly eventKey: string; readonly awardType: number }[];
  /** The team's district tier events this season, played or still to come. */
  readonly districtEventKeys: readonly string[];
}

/** One weighted team. A weight of zero never becomes an event's entrant. */
export interface DcmpEligibilityWeightedTeam {
  readonly teamKey: string;
  readonly weight: number;
}

/** One district tier event whose awards are still open at the position, with every team entered there. */
export interface DcmpEligibilityPendingEvent {
  readonly eventKey: string;
  readonly entrants: readonly DcmpEligibilityWeightedTeam[];
}

/** One award type's eligibility at the position. */
export interface DcmpAwardTypeEligibility {
  readonly awardType: DcmpDrawnAwardType;
  /** Teams holding the award at a district tier event whose awards are final, in team order. */
  readonly candidates: readonly DcmpEligibilityWeightedTeam[];
  /** The open district tier events, sorted by key. */
  readonly pendingEvents: readonly DcmpEligibilityPendingEvent[];
}

/** Every award type's eligibility, in `DCMP_DRAWN_AWARD_TYPES` order (Impact, Engineering Inspiration, Rookie All Star). */
export type DcmpAwardEligibility = readonly DcmpAwardTypeEligibility[];

export interface DcmpAwardEligibilityInput {
  /** The season priced: the slate tables the weights read are this season's. */
  readonly season: number;
  readonly teams: readonly DcmpEligibilityTeam[];
  /** Whether an event's awards are final at the position. */
  readonly awardFinal: (eventKey: string) => boolean;
  /** One team's award profile; the zero profile for a team with none, in every shipped caller. */
  readonly profileOf: (teamKey: string) => DistrictAwardProfile;
}

/**
 * One team's weight for one award at one tier: the slot's class lift when the
 * season has slate tables there, else 1 or 0 by audience.
 */
export function eligibilityWeight(season: number, tier: AwardSlateTier, awardType: DcmpDrawnAwardType, profile: DistrictAwardProfile): number {
  if (hasAwardSlateTables(season, tier)) return slateEntrantWeight(season, tier, awardType, profile);
  return inSlotAudience(TYPE_SLOT.get(awardType)!, profile.rookieState) ? 1 : 0;
}

/** Every award type's held candidates and pending entrant events at one position. */
export function dcmpAwardEligibility(input: DcmpAwardEligibilityInput): DcmpAwardEligibility {
  const { season, teams, awardFinal, profileOf } = input;
  const districtEventKeys = new Set<string>();
  const entrantsByEvent = new Map<string, DcmpEligibilityTeam[]>();
  for (const team of teams) {
    for (const eventKey of new Set(team.districtEventKeys)) {
      districtEventKeys.add(eventKey);
      const list = entrantsByEvent.get(eventKey) ?? [];
      list.push(team);
      entrantsByEvent.set(eventKey, list);
    }
  }
  const pendingKeys = [...districtEventKeys].filter((eventKey) => !awardFinal(eventKey)).sort();

  return DCMP_DRAWN_AWARD_TYPES.map((awardType) => {
    const holders = new Set<string>();
    for (const team of teams) {
      const held = team.heldAwards.some(
        (award) => award.awardType === awardType && districtEventKeys.has(award.eventKey) && awardFinal(award.eventKey)
      );
      if (held) holders.add(team.teamKey);
    }
    const candidates: DcmpEligibilityWeightedTeam[] = teams
      .filter((team) => holders.has(team.teamKey))
      .map((team) => ({ teamKey: team.teamKey, weight: eligibilityWeight(season, "dcmp", awardType, profileOf(team.teamKey)) }));
    const pendingEvents = pendingKeys.map((eventKey) => ({
      eventKey,
      entrants: (entrantsByEvent.get(eventKey) ?? []).map((team) => ({
        teamKey: team.teamKey,
        // A team already holding this award cannot win it again at a district event.
        weight: holders.has(team.teamKey) ? 0 : eligibilityWeight(season, "district", awardType, profileOf(team.teamKey)),
      })),
    }));
    return { awardType, candidates, pendingEvents };
  });
}

/**
 * One team's chance of being eligible for one award type. An open event whose
 * entrant weights sum to 0 contributes 0.
 */
export function dcmpEligibilityChance(eligibility: DcmpAwardEligibility, teamKey: string, awardType: DcmpDrawnAwardType): number {
  const entry = eligibility.find((candidate) => candidate.awardType === awardType);
  if (entry === undefined) return 0;
  if (entry.candidates.some((candidate) => candidate.teamKey === teamKey)) return 1;
  let missEverywhere = 1;
  for (const event of entry.pendingEvents) {
    let total = 0;
    let mine = 0;
    for (const entrant of event.entrants) {
      total += entrant.weight;
      if (entrant.teamKey === teamKey) mine += entrant.weight;
    }
    if (total <= 0 || mine <= 0) continue;
    missEverywhere *= 1 - mine / total;
  }
  return 1 - missEverywhere;
}
