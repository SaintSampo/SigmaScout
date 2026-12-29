/**
 * The joint worst case lock proof at the Championship tier. Pure.
 *
 * THE CLAIM. For a team T in the points pool at a District Championship whose
 * alliances are picked, `jointLockBound(input, T)` is an upper bound on the
 * rivals that can take a Championship slot from T in any future the bracket,
 * the backup robots and the award budget still allow. A rival takes a slot by
 * finishing at or above T's points (ties count against T), or regardless of
 * points (a member of the winning alliance, or a consuming award winner). When
 * the bound is below `pointsSlots` (open slots after the posted award
 * qualifiers), T qualifies. The result is OR-ed with the ceiling test in
 * `locks.ts`.
 *
 * FACTS ABOUT EVERY FEASIBLE FUTURE
 *
 *  - The real winning alliance is one of `candidateWinners` (`null` means the
 *    winner is posted and its members already left the pool and the slots).
 *  - The real placements of the other alive alliances are an enumerated
 *    assignment, or are dominated by one (see "Placements").
 *  - TBA never pays more than the placement maxima 30, 25, 13 and 7 times the
 *    tier weight (2026 manual 11.1.3). TBA has not been seen to pay the 25, but
 *    the manual allows it. A ceiling that is too high only delays a lock.
 *  - A rival's points are at most `floor + extra`, plus its alliance's assigned
 *    value (or the value of one backup seat), plus one judged award.
 *  - At most `consumingAwards` consuming and `judgedAwards` judged awards are
 *    still given. FIRST gives a team one judged award per event, and the finals
 *    of a divisioned championship give none. A consuming award counts as a SLOT
 *    whatever its winner's points. Nothing rests on a team never holding both:
 *    teams have won a division judged award and then a consuming award at the
 *    finals.
 *  - A winning alliance has at most `maxAllianceSize` members. Members beyond
 *    the picks are backup robots from unpicked teams.
 *  - Each rival takes at most one slot.
 *
 * WHY THE COUNT IS AN UPPER BOUND. Fix the real future. Its winner is some
 * candidate W and its placements are dominated by an enumerated assignment, so
 * the loop visits that scenario. Every rival that takes a slot from T is
 *
 *   1. a member of W, or
 *   2. a rival whose `floor + extra + assigned value` already reaches T, or
 *      else one of the uncovered rivals X, and then
 *   3. a consuming award winner (at most C), or
 *   4. a backup on W (at most f, and only a rival eligible in W's seat group),
 *   5. or a rival lifted to T's floor by one judged award, by a seat on a
 *      losing alliance, or by both.
 *
 * Cases 4 and 5 are one allocation of the scenario's resources: W's f fill ins,
 * each losing alliance's spare seats at its value, and K judged awards, each
 * rival taking at most one fill in or seat and at most one award. The matching
 * returns M, the most rivals any such allocation covers. So the real takers are
 * at most `covered + min(|X|, M + C)`, and the bound is the maximum of that
 * over the scenarios.
 *
 * A fixed greedy order is not used because it can undercount: a consuming
 * award spent on an unpicked rival leaves the fill in nothing; the largest seat
 * given to the largest need covers one rival where a swap covers two; a judged
 * award spent on an unpicked rival leaves a picked one uncovered when the fill
 * in could have taken the unpicked one.
 *
 * PLACEMENTS. The most rivals covered never drops when a rival's points or a
 * seat's value rises. Decided placements are a suffix of the table (fifth to
 * eighth fall in Rounds 2 and 3, fourth in Round 4, third in Round 5, first and
 * second in the final), so the alive alliances other than W share placements 2
 * and below. Every real assignment is therefore dominated by an assignment of
 * the top `min(placementPoints.length, |others|)` maxima to distinct alliances.
 *
 * WHAT THE CALLER HANDS IN
 *
 *  - A prequalified team not yet award qualified is a `slotOnlyRivals` entry:
 *    it takes a slot only by winning or a consuming award, never on points.
 *  - `extra` is the open ceiling minus the two DCMP pieces modelled here: the
 *    Awards ceiling while Awards are open, and the Playoffs ceiling while
 *    Playoffs are open for a team with no settled value.
 *  - An alliance is alive when the routing has not placed it, or any member has
 *    no settled value while Playoffs are open.
 *  - `[null]` winners only once the winner award is posted.
 *  - A decided placement whose settled value is not exact is in `extra` at its
 *    maximum.
 *
 * THE BACKUP ROBOT RULE (2026 manual, District Tournaments, and FIRST's
 * Alliance Selection Script). At a divisioned championship an alliance has at
 * most ONE backup for the whole championship, division playoffs and finals
 * together. It is an unselected team of the alliance's own division. A team
 * already on an alliance is never a backup.
 *
 * FRAMES. The loop runs over `JointLockFrame`s: a candidate winner W, the
 * alliances whose placements are enumerated, the alliances with a fixed value,
 * and W's fill ins. For a single championship (`singleChampionshipFrames`) the
 * alive alliances other than W are enumerated, nothing is fixed, and W's spare
 * seats are fill ins. A divisioned championship plays each division as an eight
 * alliance event, then the finals among division winners
 * (`divisionedJointFrames`, one frame per candidate overall champion W):
 *
 *   1. W's members are covered. W's one seat pool is its fill ins: a backup on
 *      W qualifies whatever its points and comes from W's own division. W
 *      offers no seat at a points value.
 *   2. In W's division the other alive alliances are enumerated at 75, 39 and
 *      21. Decided ones carry their settled values. A seat there pays only that
 *      division value, since the alliance does not reach the finals.
 *   3. In every other division each alive alliance is FIXED at 90 plus F_nw,
 *      the most a finals non champion is paid (30 at four divisions, 0 at two).
 *      No role there pays more. A decided winner of another division is fixed
 *      at F_nw while unplaced in the finals, at its finals maximum once placed,
 *      and at 0 once the finals' Playoffs are final (the points are then in the
 *      floor). Its seats are offered once, at that value: a backup from the
 *      division playoffs is also the backup in the finals.
 *   4. The caller adds one SEAT GROUP per division: its eight alliances, and as
 *      eligible teams everyone with a row at that division's key that no
 *      alliance there confirmed (listed but unconfirmed picks included). A seat
 *      or fill in goes only to a team eligible in that group.
 *
 * Seats count from CONFIRMED picks on every shape: the maximum alliance size
 * minus the confirmed picks, never minus the listed ones. A listed fourth pick
 * at 0 points may be dropped and a rival called in its place.
 *
 * A LISTED PICK NOT CONFIRMED, on an alliance not yet placed, is read in both
 * futures and counted ONCE: as a member paid that alliance's scenario value, or
 * as an eligible team of its division at `floor + extra` on another seat or as
 * W's fill in. A pick W lists is counted with W's members only. The same holds
 * for T: a frame whose winner only LISTS T is not skipped when a seat group
 * names T, since the alliance may win without it.
 *
 * A RIVAL NO GROUP NAMES, on no alliance, is eligible in every group, so the
 * proof never rests on a team's row being posted. It is still one rival and
 * takes at most one seat. A listed team that no group names (a confirmed pick)
 * is eligible nowhere.
 *
 * THE JUDGED BUDGET is one pool shared by the divisions. A rival can only win
 * its own division's, so sharing is a relaxation. The caller sums, per
 * division, the whole ceiling while Awards are open. Once Awards read final it
 * takes the ceiling minus teams already holding award points (never below 0):
 * the flag turns true at the first judged award posted, so more can follow.
 * Finals rows pay at most 60 at four divisions or 30 at two (manual 11.1.3),
 * and finals awards are consuming awards.
 *
 * TWO CHAMPIONSHIPS (California). One championship's alliances, seats and
 * awards cannot reach a rival of the other, so `jointLockBoundMultiple` sums a
 * bound per championship, using an observer bound (T absent) for each one T
 * does not play. A rival with no championship row is entered in every one. That
 * over counts, but entering it in one only could miss its slot in the other.
 *
 * SOUND IS NOT ENOUGH: THE BOUND MUST BE MONOTONE. The site reads again as
 * facts arrive, and a team shown Locked must stay Locked. So one more fact must
 * never lower a team's margin (points slots minus bound). A bound that is loose
 * once and looser later takes a lock back though nothing was unsound. The
 * rules below, plus `jointProofStillRuns`, exist for this. Never drop one.
 *
 * AWARDED RIVALS (`awardedRivals`). A rival holding a posted award at a key
 * whose Awards read final has had that event's one judged award: it takes none
 * from any remaining budget (not as a confirmed pick, not on a seat, not
 * alone). Without this the leftover budget gives it a second award and bounds
 * rise when the flag turns true. With it, every allocation after the flag is
 * one that existed before. It still counts through a consuming award and as a
 * winner fill in. Do not deny it those: both take a slot whatever its points,
 * and the bound would be unsound. T gets no award in any reading.
 *
 * LISTED ONLY PICKS ON A PLACED ALLIANCE (`listedOnly`, live readings only). An
 * alliance may list a team with 0 alliance selection points there. Once that
 * alliance is placed, `extra` holds its settled value, and the team either was
 * on it or never was:
 *
 *  - was: it is paid up to that value and takes no other seat;
 *  - never was: it gets nothing from it and is free for one seat or a fill in.
 *
 * So it is read at `extra` wherever it is read alone, and at `extra - settled`
 * on a seat, never the sum. Adding both is sound but not monotone: the row
 * that places the alliance then raises a bound. For the decided winner's listed
 * pick (`onWinner`), being on the winner IS the fill in, so it is read at
 * `extra - settled` alone too and sits in the fill in pool. That applies only
 * when every frame names the same winner; otherwise `listedOnly` is ignored. A
 * division winner's listed pick carries no `listedOnly`: its only seat is on
 * that alliance in the finals, so keeping the value only raises a bound.
 *
 * EVERY RIVAL IS COUNTED ONCE. Each is one entity of one matching and takes at
 * most one resource. Adding separate terms (fill ins beside seats, one cover
 * per group, a member and also a seat) is sound but lets T's own good news
 * raise T's bound: a rival already ahead counts once, and counts twice after T
 * passes it. Capping the count at the distinct rivals reached does not fix
 * that. With exact matching:
 *
 *  - T's own points never raise T's bound: an allocation covering a set against
 *    a higher floor covers at least that set against a lower one. The same
 *    holds when the points are T's own judged award.
 *  - Another team's judged award posting never raises a bound: hand the award
 *    back out of a budget one larger and every later allocation is an earlier
 *    one covering the same rivals.
 *
 * THE MATCHING (`coverMatching`) gives, for one scenario and every budget from
 * 0 to K, the most short rivals covered. Entities: every rival short of T at
 * `floor + extra` and every slot only rival, eligible in at least one group.
 * Resources, with their cost in judged awards:
 *
 *  - a seat, one type per group and value: 0 if the value covers the deficit
 *    on a seat, 1 if one award more does and the entity is not awarded;
 *  - one judged award alone (on `floor + extra`, plus the listing alliance's
 *    value for a listed pick): 1, closed to awarded and slot only entities;
 *  - the winner's fill ins: 0, for entities eligible in the winner's group.
 *
 * A listed pick of the winner, or one whose alliance value reaches T, is
 * counted as covered and left out. A confirmed pick is not an entity: its one
 * way up is its alliance value and one award, counted beside the matching from
 * the same budget. Consuming awards cover any rival still short, so they stay
 * outside it.
 *
 * PICKS PAID FOR AN ALLIANCE'S PLAYOFFS ARE ON IT (`confirmedPicks`). A backup
 * holds no alliance selection points. Once TBA's playoff payment is in its
 * floor it reads as a plain rival while its seat still looks open, and the
 * winner's fill in then covers one more rival, which no future can do. So a
 * pick is also confirmed once TBA has paid it for that alliance's playoffs. The
 * caller reads this only where the key's Playoffs are final:
 *
 *  - at a single or two championship district, at the alliance's own key;
 *  - at a division, at its key; and for the division winner at the finals key
 *    too once the finals' Playoffs are final. A team with a division row, on no
 *    alliance list there and paid at the finals, is the winner's backup.
 *
 * It is sound because only a team that played for an alliance is paid, and a
 * team is on one alliance at most. It is monotone because every allocation
 * after the payment existed before it. It assumes TBA posts an event's playoff
 * points together (`categoryCorroboration.ts`). A later payment only closes a
 * seat later, which is sound.
 *
 * Two guards, both the caller's (`champLedgerStatus.ts`), each on the side of
 * the larger bound: a payment confirms a listed pick only if the key's lists
 * name the team exactly once; and the finals name a division winner's backup
 * only if exactly one unlisted team of that division was paid there.
 *
 * Nothing is closed without a named holder. Do not close every seat once a
 * key's Playoffs are final: a division winner may still take a backup for the
 * finals, and an unpaid member of a winning alliance would be counted nowhere.
 *
 * LIMITS OF MONOTONICITY. The arguments above cover one team's floor and one
 * posted award. Facts that change the shape of the input (a played row, a stage
 * or awards flag turning final, finals facts, the field proof) are held only by
 * walks in `scripts/champJointMonotone.test.ts`. Not walked: published
 * capacities changing, an alliance list changing after a pick, a row or point
 * withdrawn, playoff points landing in part, a further recipient of a listed
 * award type, and FIM before 2026 one fact at a time. Other limits:
 *
 *  - No consuming award is handed in once the finals' Awards read final, which
 *    assumes the flag means every consuming award is listed.
 *  - A division's awards flag before its playoff points, or a proven field
 *    reading unproven again, would lose locks. Rules elsewhere prevent both.
 *  - A paid backup that no list and no played row shows, or one a guard holds
 *    back, leaves its seat open. That is sound but a bound can rise by one.
 */
import { bracketDecisionsFromPlayedMatches, InvalidBracketDecisionError, routePlayedBracket, type PlayedBracketMatch } from "./bracket.js";

/**
 * The bound adds the points of at most one award to a rival. FIRST gives one
 * judged award per team per event, and only a judged award's points are ever
 * added: a consuming award counts as a slot. A rival can get a judged award
 * only from its own event (the finals give none).
 */
export const MAX_POINT_PAYING_AWARDS_PER_TEAM = 1;

/**
 * The matching prices a seat or an award at 0 or 1 judged award, so it is sound
 * only while `MAX_POINT_PAYING_AWARDS_PER_TEAM` is 1. Throws otherwise. Runs at
 * module load.
 */
export function assertOneAwardPerRival(value: number): void {
  if (value !== 1) {
    throw new Error(
      `champJointLock: MAX_POINT_PAYING_AWARDS_PER_TEAM is ${String(value)}, but the matching prices a seat or an award at one judged award per rival at most; rework coverMatching's costs before changing it`
    );
  }
}
assertOneAwardPerRival(MAX_POINT_PAYING_AWARDS_PER_TEAM);

/**
 * For a team that a placed alliance only LISTS (header, "Listed only picks").
 */
export interface JointLockListedOnly {
  /** The value inside `extra` that the listing alliance would pay: the placement maximum, not exact. */
  readonly settled: number;
  /** That alliance is the decided winner, the one candidate of every frame. Being on it is the winner's fill in, not a points value. */
  readonly onWinner: boolean;
}

/** One points pool team: its floor at the position and the open ceiling the proof does not model. */
export interface JointLockRival {
  readonly teamKey: string;
  readonly floor: number;
  readonly extra: number;
  /** Set where `extra` holds the Playoffs value of a placed alliance that only lists the team. Never set on a rewound reading, where the value is exact and in the floor. */
  readonly listedOnly?: JointLockListedOnly;
}

/**
 * One DCMP alliance. `members` are its listed picks. `spareSeats` is the
 * maximum alliance size minus its CONFIRMED picks; when absent, minus
 * `members`.
 */
export interface JointLockAlliance {
  readonly allianceNumber: number;
  readonly members: readonly string[];
  readonly spareSeats?: number;
}

/**
 * One scenario family: a candidate winner and what every other alliance can be
 * paid. There is no second set of seats and no seat open to any rival: an
 * alliance has one seat pool for the whole championship.
 */
export interface JointLockFrame {
  /** The candidate winner, or `null` once the winner is posted. */
  readonly winner: number | null;
  /** Alliances that receive every ordered assignment of `placementPoints`. Each offers its spare seats at its assigned value. */
  readonly enumerated: readonly number[];
  /** Alliance -> the fixed value its members and its spare seats are paid. */
  readonly fixed: ReadonlyMap<number, number>;
  /** Backup robots on the winner (each takes a slot whatever its points), from the winner's seat group. */
  readonly fillIns: number;
}

/** The alliances whose backup seats and fill ins one set of teams can take. One per division at a divisioned championship. */
export interface JointLockSeatGroup {
  /** Every alliance belongs to at most one group; an alliance in no group offers no seat. */
  readonly alliances: readonly number[];
  /** The teams that may take a backup seat or a fill in of an alliance of this group. */
  readonly eligible: readonly string[];
}

export interface JointLockInput {
  /** Every points pool team, T included. */
  readonly pool: readonly JointLockRival[];
  /** Prequalified teams not yet award qualified: a slot only by winning or a consuming award. */
  readonly slotOnlyRivals: readonly string[];
  /** `cmpSlots` minus the posted award qualifiers (`pointsRaceSlots(...).pointsSlots`). */
  readonly pointsSlots: number;
  /** Every alliance (with `divisionAllianceId` ids at a divisioned championship). */
  readonly alliances: readonly JointLockAlliance[];
  /** The alliances alive for the proof. */
  readonly aliveAlliances: readonly number[];
  /** Every alliance that can still win, or `[null]` once the winner award is posted. */
  readonly candidateWinners: readonly (number | null)[];
  /** Placement maxima for second, third and fourth: `maxPlayoffPointsByPlacement(year, "dcmp", 2..4)`, never `playoffPoints`. */
  readonly placementPoints: readonly number[];
  /** C: the consuming awards still to be given out. */
  readonly consumingAwards: number;
  /** K: judged awards still to be given (header, "The judged budget"). */
  readonly judgedAwards: number;
  /** What one judged award pays at the DCMP (15 at 2026). */
  readonly judgedAwardPoints: number;
  /** TBA's largest alliance: a captain and three picks. */
  readonly maxAllianceSize: number;
  /** The scenario frames. Omitted for a single championship, where `singleChampionshipFrames` builds them. */
  readonly frames?: readonly JointLockFrame[];
  /**
   * A team is eligible in every group that names it. A pool or slot only rival
   * on no alliance that no group names is eligible in every group. Absent or
   * empty: one group of every alliance and every rival on no alliance.
   */
  readonly seatGroups?: readonly JointLockSeatGroup[];
  /** Teams holding a posted award at a key whose Awards read final. They take no further judged award. Absent: none. */
  readonly awardedRivals?: readonly string[];
}

/** What the played playoff rows alone say about the DCMP bracket. */
export interface DcmpBracketState {
  /** Alliance numbers the routing has not placed. */
  readonly alive: readonly number[];
  /** The placement 1 alliance, once the final is decided. */
  readonly decidedWinner: number | undefined;
  readonly placementByAlliance: ReadonlyMap<number, number>;
}

/**
 * Routes the played rows. `undefined` when a row names an alliance that is not
 * in its set (a mis-mapped row); the proof then does not run.
 */
export function dcmpBracketState(playedMatches: readonly PlayedBracketMatch[], allianceNumbers: readonly number[]): DcmpBracketState | undefined {
  let placementByAlliance: ReadonlyMap<number, number>;
  try {
    placementByAlliance = routePlayedBracket(bracketDecisionsFromPlayedMatches(playedMatches)).placementByAlliance;
  } catch (error) {
    if (error instanceof InvalidBracketDecisionError) return undefined;
    throw error;
  }
  let decidedWinner: number | undefined;
  for (const [allianceNumber, placement] of placementByAlliance) if (placement === 1) decidedWinner = allianceNumber;
  return {
    alive: allianceNumbers.filter((allianceNumber) => !placementByAlliance.has(allianceNumber)),
    decidedWinner,
    placementByAlliance,
  };
}

/** Every ordered choice of `k` distinct items from `items`. */
function orderedSelections<T>(items: readonly T[], k: number): T[][] {
  const out: T[][] = [];
  const current: T[] = [];
  const used = new Array<boolean>(items.length).fill(false);
  const visit = (): void => {
    if (current.length === k) {
      out.push([...current]);
      return;
    }
    for (let index = 0; index < items.length; index++) {
      if (used[index]) continue;
      used[index] = true;
      current.push(items[index]!);
      visit();
      current.pop();
      used[index] = false;
    }
  };
  visit();
  return out;
}

/**
 * The judged awards a rival `deficit` points short of T's floor needs to reach
 * it, or `Infinity` when one award per rival cannot do it.
 */
function judgedCost(deficit: number, judgedAwardPoints: number): number {
  if (deficit <= 0) return 0;
  if (judgedAwardPoints <= 0) return Infinity;
  const cost = Math.ceil(deficit / judgedAwardPoints);
  return cost <= MAX_POINT_PAYING_AWARDS_PER_TEAM ? cost : Infinity;
}

/** The backup seats an alliance still has: `spareSeats`, else the maximum size minus its members. */
function spareSeatsOf(alliance: JointLockAlliance | undefined, maxAllianceSize: number): number {
  if (alliance === undefined) return maxAllianceSize;
  return Math.max(0, alliance.spareSeats ?? maxAllianceSize - alliance.members.length);
}

/** A single championship's frames: per candidate winner W, the other alive alliances enumerated and W's spare seats as fill ins. */
export function singleChampionshipFrames(input: JointLockInput): JointLockFrame[] {
  const byNumber = new Map(input.alliances.map((alliance) => [alliance.allianceNumber, alliance] as const));
  return input.candidateWinners.map((winner) => ({
    winner,
    enumerated: input.aliveAlliances.filter((allianceNumber) => allianceNumber !== winner),
    fixed: new Map(),
    fillIns: winner === null ? 0 : spareSeatsOf(byNumber.get(winner), input.maxAllianceSize),
  }));
}

/** One team the matching may still cover. */
interface CoverEntity {
  readonly teamKey: string;
  /** Points short of T at floor plus extra. Above 0 for a pool rival; unused for a slot only one. */
  readonly deficit: number;
  /** Points short of T on another alliance's seat, never below `deficit`. */
  readonly seatDeficit: number;
  /** Holds a posted award: no judged award. */
  readonly awarded: boolean;
  /** The seat groups it is eligible in. */
  readonly groups: readonly number[];
  /** A slot only rival: the winner's fill in or a consuming award, never points. */
  readonly slotOnly: boolean;
  /** The alliance that lists it, for a listed pick that is not confirmed. */
  readonly listedOn: number | undefined;
}

/**
 * `rows[i][r]` is what resource `r` costs entity `i` in judged awards: 0, 1, or
 * `Infinity` (cannot cover). `capacities[r]` is how many entities resource `r`
 * can take. Each entity takes at most one resource. Returns, for every `j` from
 * 0 to `budget`, the most entities covered with at most `j` awards.
 *
 * Minimum cost flow by successive shortest paths, with equal rows merged into
 * one type. Path costs never fall, so the first path over budget ends the
 * search.
 */
export function coverMatching(rows: readonly (readonly number[])[], capacities: readonly number[], budget: number): number[] {
  const resourceCount = capacities.length;
  // Merge entities with the same row into a type, by walking a trie of the row's
  // entries (0, 1, or closed). Three child slots a node.
  const children: number[] = [-1, -1, -1];
  const typeOfNode = new Map<number, number>();
  const costs: number[][] = [];
  const left: number[] = [];
  // A caller may pass the SAME array for many entities: same type, no walk.
  let lastRow: readonly number[] | undefined;
  let lastType = -1;
  for (const row of rows) {
    if (row === lastRow) {
      if (lastType !== -1) left[lastType]! += 1;
      continue;
    }
    lastRow = row;
    lastType = -1;
    let node = 0;
    let usable = false;
    for (let r = 0; r < resourceCount; r++) {
      const cost = capacities[r]! > 0 ? row[r]! : Infinity;
      if (cost !== 0 && cost !== 1 && cost !== Infinity) throw new Error(`champJointLock: the matching was handed the cost ${String(cost)}, which is not 0, 1 or Infinity`);
      if (cost !== Infinity) usable = true;
      const slot = node * 3 + (cost === 0 ? 0 : cost === 1 ? 1 : 2);
      let next = children[slot]!;
      if (next === -1) {
        next = children.length / 3;
        children[slot] = next;
        children.push(-1, -1, -1);
      }
      node = next;
    }
    if (!usable) continue;
    let type = typeOfNode.get(node);
    if (type === undefined) {
      type = costs.length;
      typeOfNode.set(node, type);
      costs.push(row.map((cost, r) => (capacities[r]! > 0 ? cost : Infinity)));
      left.push(0);
    }
    left[type]! += 1;
    lastType = type;
  }
  const typeCount = costs.length;
  const room = [...capacities];
  const flow: number[][] = costs.map(() => new Array<number>(resourceCount).fill(0));
  const best = new Array<number>(budget + 1).fill(0);
  let matched = 0;
  let spent = 0;
  for (;;) {
    // Bellman-Ford over the residual graph. A resource back to a type it serves refunds that entry.
    const distType = new Array<number>(typeCount).fill(Infinity);
    const distResource = new Array<number>(resourceCount).fill(Infinity);
    const viaType = new Array<number>(resourceCount).fill(-1);
    const viaResource = new Array<number>(typeCount).fill(-1);
    for (let t = 0; t < typeCount; t++) if (left[t]! > 0) distType[t] = 0;
    let changed = true;
    for (let pass = 0; changed && pass <= typeCount + resourceCount; pass++) {
      changed = false;
      for (let t = 0; t < typeCount; t++) {
        const from = distType[t]!;
        if (from === Infinity) continue;
        const row = costs[t]!;
        for (let r = 0; r < resourceCount; r++) {
          const cost = row[r]!;
          if (cost !== Infinity && from + cost < distResource[r]!) {
            distResource[r] = from + cost;
            viaType[r] = t;
            changed = true;
          }
        }
      }
      for (let r = 0; r < resourceCount; r++) {
        const from = distResource[r]!;
        if (from === Infinity) continue;
        for (let t = 0; t < typeCount; t++) {
          if (flow[t]![r]! <= 0) continue;
          const back = from - costs[t]![r]!;
          if (back < distType[t]!) {
            distType[t] = back;
            viaResource[t] = r;
            changed = true;
          }
        }
      }
    }
    let end = -1;
    for (let r = 0; r < resourceCount; r++) if (room[r]! > 0 && distResource[r]! < (end === -1 ? Infinity : distResource[end]!)) end = r;
    if (end === -1) break;
    const step = distResource[end]!;
    if (spent + step > budget) break;
    // The units this path carries: room at its end, entities at its start, flow it turns back.
    let units = room[end]!;
    for (let r = end; ; ) {
      const t = viaType[r]!;
      const back = viaResource[t]!;
      if (back === -1) {
        units = Math.min(units, left[t]!);
        break;
      }
      units = Math.min(units, flow[t]![back]!);
      r = back;
    }
    if (step > 0) units = Math.min(units, Math.floor((budget - spent) / step));
    if (units <= 0) throw new Error("champJointLock: the matching found a path that carries nothing");
    room[end]! -= units;
    for (let r = end; ; ) {
      const t = viaType[r]!;
      flow[t]![r]! += units;
      const back = viaResource[t]!;
      if (back === -1) {
        left[t]! -= units;
        break;
      }
      flow[t]![back]! -= units;
      r = back;
    }
    for (let unit = 0; unit < units; unit++) {
      matched += 1;
      spent += step;
      if (matched > best[spent]!) best[spent] = matched;
    }
  }
  for (let j = 1; j <= budget; j++) if (best[j - 1]! > best[j]!) best[j] = best[j - 1]!;
  return best;
}

/**
 * The most rivals that can take a slot from team T at floor `floor`, over every
 * frame and placement assignment. T may be absent from the pool (the observer
 * bound). `Infinity` with no frame; 0 when no frame is usable for T. `stopAt`
 * returns early at the first scenario value at or above it.
 */
export function jointLockBoundAt(input: JointLockInput, teamKey: string, floor: number, stopAt = Infinity): number {
  const frames = input.frames ?? singleChampionshipFrames(input);
  if (frames.length === 0) return Infinity;
  const m = floor;

  const allianceByNumber = new Map<number, JointLockAlliance>();
  const allianceOfTeam = new Map<string, number>();
  for (const alliance of input.alliances) {
    allianceByNumber.set(alliance.allianceNumber, alliance);
    for (const member of alliance.members) if (!allianceOfTeam.has(member)) allianceOfTeam.set(member, alliance.allianceNumber);
  }
  const membersOf = (allianceNumber: number): readonly string[] => allianceByNumber.get(allianceNumber)?.members ?? [];
  const spareOf = (allianceNumber: number): number => spareSeatsOf(allianceByNumber.get(allianceNumber), input.maxAllianceSize);

  const rivals = input.pool.filter((rival) => rival.teamKey !== teamKey);
  const rivalKeys = new Set(rivals.map((rival) => rival.teamKey));
  const slotOnly = [...new Set(input.slotOnlyRivals)].filter((key) => key !== teamKey && !rivalKeys.has(key));
  const slotOnlySet = new Set(slotOnly);
  // Rivals holding a posted award take no judged award below.
  const awardedSet = new Set(input.awardedRivals ?? []);
  // Listed only picks: read ALONE at `extra`, on a SEAT at `extra - settled`.
  // The decided winner's is read without the settled value in both, but only
  // where every frame names that winner; otherwise `listedOnly` is ignored.
  const oneNamedWinner = frames.every((frame) => frame.winner !== null && frame.winner === frames[0]!.winner);
  const withoutSettled = (rival: JointLockRival): number => rival.floor + Math.max(0, rival.extra - rival.listedOnly!.settled);
  const alonePoints = rivals.map((rival) => (rival.listedOnly?.onWinner === true && oneNamedWinner ? withoutSettled(rival) : rival.floor + rival.extra));
  const seatPoints = rivals.map((rival) => (rival.listedOnly === undefined || (rival.listedOnly.onWinner && !oneNamedWinner) ? rival.floor + rival.extra : withoutSettled(rival)));

  // Seat groups. Absent or empty: one group of every alliance and every rival on no alliance.
  const seatGroups = input.seatGroups !== undefined && input.seatGroups.length > 0 ? input.seatGroups : undefined;
  const groupCount = seatGroups === undefined ? 1 : seatGroups.length;
  const everyGroup: readonly number[] = Array.from({ length: groupCount }, (_, index) => index);
  const noGroup: readonly number[] = [];
  const groupByAlliance = new Map<number, number>();
  const namedGroups = new Map<string, number[]>();
  if (seatGroups !== undefined) {
    seatGroups.forEach((group, index) => {
      for (const allianceNumber of group.alliances) if (!groupByAlliance.has(allianceNumber)) groupByAlliance.set(allianceNumber, index);
      for (const key of group.eligible) {
        const named = namedGroups.get(key);
        if (named === undefined) namedGroups.set(key, [index]);
        else if (!named.includes(index)) named.push(index);
      }
    });
  }
  const groupOfAlliance = (allianceNumber: number): number | undefined => (seatGroups === undefined ? 0 : groupByAlliance.get(allianceNumber));
  const groupsOf = (key: string): readonly number[] => namedGroups.get(key) ?? (allianceOfTeam.has(key) ? noGroup : everyGroup);

  // A frame whose winner lists T qualifies T, unless a seat group names T: then T may never have been on that alliance.
  const usable = frames.filter((frame) => frame.winner === null || !membersOf(frame.winner).includes(teamKey) || namedGroups.has(teamKey));
  if (usable.length === 0) return 0;

  // Every scenario covers a rival whose points already reach T.
  let alwaysCovered = 0;
  for (const points of alonePoints) if (points >= m) alwaysCovered += 1;
  if (alwaysCovered >= stopAt) return alwaysCovered;

  // The matching's entities, fixed for this T. A confirmed pick (on an alliance,
  // named by no group) is not one. A listed pick that is not confirmed (on an
  // alliance AND named by a group) is.
  const entities: CoverEntity[] = [];
  rivals.forEach((rival, index) => {
    const deficit = m - alonePoints[index]!;
    if (deficit <= 0) return;
    const groups = groupsOf(rival.teamKey);
    if (groups.length === 0) return;
    entities.push({ teamKey: rival.teamKey, deficit, seatDeficit: m - seatPoints[index]!, awarded: awardedSet.has(rival.teamKey), groups, slotOnly: false, listedOn: allianceOfTeam.get(rival.teamKey) });
  });
  for (const key of slotOnly) {
    const groups = groupsOf(key);
    if (groups.length > 0) entities.push({ teamKey: key, deficit: Infinity, seatDeficit: Infinity, awarded: true, groups, slotOnly: true, listedOn: undefined });
  }
  const entityKeys = new Set(entities.map((entity) => entity.teamKey));
  const listedEntities = entities.filter((entity) => entity.listedOn !== undefined);

  const placementValues = [...input.placementPoints].sort((a, b) => b - a);
  const budget = Math.max(0, input.judgedAwards);
  // What covering `need` more points costs in judged awards.
  const costOf = (need: number, awarded: boolean): number => (awarded ? (need <= 0 ? 0 : Infinity) : judgedCost(need, input.judgedAwardPoints));
  // The matching's answer per budget, keyed by everything it depends on.
  const profileCache = new Map<string, number[]>();
  // For the cheap ceiling only (which scenarios get worked out, never what one
  // counts): entities a seat or an award can reach in some scenario.
  let largestValue = Math.max(0, ...input.placementPoints);
  for (const frame of usable) for (const value of frame.fixed.values()) largestValue = Math.max(largestValue, value);
  let reachableCount = 0;
  for (const entity of entities) if (!entity.slotOnly && costOf(entity.deficit - largestValue, entity.awarded) !== Infinity) reachableCount += 1;

  let best = -Infinity;
  for (const frame of usable) {
    const { winner } = frame;
    const others = frame.enumerated.filter((allianceNumber) => allianceNumber !== winner && !frame.fixed.has(allianceNumber));
    const k = Math.min(placementValues.length, others.length);
    const winnerMembers = winner === null ? [] : membersOf(winner);
    const winnerSet = new Set(winnerMembers);
    let stepOne = 0;
    for (const member of winnerMembers) if (member !== teamKey && (rivalKeys.has(member) || slotOnlySet.has(member))) stepOne += 1;
    // The winner's fill ins: each a slot whatever its points. A winner in no group has none.
    const winnerGroup = winner === null ? undefined : groupOfAlliance(winner);
    const fillIns = winner === null || winnerGroup === undefined ? 0 : Math.max(0, frame.fillIns);
    const winnerListsAnEntity = entities.some((entity) => winnerSet.has(entity.teamKey));
    const frameKey = `${fillIns > 0 ? `F${String(winnerGroup)}x${String(fillIns)}` : ""}${winnerListsAnEntity ? `W${String(winner)}` : ""}`;

    for (const selection of orderedSelections(others, k)) {
      const assigned = new Map<number, number>(frame.fixed);
      selection.forEach((allianceNumber, index) => assigned.set(allianceNumber, placementValues[index]!));

      let covered = stepOne;
      let uncovered = 0;
      let pickedCount = 0;
      for (let index = 0; index < rivals.length; index++) {
        const rival = rivals[index]!;
        if (winnerSet.has(rival.teamKey)) continue;
        const allianceNumber = allianceOfTeam.get(rival.teamKey);
        const points = alonePoints[index]! + (allianceNumber === undefined ? 0 : (assigned.get(allianceNumber) ?? 0));
        if (points >= m) {
          covered += 1;
          continue;
        }
        uncovered += 1;
        if (allianceNumber === undefined || entityKeys.has(rival.teamKey)) continue; // an entity of the matching below
        // A confirmed pick still short: one judged award is its one way up.
        if (awardedSet.has(rival.teamKey)) continue;
        if (judgedCost(m - points, input.judgedAwardPoints) !== Infinity) pickedCount += 1;
      }
      for (const key of slotOnly) if (!winnerSet.has(key)) uncovered += 1;

      // Spare seats per group and value. The winner and alliances in no group offer none.
      const seatByGroup: Map<number, number>[] = Array.from({ length: groupCount }, () => new Map<number, number>());
      let totalSeats = 0;
      for (const [allianceNumber, value] of assigned) {
        const group = groupOfAlliance(allianceNumber);
        const count = spareOf(allianceNumber);
        if (group === undefined || value <= 0 || count <= 0) continue;
        const seats = seatByGroup[group]!;
        seats.set(value, (seats.get(value) ?? 0) + count);
        totalSeats += count;
      }

      // Skip a scenario that cannot beat the best.
      const liftCeiling = Math.min(pickedCount + reachableCount + Math.min(fillIns, entities.length), budget + totalSeats + fillIns);
      const ceiling = covered + Math.min(uncovered, liftCeiling + input.consumingAwards);
      if (ceiling <= best) continue;

      // Resources: one seat type per group and value, then one judged award alone, then the winner's fill ins.
      const seatGroupOf: number[] = [];
      const seatValueOf: number[] = [];
      const capacities: number[] = [];
      let key = frameKey;
      for (let group = 0; group < groupCount; group++) {
        const seats = seatByGroup[group]!;
        const values = [...seats.keys()].sort((a, b) => b - a);
        for (const value of values) {
          seatGroupOf.push(group);
          seatValueOf.push(value);
          capacities.push(seats.get(value)!);
        }
        key += `|${String(group)}:${values.map((value) => `${String(value)}x${String(seats.get(value))}`).join(",")}`;
      }
      // A listed pick that is not confirmed depends on its listing alliance's value here.
      for (const entity of listedEntities) key += `;${winnerSet.has(entity.teamKey) ? "w" : String(assigned.get(entity.listedOn!) ?? 0)}`;
      let profile = profileCache.get(key);
      if (profile === undefined) {
        const seatCount = capacities.length;
        const aloneAt = seatCount;
        const fillAt = seatCount + 1;
        const closedRow = (): number[] => new Array<number>(seatCount + 2).fill(Infinity);
        // Shared by every entity only a fill in can cover. Rows are only read.
        const fillOnlyRow = closedRow();
        fillOnlyRow[fillAt] = 0;
        const rows: number[][] = [];
        for (const entity of entities) {
          if (winnerSet.has(entity.teamKey)) continue; // a listed pick of the winner: counted with the winner
          const fillOpen = fillIns > 0 && entity.groups.includes(winnerGroup!);
          let row: number[] | undefined;
          if (!entity.slotOnly) {
            // Alone it has its floor plus extra, and as a listed pick the value of the alliance that lists it.
            const alone = entity.deficit - (entity.listedOn === undefined ? 0 : (assigned.get(entity.listedOn) ?? 0));
            if (alone <= 0) continue; // that alliance's value reaches T: counted as covered above
            const aloneCost = costOf(alone, entity.awarded);
            if (aloneCost !== Infinity) {
              row = closedRow();
              row[aloneAt] = aloneCost;
            }
            // On a seat it gets nothing from the alliance that lists it.
            for (let seat = 0; seat < seatCount; seat++) {
              if (!entity.groups.includes(seatGroupOf[seat]!)) continue;
              const seatCost = costOf(entity.seatDeficit - seatValueOf[seat]!, entity.awarded);
              if (seatCost === Infinity) continue;
              row ??= closedRow();
              row[seat] = seatCost;
            }
          }
          if (row === undefined) {
            if (fillOpen) rows.push(fillOnlyRow);
            continue; // no seat, no award and no fill in reaches it: a consuming award is its one way
          }
          if (fillOpen) row[fillAt] = 0;
          rows.push(row);
        }
        profile = coverMatching(rows, [...capacities, rows.length, fillIns], budget);
        profileCache.set(key, profile);
      }
      // Confirmed picks one award short share the budget with the matching.
      let lifted = 0;
      for (let j = 0; j <= budget; j++) lifted = Math.max(lifted, profile[j]! + Math.min(pickedCount, budget - j));

      // A consuming award covers any rival still short of T.
      const total = covered + Math.min(uncovered, lifted + input.consumingAwards);
      if (total >= stopAt) return total;
      if (total > best) best = total;
    }
  }
  return best;
}

/**
 * The joint bound for one pool team: `jointLockBoundAt` at its own floor.
 * `Infinity` for a team outside the pool or with no candidate winner.
 */
export function jointLockBound(input: JointLockInput, teamKey: string, stopAt = Infinity): number {
  const self = input.pool.find((rival) => rival.teamKey === teamKey);
  if (self === undefined || input.candidateWinners.length === 0) return Infinity;
  return jointLockBoundAt(input, teamKey, self.floor, stopAt);
}

/** Every pool team the joint proof locks: its bound is below `pointsSlots`. Empty when no alliance can win. */
export function jointLockedTeams(input: JointLockInput): ReadonlySet<string> {
  const locked = new Set<string>();
  if (input.candidateWinners.length === 0) return locked;
  for (const rival of input.pool) {
    if (jointLockBound(input, rival.teamKey, input.pointsSlots) < input.pointsSlots) locked.add(rival.teamKey);
  }
  return locked;
}

/**
 * Whether the proof still runs: true unless this championship's own Awards are
 * final AND no other dcmp key's Awards are open. For a divisioned championship
 * "own" is the finals event and the others are its divisions; two
 * championships are each asked against the other.
 *
 * Never stop at the first key to turn final. Awards flags arrive one event at a
 * time, and the ceiling test cannot hold what the proof held for the rivals of
 * the other keys, so Locked teams would be taken back.
 */
export function jointProofStillRuns(championshipAwardsFinal: boolean, anotherKeysAwardsOpen: boolean): boolean {
  return !championshipAwardsFinal || anotherKeysAwardsOpen;
}

/**
 * The listed picks that are certainly on their alliance, in list order: those
 * holding alliance selection points there, and those TBA paid for that
 * alliance's playoffs (header, "Picks paid").
 */
export function confirmedPicks(listed: readonly string[], holdsAllianceSelectionPoints: (teamKey: string) => boolean, paidForItsPlayoffs: (teamKey: string) => boolean): string[] {
  return listed.filter((teamKey) => holdsAllianceSelectionPoints(teamKey) || paidForItsPlayoffs(teamKey));
}

/** A division alliance's id, unique across divisions: `d * 10 + n`, d the 1 based division index in sorted key order. */
export function divisionAllianceId(divisionIndex: number, allianceNumber: number): number {
  return divisionIndex * 10 + allianceNumber;
}

/** One division at the position, in `divisionAllianceId` ids. */
export interface DivisionJointState {
  /** Every alliance of the division. */
  readonly alliances: readonly number[];
  /** Alive for the proof; empty once the division's Playoffs are final. */
  readonly alive: readonly number[];
  /** The division's routed winner, once its final is decided. */
  readonly decidedWinner: number | undefined;
}

/** What `divisionedJointFrames` reads: the divisions, the finals routing, and each alliance's one seat pool. */
export interface DivisionedJointStructure {
  readonly divisions: readonly DivisionJointState[];
  /** Division winner id -> its finals placement, for the winners the finals routing places. */
  readonly finalsPlacementByAlliance: ReadonlyMap<number, number>;
  /** The finals' Playoffs are final at the position. */
  readonly finalsElimFinal: boolean;
  /** The winner award (at the finals key) is posted at the position. */
  readonly winnerPosted: boolean;
  /** What a division champion is paid at most: `maxPlayoffPointsByPlacement(year, "dcmp", 1)`. */
  readonly divisionChampionMax: number;
  /** The finals maxima by placement: `maxFinalsPointsByPlacement(year, D, 1..D)`. */
  readonly finalsMaxByPlacement: readonly number[];
  readonly membersByAlliance: ReadonlyMap<number, readonly string[]>;
  /** Each alliance's one seat pool for the whole championship: the maximum size minus its confirmed picks. */
  readonly spareByAlliance: ReadonlyMap<number, number>;
  readonly maxAllianceSize: number;
}

export type DivisionedJointFrames =
  | { readonly frames: JointLockFrame[]; readonly candidateWinners: (number | null)[]; readonly aliveAlliances: number[] }
  | { readonly refused: "winnerNotPosted" | "noCandidateWinner" };

/**
 * The divisioned championship's frames (header, "Frames" steps 1 to 3; the
 * caller adds the seat groups). Candidate winners: `[null]` once the winner
 * award is posted; else the finals champion once routed; else refused
 * (`winnerNotPosted`) if the finals' Playoffs are final; else each division's
 * decided winner not yet placed below first, or its alive alliances.
 */
export function divisionedJointFrames(structure: DivisionedJointStructure): DivisionedJointFrames {
  const { divisions, finalsPlacementByAlliance, finalsElimFinal } = structure;
  const spare = (id: number): number =>
    Math.max(0, structure.spareByAlliance.get(id) ?? structure.maxAllianceSize - (structure.membersByAlliance.get(id)?.length ?? 0));
  const aliveAlliances = divisions.flatMap((division) => [...division.alive]).sort((a, b) => a - b);
  let champion: number | undefined;
  for (const [id, placement] of finalsPlacementByAlliance) if (placement === 1) champion = id;

  let candidateWinners: (number | null)[];
  if (structure.winnerPosted) candidateWinners = [null];
  else if (champion !== undefined) candidateWinners = [champion];
  else if (finalsElimFinal) return { refused: "winnerNotPosted" };
  else {
    candidateWinners = [];
    for (const division of divisions) {
      if (division.decidedWinner !== undefined) {
        if (!finalsPlacementByAlliance.has(division.decidedWinner)) candidateWinners.push(division.decidedWinner);
      } else candidateWinners.push(...division.alive);
    }
  }
  if (candidateWinners.length === 0) return { refused: "noCandidateWinner" };

  // F_nw: the most a finals non champion is paid while the finals' Playoffs are open.
  const finalsNonChampionMax = finalsElimFinal ? 0 : Math.max(0, ...structure.finalsMaxByPlacement.slice(1));
  const frames: JointLockFrame[] = candidateWinners.map((winner) => {
    const winnerDivision = winner === null ? -1 : divisions.findIndex((division) => division.alliances.includes(winner));
    const fixed = new Map<number, number>();
    let enumerated: number[] = [];
    divisions.forEach((division, index) => {
      if (index === winnerDivision) {
        // W's division: a seat on an enumerated alliance pays its assigned value only.
        enumerated = division.alive.filter((id) => id !== winner);
        return;
      }
      // Another division: an alive alliance may win it and be the finalist.
      for (const id of division.alive) fixed.set(id, structure.divisionChampionMax + finalsNonChampionMax);
      const decided = division.decidedWinner;
      if (decided !== undefined && !division.alive.includes(decided)) {
        const placement = finalsPlacementByAlliance.get(decided);
        const value = finalsElimFinal ? 0 : placement === undefined ? finalsNonChampionMax : (structure.finalsMaxByPlacement[placement - 1] ?? 0);
        if (value > 0) fixed.set(decided, value);
      }
    });
    // A backup on W qualifies with the champion.
    return { winner, enumerated, fixed, fillIns: winner === null ? 0 : spare(winner) };
  });
  return { frames, candidateWinners, aliveAlliances };
}

/**
 * The bound for T across independent championships: the sum of one bound per
 * championship, T's floor read from the first pool holding it (a rival with no
 * championship row is in every pool at the same floor), the observer bound for
 * every championship T does not play. `Infinity` when no pool holds T.
 */
export function jointLockBoundMultiple(championships: readonly JointLockInput[], teamKey: string, stopAt = Infinity): number {
  const holder = championships.find((input) => input.pool.some((rival) => rival.teamKey === teamKey));
  if (holder === undefined) return Infinity;
  const floor = holder.pool.find((rival) => rival.teamKey === teamKey)!.floor;
  let sum = 0;
  for (const input of championships) {
    if (input.candidateWinners.length === 0) return Infinity;
    sum += jointLockBoundAt(input, teamKey, floor, stopAt - sum);
    if (sum >= stopAt) return sum;
  }
  return sum;
}

/** Every team in any championship's pool whose summed bound is below `pointsSlots`. */
export function jointLockedTeamsMultiple(championships: readonly JointLockInput[], pointsSlots: number): ReadonlySet<string> {
  const locked = new Set<string>();
  const keys = new Set(championships.flatMap((input) => input.pool.map((rival) => rival.teamKey)));
  for (const teamKey of keys) if (jointLockBoundMultiple(championships, teamKey, pointsSlots) < pointsSlots) locked.add(teamKey);
  return locked;
}
