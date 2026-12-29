/**
 * Whether a category's number is final at the LIVE position. The published
 * verdict pass and both Locks tabs call the same rule. Pure.
 *
 * The rule the site must keep: no team is told it is locked and later is not.
 * An event's state comes from match results within a minute, but points come
 * from TBA's district rankings, a slower feed. So a category is final only when
 * the stage is over AND its points are in the rows:
 *
 *   award    = awardsPosted
 *   elim     = award OR (playoffsDone AND a row carries the winner's playoff value)
 *   alliance = award OR (alliancesPicked AND a row carries alliance points > 0)
 *   qual     = alliance
 *
 * Only the awards flag cascades down, because it already waits for award and
 * playoff points (`eventAwards.ts`). Playoffs final does NOT close Alliance
 * selection: nothing proves the points land in the order the event is played.
 * Qualification has no proof of its own, since TBA shows provisional
 * qualification points during an event. An absent state reads every category
 * open. The state alone (`districtEventCategoryFinality`) still drives the
 * simulation and the timeline.
 *
 * Unverified assumptions about TBA: qualification points are final once alliance
 * points appear, and playoff points arriving with award points include the
 * deciding match.
 *
 * A divisioned championship's finals event has no qualification or selection, so
 * those two keep the state's reading. Some events have no row at the winner's
 * value; their Playoffs stay open until the awards flag, which is the safe side.
 *
 * The rule only ever opens: anything it reads final,
 * `districtEventCategoryFinality` reads final too.
 */
import { BRACKET_REGISTERED_SEASONS, maxFinalsPointsByPlacement } from "./bracket.js";
import { championshipStemOf } from "./champReservedSlots.js";
import { maxEventPoints, type DistrictTier } from "./pointModel.js";
import { ALL_CATEGORIES_OPEN, districtEventCategoryFinality, type DistrictCategoryFinality, type DistrictEventStateFacts } from "./reservedSlots.js";

/** What the district artifact's rows prove about one event. */
export interface CategoryPointsPresence {
  /** A row carries alliance selection points above 0. */
  readonly alliancePoints: boolean;
  /** A row carries playoff points at or above the winner's value. */
  readonly winnerPlayoffPoints: boolean;
  /** A divisioned championship's finals event. */
  readonly finalsEvent: boolean;
}

/** Nothing proven. */
export const NO_POINTS_PRESENT: CategoryPointsPresence = { alliancePoints: false, winnerPlayoffPoints: false, finalsEvent: false };

/** Finality at the live position: the state's reading, narrowed to the categories whose points are in. */
export function corroboratedCategoryFinality(state: DistrictEventStateFacts | undefined, presence: CategoryPointsPresence): DistrictCategoryFinality {
  if (state === undefined) return ALL_CATEGORIES_OPEN;
  const award = state.awardsPosted;
  const elim = award || (state.playoffsDone && presence.winnerPlayoffPoints);
  if (presence.finalsEvent) {
    // No qualification and no selection of its own: the state's own reading.
    const field = districtEventCategoryFinality(state);
    return { qual: field.qual, alliance: field.alliance, elim, award };
  }
  // Only the awards flag cascades down.
  const alliance = award || (state.alliancesPicked && presence.alliancePoints);
  return { qual: alliance, alliance, elim, award };
}

/** How many division keys a championship stem has among the dcmp keys. */
export function divisionCountOf(stem: string, dcmpEventKeys: readonly string[]): number {
  return dcmpEventKeys.filter((key) => key !== stem && championshipStemOf(key) === stem).length;
}

/**
 * The finals champion maximum. Falls back to the whole DCMP Playoffs ceiling
 * (the safe side) for an earlier season or another division count.
 */
export function finalsChampionMaximum(season: number, divisions: number): number {
  if (BRACKET_REGISTERED_SEASONS.includes(season) && (divisions === 2 || divisions === 4)) return maxFinalsPointsByPlacement(season, divisions, 1);
  return maxEventPoints(season, "dcmp").elim;
}

/** The part of a district artifact team the presence facts read. Structural, so no zod. */
export interface CategoryPresenceTeam {
  readonly eventPoints: readonly { readonly eventKey: string; readonly tier: DistrictTier; readonly alliance: number; readonly elim: number }[];
  readonly remainingEvents: readonly { readonly eventKey: string; readonly tier: DistrictTier }[];
}

/**
 * The presence facts of every event any row names. Points facts come from
 * `eventPoints` only. Callers may cache the result per teams array, which must
 * not be mutated.
 */
export function categoryPointsPresenceByEvent(teams: readonly CategoryPresenceTeam[], season: number): Map<string, CategoryPointsPresence> {
  const tierByEvent = new Map<string, DistrictTier>();
  for (const team of teams) {
    for (const row of team.eventPoints) if (!tierByEvent.has(row.eventKey)) tierByEvent.set(row.eventKey, row.tier);
    for (const row of team.remainingEvents) if (!tierByEvent.has(row.eventKey)) tierByEvent.set(row.eventKey, row.tier);
  }
  const dcmpKeys: string[] = [];
  for (const [eventKey, tier] of tierByEvent) if (tier === "dcmp") dcmpKeys.push(eventKey);

  const winnerValue = new Map<string, number>();
  const finals = new Set<string>();
  for (const [eventKey, tier] of tierByEvent) {
    if (tier === "district") {
      winnerValue.set(eventKey, maxEventPoints(season, "district").elim);
      continue;
    }
    // A stem key with two or more divisions is a finals event.
    const divisions = championshipStemOf(eventKey) === eventKey ? divisionCountOf(eventKey, dcmpKeys) : 0;
    if (divisions >= 2) {
      finals.add(eventKey);
      winnerValue.set(eventKey, finalsChampionMaximum(season, divisions));
    } else {
      winnerValue.set(eventKey, maxEventPoints(season, "dcmp").elim);
    }
  }

  const alliance = new Set<string>();
  const winner = new Set<string>();
  for (const team of teams) {
    for (const row of team.eventPoints) {
      if (row.alliance > 0) alliance.add(row.eventKey);
      if (row.elim >= (winnerValue.get(row.eventKey) ?? Number.POSITIVE_INFINITY)) winner.add(row.eventKey);
    }
  }

  const presence = new Map<string, CategoryPointsPresence>();
  for (const eventKey of tierByEvent.keys()) {
    presence.set(eventKey, { alliancePoints: alliance.has(eventKey), winnerPlayoffPoints: winner.has(eventKey), finalsEvent: finals.has(eventKey) });
  }
  return presence;
}
