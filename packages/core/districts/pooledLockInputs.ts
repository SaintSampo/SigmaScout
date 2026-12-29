/**
 * Builds the pooled lock's two inputs for `locks.ts`: district points still to
 * hand out, and which teams can still collect them. Shared by the browser, the
 * publisher and the Worker so they cannot disagree. District-tier events only.
 * Takes plain arrays, since the browser reads finalities from a rewound
 * position.
 *
 * Netting: playoff points already in team floors (a knocked out alliance's
 * exact points, or a secured minimum) come off that event's playoff pool.
 * Otherwise they count twice and a shown lock can be taken back. This is sound
 * because `PLAYOFF_POOL` bounds everything an event pays, so what remains is at
 * most the pool minus what is handed out. It never takes back a lock: each
 * rival's cost falls by at most what it banked, and the pool falls by the sum.
 *
 * Netting applies only to the playoff pool, only while Playoffs is open, and
 * ignores bad amounts. Only the browser has bracket facts to pass.
 */
import { PLAYOFF_POOL, eventHasOpenCategory, eventRemainingPool } from "./pointPool.js";
import type { PooledRemainingPoints } from "./locks.js";
import type { DistrictCategoryFinality } from "./reservedSlots.js";

/** One district-tier event on one team's card, at the position being evaluated. */
export interface PooledTeamEvent {
  readonly eventKey: string;
  /** Which categories are final at this position. */
  readonly final: DistrictCategoryFinality;
}

/** One team's district-tier entry list, as `pooledLockInputs` needs to see it. */
export interface PooledTeamEntry {
  readonly teamKey: string;
  /** Rookie season. Pass `true` when unknown: a rookie widens the award pool, the safe side. */
  readonly rookie: boolean;
  readonly events: readonly PooledTeamEvent[];
}

/** One event's share of the total. */
export interface PooledEventContribution {
  readonly eventKey: string;
  /** Teams attending. */
  readonly fieldSize: number;
  readonly rookieCount: number;
  /** Open category pools less any netted playoff points. Zero for a finished event. */
  readonly points: number;
}

/** `locks.ts`'s pooled facts plus the per-event breakdown. */
export interface PooledLockInputsResult extends PooledRemainingPoints {
  readonly byEvent: readonly PooledEventContribution[];
}

/**
 * Remaining district points at this position and who can still collect them.
 * The first finality seen per event wins, as in the other per-event
 * derivations. `playoffPointsInFloorsByEvent` is netted as the header says.
 */
export function pooledLockInputs(
  teams: readonly PooledTeamEntry[],
  playoffPointsInFloorsByEvent?: ReadonlyMap<string, number>
): PooledLockInputsResult {
  const finalByEvent = new Map<string, DistrictCategoryFinality>();
  const attendeesByEvent = new Map<string, Set<string>>();
  const rookiesByEvent = new Map<string, number>();
  const hasRemainingEvent = new Set<string>();

  for (const team of teams) {
    for (const entry of team.events) {
      if (!finalByEvent.has(entry.eventKey)) finalByEvent.set(entry.eventKey, entry.final);
      let attendees = attendeesByEvent.get(entry.eventKey);
      if (attendees === undefined) {
        attendees = new Set<string>();
        attendeesByEvent.set(entry.eventKey, attendees);
        rookiesByEvent.set(entry.eventKey, 0);
      }
      if (!attendees.has(team.teamKey)) {
        attendees.add(team.teamKey);
        if (team.rookie) rookiesByEvent.set(entry.eventKey, (rookiesByEvent.get(entry.eventKey) ?? 0) + 1);
      }
      if (eventHasOpenCategory(finalByEvent.get(entry.eventKey)!)) hasRemainingEvent.add(team.teamKey);
    }
  }

  const byEvent: PooledEventContribution[] = [];
  let remainingPoints = 0;
  for (const [eventKey, final] of finalByEvent) {
    const fieldSize = attendeesByEvent.get(eventKey)?.size ?? 0;
    const rookieCount = rookiesByEvent.get(eventKey) ?? 0;
    // Guard: `qualificationPool` throws on zero, and a verdict pass must not.
    const wholePool = fieldSize === 0 ? 0 : eventRemainingPool({ fieldSize, rookieCount, final });
    // Net playoff points already in floors. Capped so the result cannot go below zero.
    const inFloors = playoffPointsInFloorsByEvent?.get(eventKey);
    const netted =
      fieldSize === 0 || final.elim || inFloors === undefined || !Number.isFinite(inFloors) || inFloors <= 0 ? 0 : Math.min(inFloors, PLAYOFF_POOL);
    const points = wholePool - netted;
    byEvent.push({ eventKey, fieldSize, rookieCount, points });
    remainingPoints += points;
  }

  return { remainingPoints, hasRemainingEvent, byEvent };
}
