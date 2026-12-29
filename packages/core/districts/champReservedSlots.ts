/**
 * How many Championship slots are held back at the champ tier for
 * qualifications the District Championship can still hand out regardless of
 * points. Pure. The browser and the publisher call the same rule.
 *
 * A team is only Locked when it cannot miss. A consuming award breaks the
 * ceiling test in `locks.ts`: it takes a slot whatever its winner's points, so
 * a rival never counted as a threat can still take one. So one slot is held for
 * each winning alliance member while playoffs are open, and each judged
 * consuming award (Impact, Engineering Inspiration, Rookie All Star) while
 * awards are open. The reservation feeds `lockSlots` alone (see
 * `computeLocksSplit` in `locks.ts`).
 *
 * The award counts are ceilings (`dcmpAwardCountCeilings`), not the previous
 * season anchor the cutoff model uses, since a count can grow between seasons.
 *
 * Nothing is reserved once awards are final (posted winners already consume
 * slots, and 2020 gave awards without playing), or when the championship will
 * never be played.
 *
 * Both callers pass `elimFinal` as Playoffs final AND a Winner recorded. TBA
 * can post playoff points before it lists the Winner, and the winners' places
 * must stay reserved until they are counted.
 */
import type { DistrictEventStateFacts } from "./reservedSlots.js";
import { districtEventStateStarted } from "./reservedSlots.js";
import { DCMP_DRAWN_AWARD_TYPES, type DcmpDrawnAwardType } from "./hypotheticalDcmp.js";

/** TBA's own maximum alliance size: a captain and three picks. Every member of the winning alliance qualifies. */
export const MAX_WINNING_ALLIANCE_SIZE = 4;

export interface ChampReservationInput {
  /** Whether the DCMP's playoffs category is final at the position. */
  readonly elimFinal: boolean;
  /** Whether the DCMP's awards category is final at the position. */
  readonly awardFinal: boolean;
  /** Per judged consuming type, the most the DCMP could give out: `dcmpAwardCountCeilings(...).counts`. */
  readonly awardCeilings: Readonly<Record<DcmpDrawnAwardType, number>>;
  /** True for a championship that will never be played: see `dcmpNeverHappening`. */
  readonly neverHappening: boolean;
}

/** The slots held back for the judged consuming awards alone. */
export function pendingAwardSlots(awardCeilings: Readonly<Record<DcmpDrawnAwardType, number>>): number {
  let total = 0;
  for (const type of DCMP_DRAWN_AWARD_TYPES) total += Math.max(awardCeilings[type], 0);
  return total;
}

/**
 * The champ tier reservation at one position: the winning alliance while
 * playoffs are open plus every judged consuming award while awards are open.
 */
export function reservedChampSlots(input: ChampReservationInput): number {
  if (input.neverHappening || input.awardFinal) return 0;
  const winners = input.elimFinal ? 0 : MAX_WINNING_ALLIANCE_SIZE;
  return winners + pendingAwardSlots(input.awardCeilings);
}

/**
 * The key with any trailing division digits removed. `2026micmp1` and
 * `2026micmp` are one championship; `2026cascmp` and `2026cancmp` are two.
 */
export function championshipStemOf(eventKey: string): string {
  return eventKey.replace(/\d+$/, "");
}

/**
 * One value per championship from a value per dcmp event: the parent event's,
 * or the lone member's where it is the stem itself, else `fallback` (the finals
 * have not been reached, so nothing is final).
 *
 * A lone division gets the fallback too: its stage says nothing about the
 * finals, and using it would release the reservations on one division's results.
 */
export function perChampionship<T>(byEvent: ReadonlyMap<string, T>, fallback: T): Map<string, T> {
  const members = new Map<string, string[]>();
  for (const key of byEvent.keys()) {
    const stem = championshipStemOf(key);
    const list = members.get(stem) ?? [];
    list.push(key);
    members.set(stem, list);
  }
  const out = new Map<string, T>();
  for (const [stem, keys] of members) {
    if (byEvent.has(stem)) out.set(stem, byEvent.get(stem)!);
    else if (keys.length === 1 && keys[0] === stem) out.set(stem, byEvent.get(keys[0]!)!);
    else out.set(stem, fallback);
  }
  return out;
}

export interface DcmpNeverHappeningInput {
  /** Every (team, event) state block observed for the DCMP at "now", `undefined` entries included. */
  readonly dcmpStates: readonly (DistrictEventStateFacts | undefined)[];
  readonly artifactYear: number;
  /** The calendar year at the time of the call, never the rewound position's. */
  readonly nowYear: number;
}

/**
 * True for a past season whose championship has not started and has no
 * published schedule. A current season never reports true: between a district's
 * last event and DCMP registration it looks just like a cancelled one.
 */
export function dcmpNeverHappening(input: DcmpNeverHappeningInput): boolean {
  if (input.artifactYear >= input.nowYear) return false;
  for (const state of input.dcmpStates) {
    if (state === undefined) continue;
    if (districtEventStateStarted(state)) return false;
    if (state.qualMatchesTotal !== null) return false;
  }
  return true;
}
