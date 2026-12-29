/**
 * How many district points one district-tier event still has to hand out, for
 * the pooled lock in `locks.ts`. District tier only, unweighted, browser safe.
 * The pool must be an upper bound: understating it publishes false guarantees.
 *
 * Selection and playoff pools are proven from the rules. The award pool is the
 * measured maximum (an event chooses its awards). The qualification pool is the
 * manual's formula with a measured margin on field size.
 * `pointPool.reconciliation.test.ts` checks them against the corpus.
 *
 * Playoff pool proof. An alliance's points are shared among its robots by the
 * wins each played, and each share rounds up. Three robots are credited per
 * win, so anything above the alliance's points is rounding, which needs a
 * fourth robot. With four robots at most:
 *
 *   finalist or champion, 20 over 3 semifinal wins: 20+14+14+14 = 62
 *   third place, 13 over 2 or 3 wins:               13+13+9+5   = 40
 *   fourth place, 7 over 2 wins:                    7+7+4+4     = 22
 *   champion's two Finals wins (since 2024):        30
 *   since 2024: (62+30) + 62 + 40 + 22 = 216
 *   2023:       90 + 62 + 40 + 22      = 214  (title points are shared too)
 *
 * It rests on: (1) TBA's pay rule per season (`securedPlayoffPoints.ts`);
 * (2) the eight alliance bracket (`bracket.ts`); (3) at most three robots
 * credited per decisive row; (4) at most four robots paid per alliance, FIRST's
 * one backup rule (five would allow 220, no limit 225); (5) a losing finalist
 * is paid nothing for a Finals win. `scripts/securedPlayoffCorpus.test.ts`
 * fails if 3 or 4 breaks.
 *
 * 216 is used for every season. Before 2023 no pay rule is declared, so there
 * it is a measured margin (highest paid 210) and not a proof.
 *
 * The award pool keeps the Impact award's ten points. The reserved slot covers
 * the winner's slot, but the winner is still a rival in the points pool.
 *
 * The paper's last place adjustment (subtract m*f(m,m), add f(m,m) to each
 * floor) is not applied. A field can be larger than the artifact shows, since
 * teams from outside the district take ranks. The unsubtracted baseline plus
 * `QUAL_POOL_PHANTOM_ATTENDEES` covers that.
 */
import { BRACKET_SETS } from "./bracket.js";
import { qualPoints } from "./qualPoints.js";
import { selectionPoints } from "./selectionPoints.js";
import type { DistrictCategoryFinality } from "./reservedSlots.js";
import { FINALS_WIN_POINTS, SEMIFINAL_WIN_POINTS, proratedPlayoffPoints, type PlayoffPayRule } from "./securedPlayoffPoints.js";

/** Thrown for impossible input. Returning 0 instead would shrink the pool and could publish a false guarantee. */
export class InvalidPoolInputError extends Error {
  constructor(message: string) {
    super(`pointPool: ${message}`);
    this.name = "InvalidPoolInputError";
  }
}

/**
 * Extra teams `qualificationPool` assumes beyond the artifact's rows, for
 * non-district teams that take a rank. 2 already covers every measured event.
 */
export const QUAL_POOL_PHANTOM_ATTENDEES = 3;

/** Eight alliances, as in `selectionPoints.ts`. */
const ALLIANCE_COUNT = 8;
/** The pick slots worth points; a backup robot (slot 3) earns nothing. */
const SCORING_PICK_SLOTS = [0, 1, 2] as const;

/** Every alliance selection point a district event hands out (236), computed from `selectionPoints.ts`. */
export const SELECTION_POOL: number = (() => {
  let total = 0;
  for (let allianceNumber = 1; allianceNumber <= ALLIANCE_COUNT; allianceNumber++) {
    for (const pickSlot of SCORING_PICK_SLOTS) total += selectionPoints(pickSlot, allianceNumber);
  }
  return total;
})();

/** Most robots TBA pays on one alliance: three picks and one backup. The playoff bound holds for no more than this. */
export const MOST_ROBOTS_PAID_PER_ALLIANCE = 4;

/** Robots credited for one decisive playoff row: the three on the field for the winner. */
export const ROBOTS_CREDITED_PER_WIN = 3;

/**
 * The most one alliance's robots can be paid together when `points` are shared
 * by wins, each share rounded up. Tries every split of credited wins (any split
 * is a real lineup), so it is the exact maximum.
 */
export function mostSharedByWins(points: number, wins: number, robots: number = MOST_ROBOTS_PAID_PER_ALLIANCE): number {
  if (points <= 0 || wins <= 0 || robots <= 0) return 0;
  const credited = ROBOTS_CREDITED_PER_WIN * wins;
  // best[c] = most the robots so far can be paid while holding c credited wins between them.
  let best: number[] = new Array<number>(credited + 1).fill(-Infinity);
  best[0] = 0;
  for (let robot = 0; robot < robots; robot++) {
    const next: number[] = new Array<number>(credited + 1).fill(-Infinity);
    for (let held = 0; held <= credited; held++) {
      const soFar = best[held]!;
      if (soFar === -Infinity) continue;
      for (let own = 0; own <= wins && held + own <= credited; own++) {
        const total = soFar + proratedPlayoffPoints(points, own, wins);
        if (total > next[held + own]!) next[held + own] = total;
      }
    }
    best = next;
  }
  // Take the largest entry: fewer than a full field of robots cannot hold every credited win.
  let most = 0;
  for (const total of best) if (total > most) most = total;
  return most;
}

/** One way an alliance's playoffs can end. */
interface AllianceExit {
  /** The set whose loss put it out, or `"finalist"` / `"champion"`. Each takes exactly one alliance. */
  readonly place: string;
  readonly points: number;
  readonly semifinalWins: number;
}

const FINAL_SET_ID = "f";

/** Every way one alliance can leave the bracket, walked from each seed. */
function allianceExits(): readonly AllianceExit[] {
  const nextSet = (kind: "winner" | "loser", setId: string): string | undefined =>
    BRACKET_SETS.find((set) => (set.feedA.kind === kind && set.feedA.setId === setId) || (set.feedB.kind === kind && set.feedB.setId === setId))?.id;
  const exits: AllianceExit[] = [];
  const walk = (setId: string, points: number, semifinalWins: number): void => {
    if (setId === FINAL_SET_ID) {
      exits.push({ place: "finalist", points, semifinalWins }, { place: "champion", points, semifinalWins });
      return;
    }
    const afterLoss = nextSet("loser", setId);
    if (afterLoss === undefined) exits.push({ place: setId, points, semifinalWins });
    else walk(afterLoss, points, semifinalWins);
    const afterWin = nextSet("winner", setId);
    // Every semifinal set's winner plays on. A dropped path would shrink the bound.
    if (afterWin !== undefined) walk(afterWin, points + (SEMIFINAL_WIN_POINTS[setId] ?? 0), semifinalWins + 1);
  };
  for (const set of BRACKET_SETS) {
    if (set.feedA.kind === "seed") walk(set.id, 0, 0);
    if (set.feedB.kind === "seed") walk(set.id, 0, 0);
  }
  return exits;
}

/** Wins that take the best of three Finals. */
const FINALS_WINS_NEEDED = Math.floor((BRACKET_SETS.find((set) => set.id === FINAL_SET_ID)?.bestOf ?? 3) / 2) + 1;

/** The most an alliance with this exit can be paid under `rule`. */
function mostPaidAtExit(rule: PlayoffPayRule, exit: AllianceExit, robots: number): number {
  const champion = exit.place === "champion";
  if (rule === "allWins") {
    // 2023: title points join the shared points, and Finals wins share them too.
    if (champion) return mostSharedByWins(exit.points + FINALS_WINS_NEEDED * FINALS_WIN_POINTS, exit.semifinalWins + FINALS_WINS_NEEDED, robots);
    if (exit.place !== "finalist") return mostSharedByWins(exit.points, exit.semifinalWins, robots);
    // A finalist may have won some Finals matches short of the title; take the worst case.
    let most = 0;
    for (let finalsWins = 0; finalsWins < FINALS_WINS_NEEDED; finalsWins++) most = Math.max(most, mostSharedByWins(exit.points, exit.semifinalWins + finalsWins, robots));
    return most;
  }
  // Since 2024: semifinal points are shared by semifinal wins, and each Finals win pays the champion's robots on the field.
  const shared = mostSharedByWins(exit.points, exit.semifinalWins, robots);
  return champion ? shared + FINALS_WINS_NEEDED * Math.min(robots, ROBOTS_CREDITED_PER_WIN) * FINALS_WIN_POINTS : shared;
}

/**
 * The most playoff points (base, unweighted) one event can pay all robots
 * together. Each place takes exactly one alliance, so it is at most the sum of
 * each place's best, and `pointPool.test.ts` shows by brute force that the sum
 * is reached.
 */
export function mostPlayoffPointsPaid(rule: PlayoffPayRule, robots: number = MOST_ROBOTS_PAID_PER_ALLIANCE): number {
  const mostByPlace = new Map<string, number>();
  for (const exit of allianceExits()) {
    mostByPlace.set(exit.place, Math.max(mostByPlace.get(exit.place) ?? 0, mostPaidAtExit(rule, exit, robots)));
  }
  let total = 0;
  for (const most of mostByPlace.values()) total += most;
  return total;
}

/** A `Record` over the rule type, so a new pay rule fails typecheck until listed here. */
export const MOST_PLAYOFF_POINTS_PAID_BY_RULE: Readonly<Record<PlayoffPayRule, number>> = {
  allWins: mostPlayoffPointsPaid("allWins"),
  semifinalWins: mostPlayoffPointsPaid("semifinalWins"),
};

/** Every playoff point a district event can hand out (216): the largest over the pay rules, since pool readers are not told the season. */
export const PLAYOFF_POOL: number = Math.max(...Object.values(MOST_PLAYOFF_POINTS_PAID_BY_RULE));

/** Most award points measured at a district event with no rookie. */
export const AWARD_POOL_BASE = 78;
/** Added by a first attending rookie: Rookie All Star. */
export const AWARD_POOL_FIRST_ROOKIE = 8;
/** Added by a second rookie: Rookie Inspiration, which the All Star winner cannot also take. */
export const AWARD_POOL_SECOND_ROOKIE = 5;

/** Every district award point an event can hand out, Impact included. Flat above two rookies. */
export function awardPool(rookieCount: number): number {
  if (!Number.isInteger(rookieCount) || rookieCount < 0) {
    throw new InvalidPoolInputError(`rookieCount must be a non-negative integer, got ${rookieCount}`);
  }
  return AWARD_POOL_BASE + (rookieCount >= 1 ? AWARD_POOL_FIRST_ROOKIE : 0) + (rookieCount >= 2 ? AWARD_POOL_SECOND_ROOKIE : 0);
}

/**
 * Every qualification point the event can hand out: `qualPoints` for ranks 1 to
 * `fieldSize`, at a field of `fieldSize + QUAL_POOL_PHANTOM_ATTENDEES`.
 */
export function qualificationPool(fieldSize: number): number {
  if (!Number.isInteger(fieldSize)) throw new InvalidPoolInputError(`fieldSize must be an integer, got ${fieldSize}`);
  if (fieldSize < 1) throw new InvalidPoolInputError(`fieldSize must be at least 1, got ${fieldSize}`);
  const evaluationField = fieldSize + QUAL_POOL_PHANTOM_ATTENDEES;
  let total = 0;
  for (let rank = 1; rank <= fieldSize; rank++) total += qualPoints(rank, evaluationField);
  return total;
}

/** One district-tier event, as `eventRemainingPool` needs to see it at the position being evaluated. */
export interface EventPoolInput {
  /** How many teams the district artifact shows attending this event. */
  readonly fieldSize: number;
  /** Rookie attendees. An unknown rookie status counts as a rookie. */
  readonly rookieCount: number;
  /** Which categories are already final. An open one contributes its whole pool. */
  readonly final: DistrictCategoryFinality;
}

/**
 * District points this event can still hand out. A partly played category
 * counts in full: a bigger pool only makes the pooled lock fire less.
 */
export function eventRemainingPool(event: EventPoolInput): number {
  let total = 0;
  if (!event.final.qual) total += qualificationPool(event.fieldSize);
  if (!event.final.alliance) total += SELECTION_POOL;
  if (!event.final.elim) total += PLAYOFF_POOL;
  if (!event.final.award) total += awardPool(event.rookieCount);
  return total;
}

/** True when any of the four categories is still open, so the event can still move somebody's total. */
export function eventHasOpenCategory(final: DistrictCategoryFinality): boolean {
  return !final.qual || !final.alliance || !final.elim || !final.award;
}
