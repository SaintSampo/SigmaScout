/**
 * District and champ lock math. Pure, no I/O.
 *
 * Ceiling test: floor(T) = T.pointTotal, ceiling(R) = R.pointTotal +
 * R.maxRemaining. T is locked when fewer than `slots` other teams have
 * ceiling >= floor(T). `>=` because a tie can go either way. Elimination is
 * the mirror: at least `slots` floors above ceiling(T). Sorted arrays make the
 * whole district O(n log n).
 *
 * Ties: FIRST sorts teams level on points by nine criteria (game manual,
 * "District team sort criteria"). `districtTieBreak` carries the first five,
 * which need only the per event points. Two teams level on points are ordered
 * by it only when both have nothing left to earn, so neither side can change.
 * The last four criteria need match scores and a random draw; a pair the first
 * five leave level stays a tie.
 *
 * Reserved slots: each district event whose slot-consuming award is not posted
 * holds one slot back from the "locked" test. "eliminated" and the cut line use
 * the unreserved count (see `computeLocksSplit`). The caller reserves only for
 * awards not yet final, so no award counts twice. `reservedSlots.ts` owns the
 * count.
 *
 * Pooled test (Liatys and Papa, "District Points Analysis: Mathematical Locks
 * for Advancement", 2024, frclocks.com): points are conserved inside an event,
 * so not every rival can reach its ceiling. For team A:
 *
 *     aheadCount = other pool teams with pointTotal >= A's
 *     needed     = lockSlots - aheadCount
 *     cost       = sum of (A - rival) over the `needed` highest rivals below A
 *                  that still have a district event (infinite if too few)
 *     locked     = needed > 0 and cost > remainingPoints
 *
 * The ceiling, pooled and joint (`champJointLock.ts`, Championship tier only)
 * tests are OR-ed: none dominates another. Only the ceiling test drives
 * "eliminated" and `pointsToLock`. A joint lock cannot also be eliminated: the
 * joint bound covers every rival whose floor is above the team's ceiling.
 *
 * A prequalified team never uses a district slot, even if it wins an award or
 * the District Championship. FIRST subtracts the prequalified teams before it
 * works out district slots
 * (firstinspires.org/resources/library/frc/championship-eligibility).
 * `awardTakesSlot` is the one place this is written. A pending award still
 * holds a slot back, since its winner is unknown.
 *
 * Known limit: `champJointLock.ts` still counts a prequalified team as a rival
 * for a slot. That can only delay a lock, never make a false one.
 */

export interface LockTeamInput {
  readonly teamKey: string;
  readonly pointTotal: number;
  readonly maxRemaining: number;
  /**
   * `districtTieBreak` of the team's counted events. Give it only for a team
   * whose `pointTotal` is exactly its posted points. It is read only when
   * `maxRemaining` is 0.
   */
  readonly tieBreak?: readonly number[];
}

/** One counted event's points, as TBA posts them (a championship's already tripled). */
export interface TieBreakEventPoints {
  readonly qual: number;
  readonly alliance: number;
  readonly elim: number;
}

/**
 * FIRST's first five sort criteria for teams level on points, highest first:
 * total playoff points, best playoff finish at one event, total alliance
 * selection points, best alliance selection at one event, total qualification
 * points. Compare two with `compareTieBreak`.
 */
export function districtTieBreak(events: readonly TieBreakEventPoints[]): readonly number[] {
  let elimTotal = 0;
  let elimBest = 0;
  let allianceTotal = 0;
  let allianceBest = 0;
  let qualTotal = 0;
  for (const event of events) {
    elimTotal += event.elim;
    elimBest = Math.max(elimBest, event.elim);
    allianceTotal += event.alliance;
    allianceBest = Math.max(allianceBest, event.alliance);
    qualTotal += event.qual;
  }
  return [elimTotal, elimBest, allianceTotal, allianceBest, qualTotal];
}

/** Positive when `a` sorts ahead of `b`, 0 when the five criteria leave them level. */
export function compareTieBreak(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * A fraction below one half for each settled team, larger for the team that
 * wins its tie. Added to whole number points, it orders settled teams level on
 * points and leaves every other comparison as it was. Teams the criteria leave
 * level share a fraction, so they still tie. Empty when any total is not a
 * whole number, since the fraction would then reorder unequal totals.
 */
function tieFractions(teams: readonly LockTeamInput[]): ReadonlyMap<string, number> {
  const fractions = new Map<string, number>();
  const settled = teams.filter((team) => team.tieBreak !== undefined && team.maxRemaining === 0);
  if (settled.length === 0 || teams.some((team) => !Number.isInteger(team.pointTotal) || !Number.isInteger(team.maxRemaining))) return fractions;
  const ordered = [...settled].sort((a, b) => compareTieBreak(a.tieBreak!, b.tieBreak!));
  let step = 0;
  for (let index = 0; index < ordered.length; index++) {
    if (index > 0 && compareTieBreak(ordered[index]!.tieBreak!, ordered[index - 1]!.tieBreak!) !== 0) step += 1;
    fractions.set(ordered[index]!.teamKey, step / (2 * ordered.length));
  }
  return fractions;
}

/**
 * `"lockedAward"`: an award guarantees the spot (cited even if points would
 * too). `"prequalified"`: Championship only, needs no points and uses no slot.
 */
export type LockStatus = "locked" | "lockedAward" | "prequalified" | "eliminated" | "contending" | "unknown";

export interface LockResult {
  readonly teamKey: string;
  readonly status: LockStatus;
  /**
   * Fewest additional points that would lock this team; `0` when locked. `null`
   * when even `maxRemaining` is not enough, or when `slots` is unknown.
   */
  readonly pointsToLock: number | null;
  /** Number of other teams whose ceiling meets or exceeds this team's floor. */
  readonly threatCount: number;
  /**
   * Which points arguments proved `"locked"`. `"both"` is ceiling plus pooled.
   * `null` for every other status, including `"lockedAward"` and
   * `"prequalified"`.
   */
  readonly lockedBy: LockedBy | null;
}

/**
 * `tieBreakOut: false` lets the tie break prove "locked" but never
 * "eliminated". The district tier uses it: a team out only on the tie break is
 * first in line when a team ahead declines, and the Championship tier reads
 * "eliminated" here as "cannot play the district championship".
 */
export interface LockOptions {
  readonly tieBreakOut?: boolean;
}

export type LockedBy = "ceiling" | "pooled" | "both" | "joint" | "ceiling+joint" | "pooled+joint" | "ceiling+pooled+joint";

/** The pooled test's two inputs, for one district at one position (from `pooledLockInputs.ts`). */
export interface PooledRemainingPoints {
  /** District points still to hand out, over every open category of every district-tier event. */
  readonly remainingPoints: number;
  /** Teams that can still collect any of them. Only these can pass anybody. */
  readonly hasRemainingEvent: ReadonlySet<string>;
}

/** First index in `sortedAsc` with value `>= x`, or its length. */
function lowerBound(sortedAsc: readonly number[], x: number): number {
  let lo = 0;
  let hi = sortedAsc.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedAsc[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index in `sortedAsc` with value `> x`, or its length. */
function upperBound(sortedAsc: readonly number[], x: number): number {
  let lo = 0;
  let hi = sortedAsc.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedAsc[mid]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index in `sortedDesc` with value `< x`, or its length. */
function firstBelow(sortedDesc: readonly number[], x: number): number {
  let lo = 0;
  let hi = sortedDesc.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedDesc[mid]! >= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The pooled test, precomputed once per district. A team's cheapest rivals are
 * the contiguous run just below it in the sorted eligible totals, so prefix
 * sums give the cost directly.
 */
function pooledLockTest(
  teams: readonly LockTeamInput[],
  lockSlots: number,
  pooled: PooledRemainingPoints,
  sortedFloorsAsc: readonly number[]
): (floorT: number) => boolean {
  const eligibleDesc = teams
    .filter((team) => pooled.hasRemainingEvent.has(team.teamKey))
    .map((team) => team.pointTotal)
    .sort((a, b) => b - a);
  const prefix: number[] = new Array<number>(eligibleDesc.length + 1).fill(0);
  for (let index = 0; index < eligibleDesc.length; index++) prefix[index + 1] = prefix[index]! + eligibleDesc[index]!;

  const n = sortedFloorsAsc.length;

  return (floorT: number): boolean => {
    // Ties count as ahead, as in the ceiling test.
    const aheadCount = n - lowerBound(sortedFloorsAsc, floorT) - 1;
    const needed = lockSlots - aheadCount;
    // Already outside the slot count, so nothing can be proven.
    if (needed <= 0) return false;

    const firstRival = firstBelow(eligibleDesc, floorT);
    const available = eligibleDesc.length - firstRival;
    // Too few rivals can still score to displace this team.
    if (available < needed) return true;

    const minimumToEliminate = needed * floorT - (prefix[firstRival + needed]! - prefix[firstRival]!);
    return minimumToEliminate > pooled.remainingPoints;
  };
}

/**
 * Smallest `d` in `[0, maxRemaining]` with threatCount at `floorT + d` below
 * `slots`, or `null`. `sortedCeilings` includes T's own ceiling, which is at
 * least `floorT + d`, so subtracting 1 for self holds over the whole range.
 */
function findPointsToLock(sortedCeilings: readonly number[], n: number, floorT: number, maxRemaining: number, slots: number): number | null {
  const threatCountAt = (d: number): number => n - lowerBound(sortedCeilings, floorT + d) - 1;
  if (threatCountAt(maxRemaining) >= slots) return null;
  let lo = 0;
  let hi = maxRemaining;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (threatCountAt(mid) < slots) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Lock verdicts for one slot count. `slots: null` (not published) gives `"unknown"`; never guess a capacity. */
export function computeLocks(teams: readonly LockTeamInput[], slots: number | null): LockResult[] {
  if (slots === null) {
    return teams.map((t) => ({ teamKey: t.teamKey, status: "unknown", pointsToLock: null, threatCount: 0, lockedBy: null }));
  }
  return computeLocksSplit(teams, slots, slots);
}

/**
 * `computeLocks` with separate slot counts for "locked" and "eliminated".
 *
 * The two guarantees have opposite worst cases. For "locked", a pending award
 * goes to a team outside the points line and takes a slot away, so use the
 * reserved count. For "eliminated", it goes to a team ahead and frees a slot,
 * so use the unreserved count. Reserving on both sides would wrongly eliminate
 * teams.
 *
 * `lockSlots <= eliminationSlots` is required. It keeps the two branches
 * mutually exclusive, since eliminationCount <= threatCount always.
 */
function computeLocksSplit(
  teams: readonly LockTeamInput[],
  lockSlots: number,
  eliminationSlots: number,
  pooled?: PooledRemainingPoints,
  jointLocked?: ReadonlySet<string>,
  options: LockOptions = {}
): LockResult[] {
  const n = teams.length;
  // A settled team's floor and ceiling carry its tie fraction. An unsettled
  // team gets none on its floor and one half on its ceiling, so a tie with it
  // still counts against both sides.
  const fractions = tieFractions(teams);
  const ceilings = teams.map((t) => t.pointTotal + t.maxRemaining + (fractions.get(t.teamKey) ?? (fractions.size > 0 ? 0.5 : 0)));
  const floors = teams.map((t) => t.pointTotal + (fractions.get(t.teamKey) ?? 0));
  const sortedCeilings = [...ceilings].sort((a, b) => a - b);
  const sortedFloors = [...floors].sort((a, b) => a - b);
  // The pooled test keeps plain points: every tie counts as ahead there.
  const plainFloors = teams.map((t) => t.pointTotal).sort((a, b) => a - b);
  const isPooledLocked = pooled === undefined ? undefined : pooledLockTest(teams, lockSlots, pooled, plainFloors);

  return teams.map((team, index) => {
    const floorT = floors[index]!;
    const ceilingT = ceilings[index]!;

    const threatCount = n - lowerBound(sortedCeilings, floorT) - 1;
    const eliminationCount = options.tieBreakOut === false ? n - upperBound(plainFloors, team.pointTotal + team.maxRemaining) : n - upperBound(sortedFloors, ceilingT);

    // A pooled lock implies aheadCount < lockSlots and eliminationCount <= aheadCount,
    // so "locked" and "eliminated" stay mutually exclusive.
    const lockedByCeiling = threatCount < lockSlots;
    const lockedByPooled = isPooledLocked !== undefined && isPooledLocked(team.pointTotal);
    const lockedByJoint = jointLocked !== undefined && jointLocked.has(team.teamKey);

    let status: LockStatus;
    if (lockedByCeiling || lockedByPooled || lockedByJoint) status = "locked";
    else if (eliminationCount >= eliminationSlots) status = "eliminated";
    else status = "contending";

    const pointsToLock = status === "locked" ? 0 : findPointsToLock(sortedCeilings, n, floorT, team.maxRemaining, lockSlots);
    const lockedBy = status !== "locked" ? null : lockedByOf(lockedByCeiling, lockedByPooled, lockedByJoint);

    return { teamKey: team.teamKey, status, pointsToLock, threatCount, lockedBy };
  });
}

/** Names which arguments held, for a locked team. */
function lockedByOf(ceiling: boolean, pooled: boolean, joint: boolean): LockedBy {
  if (!joint) return ceiling && pooled ? "both" : ceiling ? "ceiling" : "pooled";
  if (ceiling && pooled) return "ceiling+pooled+joint";
  if (ceiling) return "ceiling+joint";
  if (pooled) return "pooled+joint";
  return "joint";
}

/**
 * Both sets leave the points pool. An `awardQualified` team also uses a slot
 * unless it is in `prequalified` too (`awardTakesSlot`).
 */
export interface QualifierSets {
  readonly awardQualified: ReadonlySet<string>;
  readonly prequalified: ReadonlySet<string>;
}

/**
 * The pool and slot counts shared by the verdicts and the published cut line,
 * so the two cannot disagree.
 */
function qualifierPool(
  teams: readonly LockTeamInput[],
  slots: number,
  qualifiers: QualifierSets,
  reservedSlots: number
): { pool: LockTeamInput[]; pointsSlots: number; lockSlots: number } {
  const narrowed = pointsRaceSlots(
    teams.map((t) => t.teamKey),
    slots,
    qualifiers,
    reservedSlots
  );
  const poolKeys = new Set(narrowed.poolKeys);
  return {
    pool: teams.filter((t) => poolKeys.has(t.teamKey)),
    pointsSlots: narrowed.pointsSlots,
    lockSlots: narrowed.lockSlots,
  };
}

/**
 * Whether an award held by this team, posted or drawn, takes a district slot:
 * only when the team is not prequalified. The one copy of this rule.
 */
export function awardTakesSlot(teamKey: string, qualifiers: QualifierSets): boolean {
  return !qualifiers.prequalified.has(teamKey);
}

/** Who is still racing for points, and the slot count each test sees. */
export interface PointsRaceNarrowing {
  /** Keys that are neither award-qualified nor prequalified, in input order. */
  readonly poolKeys: readonly string[];
  /** Unreserved count: the elimination test and the cut line. */
  readonly pointsSlots: number;
  /** `pointsSlots` minus reserved slots: the "locked" test. */
  readonly lockSlots: number;
}

/**
 * The narrowing on keys alone, for callers that rank something other than
 * `pointTotal` (the browser's advancement chance). Keeps their slot count equal
 * to the verdicts'. A negative `reservedSlots` is clamped to zero: widening the
 * pool could publish a false guarantee.
 */
export function pointsRaceSlots(
  teamKeys: readonly string[],
  slots: number,
  qualifiers: QualifierSets,
  reservedSlots: number
): PointsRaceNarrowing {
  const awardQualifiedRankedCount = teamKeys.filter((teamKey) => qualifiers.awardQualified.has(teamKey) && awardTakesSlot(teamKey, qualifiers)).length;
  const pointsSlots = Math.max(slots - awardQualifiedRankedCount, 0);
  const lockSlots = Math.max(pointsSlots - Math.max(reservedSlots, 0), 0);
  const poolKeys = teamKeys.filter((teamKey) => !qualifiers.awardQualified.has(teamKey) && !qualifiers.prequalified.has(teamKey));
  return { poolKeys, pointsSlots, lockSlots };
}

/**
 * `computeLocks` with awards and prequalification applied. `reservedSlots`,
 * `pooled` and `jointLocked` are optional and off by default.
 */
export function computeLocksWithQualifiers(
  teams: readonly LockTeamInput[],
  slots: number | null,
  qualifiers: QualifierSets,
  reservedSlots = 0,
  pooled?: PooledRemainingPoints,
  jointLocked?: ReadonlySet<string>,
  options: LockOptions = {}
): LockResult[] {
  const qualifiedResult = (teamKey: string, status: "lockedAward" | "prequalified"): LockResult => ({
    teamKey,
    status,
    pointsToLock: 0,
    threatCount: 0,
    lockedBy: null,
  });

  if (slots === null) {
    return teams.map((t) => {
      if (qualifiers.prequalified.has(t.teamKey)) return qualifiedResult(t.teamKey, "prequalified");
      if (qualifiers.awardQualified.has(t.teamKey)) return qualifiedResult(t.teamKey, "lockedAward");
      return { teamKey: t.teamKey, status: "unknown", pointsToLock: null, threatCount: 0, lockedBy: null };
    });
  }

  const { pool, pointsSlots, lockSlots } = qualifierPool(teams, slots, qualifiers, reservedSlots);
  const poolByTeam = new Map(computeLocksSplit(pool, lockSlots, pointsSlots, pooled, jointLocked, options).map((r) => [r.teamKey, r] as const));

  return teams.map((t) => {
    if (qualifiers.prequalified.has(t.teamKey)) return qualifiedResult(t.teamKey, "prequalified");
    if (qualifiers.awardQualified.has(t.teamKey)) return qualifiedResult(t.teamKey, "lockedAward");
    return poolByTeam.get(t.teamKey)!;
  });
}

/**
 * The point total a points-competing team must reach to be safe, or `null`.
 * Uses the unreserved slot count on purpose: the pending award's winner is
 * still in the pool, so reserving too would count one award twice. Above the
 * line is never "eliminated"; below it is never "locked".
 */
export function cutLinePointsWithQualifiers(teams: readonly LockTeamInput[], slots: number | null, qualifiers: QualifierSets): number | null {
  if (slots === null) return null;
  const { pool, pointsSlots } = qualifierPool(teams, slots, qualifiers, 0);
  if (pointsSlots === 0 || pool.length === 0) return null;
  const sortedDesc = pool.map((t) => t.pointTotal).sort((a, b) => b - a);
  const idx = Math.min(pointsSlots, pool.length) - 1;
  return sortedDesc[idx]!;
}
