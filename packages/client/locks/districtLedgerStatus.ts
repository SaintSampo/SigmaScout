/**
 * Each team's status at one position. No status rule is defined here: it comes
 * from `packages/core/districts`.
 *
 * - Prequalified, Locked, Locked out and capacity unknown come from
 *   `computeLocksWithQualifiers`, recomputed at the position.
 * - In range and Out of range come from `cutLinePointsWithQualifiers` run on
 *   median projected totals with `maxRemaining` 0. That gives the slot-th highest
 *   projection with the same pool and slot derivation as the verdicts, so the
 *   two cannot disagree. `ledgerRangeState.ts` may later replace these two words
 *   with a cut at the simulated line.
 *
 * `Locked` has two proofs, ORed in `locks.ts`: no single rival can reach the
 * team, or no achievable split of the district's remaining points (conserved per
 * event) can unseat it. One slot is also held back per Impact award still to
 * come (`reservedSlots.ts`).
 *
 * Playoff points in a floor (settled by a knockout, or the secured minimum from
 * `securedPlayoffPoints.ts`) are taken off that event's pool. Counting them in
 * both would let a team read Locked at one stop and lose it at a later one.
 *
 * The secured minimum rests on TBA's pay rule and on played rows as posted: a
 * corrected result could lower it and withdraw a Locked.
 *
 * The data word `eliminated` is never printed.
 */
import {
  computeLocksWithQualifiers,
  districtTieBreak,
  cutLinePointsWithQualifiers,
  type LockResult,
  type LockStatus,
  type LockTeamInput,
  type QualifierSets,
} from "../../core/districts/locks.js";
import { consumingAwardTypesForTier, eventTierByKey } from "../../core/districts/qualification.js";
import { maxEventPoints } from "../../core/districts/pointModel.js";
import { reservedImpactSlots, type ReservedSlotEvent } from "../../core/districts/reservedSlots.js";
import { pooledLockInputs, type PooledTeamEntry } from "../../core/districts/pooledLockInputs.js";
import type { DistrictArtifact } from "../../wire/pageArtifacts.js";
import {
  DISTRICT_CATEGORIES,
  districtTierEvents,
  openPlayoffBounds,
  securedBeyondPosted,
  type DistrictLedgerEventRow,
  type DistrictLedgerTeam,
} from "./districtLedgerRows.js";

/** The five chip keys. Capacity unknown renders as plain text with no chip. */
export const DISTRICT_LEDGER_STATUS_KEYS = ["prequalified", "locked", "inRange", "outOfRange", "lockedOut"] as const;

export type DistrictLedgerStatusKey = (typeof DISTRICT_LEDGER_STATUS_KEYS)[number];

/** Every state a team can render in. */
export type DistrictLedgerStatusState = DistrictLedgerStatusKey | "capacityUnknown";

export interface DistrictLedgerStatusResult {
  readonly teamKey: string;
  readonly status: DistrictLedgerStatusState;
  /** An award is why the team is Locked. */
  readonly byAward: boolean;
  /** The raw `locks.ts` verdict, on the district tier floor (`districtLockBounds`). */
  readonly verdict: LockStatus;
  /** Which argument proved `Locked` on points; `"pooled"` means the ceiling test did not. `null` otherwise. */
  readonly lockedBy: LockResult["lockedBy"];
}

export interface DistrictLedgerStatusModel {
  readonly byTeam: ReadonlyMap<string, DistrictLedgerStatusResult>;
  /**
   * Chip counts over the whole district, never the filtered view. `locked`
   * includes award locks, unlike `insights.districtLockedCount`.
   */
  readonly counts: Readonly<Record<DistrictLedgerStatusKey, number>>;
  /** The raw `locks.ts` census on the district tier floor. */
  readonly verdictCensus: Readonly<Record<LockStatus, number>>;
  /** The slot-th highest median projection in the narrowed pool. `null` for unpublished capacity. */
  readonly projectionCutLine: number | null;
  /**
   * The consuming award qualifiers at this position, sorted. The advancement
   * chance must use this exact set, or it could contradict the chips.
   */
  readonly awardQualified: readonly string[];
  /** Always empty at this tier. Exposed so consumers do not assume it. */
  readonly prequalified: readonly string[];
  /** Slots held back for Impact awards still to come. */
  readonly reservedSlots: number;
  /** District points still to hand out (the pooled lock input), net of playoff points already in floors. Zero once every category is final. */
  readonly pooledRemainingPoints: number;
}

export interface ComputeDistrictLedgerStatusesOptions {
  readonly artifact: DistrictArtifact;
  /** Rows at this position, already sorted. */
  readonly teams: readonly DistrictLedgerTeam[];
}

const EMPTY_CENSUS: Record<LockStatus, number> = {
  locked: 0,
  lockedAward: 0,
  prequalified: 0,
  eliminated: 0,
  contending: 0,
  unknown: 0,
};

/**
 * Slots held back, one per district event whose Impact award is still to come.
 * Award finality is read at the position (from the rows, so a rewind reopens
 * it), but whether an event can still happen is read at now, from the artifact.
 * `reservedSlots.ts` owns the rule.
 */
export function reservedSlotsAtPosition(artifact: DistrictArtifact, teams: readonly DistrictLedgerTeam[]): number {
  const awardFinalByEvent = awardFinalByEventAtPosition(artifact, teams);

  const events: ReservedSlotEvent[] = [];
  const seen = new Set<string>();
  for (const team of artifact.teams) {
    for (const entry of districtTierEvents(team)) {
      if (seen.has(entry.eventKey)) continue;
      seen.add(entry.eventKey);
      events.push({
        eventKey: entry.eventKey,
        stateAtNow: entry.state,
        // An event with no built row answers from its own state.
        awardFinalAtPosition: awardFinalByEvent.get(entry.eventKey) ?? entry.state?.awardsPosted === true,
      });
    }
  }

  return reservedImpactSlots(events);
}

/**
 * Whether each district event's award category is final at this position. The
 * slot reservation and the consuming award set both read this, so an event
 * consumes a slot or reserves one, never both. The first row seen wins; an
 * event with no row answers from `state.awardsPosted`.
 */
export function awardFinalByEventAtPosition(artifact: DistrictArtifact, teams: readonly DistrictLedgerTeam[]): Map<string, boolean> {
  const awardFinalByEvent = new Map<string, boolean>();
  for (const team of teams) {
    for (const row of team.rows) {
      if (!awardFinalByEvent.has(row.eventKey)) awardFinalByEvent.set(row.eventKey, row.stage.final.award);
    }
  }
  for (const team of artifact.teams) {
    for (const entry of districtTierEvents(team)) {
      if (!awardFinalByEvent.has(entry.eventKey)) awardFinalByEvent.set(entry.eventKey, entry.state?.awardsPosted === true);
    }
  }
  return awardFinalByEvent;
}

/** Category ceilings for one district event. */
export type DistrictCategoryCeilings = Readonly<Record<(typeof DISTRICT_CATEGORIES)[number], number>>;

/** One team's lock inputs: points certain, and the most its open categories can add. */
export interface DistrictLockBounds {
  readonly floor: number;
  readonly openCeiling: number;
}

/**
 * The one place the district tab's floor and open ceiling are derived.
 *
 * The floor holds district tier points only: `pointTotal` is all tier, and DCMP
 * points must not count toward reaching the DCMP. It is derived by subtraction,
 * since re-summing categories would drop the rookie bonus and adjustments.
 *
 * Each category not final at the position leaves the floor and adds its ceiling.
 * An open Playoffs category follows `openPlayoffBounds`: a secured minimum moves
 * from the ceiling to the floor (the sum is unchanged). A settled value that is
 * not exact goes in the ceiling only, since TBA can prorate it down. A final
 * Playoffs category adds `securedBeyondPosted`, 0 once TBA's number is final.
 */
export function districtLockBounds(
  source: DistrictArtifact["teams"][number],
  rows: readonly DistrictLedgerEventRow[],
  ceilings: DistrictCategoryCeilings
): DistrictLockBounds {
  let floor = source.pointTotal;
  for (const entry of source.eventPoints) {
    if (entry.tier !== "district") floor -= entry.total;
  }

  let openCeiling = 0;
  for (const row of rows) {
    for (const category of DISTRICT_CATEGORIES) {
      if (row.stage.final[category]) {
        // Whatever the secured minimum holds beyond TBA's number.
        if (category === "elim") floor += securedBeyondPosted(row);
        continue;
      }
      // Open: earned points leave the floor and the ceiling is added.
      if (row.earned !== undefined) floor -= row.earned[category];
      if (category === "elim") {
        // Settled, secured, or the whole ceiling.
        const bounds = openPlayoffBounds(row, ceilings.elim);
        floor += bounds.floor;
        openCeiling += bounds.ceiling;
        continue;
      }
      openCeiling += ceilings[category];
    }
  }

  return { floor, openCeiling };
}

/**
 * Every team's status at the position the rows were built at. Floor and ceiling
 * come only from `districtLockBounds`. The publisher's verdicts rank the same
 * district tier total (`districtTierPointTotal`).
 */
export function computeDistrictLedgerStatuses(options: ComputeDistrictLedgerStatusesOptions): DistrictLedgerStatusModel {
  const { artifact, teams } = options;
  const ceilings = maxEventPoints(artifact.year, "district");
  const categoryCeiling: DistrictCategoryCeilings = {
    qual: ceilings.qual,
    alliance: ceilings.alliance,
    elim: ceilings.elim,
    award: ceilings.award,
  };

  const sourceByKey = new Map(artifact.teams.map((team) => [team.teamKey, team] as const));
  const consuming = consumingAwardTypesForTier("district");
  // Tier and award finality are district wide, as the publisher reads them.
  const tierByEvent = eventTierByKey(artifact.teams);
  const awardFinalByEvent = awardFinalByEventAtPosition(artifact, teams);

  const lockInputs: LockTeamInput[] = [];
  const projectionInputs: LockTeamInput[] = [];
  const pooledEntries: PooledTeamEntry[] = [];
  // Playoff points counted in floors while an event's Playoffs are open, for `pooledLockInputs` to remove.
  const playoffPointsInFloors = new Map<string, number>();
  const awardQualified = new Set<string>();

  for (const team of teams) {
    const source = sourceByKey.get(team.teamKey);
    if (source === undefined) continue;

    const { floor, openCeiling } = districtLockBounds(source, team.rows, categoryCeiling);
    // Same rows and same `openPlayoffBounds` call as the floor, so the pool loses exactly what floors gained.
    for (const row of team.rows) {
      if (row.stage.final.elim) continue;
      const inFloor = openPlayoffBounds(row, categoryCeiling.elim).floor;
      if (inFloor > 0) playoffPointsInFloors.set(row.eventKey, (playoffPointsInFloors.get(row.eventKey) ?? 0) + inFloor);
    }

    // A floor that is exactly the posted district total can be ordered by FIRST's tie break.
    const districtRows = source.eventPoints.filter((row) => row.tier === "district");
    const posted = source.pointTotal - source.eventPoints.reduce((sum, row) => sum + (row.tier === "district" ? 0 : row.total), 0);
    lockInputs.push({ teamKey: team.teamKey, pointTotal: floor, maxRemaining: openCeiling, ...(floor === posted ? { tieBreak: districtTieBreak(districtRows) } : {}) });
    // `maxRemaining: 0` yields the slot-th highest projection.
    projectionInputs.push({ teamKey: team.teamKey, pointTotal: team.projection, maxRemaining: 0 });
    // The pooled lock reads the same finalities as the floor and ceiling. A team
    // with no `awardProfile` counts as a rookie: a wider award pool is the safe side.
    pooledEntries.push({
      teamKey: team.teamKey,
      rookie: source.awardProfile?.rookie ?? true,
      events: team.rows.map((row) => ({ eventKey: row.eventKey, final: row.stage.final })),
    });

    for (const award of source.qualifyingAwards) {
      // The tier comes from every team's rows. An Impact award qualifies a team
      // from any of its events, including a third, uncounted one.
      if (tierByEvent.get(award.eventKey) !== "district") continue;
      if (!consuming.has(award.awardType)) continue;
      // An award the slider has reopened cannot consume a slot.
      if (awardFinalByEvent.get(award.eventKey) !== true) continue;
      awardQualified.add(team.teamKey);
    }
  }

  // There is no prequalification at this tier.
  const qualifiers: QualifierSets = { awardQualified, prequalified: new Set<string>() };

  // Reserved slots reach the `Locked` test only, not `Locked out` or the cut line.
  const reservedSlots = reservedSlotsAtPosition(artifact, teams);

  // Second proof of `Locked`: points are conserved (`pointPool.ts`). The second
  // argument removes playoff points already counted in floors.
  const pooled = pooledLockInputs(pooledEntries, playoffPointsInFloors);

  const verdicts = computeLocksWithQualifiers(lockInputs, artifact.dcmpSlots, qualifiers, reservedSlots, pooled, undefined, { tieBreakOut: false });
  const projectionCutLine = cutLinePointsWithQualifiers(projectionInputs, artifact.dcmpSlots, qualifiers);
  const projectionByTeam = new Map(projectionInputs.map((input) => [input.teamKey, input.pointTotal] as const));

  const byTeam = new Map<string, DistrictLedgerStatusResult>();
  const counts: Record<DistrictLedgerStatusKey, number> = { prequalified: 0, locked: 0, inRange: 0, outOfRange: 0, lockedOut: 0 };
  const verdictCensus: Record<LockStatus, number> = { ...EMPTY_CENSUS };

  for (const verdict of verdicts) {
    verdictCensus[verdict.status] += 1;
    let status: DistrictLedgerStatusState;
    let byAward = false;
    if (verdict.status === "prequalified") {
      status = "prequalified";
    } else if (verdict.status === "locked") {
      status = "locked";
    } else if (verdict.status === "lockedAward") {
      status = "locked";
      byAward = true;
    } else if (verdict.status === "eliminated") {
      status = "lockedOut";
    } else if (verdict.status === "unknown" || projectionCutLine === null) {
      status = "capacityUnknown";
    } else {
      // `>=`: predicted totals carry no tie break, so report the friendlier side.
      const projection = projectionByTeam.get(verdict.teamKey) ?? 0;
      status = projection >= projectionCutLine ? "inRange" : "outOfRange";
    }
    if (status !== "capacityUnknown") counts[status] += 1;
    byTeam.set(verdict.teamKey, { teamKey: verdict.teamKey, status, byAward, verdict: verdict.status, lockedBy: verdict.lockedBy });
  }

  return {
    byTeam,
    counts,
    verdictCensus,
    projectionCutLine,
    awardQualified: [...qualifiers.awardQualified].sort(),
    prequalified: [...qualifiers.prequalified].sort(),
    reservedSlots,
    pooledRemainingPoints: pooled.remainingPoints,
  };
}
