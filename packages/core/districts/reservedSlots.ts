/**
 * How many DCMP points slots are held back for Impact awards not yet handed
 * out. Pure, shared by the browser and the harness.
 *
 * An Impact award takes a DCMP slot, but `locks.ts` only subtracts it once
 * posted. Until then one slot is held for each district event still to award
 * it, or a shown Locked can fail. An event either consumes a slot (winner
 * known) or reserves one, never both. A winner is read as known only when its
 * own event says awards are given (`awardFinalAtPosition`).
 *
 * A cancelled event reserves nothing, or a finished district would never lock.
 * It must be (1) not started, where posted awards count as started (the 2020
 * events posted awards with no matches), (2) without a qualification schedule,
 * and (3) in a district whose other events are all finished. These are read at
 * `now`, never at the rewound position.
 */

/** The state facts the district artifact publishes per (team, event) cell. */
export interface DistrictEventStateFacts {
  readonly qualMatchesPlayed: number;
  readonly qualMatchesTotal: number | null;
  readonly alliancesPicked: boolean;
  readonly playoffsDone: boolean;
  readonly awardsPosted: boolean;
}

/** True once any state fact shows the event has begun. */
export function districtEventStateStarted(state: DistrictEventStateFacts): boolean {
  return state.qualMatchesPlayed > 0 || state.alliancesPicked || state.playoffsDone || state.awardsPosted;
}

/** Which district point categories are final at a position. `false` means its points are still to be handed out. */
export interface DistrictCategoryFinality {
  readonly qual: boolean;
  readonly alliance: boolean;
  readonly elim: boolean;
  readonly award: boolean;
}

/** What an event with no `state` block reports. */
export const ALL_CATEGORIES_OPEN: DistrictCategoryFinality = { qual: false, alliance: false, elim: false, award: false };

/**
 * Category finality from one event's state facts.
 *
 * A later stage's fact closes every earlier category, since stages happen in a
 * fixed order. This covers curtailed quals (2023nhgrs), a never played playoff
 * row (2022gacar), divisioned DCMP parents with no qual schedule, and the 2020
 * cancellations. An absent state, or a null `qualMatchesTotal` with no later
 * fact, leaves categories open (the safe side).
 *
 * This is what happened on the field. It does not mean a category's points are
 * final, since rankings can lag the match feed. For that use
 * `corroboratedCategoryFinality` in `categoryCorroboration.ts`.
 */
export function districtEventCategoryFinality(state: DistrictEventStateFacts | undefined): DistrictCategoryFinality {
  if (state === undefined) return ALL_CATEGORIES_OPEN;
  const award = state.awardsPosted;
  const elim = state.playoffsDone || award;
  const alliance = state.alliancesPicked || elim;
  const qual = (state.qualMatchesTotal !== null && state.qualMatchesPlayed === state.qualMatchesTotal) || alliance;
  return { qual, alliance, elim, award };
}

/** True once all four categories are decided. */
export function districtEventStateFinished(state: DistrictEventStateFacts): boolean {
  // Derived so "finished" cannot drift from "every category final".
  const final = districtEventCategoryFinality(state);
  return final.qual && final.alliance && final.elim && final.award;
}

/** One district-tier event, as `reservedImpactSlots` needs to see it. */
export interface ReservedSlotEvent {
  readonly eventKey: string;
  /** State facts at `now`, or `undefined` when the artifact has none. */
  readonly stateAtNow: DistrictEventStateFacts | undefined;
  /** Whether the award category is final at the position being evaluated. */
  readonly awardFinalAtPosition: boolean;
}

/** True when the event is treated as cancelled (see the header). */
function isNeverHappening(event: ReservedSlotEvent, all: readonly ReservedSlotEvent[]): boolean {
  const state = event.stateAtNow;
  if (state !== undefined && districtEventStateStarted(state)) return false;
  if (state !== undefined && state.qualMatchesTotal !== null) return false;
  return all.every((other) => other.eventKey === event.eventKey || (other.stateAtNow !== undefined && districtEventStateFinished(other.stateAtNow)));
}

/**
 * Points slots held back, one per event whose Impact award is still to come.
 * Pass only district-tier events (`champReservedSlots.ts` handles the DCMP). A
 * missing `state` counts as pending.
 */
export function reservedImpactSlots(events: readonly ReservedSlotEvent[]): number {
  let reserved = 0;
  for (const event of events) {
    if (event.awardFinalAtPosition) continue;
    if (isNeverHappening(event, events)) continue;
    reserved += 1;
  }
  return reserved;
}
