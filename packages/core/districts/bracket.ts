/**
 * The playoff part of the district point model: the eight alliance double
 * elimination bracket (2023 on), the placement to points table, and a measured
 * fallback for divisioned District Championship parents, the only district
 * events since 2023 without that bracket.
 *
 * Playoff points are paid by FINAL PLACEMENT (30, 20, 13, 7, then 0), not by
 * the round an alliance left. `pointFormulas.reconciliation.test.ts` routes
 * real corpus matches through this same table and matches TBA's `elim_points`.
 * A browser safe leaf.
 */
import { maxEventPoints, type DistrictTier } from "./pointModel.js";
import { districtTierWeight } from "./qualPoints.js";

// The eight-alliance bracket

/** Where one side of a bracket set comes from: a seed, or a prior set's winner or loser. */
export type BracketFeed =
  | { readonly kind: "seed"; readonly seed: number }
  | { readonly kind: "winner"; readonly setId: string }
  | { readonly kind: "loser"; readonly setId: string };

/** One set of the bracket: its two feeds and how many matches decide it. */
export interface BracketSet {
  readonly id: string;
  readonly feedA: BracketFeed;
  readonly feedB: BracketFeed;
  /** 1 for every `sf` set; 3 for the best of three final. */
  readonly bestOf: number;
}

/**
 * Decides one match. Must return one of the two alliance numbers it was handed,
 * or `routeBracket` throws.
 */
export type BracketDecider = (allianceA: number, allianceB: number, setId: string, matchNumber: number) => number;

/** What one routed bracket produced. */
export interface BracketResult {
  /** Alliance number -> final placement, 1 through 8. Always a bijection. */
  readonly placementByAlliance: ReadonlyMap<number, number>;
  readonly winnerBySet: ReadonlyMap<string, number>;
  readonly loserBySet: ReadonlyMap<string, number>;
}

function seed(n: number): BracketFeed {
  return { kind: "seed", seed: n };
}
function winnerOf(setId: string): BracketFeed {
  return { kind: "winner", setId };
}
function loserOf(setId: string): BracketFeed {
  return { kind: "loser", setId };
}

/**
 * The bracket, in TBA's `sf` `set_number` order (1 to 13) and then the final.
 * The only topology table: every router reads it.
 */
export const BRACKET_SETS: readonly BracketSet[] = [
  // Upper round 1.
  { id: "sf1", feedA: seed(1), feedB: seed(8), bestOf: 1 },
  { id: "sf2", feedA: seed(4), feedB: seed(5), bestOf: 1 },
  { id: "sf3", feedA: seed(2), feedB: seed(7), bestOf: 1 },
  { id: "sf4", feedA: seed(3), feedB: seed(6), bestOf: 1 },
  // Lower round 1: the loser is eliminated.
  { id: "sf5", feedA: loserOf("sf1"), feedB: loserOf("sf2"), bestOf: 1 },
  { id: "sf6", feedA: loserOf("sf3"), feedB: loserOf("sf4"), bestOf: 1 },
  // Upper round 2.
  { id: "sf7", feedA: winnerOf("sf1"), feedB: winnerOf("sf2"), bestOf: 1 },
  { id: "sf8", feedA: winnerOf("sf3"), feedB: winnerOf("sf4"), bestOf: 1 },
  // Lower round 2.
  { id: "sf9", feedA: loserOf("sf7"), feedB: winnerOf("sf6"), bestOf: 1 },
  { id: "sf10", feedA: loserOf("sf8"), feedB: winnerOf("sf5"), bestOf: 1 },
  // Upper final.
  { id: "sf11", feedA: winnerOf("sf7"), feedB: winnerOf("sf8"), bestOf: 1 },
  // Lower round 3.
  { id: "sf12", feedA: winnerOf("sf9"), feedB: winnerOf("sf10"), bestOf: 1 },
  // Lower final.
  { id: "sf13", feedA: loserOf("sf11"), feedB: winnerOf("sf12"), bestOf: 1 },
  // The final, best of three.
  { id: "f", feedA: winnerOf("sf11"), feedB: winnerOf("sf13"), bestOf: 3 },
];

/**
 * FIRST's five playoff rounds over the `sf` sets, in play order. The final is
 * not a round: it is the Finals stop. Declared, not derived from feed depth:
 * sf11 would count as Round 3, but FIRST plays it in Round 4.
 *
 *   Round 1 (sf1 to sf4)   moves no lock.
 *   Round 2 (sf5 to sf8)   sf5 and sf6 losers lock at 0; sf7 and sf8 winners floor at 13.
 *   Round 3 (sf9, sf10)    losers lock at 0; winners floor at 7.
 *   Round 4 (sf11, sf12)   sf12 loser locks at 7; sf11 winner floors at 20, sf12 winner at 13.
 *   Round 5 (sf13)         loser locks at 13; winner floors at 20.
 *   Finals (f)             30 and 20 lock.
 */
export const BRACKET_ROUNDS: readonly (readonly string[])[] = [
  ["sf1", "sf2", "sf3", "sf4"],
  ["sf5", "sf6", "sf7", "sf8"],
  ["sf9", "sf10"],
  ["sf11", "sf12"],
  ["sf13"],
];

const ROUND_BY_SET_ID: ReadonlyMap<string, number> = new Map(
  BRACKET_ROUNDS.flatMap((setIds, index) => setIds.map((setId) => [setId, index + 1] as const))
);

/** The 1 based round of a set id, or `undefined` for the final or an unknown id. */
export function bracketRoundOfSet(setId: string): number | undefined {
  return ROUND_BY_SET_ID.get(setId);
}

/**
 * Which set's loser takes each placement from third down. First and second come
 * from the final. Fifth to eighth all pay zero, so their order does not matter.
 */
const PLACEMENT_FROM_LOSER_OF: readonly string[] = ["sf13", "sf12", "sf9", "sf10", "sf5", "sf6"];

/** Thrown when a decider returns an alliance number that was not one of the two it was asked about. */
export class InvalidBracketDecisionError extends Error {
  constructor(message: string) {
    super(`routeBracket: ${message}`);
    this.name = "InvalidBracketDecisionError";
  }
}

/** Thrown by `playoffPoints` for a placement outside 1 through 8. */
export class InvalidPlacementError extends Error {
  constructor(placement: number) {
    super(`bracket: placement must be an integer 1 through 8, got ${placement}`);
    this.name = "InvalidPlacementError";
  }
}

/** Thrown for a season without this bracket. Earlier seasons played another format. */
export class UnsupportedBracketSeasonError extends Error {
  constructor(season: number) {
    super(
      `bracket: no playoff bracket declared for season ${season} (registered: ${BRACKET_REGISTERED_SEASONS.join(", ")}) — the 2023-plus eight-alliance double-elimination format does not describe earlier seasons`
    );
    this.name = "UnsupportedBracketSeasonError";
  }
}

/** Thrown for an alliance count, or an alliance number within a count, the measured fallback table has no population for. */
export class UnsupportedAllianceCountError extends Error {
  constructor(message: string) {
    super(`bracket: ${message}`);
    this.name = "UnsupportedAllianceCountError";
  }
}

/** 2023 is when double elimination arrived. */
export const BRACKET_REGISTERED_SEASONS: readonly number[] = [2023, 2024, 2025, 2026];

/** Throws `UnsupportedBracketSeasonError` unless `season` is one this module carries a bracket for. */
export function assertBracketSeason(season: number): void {
  if (!BRACKET_REGISTERED_SEASONS.includes(season)) throw new UnsupportedBracketSeasonError(season);
}

/**
 * Routes the bracket, asking `decide` for every match, and places all eight
 * alliances. A swept final costs two calls, not three.
 */
export function routeBracket(decide: BracketDecider): BracketResult {
  const winnerBySet = new Map<string, number>();
  const loserBySet = new Map<string, number>();

  function resolveFeed(feed: BracketFeed, setId: string): number {
    if (feed.kind === "seed") return feed.seed;
    const source = feed.kind === "winner" ? winnerBySet : loserBySet;
    const alliance = source.get(feed.setId);
    if (alliance === undefined) {
      throw new InvalidBracketDecisionError(
        `set ${setId} feeds from the ${feed.kind} of ${feed.setId}, which has not been decided yet — BRACKET_SETS is out of dependency order`
      );
    }
    return alliance;
  }

  for (const set of BRACKET_SETS) {
    const allianceA = resolveFeed(set.feedA, set.id);
    const allianceB = resolveFeed(set.feedB, set.id);
    const winsNeeded = Math.floor(set.bestOf / 2) + 1;
    let winsA = 0;
    let winsB = 0;

    for (let matchNumber = 1; matchNumber <= set.bestOf; matchNumber++) {
      const winner = decide(allianceA, allianceB, set.id, matchNumber);
      if (winner !== allianceA && winner !== allianceB) {
        throw new InvalidBracketDecisionError(
          `decider returned alliance ${winner} for set ${set.id} match ${matchNumber}, which is neither ${allianceA} nor ${allianceB}`
        );
      }
      if (winner === allianceA) winsA++;
      else winsB++;
      if (winsA === winsNeeded || winsB === winsNeeded) break;
    }

    const setWinner = winsA > winsB ? allianceA : allianceB;
    winnerBySet.set(set.id, setWinner);
    loserBySet.set(set.id, setWinner === allianceA ? allianceB : allianceA);
  }

  const placementByAlliance = new Map<number, number>();
  placementByAlliance.set(winnerBySet.get("f")!, 1);
  placementByAlliance.set(loserBySet.get("f")!, 2);
  PLACEMENT_FROM_LOSER_OF.forEach((setId, index) => {
    placementByAlliance.set(loserBySet.get(setId)!, index + 3);
  });

  return { placementByAlliance, winnerBySet, loserBySet };
}

/** Base playoff points by final placement, indexed `placement - 1`. */
export const PLAYOFF_PLACEMENT_POINTS: readonly number[] = [30, 20, 13, 7, 0, 0, 0, 0];

/** Playoff points for `placement` at a `tier` event. */
export function playoffPoints(season: number, tier: DistrictTier, placement: number): number {
  assertBracketSeason(season);
  if (!Number.isInteger(placement) || placement < 1 || placement > PLAYOFF_PLACEMENT_POINTS.length) {
    throw new InvalidPlacementError(placement);
  }
  const value = PLAYOFF_PLACEMENT_POINTS[placement - 1]! * districtTierWeight(season, tier);
  const ceiling = maxEventPoints(season, tier).elim;
  if (value > ceiling) {
    throw new InvalidPlacementError(placement);
  }
  return value;
}

/**
 * The MOST a placement can pay (base), indexed `placement - 1`. For the lock
 * math only.
 *
 * The manual (2026, 11.1.3) adds 5 per Finals match won, so its wording allows a
 * losing finalist 25. TBA pays them 20; the 25s it shows are prorated winners.
 * The 25 is kept on the safe side: a ceiling that is too high only delays a
 * lock, one too low could grant a lock that fails.
 */
export const PLAYOFF_PLACEMENT_MAX_POINTS: readonly number[] = [30, 25, 13, 7, 0, 0, 0, 0];

/**
 * `PLAYOFF_PLACEMENT_MAX_POINTS` times the tier weight: the bound a guarantee
 * needs. The simulation and a settled Playoffs cell use `playoffPoints`.
 */
export function maxPlayoffPointsByPlacement(season: number, tier: DistrictTier, placement: number): number {
  assertBracketSeason(season);
  if (!Number.isInteger(placement) || placement < 1 || placement > PLAYOFF_PLACEMENT_MAX_POINTS.length) {
    throw new InvalidPlacementError(placement);
  }
  const value = PLAYOFF_PLACEMENT_MAX_POINTS[placement - 1]! * districtTierWeight(season, tier);
  const ceiling = maxEventPoints(season, tier).elim;
  if (value > ceiling) {
    throw new InvalidPlacementError(placement);
  }
  return value;
}

/**
 * The MOST a divisioned District Championship's finals can pay (base), by
 * division count, indexed `placement - 1`. Manual 2026, 11.1.3. Paid by
 * placement only, with no per match bonus. DCMP points are multiplied by 3.
 */
export const FINALS_PLACEMENT_MAX_POINTS: Readonly<Record<2 | 4, readonly number[]>> = {
  2: [10, 0],
  4: [20, 10, 0, 0],
};

/** `FINALS_PLACEMENT_MAX_POINTS` times the DCMP weight. */
export function maxFinalsPointsByPlacement(season: number, divisions: number, placement: number): number {
  assertBracketSeason(season);
  if (divisions !== 2 && divisions !== 4) {
    throw new UnsupportedAllianceCountError(`a divisioned District Championship's finals has 2 or 4 alliances, got ${String(divisions)}`);
  }
  const table = FINALS_PLACEMENT_MAX_POINTS[divisions];
  if (!Number.isInteger(placement) || placement < 1 || placement > table.length) {
    throw new InvalidPlacementError(placement);
  }
  const value = table[placement - 1]! * districtTierWeight(season, "dcmp");
  if (value > maxEventPoints(season, "dcmp").elim) {
    throw new InvalidPlacementError(placement);
  }
  return value;
}

/** How often a base point value was seen at one alliance number. */
export interface DivisionedDcmpObservation {
  readonly points: number;
  readonly count: number;
}

/** One entry of a normalized playoff-points pmf. */
export interface PlayoffPointsPmfEntry {
  readonly points: number;
  readonly probability: number;
}

interface DivisionedDcmpTable<T> {
  readonly 2: Readonly<Record<number, readonly T[]>>;
  readonly 4: Readonly<Record<number, readonly T[]>>;
}

/**
 * Measured from the corpus: every divisioned championship parent of 2023 to
 * 2026, checked by `pointFormulas.reconciliation.test.ts`. Base points are
 * `elim_points` over the DCMP weight. Counts are stored, not probabilities, so
 * the test can reproduce them exactly. The sample is small; an unobserved cell
 * throws rather than being smoothed.
 */
export const DIVISIONED_DCMP_PLAYOFF_OBSERVATIONS: DivisionedDcmpTable<DivisionedDcmpObservation> = {
  2: {
    1: [
      { points: 0, count: 3 },
      { points: 10, count: 7 },
    ],
    2: [
      { points: 0, count: 5 },
      { points: 10, count: 5 },
    ],
  },
  4: {
    1: [
      { points: 0, count: 1 },
      { points: 10, count: 1 },
      { points: 20, count: 1 },
    ],
    2: [
      { points: 10, count: 1 },
      { points: 20, count: 2 },
    ],
    3: [
      { points: 0, count: 2 },
      { points: 20, count: 1 },
    ],
    4: [
      { points: 0, count: 2 },
      { points: 10, count: 2 },
    ],
  },
};

function normalize(
  byNumber: Readonly<Record<number, readonly DivisionedDcmpObservation[]>>
): Readonly<Record<number, readonly PlayoffPointsPmfEntry[]>> {
  const out: Record<number, readonly PlayoffPointsPmfEntry[]> = {};
  for (const [allianceNumber, observations] of Object.entries(byNumber)) {
    const total = observations.reduce((sum, observation) => sum + observation.count, 0);
    out[Number(allianceNumber)] = observations.map((observation) => ({
      points: observation.points,
      probability: observation.count / total,
    }));
  }
  return out;
}

/** `DIVISIONED_DCMP_PLAYOFF_OBSERVATIONS` normalized to probabilities, computed once at module load. */
export const DIVISIONED_DCMP_PLAYOFF_PMF: DivisionedDcmpTable<PlayoffPointsPmfEntry> = {
  2: normalize(DIVISIONED_DCMP_PLAYOFF_OBSERVATIONS[2]),
  4: normalize(DIVISIONED_DCMP_PLAYOFF_OBSERVATIONS[4]),
};

/**
 * The measured playoff points pmf for an alliance at a divisioned championship
 * parent. Throws for 8 alliances (they route through `routeBracket`), any other
 * count, or an alliance number never observed.
 */
export function divisionedDcmpPlayoffPmf(allianceCount: number, allianceNumber: number): readonly PlayoffPointsPmfEntry[] {
  if (allianceCount !== 2 && allianceCount !== 4) {
    throw new UnsupportedAllianceCountError(
      allianceCount === 8
        ? "an eight-alliance event routes through routeBracket and never reads the divisioned-dcmp fallback table"
        : `no measured playoff-points population for an alliance count of ${allianceCount} (registered: 2, 4)`
    );
  }
  const pmf = DIVISIONED_DCMP_PLAYOFF_PMF[allianceCount][allianceNumber];
  if (pmf === undefined) {
    throw new UnsupportedAllianceCountError(
      `no measured playoff-points population for alliance ${allianceNumber} at a ${allianceCount}-alliance event — refusing to smooth a guess for an unobserved cell`
    );
  }
  return pmf;
}

/** The eight-alliance field this module's milestones are declared over — the same count `BRACKET_SETS`' seeds span. */
const BRACKET_ALLIANCE_FIELD = 8;

/**
 * One elimination match already played, in TBA's coordinates.
 * `winningAllianceNumber` is an alliance number, never a colour: the caller
 * resolves colours with the event's pick lists.
 */
export interface PlayedBracketMatch {
  /** Anything but `sf` or `f` is ignored. */
  readonly compLevel: string;
  readonly setNumber: number;
  readonly matchNumber: number;
  readonly winningAllianceNumber: number;
}

/** Every set id in `BRACKET_SETS`, derived from the table so the two cannot disagree. */
const BRACKET_SET_IDS: ReadonlySet<string> = new Set(BRACKET_SETS.map((set) => set.id));

/**
 * TBA's `(comp_level, set_number)` as a set id, or `undefined` for a row this
 * bracket does not carry (`qf`, `ef`, or an `sf` set outside 1 to 13).
 */
export function bracketSetIdFor(compLevel: string, setNumber: number): string | undefined {
  if (compLevel === "sf") {
    const id = `sf${String(setNumber)}`;
    return BRACKET_SET_IDS.has(id) ? id : undefined;
  }
  if (compLevel === "f") return setNumber === 1 ? "f" : undefined;
  return undefined;
}

/** Key for one decision: set id and match number within the set. */
export function bracketDecisionKey(setId: string, matchNumber: number): string {
  return `${setId}:${String(matchNumber)}`;
}

/**
 * The played rows as a decision map.
 *
 * 1. A row outside this topology is dropped.
 * 2. A later row for the same set and match number wins (a corrected result).
 * 3. Per set, rows are renumbered 1, 2, 3 in original order. A tied playoff
 *    match is replayed under the next number and no row is passed for a tie,
 *    so original numbers can have a gap that would leave the set undecided.
 */
export function bracketDecisionsFromPlayedMatches(matches: readonly PlayedBracketMatch[]): ReadonlyMap<string, number> {
  // Set id -> original match number -> winner. A later row wins.
  const decidedBySet = new Map<string, Map<number, number>>();
  for (const match of matches) {
    const setId = bracketSetIdFor(match.compLevel, match.setNumber);
    if (setId === undefined) continue;
    let decided = decidedBySet.get(setId);
    if (decided === undefined) {
      decided = new Map<number, number>();
      decidedBySet.set(setId, decided);
    }
    decided.set(match.matchNumber, match.winningAllianceNumber);
  }
  const decisions = new Map<string, number>();
  for (const [setId, decided] of decidedBySet) {
    const originalNumbers = [...decided.keys()].sort((x, y) => x - y);
    originalNumbers.forEach((originalNumber, index) => {
      decisions.set(bracketDecisionKey(setId, index + 1), decided.get(originalNumber)!);
    });
  }
  return decisions;
}

/**
 * Only what the played matches determine. Not a `BracketResult`, whose
 * placements always cover all eight alliances.
 */
export interface PartialBracketRouting {
  readonly winnerBySet: ReadonlyMap<string, number>;
  readonly loserBySet: ReadonlyMap<string, number>;
  /** Set id -> its two alliance numbers, for every set whose feeds are BOTH resolved — including a set that has not been played yet. */
  readonly participantsBySet: ReadonlyMap<string, readonly [number, number]>;
  /** Alliance number -> final placement, for the alliances whose placement the played matches already fix. Never padded. */
  readonly placementByAlliance: ReadonlyMap<number, number>;
}

/**
 * Routes as much of the bracket as the played matches decide, over the same
 * `BRACKET_SETS`. Throws for a winner who is not in the set: a mis mapped match
 * would rewrite every placement below it.
 */
export function routePlayedBracket(decisions: ReadonlyMap<string, number>): PartialBracketRouting {
  const winnerBySet = new Map<string, number>();
  const loserBySet = new Map<string, number>();
  const participantsBySet = new Map<string, readonly [number, number]>();

  const resolveFeed = (feed: BracketFeed): number | undefined => {
    if (feed.kind === "seed") return feed.seed;
    return (feed.kind === "winner" ? winnerBySet : loserBySet).get(feed.setId);
  };

  for (const set of BRACKET_SETS) {
    const allianceA = resolveFeed(set.feedA);
    const allianceB = resolveFeed(set.feedB);
    if (allianceA === undefined || allianceB === undefined) continue;
    participantsBySet.set(set.id, [allianceA, allianceB]);

    const winsNeeded = Math.floor(set.bestOf / 2) + 1;
    let winsA = 0;
    let winsB = 0;
    for (let matchNumber = 1; matchNumber <= set.bestOf; matchNumber++) {
      const winner = decisions.get(bracketDecisionKey(set.id, matchNumber));
      // A gap ends the set: whether match 3 was played depends on match 2.
      if (winner === undefined) break;
      if (winner !== allianceA && winner !== allianceB) {
        throw new InvalidBracketDecisionError(
          `played match ${bracketDecisionKey(set.id, matchNumber)} names alliance ${String(winner)} as the winner, which is neither ${String(allianceA)} nor ${String(allianceB)} — refusing to route a mis-mapped match`
        );
      }
      if (winner === allianceA) winsA++;
      else winsB++;
      if (winsA === winsNeeded || winsB === winsNeeded) break;
    }
    if (winsA < winsNeeded && winsB < winsNeeded) continue;
    const setWinner = winsA > winsB ? allianceA : allianceB;
    winnerBySet.set(set.id, setWinner);
    loserBySet.set(set.id, setWinner === allianceA ? allianceB : allianceA);
  }

  const placementByAlliance = new Map<number, number>();
  const finalWinner = winnerBySet.get("f");
  if (finalWinner !== undefined) {
    placementByAlliance.set(finalWinner, 1);
    placementByAlliance.set(loserBySet.get("f")!, 2);
  }
  // Same placement table as `routeBracket`, so the two cannot disagree.
  PLACEMENT_FROM_LOSER_OF.forEach((setId, index) => {
    const loser = loserBySet.get(setId);
    if (loser !== undefined) placementByAlliance.set(loser, index + 3);
  });

  return { winnerBySet, loserBySet, participantsBySet, placementByAlliance };
}

/**
 * How far one alliance has got: `alive` (no top four yet), `topFour` (cannot
 * finish worse than fourth), `finals`, or `decided` (placement fixed).
 */
export type AllianceBracketMilestone =
  | { readonly kind: "alive" }
  | { readonly kind: "topFour" }
  | { readonly kind: "finals" }
  | { readonly kind: "decided"; readonly placement: number };

/**
 * Sets whose winner can no longer finish worse than fourth. Fifth to eighth are
 * exactly the losers of sf5, sf6, sf9 and sf10. A winner of sf9 or sf10 goes to
 * sf12, whose loser is fourth. A winner of sf7 or sf8 goes to sf11, whose loser
 * drops to sf13, whose loser is third.
 */
const TOP_FOUR_SECURED_BY_WINNING: readonly string[] = ["sf7", "sf8", "sf9", "sf10"];

/** Each alliance's milestone. Precedence: `decided`, `finals`, `topFour`, `alive`. */
export function allianceBracketMilestones(routing: PartialBracketRouting): ReadonlyMap<number, AllianceBracketMilestone> {
  const milestones = new Map<number, AllianceBracketMilestone>();
  for (let allianceNumber = 1; allianceNumber <= BRACKET_ALLIANCE_FIELD; allianceNumber++) {
    milestones.set(allianceNumber, { kind: "alive" });
  }
  for (const setId of TOP_FOUR_SECURED_BY_WINNING) {
    const winner = routing.winnerBySet.get(setId);
    if (winner !== undefined) milestones.set(winner, { kind: "topFour" });
  }
  const finalists = routing.participantsBySet.get("f");
  if (finalists !== undefined) {
    for (const allianceNumber of finalists) milestones.set(allianceNumber, { kind: "finals" });
  }
  for (const [allianceNumber, placement] of routing.placementByAlliance) {
    milestones.set(allianceNumber, { kind: "decided", placement });
  }
  return milestones;
}
