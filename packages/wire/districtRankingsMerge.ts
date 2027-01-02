/**
 * The one producer of the merged district shape, shared by `packages/harness/publishDistricts.ts` and the live Worker.
 *
 * The Worker bundles this file: no I/O, no Node built-ins, no corpus, nothing under
 * `packages/core/algorithms/`, and no clock (times and generations arrive as arguments).
 * `browserSafeSchemas.test.ts` enforces this.
 *
 * The Worker has no corpus, so it reads back the published artifact, merges TBA's rankings and
 * recomputes verdicts. Everything TBA's rankings do not supply is carried forward, never rebuilt.
 *
 * A championship's rows arrive one event at a time: TBA posts a championship key only when it
 * pays points there. So the artifact can hold one division, or one of two championships, for a
 * while. See `openAtPlayedRows` and `reservedChampSlotsAtNow`.
 *
 * Known limits: the Worker writes a championship's first rows with no state block, and a team
 * the district tier reads eliminated gets no hypothetical championship even if it attends.
 * `scripts/champFieldStagedWalk.test.ts` walks all of this through both entry points.
 */
import { z } from "zod";
import { computeLocksWithQualifiers, cutLinePointsWithQualifiers, districtTieBreak, type LockResult, type LockTeamInput, type QualifierSets } from "../core/districts/locks.js";
import { maxEventPoints, type DistrictTier } from "../core/districts/pointModel.js";
import { prequalifiedTeams } from "../core/districts/prequalified.js";
import { ALL_CATEGORIES_OPEN, reservedImpactSlots, type DistrictCategoryFinality, type ReservedSlotEvent } from "../core/districts/reservedSlots.js";
import {
  NO_POINTS_PRESENT,
  categoryPointsPresenceByEvent,
  corroboratedCategoryFinality,
  divisionCountOf,
  finalsChampionMaximum,
  type CategoryPointsPresence,
} from "../core/districts/categoryCorroboration.js";
import { dcmpFieldProof, hypotheticalFinalsCeiling, statelessChampionshipRowReadsOpen, unseenChampionshipsHeld, type DcmpFieldProof } from "../core/districts/dcmpFieldProof.js";
import { districtEventStateStarted } from "../core/districts/reservedSlots.js";
import { championshipStemOf, dcmpNeverHappening, perChampionship, reservedChampSlots } from "../core/districts/champReservedSlots.js";
import {
  awardPointsPresentAt,
  awardsPostedRule,
  expectedAwardsListed,
  judgedAwardListed,
  playoffPointsPresentAt,
  qualifyingAwardRecord,
  type AwardsEventKind,
} from "../core/districts/eventAwards.js";
import { dcmpAwardCountCeilings } from "../core/districts/hypotheticalDcmp.js";
import { pooledLockInputs, type PooledTeamEntry } from "../core/districts/pooledLockInputs.js";
import { AWARD_TYPE_WINNER, consumingAwardTypesForTier, eventTierByKey, specialAllocationNote, type AwardTier } from "../core/districts/qualification.js";
import { DistrictArtifactSchema, PAGE_ARTIFACT_SCHEMA_VERSION, type DistrictArtifact, type DistrictEventState } from "./pageArtifacts.js";

type DistrictTeam = DistrictArtifact["teams"][number];
type DistrictEventPointsRow = DistrictTeam["eventPoints"][number];
type DistrictRemainingEventRow = DistrictTeam["remainingEvents"][number];

/** Thrown for any input the merge refuses rather than half applies. Lets a caller tell it apart from a Zod parse failure. */
export class DistrictMergeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DistrictMergeError";
  }
}

/**
 * One entry of a ranking row's `event_points`. `district_cmp` is the only safe source of an
 * entry's tier: joining to the event's `event_type` gives wrong district maximums.
 */
export const DistrictRankingsEventPointsEntrySchema = z.object({
  event_key: z.string().min(1),
  district_cmp: z.boolean(),
  qual_points: z.number(),
  alliance_points: z.number(),
  elim_points: z.number(),
  award_points: z.number(),
  total: z.number(),
});

/** One `/district/{key}/rankings` element. Not strict: extra TBA fields are dropped. */
export const DistrictRankingsRowSchema = z.object({
  team_key: z.string().min(1),
  rank: z.number().int().positive(),
  point_total: z.number(),
  rookie_bonus: z.number(),
  adjustments: z.number(),
  event_points: z.array(DistrictRankingsEventPointsEntrySchema),
});

export type DistrictRankingsRow = z.infer<typeof DistrictRankingsRowSchema>;

/**
 * TBA answers `null` when it has no rankings. The schema rejects null and `applyDistrictRankings`
 * rejects empty, so "no answer" is never read as "every team has zero points".
 */
export const DistrictRankingsPayloadSchema = z.array(DistrictRankingsRowSchema);

export type DistrictRankingsPayload = z.infer<typeof DistrictRankingsPayloadSchema>;

/**
 * Each event's state block, read across every team's rows. A row with a block wins over one
 * without, since the artifact's rows can disagree. An event on no row is absent.
 */
function eventStateByKey(teams: readonly DistrictTeam[]): Map<string, DistrictEventState | undefined> {
  const stateByEvent = new Map<string, DistrictEventState | undefined>();
  for (const team of teams) {
    for (const row of [...team.eventPoints, ...team.remainingEvents]) {
      if (!stateByEvent.has(row.eventKey)) stateByEvent.set(row.eventKey, row.state);
      else if (stateByEvent.get(row.eventKey) === undefined && row.state !== undefined) stateByEvent.set(row.eventKey, row.state);
    }
  }
  return stateByEvent;
}

/**
 * Presence facts cached per `teams` array. The arrays must be treated as immutable:
 * changing a row in place would read stale facts here.
 */
const presenceByTeams = new WeakMap<readonly DistrictTeam[], Map<string, CategoryPointsPresence>>();

/**
 * The one place published verdicts read which categories of an event are final. Ceilings,
 * floors, the pooled pool, the Winner gate and both reservations all use it.
 *
 * State alone is not enough: it comes from the match feed, while points come from district
 * rankings, which can lag. Closing a category early takes a ceiling away and can revoke a
 * Locked. So a category is final only when the state says so and the rows carry its points
 * (see `categoryCorroboration.ts`). Exported for its test.
 */
export function publishedCategoryFinality(teams: readonly DistrictTeam[], eventKey: string, state: DistrictEventState | undefined, season: number): DistrictCategoryFinality {
  let presence = presenceByTeams.get(teams);
  if (presence === undefined) {
    presence = categoryPointsPresenceByEvent(teams, season);
    presenceByTeams.set(teams, presence);
  }
  return corroboratedCategoryFinality(state, presence.get(eventKey) ?? NO_POINTS_PRESENT);
}

/** The four point categories of an event row, in the order a row carries them. */
const POINT_CATEGORIES = ["qual", "alliance", "elim", "award"] as const;

/** One tier's two sums for one team: what its open categories could still pay, and what they have paid so far. */
interface OpenCategorySums {
  /** The sum of the category ceilings still open at the team's played rows of this tier. */
  ceiling: number;
  /** The points the team's rows already carry in those open categories. */
  earned: number;
}

/**
 * What is still open at the events a team already has a points row for, per tier. For each
 * category not final, the category's maximum joins `ceiling` (once per event) and the row's
 * points in it join `earned`, which callers take out of the floor.
 *
 * A row with no state block is hindsight and adds nothing. One exception, on the live paths
 * only: a dcmp row with no state while the championship is still ahead is the row the Worker
 * wrote before it had a state, so it reads wholly open.
 *
 * Finals of a championship played in divisions: TBA writes a finals row only for a team it pays
 * there, so ceilings must not wait for the row, or they rise when it lands and revoke a lock.
 *   - A live division row is a dcmp row whose key is not its championship stem and which has a
 *     state block (or falls under the exception above).
 *   - Every team with a live division row carries the finals Playoffs maximum while finals
 *     Playoffs are not final. It is `finalsChampionMaximum` once the field is proven, else the
 *     whole dcmp Playoffs ceiling, since the number of divisions is unknown.
 *   - Finals Awards add no ceiling for anyone: they are consuming awards, and the champ
 *     reservation already holds a slot for each. The Champ Locks joint proof relies on this too.
 *   - A finals row of a team with no live division row adds no ceiling: it cannot be on a
 *     division winning alliance. Its open points still leave the floor.
 *
 * A finals key is a dcmp key equal to its stem with at least one division key beside it.
 */
function openAtPlayedRows(
  team: DistrictTeam,
  teams: readonly DistrictTeam[],
  season: number,
  stateByEvent: ReadonlyMap<string, DistrictEventState | undefined>,
  live: LiveChampionshipReading = NOT_LIVE
): Record<DistrictTier, OpenCategorySums> {
  const sums: Record<DistrictTier, OpenCategorySums> = { district: { ceiling: 0, earned: 0 }, dcmp: { ceiling: 0, earned: 0 } };
  const statelessOpen = (tier: DistrictTier): boolean => live.statelessChampionshipRowsOpen && statelessChampionshipRowReadsOpen(tier, live.championshipStillAhead);

  // Finals, read once per championship stem of this team's live division rows.
  const dcmpKeys = dcmpKeysOf(teams);
  const dcmpMaxima = maxEventPoints(season, "dcmp");
  const liveDivisionStems = new Set<string>();
  for (const row of team.eventPoints) {
    if (row.tier !== "dcmp") continue;
    const stem = championshipStemOf(row.eventKey);
    if (stem === row.eventKey) continue;
    if (stateByEvent.get(row.eventKey) !== undefined || statelessOpen(row.tier)) liveDivisionStems.add(stem);
  }
  for (const stem of liveDivisionStems) {
    const finalsState = stateByEvent.get(stem);
    const finalsFinal = finalsState === undefined ? ALL_CATEGORIES_OPEN : publishedCategoryFinality(teams, stem, finalsState, season);
    const finalsRow = team.eventPoints.find((row) => row.eventKey === stem);
    if (!finalsFinal.elim) sums.dcmp.ceiling += live.fieldProven ? finalsChampionMaximum(season, divisionCountOf(stem, dcmpKeys)) : dcmpMaxima.elim;
    if (finalsRow !== undefined) {
      for (const category of POINT_CATEGORIES) if (!finalsFinal[category]) sums.dcmp.earned += finalsRow[category];
    }
  }

  const counted = new Set<string>();
  for (const row of team.eventPoints) {
    // The finals row of a team with a live division row at that stem was read above.
    if (row.tier === "dcmp" && liveDivisionStems.has(row.eventKey)) continue;
    const state = stateByEvent.get(row.eventKey);
    if (state === undefined && !statelessOpen(row.tier)) continue;
    const final = state === undefined ? ALL_CATEGORIES_OPEN : publishedCategoryFinality(teams, row.eventKey, state, season);
    const maxima = maxEventPoints(season, row.tier);
    const firstRow = !counted.has(row.eventKey);
    counted.add(row.eventKey);
    // A row at a finals key of a team with no live division row there: no ceiling at all.
    const finalsOnlyRow = row.tier === "dcmp" && championshipStemOf(row.eventKey) === row.eventKey && divisionCountOf(row.eventKey, dcmpKeys) >= 1;
    for (const category of POINT_CATEGORIES) {
      if (final[category]) continue;
      if (firstRow && !finalsOnlyRow) sums[row.tier].ceiling += maxima[category];
      sums[row.tier].earned += row[category];
    }
  }
  return sums;
}

/** How the open category walk reads a championship on the live paths. */
interface LiveChampionshipReading {
  /** The option only the two merge entry points pass: a stateless dcmp tier row may read open. */
  readonly statelessChampionshipRowsOpen: boolean;
  /** The pass's own still ahead answer, computed before the walk. */
  readonly championshipStillAhead: boolean;
  /** The field proof's `proven`: picks the finals Playoffs maximum a division team carries. */
  readonly fieldProven: boolean;
}

const NOT_LIVE: LiveChampionshipReading = { statelessChampionshipRowsOpen: false, championshipStillAhead: false, fieldProven: true };

/** Every dcmp tier event key on any row of a `teams` array, built once per array like `presenceByTeams`. */
const dcmpKeysByTeams = new WeakMap<readonly DistrictTeam[], string[]>();

function dcmpKeysOf(teams: readonly DistrictTeam[]): string[] {
  let keys = dcmpKeysByTeams.get(teams);
  if (keys === undefined) {
    const found = new Set<string>();
    for (const team of teams) for (const row of [...team.eventPoints, ...team.remainingEvents]) if (row.tier === "dcmp") found.add(row.eventKey);
    keys = [...found].sort();
    dcmpKeysByTeams.set(teams, keys);
  }
  return keys;
}

/** The field proof (`dcmpFieldProof`) as the published pass reads it. A key with no state has not started. */
function publishedFieldProof(
  teams: readonly DistrictTeam[],
  season: number,
  nowYear: number,
  dcmpSlots: number | null,
  stateByEvent: ReadonlyMap<string, DistrictEventState | undefined>
): DcmpFieldProof {
  const startedKeys = new Set<string>();
  const awardsFinalKeys = new Set<string>();
  for (const [eventKey, state] of stateByEvent) {
    if (state === undefined) continue;
    if (districtEventStateStarted(state)) startedKeys.add(eventKey);
    if (publishedCategoryFinality(teams, eventKey, state, season).award) awardsFinalKeys.add(eventKey);
  }
  return dcmpFieldProof({ teams, dcmpSlots, season, nowYear, startedKeys, awardsFinalKeys });
}

/** The sum of a team's district tier `remainingEvents` ceilings: the part of `maxRemainingDistrict` its calendar explains. */
function districtRemainingEventsSum(team: DistrictTeam): number {
  let sum = 0;
  for (const event of team.remainingEvents) if (event.tier === "district") sum += event.maxPoints;
  return sum;
}

/**
 * Whether the DCMP could still pay points to anyone, read off one artifact with no calendar:
 * a team has a dcmp remaining event, or its stored champ ceiling exceeds its district ceiling
 * (less what is open at its own championship row) by a whole dcmp event.
 *
 * The open championship ceiling is subtracted so a team playing its championship does not read
 * as holding a hypothetical one. A team never has both.
 *
 * Call it on the incoming artifact, before merging anything: stored ceilings, rows and states
 * must come from the same verdict pass. The stored gap is also the only way the publisher's
 * calendar answer reaches the Worker.
 *
 * It errs toward "still ahead" (`>=`, and no live reading in the walk). Overstated rival
 * ceilings only delay a Locked. Understated ones publish a false guarantee.
 */
function dcmpStillAhead(artifact: DistrictArtifact): boolean {
  const dcmpBase = maxEventPoints(artifact.year, "dcmp");
  const dcmpEventMaxTotal = dcmpBase.qual + dcmpBase.alliance + dcmpBase.elim + dcmpBase.award;
  const stateByEvent = eventStateByKey(artifact.teams);
  return artifact.teams.some(
    (team) =>
      team.remainingEvents.some((event) => event.tier === "dcmp") ||
      team.maxRemainingChamp - team.maxRemainingDistrict - openAtPlayedRows(team, artifact.teams, artifact.year, stateByEvent).dcmp.ceiling >= dcmpEventMaxTotal
  );
}

/**
 * The part of each team's stored `maxRemainingDistrict` that its rows do not explain. This is
 * how a newcomer's seeded ceiling (`applyDistrictRankings`) survives, since no row records it.
 * Floored at zero so it can never lower a ceiling.
 */
function unexplainedDistrictCeilings(artifact: DistrictArtifact): Map<string, number> {
  const stateByEvent = eventStateByKey(artifact.teams);
  const unexplained = new Map<string, number>();
  for (const team of artifact.teams) {
    const explained = districtRemainingEventsSum(team) + openAtPlayedRows(team, artifact.teams, artifact.year, stateByEvent).district.ceiling;
    unexplained.set(team.teamKey, Math.max(0, team.maxRemainingDistrict - explained));
  }
  return unexplained;
}

/**
 * The consuming award qualified sets, from the artifact's `qualifyingAwards`. An award whose
 * tier cannot be resolved is left out, which understates a qualification (the safe side).
 *
 * An award counts only once its own event's state says it is given, so it is never both
 * reserved for and counted. A Winner counts once Playoffs are final, or once awards are posted
 * (a curtailed bracket may never turn the playoffs flag on). Other awards count once Awards are
 * final. An event with no state block is hindsight and counts. The Locks tabs apply the same rule.
 */
function awardQualifiedSets(
  teams: readonly DistrictTeam[],
  suppliedTiers: ReadonlyMap<string, DistrictTier> | undefined,
  stateByEvent: ReadonlyMap<string, DistrictEventState | undefined>,
  season: number
): { district: Set<string>; dcmp: Set<string> } {
  // Same tier map as the District Locks tab, so the two agree.
  const tiers = eventTierByKey(teams);
  const district = new Set<string>();
  const dcmp = new Set<string>();
  for (const team of teams) {
    for (const award of team.qualifyingAwards) {
      // A supplied corpus tier wins: it covers events no team has a row for.
      const tier = suppliedTiers?.get(award.eventKey) ?? tiers.get(award.eventKey);
      if (tier === undefined) continue;
      const awardTier: AwardTier = tier === "dcmp" ? "dcmp" : "district";
      if (!consumingAwardTypesForTier(awardTier).has(award.awardType)) continue;
      // No state block means a hindsight row, which counts.
      const state = stateByEvent.get(award.eventKey);
      if (state !== undefined) {
        const final = publishedCategoryFinality(teams, award.eventKey, state, season);
        const given = award.awardType === AWARD_TYPE_WINNER ? final.elim : final.award;
        if (!given) continue;
      }
      (awardTier === "dcmp" ? dcmp : district).add(team.teamKey);
    }
  }
  return { district, dcmp };
}

/**
 * Slots held back for Impact awards still to come: one per district tier event whose awards are
 * not posted. The rule lives in `reservedSlots.ts`. DCMP awards use a different slot pool.
 */
function reservedDistrictSlots(teams: readonly DistrictTeam[], season: number): number {
  const events: ReservedSlotEvent[] = [];
  const seen = new Set<string>();
  for (const team of teams) {
    for (const row of [...team.eventPoints, ...team.remainingEvents]) {
      if (row.tier !== "district") continue;
      const existing = seen.has(row.eventKey);
      if (existing) {
        // A row with state wins over an earlier row without.
        const known = events.find((event) => event.eventKey === row.eventKey);
        if (known === undefined || known.stateAtNow !== undefined || row.state === undefined) continue;
        events[events.indexOf(known)] = { eventKey: row.eventKey, stateAtNow: row.state, awardFinalAtPosition: publishedCategoryFinality(teams, row.eventKey, row.state, season).award };
        continue;
      }
      seen.add(row.eventKey);
      events.push({ eventKey: row.eventKey, stateAtNow: row.state, awardFinalAtPosition: publishedCategoryFinality(teams, row.eventKey, row.state, season).award });
    }
  }
  return reservedImpactSlots(events);
}

/**
 * The pooled remaining points facts (`pooledLockInputs.ts`), district tier only to match
 * `maxRemainingDistrict`. No state block reads every category open, and no `awardProfile` reads
 * as rookie. Both make the pool bigger, the safe side.
 */
function pooledDistrictPoints(teams: readonly DistrictTeam[], stateByEvent: ReadonlyMap<string, DistrictEventState | undefined>, season: number): ReturnType<typeof pooledLockInputs> {
  const entries: PooledTeamEntry[] = teams.map((team) => {
    const eventKeys = new Set<string>();
    for (const row of [...team.eventPoints, ...team.remainingEvents]) {
      if (row.tier === "district") eventKeys.add(row.eventKey);
    }
    return {
      teamKey: team.teamKey,
      rookie: team.awardProfile?.rookie ?? true,
      events: [...eventKeys].map((eventKey) => ({ eventKey, final: publishedCategoryFinality(teams, eventKey, stateByEvent.get(eventKey), season) })),
    };
  });
  return pooledLockInputs(entries);
}

function lockVerdict(result: LockResult, cutLinePoints: number | null, allocationNote: string | null): DistrictTeam["districtLock"] {
  return {
    status: result.status,
    pointsToLock: result.pointsToLock,
    threatCount: result.threatCount,
    cutLinePoints,
    allocationNote,
  };
}

/**
 * Championship slots held back for DCMP winning alliances and judged consuming awards still to
 * come (`champReservedSlots.ts`). One reservation per championship, summed. Divisions plus a
 * finals count as one. A district with no dcmp row holds one whole championship unless its
 * season is past.
 *
 * Winner hold: the winning alliance's places are released only once Playoffs are final and a
 * Winner is recorded at that championship. TBA can post playoff points before the Winner, and
 * releasing then would leave the places neither reserved nor counted.
 *
 * While the field is not proven after a start, championships the rows may not show yet are
 * also held whole, the same as the Champ Locks tab does (`unseenChampionshipsHeld`).
 *
 * Exported for its test.
 */
export function reservedChampSlotsAtNow(teams: readonly DistrictTeam[], season: number, districtKey: string, cmpSlots: number, nowYear: number, dcmpSlots: number | null): number {
  type RowState = DistrictTeam["eventPoints"][number]["state"];
  const stateByEvent = new Map<string, RowState>();
  const dcmpStates: RowState[] = [];
  for (const team of teams) {
    for (const row of [...team.eventPoints, ...team.remainingEvents]) {
      if (row.tier !== "dcmp") continue;
      dcmpStates.push(row.state);
      if (!stateByEvent.has(row.eventKey) || (stateByEvent.get(row.eventKey) === undefined && row.state !== undefined)) stateByEvent.set(row.eventKey, row.state);
    }
  }
  const neverHappening = dcmpNeverHappening({ dcmpStates, artifactYear: season, nowYear });
  const awardCeilings = dcmpAwardCountCeilings(season, districtKey, cmpSlots).counts;
  // Championships with a recorded Winner, by stem.
  const winnerRecordedAt = new Set<string>();
  for (const team of teams) {
    for (const award of team.qualifyingAwards) if (award.awardType === AWARD_TYPE_WINNER) winnerRecordedAt.add(championshipStemOf(award.eventKey));
  }
  const finalByEvent = new Map<string, DistrictCategoryFinality>();
  for (const [eventKey, state] of stateByEvent) {
    const final = publishedCategoryFinality(teams, eventKey, state, season);
    // For the reservation, "Playoffs final" also needs a recorded Winner.
    finalByEvent.set(eventKey, { ...final, elim: final.elim && winnerRecordedAt.has(championshipStemOf(eventKey)) });
  }
  const finalByChampionship = perChampionship<DistrictCategoryFinality>(finalByEvent, ALL_CATEGORIES_OPEN);
  const stages: DistrictCategoryFinality[] = finalByChampionship.size === 0 ? [ALL_CATEGORIES_OPEN] : [...finalByChampionship.values()];
  let reserved = 0;
  for (const final of stages) {
    reserved += reservedChampSlots({ elimFinal: final.elim, awardFinal: final.award, awardCeilings, neverHappening });
  }
  // Championships that may be unseen.
  if (publishedFieldProof(teams, season, nowYear, dcmpSlots, stateByEvent).unprovenAfterStart) {
    reserved += unseenChampionshipsHeld(teams, dcmpSlots) * reservedChampSlots({ elimFinal: false, awardFinal: false, awardCeilings, neverHappening });
  }
  return reserved;
}

/**
 * Season total from district tier events only. Derived by subtraction, never re-summed, because
 * `pointTotal` carries the rookie bonus, adjustments and TBA's own arithmetic.
 */
function districtTierPointTotal(team: DistrictTeam): number {
  let total = team.pointTotal;
  for (const row of team.eventPoints) if (row.tier !== "district") total -= row.total;
  return total;
}

/**
 * The shared verdict pass: lock verdicts, cut lines, both ceilings and `insights` counts, all
 * recomputed from the artifact. The publisher and the live merge both call it, so they cannot
 * drift.
 *
 *   - The district race ranks the district tier total: DCMP points never earn a DCMP place.
 *     The champ race ranks the all tier total.
 *   - Cut lines use the same inputs objects as the verdicts, so they cannot disagree.
 *   - A team locks if no rival can reach it, or (district only) if no spread of the remaining
 *     district points can lift enough rivals past it.
 *   - Slots are held back for awards still to come. This tightens only the "locked" test.
 *   - Ceilings count what is still open at played events. The open ceiling is added and the
 *     row's points in that category leave the floor. Both are needed, or a point counts twice.
 *   - Ceilings are built from the rows every time, so the pass is idempotent.
 *
 * There are no bracket facts here, so mid playoffs a published status can be weaker than the
 * tab's (Locked shown later), never stronger. The same holds where the winning alliance has no
 * row at the winner's value: Playoffs stay open until awards post.
 *
 * `insights.eventCount` is carried forward: it has no source without the corpus.
 */
export interface RecomputeDistrictVerdictsOptions {
  /**
   * `eventKey -> tier` from the corpus. Only the publisher passes it, so an award at an event
   * no team has a row for still resolves.
   */
  readonly tierByEvent?: ReadonlyMap<string, DistrictTier>;
  /** The calendar year at the time of the call, for the champ reservation's past-season clause. Defaults to the clock; tests pass it. */
  readonly nowYear?: number;
  /**
   * Whether the championship is still ahead. The merge entry points read it off the incoming
   * artifact before merging. Absent, the pass reads it off its own input.
   */
  readonly dcmpStillAhead?: boolean;
  /** Per team ceiling no row explains (a newcomer's seed). Only the merge entry points pass it. */
  readonly unexplainedDistrictCeiling?: ReadonlyMap<string, number>;
  /** Lets a dcmp row with no state read open while the championship is ahead. Only the two merge entry points set it. */
  readonly statelessChampionshipRowsOpen?: boolean;
}

export function recomputeDistrictVerdicts(artifact: DistrictArtifact, options: RecomputeDistrictVerdictsOptions = {}): DistrictArtifact {
  const season = artifact.year;
  const dcmpBase = maxEventPoints(season, "dcmp");
  const dcmpEventMaxTotal = dcmpBase.qual + dcmpBase.alliance + dcmpBase.elim + dcmpBase.award;

  const teams = artifact.teams;
  const stateByEvent = eventStateByKey(teams);
  const awardQualified = awardQualifiedSets(teams, options.tierByEvent, stateByEvent, season);

  // Computed before the open category walk, which depends on it.
  const stillAhead = options.dcmpStillAhead ?? dcmpStillAhead(artifact);
  // Picks the finals Playoffs maximum, and adds a finals to hypothetical championships.
  const nowYear = options.nowYear ?? new Date().getUTCFullYear();
  const fieldProof = publishedFieldProof(teams, season, nowYear, artifact.dcmpSlots, stateByEvent);
  const live: LiveChampionshipReading = {
    statelessChampionshipRowsOpen: options.statelessChampionshipRowsOpen === true,
    championshipStillAhead: stillAhead,
    fieldProven: fieldProof.proven,
  };


  const openByTeam = new Map(teams.map((team) => [team.teamKey, openAtPlayedRows(team, teams, season, stateByEvent, live)] as const));

  // Built from the rows each call, never added to a stored value, so the pass is idempotent.
  const maxRemainingDistrictByTeam = new Map<string, number>();
  for (const team of teams) {
    maxRemainingDistrictByTeam.set(
      team.teamKey,
      districtRemainingEventsSum(team) + openByTeam.get(team.teamKey)!.district.ceiling + (options.unexplainedDistrictCeiling?.get(team.teamKey) ?? 0)
    );
  }

  // Pass 1: districtLock, on the district tier total. Points in still open categories are
  // left out of the floor because their whole ceiling is in `maxRemaining`.
  // A tie break is given only where the floor is the posted total, so it describes the same points.
  const districtLockInputs: LockTeamInput[] = teams.map((team) => {
    const earnedOpen = openByTeam.get(team.teamKey)!.district.earned;
    return {
      teamKey: team.teamKey,
      pointTotal: districtTierPointTotal(team) - earnedOpen,
      maxRemaining: maxRemainingDistrictByTeam.get(team.teamKey)!,
      ...(earnedOpen === 0 ? { tieBreak: districtTieBreak(team.eventPoints.filter((row) => row.tier === "district")) } : {}),
    };
  });
  const districtQualifiers: QualifierSets = { awardQualified: awardQualified.district, prequalified: new Set() };

  const reservedSlots = reservedDistrictSlots(teams, season);
  // Second proof of "locked": points are conserved inside an event, so the district's total
  // remaining points are far less than the sum of every rival's ceiling.
  const pooled = pooledDistrictPoints(teams, stateByEvent, season);
  const districtLocks = computeLocksWithQualifiers(districtLockInputs, artifact.dcmpSlots, districtQualifiers, reservedSlots, pooled, undefined, { tieBreakOut: false });
  const districtLockByTeam = new Map(districtLocks.map((result) => [result.teamKey, result] as const));

  // Pass 2: maxRemainingChamp adds open championship categories, or else one hypothetical DCMP
  // for a team with no DCMP row, not eliminated, while the DCMP is still ahead.
  //
  // While the field is unproven after a start, the hypothetical DCMP includes a finals
  // Playoffs ceiling, or the team's ceiling would rise when its division rows land.
  const hypotheticalChampionship = dcmpEventMaxTotal + hypotheticalFinalsCeiling(!fieldProof.unprovenAfterStart, dcmpBase.elim);
  const maxRemainingChampByTeam = new Map<string, number>();
  for (const team of teams) {
    const districtLock = districtLockByTeam.get(team.teamKey)!;
    const hasPlayedDcmp = team.eventPoints.some((row) => row.tier === "dcmp");
    const mightAttendDcmp = stillAhead && !hasPlayedDcmp && districtLock.status !== "eliminated";
    maxRemainingChampByTeam.set(
      team.teamKey,
      maxRemainingDistrictByTeam.get(team.teamKey)! + openByTeam.get(team.teamKey)!.dcmp.ceiling + (mightAttendDcmp ? hypotheticalChampionship : 0)
    );
  }

  // Champ floor: all tier total less points in categories still open at either tier.
  const champLockInputs: LockTeamInput[] = teams.map((team) => {
    const open = openByTeam.get(team.teamKey)!;
    const earnedOpen = open.district.earned + open.dcmp.earned;
    return {
      teamKey: team.teamKey,
      pointTotal: team.pointTotal - earnedOpen,
      maxRemaining: maxRemainingChampByTeam.get(team.teamKey)!,
      ...(earnedOpen === 0 ? { tieBreak: districtTieBreak(team.eventPoints) } : {}),
    };
  });
  const champQualifiers: QualifierSets = { awardQualified: awardQualified.dcmp, prequalified: prequalifiedTeams(season) };
  const champReservedSlots = artifact.cmpSlots === null ? 0 : reservedChampSlotsAtNow(teams, season, artifact.districtKey, artifact.cmpSlots, nowYear, artifact.dcmpSlots);
  let champLocks = computeLocksWithQualifiers(champLockInputs, artifact.cmpSlots, champQualifiers, champReservedSlots);

  // `2025fsc` gave named invitations instead of a slot cutline, so publish "unknown".
  const champAllocationNote = specialAllocationNote(artifact.districtKey);
  if (champAllocationNote !== null) {
    champLocks = champLocks.map((result) => ({ ...result, status: "unknown" as const, pointsToLock: null, threatCount: 0 }));
  }
  const champLockByTeam = new Map(champLocks.map((result) => [result.teamKey, result] as const));

  const dcmpCutLine = cutLinePointsWithQualifiers(districtLockInputs, artifact.dcmpSlots, districtQualifiers);
  const cmpCutLine = champAllocationNote !== null ? null : cutLinePointsWithQualifiers(champLockInputs, artifact.cmpSlots, champQualifiers);

  const recomputedTeams = teams.map((team) => ({
    ...team,
    maxRemainingDistrict: maxRemainingDistrictByTeam.get(team.teamKey)!,
    maxRemainingChamp: maxRemainingChampByTeam.get(team.teamKey)!,
    districtLock: lockVerdict(districtLockByTeam.get(team.teamKey)!, dcmpCutLine, null),
    champLock: lockVerdict(champLockByTeam.get(team.teamKey)!, cmpCutLine, champAllocationNote),
  }));

  return DistrictArtifactSchema.parse({
    ...artifact,
    teams: recomputedTeams,
    insights: {
      ...artifact.insights,
      teamCount: recomputedTeams.length,
      dcmpCutLinePoints: dcmpCutLine,
      cmpCutLinePoints: cmpCutLine,
      districtLockedCount: recomputedTeams.filter((team) => team.districtLock.status === "locked").length,
      districtEliminatedCount: recomputedTeams.filter((team) => team.districtLock.status === "eliminated").length,
      champLockedCount: recomputedTeams.filter((team) => team.champLock.status === "locked").length,
      champEliminatedCount: recomputedTeams.filter((team) => team.champLock.status === "eliminated").length,
    },
  });
}

/** `eventKey -> { eventName, week }` from the artifact rows, the only event metadata a corpus free caller has. */
function eventMetaByKey(teams: readonly DistrictTeam[]): Map<string, { eventName: string; week: number | null }> {
  const meta = new Map<string, { eventName: string; week: number | null }>();
  for (const team of teams) {
    for (const row of team.eventPoints) if (!meta.has(row.eventKey)) meta.set(row.eventKey, { eventName: row.eventName, week: row.week });
    for (const row of team.remainingEvents) if (!meta.has(row.eventKey)) meta.set(row.eventKey, { eventName: row.eventName, week: row.week });
  }
  return meta;
}

/** Writes the observed state onto a row, if there is one for its event. */
function withState<T extends { eventKey: string; state?: DistrictEventState }>(row: T, eventState: ReadonlyMap<string, DistrictEventState> | undefined): T {
  const observed = eventState?.get(row.eventKey);
  return observed === undefined ? row : { ...row, state: observed };
}

/** Placeholder for a new team. Never published: every return path runs the verdict pass. */
const PLACEHOLDER_VERDICT: DistrictTeam["districtLock"] = { status: "unknown", pointsToLock: null, threatCount: 0, cutLinePoints: null, allocationNote: null };

/** The two fields of a TBA event award the merge reads. The caller parses the response. */
export interface DistrictEventAwardInput {
  readonly award_type: number;
  readonly recipient_list: readonly { readonly team_key: string | null }[];
}

/** This tick's awards lists, keyed by event key. An event with no entry has no awards news. */
export type DistrictEventAwardsByEvent = ReadonlyMap<string, readonly DistrictEventAwardInput[]>;

/**
 * Applies this tick's awards lists to the rows, just before the verdict pass.
 *
 * Flag: `awardsPostedRule` decides. It only ever raises `awardsPosted`, since awards do not un
 * post. A row with no state block is left without one (reads pending, keeping slots reserved).
 * It waits for award and playoff points because a true flag closes every category.
 *
 * Records: each qualifying recipient in this district is recorded at once, even while the flag
 * waits; the verdict pass counts it later (`awardQualifiedSets`). A DCMP division records
 * nothing, matching the publisher. Idempotent, and nothing is ever removed.
 */
export function applyDistrictEventAwards(
  artifact: DistrictArtifact,
  eventAwards: DistrictEventAwardsByEvent,
  settledAwardEvents?: ReadonlySet<string>,
  longSettledAwardEvents?: ReadonlySet<string>
): DistrictArtifact {
  if (eventAwards.size === 0) return artifact;

  const tiers = eventTierByKey(artifact.teams);
  const teamByKey = new Map(artifact.teams.map((team) => [team.teamKey, team] as const));
  const eventsToRaise = new Set<string>();
  const appendedByTeam = new Map<string, DistrictTeam["qualifyingAwards"]>();

  for (const [eventKey, awards] of eventAwards) {
    const tier = tiers.get(eventKey);
    if (tier === undefined) continue;
    const division = tier === "dcmp" && championshipStemOf(eventKey) !== eventKey;
    const kind: AwardsEventKind = tier === "district" ? "district" : division ? "division" : "championship";
    const awardTypes = awards.map((award) => award.award_type);

    const posted = awardsPostedRule(
      {
        judgedAwardListed: judgedAwardListed(awardTypes),
        awardPointsPresent: awardPointsPresentAt(artifact.teams, eventKey),
        playoffPointsPresent: playoffPointsPresentAt(artifact.teams, eventKey),
        expectedAwardsListed: expectedAwardsListed(kind, awardTypes),
        listSettled: settledAwardEvents?.has(eventKey) === true,
        listSettledLong: longSettledAwardEvents?.has(eventKey) === true,
      },
      "live"
    );
    if (posted) eventsToRaise.add(eventKey);

    // A division records nothing, but its flag still follows the rule.
    if (division) continue;

    for (const award of awards) {
      for (const recipient of award.recipient_list) {
        if (recipient.team_key === null) continue;
        const team = teamByKey.get(recipient.team_key);
        if (team === undefined) continue;
        const record = qualifyingAwardRecord({ eventKey, awardType: award.award_type, tier, season: artifact.year });
        if (record === null) continue;
        const appended = appendedByTeam.get(team.teamKey) ?? [];
        const sameAward = (entry: { eventKey: string; awardType: number }) => entry.eventKey === record.eventKey && entry.awardType === record.awardType;
        if (team.qualifyingAwards.some(sameAward) || appended.some(sameAward)) continue;
        appended.push(record);
        appendedByTeam.set(team.teamKey, appended);
      }
    }
  }

  if (eventsToRaise.size === 0 && appendedByTeam.size === 0) return artifact;

  const raise = <T extends { eventKey: string; state?: DistrictEventState }>(row: T): T =>
    row.state === undefined || row.state.awardsPosted || !eventsToRaise.has(row.eventKey) ? row : { ...row, state: { ...row.state, awardsPosted: true } };

  return {
    ...artifact,
    teams: artifact.teams.map((team) => {
      const appended = appendedByTeam.get(team.teamKey);
      return {
        ...team,
        eventPoints: team.eventPoints.map(raise),
        remainingEvents: team.remainingEvents.map(raise),
        qualifyingAwards: appended === undefined ? team.qualifyingAwards : [...team.qualifyingAwards, ...appended],
      };
    }),
  };
}

export interface ApplyDistrictRankingsOptions {
  /** The district artifact as read back from R2, already schema parsed. */
  readonly artifact: DistrictArtifact;
  /** The raw `/district/{key}/rankings` body. Parsed through `DistrictRankingsPayloadSchema` at this boundary. */
  readonly rankings: unknown;
  /** Stamped onto the result verbatim. Never minted inside this module. */
  readonly generation: string;
  /** Stamped onto the result verbatim. There is no clock in this module. */
  readonly computedAt: string;
  /** Observed state by event key, written onto every matching row. */
  readonly eventState?: ReadonlyMap<string, DistrictEventState>;
  /** This tick's awards lists by event key. */
  readonly eventAwards?: DistrictEventAwardsByEvent;
  /** Events whose list has been unchanged for an hour. A list with every consuming award can raise the flag only if named here. */
  readonly settledAwardEvents?: ReadonlySet<string>;
  /** Events whose list has been unchanged for 12 hours. A list missing a consuming award can raise the flag only if named here. */
  readonly longSettledAwardEvents?: ReadonlySet<string>;
  /** As on `RecomputeDistrictVerdictsOptions`. */
  readonly nowYear?: number;
}

/**
 * Merges a TBA rankings payload into a published district artifact and recomputes verdicts.
 *
 * Refuses before merging: an empty payload would blank a district, and a duplicate `team_key`
 * is ambiguous. A team absent from the payload keeps its row: dropping it would remove a
 * threat and could fake a "locked". `qualifyingAwards` is only ever appended to.
 *
 * Team order is payload order, then the rest, so output is byte stable.
 */
export function applyDistrictRankings(options: ApplyDistrictRankingsOptions): DistrictArtifact {
  const { artifact, generation, computedAt, eventState, eventAwards, settledAwardEvents, longSettledAwardEvents } = options;
  const rankings = DistrictRankingsPayloadSchema.parse(options.rankings);

  if (rankings.length === 0) {
    throw new DistrictMergeError(
      `applyDistrictRankings: refusing to merge an EMPTY rankings payload into published district ${artifact.districtKey} — ` +
        `a null or empty TBA response means "nothing to merge", which is the caller's decision to make, never a district with zero teams`
    );
  }
  const seen = new Set<string>();
  for (const row of rankings) {
    if (seen.has(row.team_key)) {
      throw new DistrictMergeError(`applyDistrictRankings: rankings payload for district ${artifact.districtKey} carries team_key ${row.team_key} more than once — refusing to merge an ambiguous payload`);
    }
    seen.add(row.team_key);
  }

  const season = artifact.year;
  const districtBase = maxEventPoints(season, "district");
  const dcmpBase = maxEventPoints(season, "dcmp");
  const districtEventMaxTotal = districtBase.qual + districtBase.alliance + districtBase.elim + districtBase.award;
  const dcmpEventMaxTotal = dcmpBase.qual + dcmpBase.alliance + dcmpBase.elim + dcmpBase.award;

  const meta = eventMetaByKey(artifact.teams);
  const existingByTeam = new Map(artifact.teams.map((team) => [team.teamKey, team] as const));

  // Read off the incoming artifact, before anything is merged into it.
  const stillAhead = dcmpStillAhead(artifact);
  const unexplainedDistrictCeiling = unexplainedDistrictCeilings(artifact);

  const mergedFromPayload: DistrictTeam[] = rankings.map((row) => {
    const existing = existingByTeam.get(row.team_key);
    const existingStateByEvent = new Map<string, DistrictEventState>();
    for (const existingRow of existing?.eventPoints ?? []) if (existingRow.state !== undefined) existingStateByEvent.set(existingRow.eventKey, existingRow.state);
    for (const existingRow of existing?.remainingEvents ?? []) if (existingRow.state !== undefined) existingStateByEvent.set(existingRow.eventKey, existingRow.state);

    const eventPoints: DistrictEventPointsRow[] = row.event_points.map((entry) => {
      const known = meta.get(entry.event_key);
      const carried = existingStateByEvent.get(entry.event_key);
      const built: DistrictEventPointsRow = {
        eventKey: entry.event_key,
        eventName: known?.eventName ?? entry.event_key,
        week: known?.week ?? null,
        tier: entry.district_cmp ? "dcmp" : "district",
        qual: entry.qual_points,
        alliance: entry.alliance_points,
        elim: entry.elim_points,
        award: entry.award_points,
        total: entry.total,
        ...(carried === undefined ? {} : { state: carried }),
      };
      return withState(built, eventState);
    });

    const playedEventKeys = new Set(eventPoints.map((entry) => entry.eventKey));
    const remainingEvents: DistrictRemainingEventRow[] = (existing?.remainingEvents ?? [])
      .filter((remaining) => !playedEventKeys.has(remaining.eventKey))
      .map((remaining) => withState({ ...remaining, maxPoints: remaining.tier === "dcmp" ? dcmpEventMaxTotal : districtEventMaxTotal }, eventState));

    // A new team has no calendar, and a ceiling of zero would remove it as a threat and could
    // fake a "locked". Seed one district event's maximum: the smallest value that errs safe.
    // Later ticks keep the seed through `unexplainedDistrictCeilings`.
    if (existing === undefined) unexplainedDistrictCeiling.set(row.team_key, districtEventMaxTotal);

    return {
      // Spread first so every field on the existing row carries forward by default.
      ...(existing ?? { teamKey: row.team_key, qualifyingAwards: [] as DistrictTeam["qualifyingAwards"], districtLock: PLACEHOLDER_VERDICT, champLock: PLACEHOLDER_VERDICT }),
      teamKey: row.team_key,
      rank: row.rank,
      pointTotal: row.point_total,
      rookieBonus: row.rookie_bonus,
      adjustments: row.adjustments,
      eventPoints,
      remainingEvents,
      // Both provisional: the verdict pass rebuilds them.
      maxRemainingDistrict: existing?.maxRemainingDistrict ?? districtEventMaxTotal,
      maxRemainingChamp: existing?.maxRemainingChamp ?? districtEventMaxTotal,
    } satisfies DistrictTeam;
  });

  const carriedOnly = artifact.teams.filter((team) => !seen.has(team.teamKey)).map((team) => ({ ...team, eventPoints: team.eventPoints.map((row) => withState(row, eventState)), remainingEvents: team.remainingEvents.map((row) => withState(row, eventState)) }));

  const teams = [...mergedFromPayload, ...carriedOnly];

  // A baked pmf is for an event not yet started. Drop it once any team has points there.
  const playedAnywhere = new Set<string>();
  for (const team of teams) for (const row of team.eventPoints) playedAnywhere.add(row.eventKey);
  const bakedEvents = artifact.bakedEvents?.filter((eventKey) => !playedAnywhere.has(eventKey));

  const merged: DistrictArtifact = {
    ...artifact,
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation,
    computedAt,
    teams,
    ...(bakedEvents === undefined ? {} : { bakedEvents }),
  };

  return recomputeDistrictVerdicts(eventAwards === undefined ? merged : applyDistrictEventAwards(merged, eventAwards, settledAwardEvents, longSettledAwardEvents), {
    dcmpStillAhead: stillAhead,
    unexplainedDistrictCeiling,
    // A live path: a championship's first rows arrive with no state block.
    statelessChampionshipRowsOpen: true,
    ...(options.nowYear === undefined ? {} : { nowYear: options.nowYear }),
  });
}

export interface ApplyDistrictEventStateOptions {
  /** The district artifact as read back from R2, already schema parsed. */
  readonly artifact: DistrictArtifact;
  /** Every key must match at least one row in the artifact. */
  readonly eventState: ReadonlyMap<string, DistrictEventState>;
  readonly generation: string;
  readonly computedAt: string;
  /** The publisher passes its corpus tier map. The Worker passes none. */
  readonly tierByEvent?: ReadonlyMap<string, DistrictTier>;
  /** This tick's awards lists. Unlike `eventState`, a key no row carries is ignored, not refused. */
  readonly eventAwards?: DistrictEventAwardsByEvent;
  /** As on `ApplyDistrictRankingsOptions`. */
  readonly settledAwardEvents?: ReadonlySet<string>;
  /** As on `ApplyDistrictRankingsOptions`. */
  readonly longSettledAwardEvents?: ReadonlySet<string>;
  /** As on `RecomputeDistrictVerdictsOptions`. */
  readonly nowYear?: number;
}

/**
 * Writes observed event state onto matching rows, then recomputes verdicts.
 *
 * Separate from the rankings merge because a category can finish without moving any point
 * total. Verdicts must be recomputed here too: reservations read `awardsPosted`, so a state
 * change alone can move a verdict.
 *
 * Refuses an event key no row carries, so a state is never silently dropped.
 */
export function applyDistrictEventState(options: ApplyDistrictEventStateOptions): DistrictArtifact {
  const { artifact, eventState, generation, computedAt, tierByEvent, eventAwards, settledAwardEvents, longSettledAwardEvents } = options;

  const known = new Set<string>();
  for (const team of artifact.teams) {
    for (const row of team.eventPoints) known.add(row.eventKey);
    for (const row of team.remainingEvents) known.add(row.eventKey);
  }
  for (const eventKey of eventState.keys()) {
    if (!known.has(eventKey)) {
      throw new DistrictMergeError(`applyDistrictEventState: district ${artifact.districtKey} carries no row for event ${eventKey} — refusing to drop a state observation for an event outside this district`);
    }
  }

  // Read off the incoming artifact, before the state is written.
  const stillAhead = dcmpStillAhead(artifact);
  const unexplainedDistrictCeiling = unexplainedDistrictCeilings(artifact);

  const withEventState = DistrictArtifactSchema.parse({
    ...artifact,
    // Both entry points must stamp this, or the published version would depend on whether TBA
    // answered 200 or 304.
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation,
    computedAt,
    teams: artifact.teams.map((team) => ({
      ...team,
      eventPoints: team.eventPoints.map((row) => withState(row, eventState)),
      remainingEvents: team.remainingEvents.map((row) => withState(row, eventState)),
    })),
  });
  return recomputeDistrictVerdicts(eventAwards === undefined ? withEventState : applyDistrictEventAwards(withEventState, eventAwards, settledAwardEvents, longSettledAwardEvents), {
    ...(tierByEvent === undefined ? {} : { tierByEvent }),
    dcmpStillAhead: stillAhead,
    unexplainedDistrictCeiling,
    // A live path: a championship's first rows arrive with no state block.
    statelessChampionshipRowsOpen: true,
    ...(options.nowYear === undefined ? {} : { nowYear: options.nowYear }),
  });
}
