/**
 * Sweeps every district season at every stage position of the District Locks rewind rail and
 * checks two tenets: a team ever shown `Locked` never fails to qualify on points, and a team ever
 * shown `Locked out` never qualifies on points.
 *
 * It needs measuring, not proving: rewinding lowers floors and raises ceilings (harder to lock) but
 * also un-awards Impact, which hands slots back to the points pool (easier). One points slot is
 * held back per district event whose Impact award is still to come
 * (`packages/core/districts/reservedSlots.ts`), and the pooled remaining points argument adds locks
 * the ceiling test cannot reach. The census counts both so a reader can see they fire.
 *
 * The final outcome is `districtTierFinalVerdicts(artifact)`: the tab's own verdict with every
 * district tier category final, on district tier points alone, so championship points are on
 * neither side. It is not `districtLock.status` and not the verdict at `now`. Outcomes:
 *
 *   - `locked`       qualified on points.
 *   - `lockedAward`  qualified by an award. Points alone is unknowable, because
 *                    `computeLocksWithQualifiers` short-circuits award qualifiers. Indeterminate.
 *   - `eliminated`   not qualified.
 *   - `contending`   an unbroken tie at the cut line: neither team counts as qualified.
 *   - `unknown`      cannot arise, null `dcmpSlots` seasons are skipped and named.
 *
 * Scoring each display:
 *   `Locked` (on points): locked is kept, lockedAward is indeterminate, eliminated or contending
 *   is a tenet A violation.
 *   `Locked out`: eliminated is kept, locked is a tenet B violation, lockedAward is indeterminate,
 *   contending is an unresolved tie, counted under its own name.
 * The `Locked · award` chip promises something else and is counted separately.
 *
 * This script defines no status rule. It calls the same modules as `DistrictLedger.tsx` in the
 * same order, on the raw verdict model (no Live field overlay, which shows the field rather than
 * the guarantee).
 *
 * An empty event artifact map is enough: the timeline then has no match steps. A within quals
 * position only has a looser floor and ceiling than the following `qualsDone` step, so it cannot
 * make a promise that step does not. With no distributions, `In range` / `Out of range` are
 * reported but are not part of either tenet; `Locked` and `Locked out` do not read distributions.
 *
 * Offline: read only local artifacts, no network, environment or credential.
 *
 * Usage:
 *   npx tsx scripts/measureLedgerTenets.ts [--dir <path>] [--json]
 *   pnpm measure:ledger-tenets
 *
 * Exits 1 on any violation. Indeterminate buckets never affect the exit code.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DistrictArtifactSchema, type DistrictArtifact, type EventArtifact } from "../packages/harness/pageArtifacts.js";
import type { LockStatus } from "../packages/core/districts/locks.js";
import { maxEventPoints } from "../packages/core/districts/pointModel.js";
import {
  buildDistrictLedgerRows,
  deriveStageFromState,
  districtTierEvents,
  type DistrictEventDistributions,
  type DistrictLedgerTeam,
  type DistrictStageFinality,
} from "../apps/web/src/components/districts/districtLedgerRows.js";
import { buildDistrictTimeline, districtStageAtPosition } from "../apps/web/src/components/districts/districtTimeline.js";
import {
  computeDistrictLedgerStatuses,
  districtLockBounds,
  type DistrictCategoryCeilings,
} from "../apps/web/src/components/districts/districtLedgerStatus.js";

/** Where the offline publish writes district artifacts. */
export const LOCAL_DISTRICT_DIR = "data/local-publish/districts";

/** District detail files only. `v1__districts__{year}.json` is the per year index, which has no `teams`. */
const DISTRICT_DETAIL_FILE = /^v1__district__(.+)\.json$/;

/** Nothing is fetched, so every open cell renders unavailable. */
const NO_EVENT_ARTIFACTS: ReadonlyMap<string, EventArtifact> = new Map<string, EventArtifact>();
const NO_DISTRIBUTIONS: ReadonlyMap<string, DistrictEventDistributions> = new Map<string, DistrictEventDistributions>();

export interface LoadedDistricts {
  readonly artifacts: readonly DistrictArtifact[];
  /** District keys skipped for a null `dcmpSlots` (no published capacity, so no promise is ever shown). Listed by name. */
  readonly skippedNoCapacity: readonly string[];
  /** Index files (`v1__districts__{year}.json`) seen and correctly not parsed as districts. */
  readonly indexFilesSeen: number;
}

/** Reads and SCHEMA-VALIDATES every district detail artifact in `dir`. A file that fails `DistrictArtifactSchema` throws rather than being skipped. */
export function loadDistrictArtifacts(dir: string): LoadedDistricts {
  const artifacts: DistrictArtifact[] = [];
  const skippedNoCapacity: string[] = [];
  let indexFilesSeen = 0;

  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue;
    if (!DISTRICT_DETAIL_FILE.test(file)) {
      if (file.startsWith("v1__districts__")) indexFilesSeen += 1;
      continue;
    }
    const parsed = DistrictArtifactSchema.parse(JSON.parse(readFileSync(join(dir, file), "utf8")));
    if (parsed.dcmpSlots === null) {
      skippedNoCapacity.push(parsed.districtKey);
      continue;
    }
    artifacts.push(parsed);
  }

  return { artifacts, skippedNoCapacity, indexFilesSeen };
}

/** The two promises under test. `lockedAward` displays are neither. */
export type LedgerTenet = "A-locked-must-qualify-on-points" | "B-locked-out-must-not-qualify-on-points";

/** How one display turned out. Only `violation` fails a tenet. */
export type LedgerTenetOutcome = "kept" | "violation" | "award-qualified-at-now" | "unresolved-tie-at-now";

export interface LedgerTenetViolation {
  readonly tenet: LedgerTenet;
  readonly districtKey: string;
  readonly year: number;
  readonly positionId: string;
  readonly positionLabel: string;
  /** The step kind the position sits on — `qualsDone` / `alliance` / `playoffs` / `awards`, or the two reserved ids. */
  readonly positionKind: string;
  readonly teamKey: string;
  /** Floor and ceiling at the offending position, recomputed for the report line only; they decide nothing. */
  readonly floor: number;
  readonly ceiling: number;
  /** The final district tier total (`districtLockBounds` with no rows), without championship points. */
  readonly finalTotal: number;
  /** The yardstick's final verdict. */
  readonly finalStatus: LockStatus;
}

export interface DistrictTenetSweep {
  readonly districtKey: string;
  readonly year: number;
  readonly teamCount: number;
  readonly eventCount: number;
  /** Stage positions swept, inclusive of season start and now. */
  readonly positions: number;
  readonly teamPositions: number;
  /** `Locked` shown WITHOUT the award note — the display tenet A governs. */
  readonly lockedPointsShown: number;
  readonly lockedKept: number;
  readonly lockedAwardQualifiedAtNow: number;
  readonly lockedViolations: number;
  /** `Locked · award` shown — the same chip word, a different promise, and not tenet A's subject. */
  readonly lockedAwardShown: number;
  readonly lockedOutShown: number;
  readonly lockedOutKept: number;
  readonly lockedOutAwardQualifiedAtNow: number;
  readonly lockedOutUnresolvedTieAtNow: number;
  readonly lockedOutViolations: number;
  readonly inRangeShown: number;
  readonly outOfRangeShown: number;
  readonly prequalifiedShown: number;
  readonly capacityUnknownShown: number;
  /** The yardstick's final verdict census. */
  readonly finalLocked: number;
  readonly finalLockedAward: number;
  readonly finalEliminated: number;
  readonly finalContending: number;
  /** False when at least one district-tier event is not finished at `now` (a cancelled or still-running season). Reported, never a filter. */
  readonly everyEventFinishedAtNow: boolean;
  /** Slots held back for Impact awards still to come, summed over every position. */
  readonly reservedSlotsTotal: number;
  /** Positions with at least one slot held back. Zero would mean the reservation never fired. */
  readonly positionsWithReservedSlots: number;
  /** `Locked` displays from the pooled argument where the ceiling test did not reach. */
  readonly lockedByPooledOnly: number;
  /** Positions at which at least one team locked on the pooled argument alone. */
  readonly positionsWithPooledOnlyLock: number;
  /** The remaining points summed over every position. Zero would mean the pooled argument never fired. */
  readonly pooledRemainingPointsTotal: number;
  readonly violations: readonly LedgerTenetViolation[];
}

/** Floor and ceiling at one position, for a violation report line only. Nothing branches on it. */
function floorAndCeilingForReport(
  source: DistrictArtifact["teams"][number],
  team: DistrictLedgerTeam,
  categoryCeiling: DistrictCategoryCeilings
): { readonly floor: number; readonly ceiling: number } {
  const { floor, openCeiling } = districtLockBounds(source, team.rows, categoryCeiling);
  return { floor, ceiling: floor + openCeiling };
}

/** Every category of an event decided: the stage a finished district tier event reads at. */
const ALL_CATEGORIES_FINAL: DistrictStageFinality = { qual: true, alliance: true, elim: true, award: true };

/** Each team's published `districtLock.status`. Not the default yardstick; a caller may score against it on purpose. */
export function publishedFinalVerdicts(artifact: DistrictArtifact): ReadonlyMap<string, LockStatus> {
  return new Map(artifact.teams.map((team) => [team.teamKey, team.districtLock.status] as const));
}

/**
 * The yardstick: every district tier category forced final, built through the tab's own modules.
 * Not the verdict at `now`, so an artifact whose rows carry no state block still works.
 */
export function districtTierFinalVerdicts(artifact: DistrictArtifact): ReadonlyMap<string, LockStatus> {
  const stageByEvent = new Map<string, DistrictStageFinality>();
  for (const team of artifact.teams) {
    for (const entry of districtTierEvents(team)) stageByEvent.set(entry.eventKey, ALL_CATEGORIES_FINAL);
  }
  const rows = buildDistrictLedgerRows({ artifact, distributions: NO_DISTRIBUTIONS, stageByEvent });
  const statuses = computeDistrictLedgerStatuses({ artifact, teams: rows.teams });
  return new Map(artifact.teams.map((team) => [team.teamKey, statuses.byTeam.get(team.teamKey)?.verdict ?? "unknown"] as const));
}

/** Scores one `Locked` (on points) display against the yardstick's final verdict. */
export function outcomeForLockedShown(finalStatus: LockStatus): LedgerTenetOutcome {
  if (finalStatus === "locked") return "kept";
  if (finalStatus === "lockedAward") return "award-qualified-at-now";
  return "violation";
}

/** Scores one `Locked out` display against the yardstick's final verdict. */
export function outcomeForLockedOutShown(finalStatus: LockStatus): LedgerTenetOutcome {
  if (finalStatus === "eliminated") return "kept";
  if (finalStatus === "locked") return "violation";
  if (finalStatus === "lockedAward") return "award-qualified-at-now";
  return "unresolved-tie-at-now";
}

/**
 * Sweeps one district season at every stage position. Every read of a final status comes from
 * `finalVerdicts`.
 */
export function sweepDistrict(
  artifact: DistrictArtifact,
  finalVerdicts: ReadonlyMap<string, LockStatus> = districtTierFinalVerdicts(artifact)
): DistrictTenetSweep {
  const sourceByTeam = new Map(artifact.teams.map((team) => [team.teamKey, team] as const));
  let finalLocked = 0;
  let finalLockedAward = 0;
  let finalEliminated = 0;
  let finalContending = 0;
  for (const team of artifact.teams) {
    const finalStatus = finalVerdicts.get(team.teamKey) ?? "unknown";
    if (finalStatus === "locked") finalLocked += 1;
    else if (finalStatus === "lockedAward") finalLockedAward += 1;
    else if (finalStatus === "eliminated") finalEliminated += 1;
    else if (finalStatus === "contending") finalContending += 1;
  }

  // The component's two memos: the district tier event list and the `now` stage per event.
  const eventsByKey = new Map<string, { eventKey: string; eventName: string; week: number | null }>();
  const nowStageByEvent = new Map<string, DistrictStageFinality>();
  let everyEventFinishedAtNow = true;
  for (const team of artifact.teams) {
    for (const entry of districtTierEvents(team)) {
      if (!eventsByKey.has(entry.eventKey)) {
        eventsByKey.set(entry.eventKey, { eventKey: entry.eventKey, eventName: entry.eventName, week: entry.week });
      }
      if (nowStageByEvent.has(entry.eventKey)) continue;
      const stage = deriveStageFromState(entry.state);
      nowStageByEvent.set(entry.eventKey, stage.final);
      if (!stage.finished) everyEventFinishedAtNow = false;
    }
  }

  const timeline = buildDistrictTimeline({ events: [...eventsByKey.values()], eventArtifacts: NO_EVENT_ARTIFACTS });
  const ceilings = maxEventPoints(artifact.year, "district");
  const categoryCeiling: DistrictCategoryCeilings = {
    qual: ceilings.qual,
    alliance: ceilings.alliance,
    elim: ceilings.elim,
    award: ceilings.award,
  };

  const violations: LedgerTenetViolation[] = [];
  let teamPositions = 0;
  let lockedPointsShown = 0;
  let lockedKept = 0;
  let lockedAwardQualifiedAtNow = 0;
  let lockedViolations = 0;
  let lockedAwardShown = 0;
  let lockedOutShown = 0;
  let lockedOutKept = 0;
  let lockedOutAwardQualifiedAtNow = 0;
  let lockedOutUnresolvedTieAtNow = 0;
  let lockedOutViolations = 0;
  let inRangeShown = 0;
  let outOfRangeShown = 0;
  let prequalifiedShown = 0;
  let capacityUnknownShown = 0;
  let reservedSlotsTotal = 0;
  let positionsWithReservedSlots = 0;
  let lockedByPooledOnly = 0;
  let positionsWithPooledOnlyLock = 0;
  let pooledRemainingPointsTotal = 0;

  for (let index = 0; index < timeline.positions.length; index++) {
    const position = timeline.positions[index]!;
    const atNow = index >= timeline.nowIndex;
    const stageByEvent = districtStageAtPosition(timeline, index, nowStageByEvent);
    const rows = buildDistrictLedgerRows({
      artifact,
      distributions: NO_DISTRIBUTIONS,
      stageByEvent: atNow ? undefined : stageByEvent,
    });
    const statuses = computeDistrictLedgerStatuses({ artifact, teams: rows.teams });
    reservedSlotsTotal += statuses.reservedSlots;
    if (statuses.reservedSlots > 0) positionsWithReservedSlots += 1;
    pooledRemainingPointsTotal += statuses.pooledRemainingPoints;
    let pooledOnlyHere = 0;

    for (const team of rows.teams) {
      const status = statuses.byTeam.get(team.teamKey);
      if (status === undefined) continue;
      teamPositions += 1;

      const finalStatus = finalVerdicts.get(team.teamKey) ?? "unknown";
      let tenet: LedgerTenet;
      let outcome: LedgerTenetOutcome;

      if (status.status === "prequalified") {
        prequalifiedShown += 1;
        continue;
      } else if (status.status === "inRange") {
        inRangeShown += 1;
        continue;
      } else if (status.status === "outOfRange") {
        outOfRangeShown += 1;
        continue;
      } else if (status.status === "capacityUnknown") {
        capacityUnknownShown += 1;
        continue;
      } else if (status.status === "locked" && status.byAward) {
        lockedAwardShown += 1;
        continue;
      } else if (status.status === "locked") {
        lockedPointsShown += 1;
        // `"pooled"` only: the ceiling test did not reach this display.
        if (status.lockedBy === "pooled") {
          lockedByPooledOnly += 1;
          pooledOnlyHere += 1;
        }
        tenet = "A-locked-must-qualify-on-points";
        outcome = outcomeForLockedShown(finalStatus);
        if (outcome === "kept") lockedKept += 1;
        else if (outcome === "award-qualified-at-now") lockedAwardQualifiedAtNow += 1;
        else lockedViolations += 1;
      } else {
        lockedOutShown += 1;
        tenet = "B-locked-out-must-not-qualify-on-points";
        outcome = outcomeForLockedOutShown(finalStatus);
        if (outcome === "kept") lockedOutKept += 1;
        else if (outcome === "award-qualified-at-now") lockedOutAwardQualifiedAtNow += 1;
        else if (outcome === "unresolved-tie-at-now") lockedOutUnresolvedTieAtNow += 1;
        else lockedOutViolations += 1;
      }

      if (outcome !== "violation") continue;

      const source = sourceByTeam.get(team.teamKey);
      if (source === undefined) continue;
      const { floor, ceiling } = floorAndCeilingForReport(source, team, categoryCeiling);
      violations.push({
        tenet,
        districtKey: artifact.districtKey,
        year: artifact.year,
        positionId: position.id,
        positionLabel: position.label,
        positionKind: position.step?.kind ?? position.id,
        teamKey: team.teamKey,
        floor,
        ceiling,
        finalTotal: districtLockBounds(source, [], categoryCeiling).floor,
        finalStatus,
      });
    }

    if (pooledOnlyHere > 0) positionsWithPooledOnlyLock += 1;
  }

  return {
    districtKey: artifact.districtKey,
    year: artifact.year,
    teamCount: artifact.teams.length,
    eventCount: eventsByKey.size,
    positions: timeline.positions.length,
    teamPositions,
    lockedPointsShown,
    lockedKept,
    lockedAwardQualifiedAtNow,
    lockedViolations,
    lockedAwardShown,
    lockedOutShown,
    lockedOutKept,
    lockedOutAwardQualifiedAtNow,
    lockedOutUnresolvedTieAtNow,
    lockedOutViolations,
    inRangeShown,
    outOfRangeShown,
    prequalifiedShown,
    capacityUnknownShown,
    finalLocked,
    finalLockedAward,
    finalEliminated,
    finalContending,
    everyEventFinishedAtNow,
    reservedSlotsTotal,
    positionsWithReservedSlots,
    lockedByPooledOnly,
    positionsWithPooledOnlyLock,
    pooledRemainingPointsTotal,
    violations,
  };
}

export interface LedgerTenetCensus {
  readonly seasons: number;
  readonly positions: number;
  readonly teamPositions: number;
  readonly lockedPointsShown: number;
  readonly lockedKept: number;
  readonly lockedAwardQualifiedAtNow: number;
  readonly lockedViolations: number;
  readonly lockedAwardShown: number;
  readonly lockedOutShown: number;
  readonly lockedOutKept: number;
  readonly lockedOutAwardQualifiedAtNow: number;
  readonly lockedOutUnresolvedTieAtNow: number;
  readonly lockedOutViolations: number;
  readonly inRangeShown: number;
  readonly outOfRangeShown: number;
  readonly prequalifiedShown: number;
  readonly capacityUnknownShown: number;
  /** Slots held back for Impact awards still to come, summed over every position of every season. */
  readonly reservedSlotsTotal: number;
  /** Positions at which at least one slot was held back. */
  readonly positionsWithReservedSlots: number;
  /** `Locked` displays from the pooled argument where the ceiling test did not reach. */
  readonly lockedByPooledOnly: number;
  /** Positions at which at least one team locked on the pooled argument alone. */
  readonly positionsWithPooledOnlyLock: number;
  /** The district's remaining points, summed over every position of every season. */
  readonly pooledRemainingPointsTotal: number;
  readonly seasonsNotFinishedAtNow: readonly string[];
  readonly seasonsWithTieAtTheLine: readonly string[];
  /** Every distinct step kind a violation landed on. A single value here is itself the finding. */
  readonly violationPositionKinds: readonly string[];
}

export function censusOf(sweeps: readonly DistrictTenetSweep[]): LedgerTenetCensus {
  const add = (pick: (s: DistrictTenetSweep) => number): number => sweeps.reduce((sum, s) => sum + pick(s), 0);
  const violations = sweeps.flatMap((s) => s.violations);
  return {
    seasons: sweeps.length,
    positions: add((s) => s.positions),
    teamPositions: add((s) => s.teamPositions),
    lockedPointsShown: add((s) => s.lockedPointsShown),
    lockedKept: add((s) => s.lockedKept),
    lockedAwardQualifiedAtNow: add((s) => s.lockedAwardQualifiedAtNow),
    lockedViolations: add((s) => s.lockedViolations),
    lockedAwardShown: add((s) => s.lockedAwardShown),
    lockedOutShown: add((s) => s.lockedOutShown),
    lockedOutKept: add((s) => s.lockedOutKept),
    lockedOutAwardQualifiedAtNow: add((s) => s.lockedOutAwardQualifiedAtNow),
    lockedOutUnresolvedTieAtNow: add((s) => s.lockedOutUnresolvedTieAtNow),
    lockedOutViolations: add((s) => s.lockedOutViolations),
    inRangeShown: add((s) => s.inRangeShown),
    outOfRangeShown: add((s) => s.outOfRangeShown),
    prequalifiedShown: add((s) => s.prequalifiedShown),
    capacityUnknownShown: add((s) => s.capacityUnknownShown),
    reservedSlotsTotal: add((s) => s.reservedSlotsTotal),
    positionsWithReservedSlots: add((s) => s.positionsWithReservedSlots),
    lockedByPooledOnly: add((s) => s.lockedByPooledOnly),
    positionsWithPooledOnlyLock: add((s) => s.positionsWithPooledOnlyLock),
    pooledRemainingPointsTotal: add((s) => s.pooledRemainingPointsTotal),
    seasonsNotFinishedAtNow: sweeps.filter((s) => !s.everyEventFinishedAtNow).map((s) => s.districtKey),
    seasonsWithTieAtTheLine: sweeps.filter((s) => s.finalContending > 0).map((s) => s.districtKey),
    violationPositionKinds: [...new Set(violations.map((v) => v.positionKind))].sort(),
  };
}

function pad(value: string | number, width: number): string {
  return String(value).padStart(width);
}

function reportSeasonTable(sweeps: readonly DistrictTenetSweep[]): void {
  console.log(`PER SEASON`);
  console.log(`  district  teams  events   pos   team-positions    Locked  Lk-award  Locked out   in range  out of range   tenet A  tenet B`);
  for (const s of sweeps) {
    console.log(
      `  ${s.districtKey.padEnd(8)}${pad(s.teamCount, 7)}${pad(s.eventCount, 8)}${pad(s.positions, 6)}${pad(s.teamPositions, 17)}` +
        `${pad(s.lockedPointsShown, 10)}${pad(s.lockedAwardShown, 10)}${pad(s.lockedOutShown, 12)}${pad(s.inRangeShown, 11)}${pad(s.outOfRangeShown, 14)}` +
        `${pad(s.lockedViolations, 10)}${pad(s.lockedOutViolations, 9)}${s.violations.length === 0 ? "" : "   <-- VIOLATION"}`
    );
  }
  console.log(``);
}

function reportViolations(sweeps: readonly DistrictTenetSweep[]): void {
  const violations = sweeps.flatMap((s) => s.violations);
  console.log(`VIOLATIONS`);
  if (violations.length === 0) {
    console.log(`  tenet A (Locked shown, then NOT qualified on points): 0`);
    console.log(`  tenet B (Locked out shown, then qualified on points): 0`);
    console.log(`  Both tenets hold at every swept position of every swept season.`);
    console.log(``);
    return;
  }
  for (const v of violations) {
    console.log(
      `  [${v.tenet}] ${v.districtKey} (${String(v.year)})  position ${v.positionId} [${v.positionKind}] (${v.positionLabel})  team ${v.teamKey}` +
        `  floor ${String(v.floor)}  ceiling ${String(v.ceiling)}  final total ${String(v.finalTotal)}  final status ${v.finalStatus}`
    );
  }
  console.log(``);
}

function reportTotals(census: LedgerTenetCensus, loaded: LoadedDistricts): void {
  console.log(`TOTALS`);
  console.log(`  seasons swept                       ${String(census.seasons)}`);
  console.log(
    `  seasons skipped (dcmpSlots null)    ${String(loaded.skippedNoCapacity.length)}${loaded.skippedNoCapacity.length === 0 ? "" : ` — ${loaded.skippedNoCapacity.join(", ")}`}`
  );
  console.log(`  index files not parsed as districts  ${String(loaded.indexFilesSeen)}`);
  console.log(`  stage positions swept               ${String(census.positions)}`);
  console.log(`  team-positions evaluated            ${String(census.teamPositions)}`);
  console.log(``);
  console.log(`  TENET A — "Locked" shown on points  ${String(census.lockedPointsShown)}`);
  console.log(`    kept (locked at the finish)       ${String(census.lockedKept)}`);
  console.log(`    award-qualified at the finish     ${String(census.lockedAwardQualifiedAtNow)}  (qualified, by award — indeterminate on points, not a failure)`);
  console.log(`    VIOLATIONS                        ${String(census.lockedViolations)}`);
  console.log(``);
  console.log(`  TENET B — "Locked out" shown        ${String(census.lockedOutShown)}`);
  console.log(`    kept (eliminated at the finish)   ${String(census.lockedOutKept)}`);
  console.log(`    award-qualified at the finish     ${String(census.lockedOutAwardQualifiedAtNow)}  (qualified by award — says nothing about the points claim)`);
  console.log(`    unresolved tie at the finish      ${String(census.lockedOutUnresolvedTieAtNow)}  (contending — alive but never guaranteed)`);
  console.log(`    VIOLATIONS                        ${String(census.lockedOutViolations)}`);
  console.log(``);
  console.log(`  "Locked · award" chip shown         ${String(census.lockedAwardShown)}  (a different promise; not tenet A's subject)`);
  console.log(`  In range shown                      ${String(census.inRangeShown)}  (projection-based; see header — not a tenet)`);
  console.log(`  Out of range shown                  ${String(census.outOfRangeShown)}  (projection-based; see header — not a tenet)`);
  console.log(`  Prequalified shown                  ${String(census.prequalifiedShown)}  (no prequalification exists at this tier)`);
  console.log(`  Capacity-unknown shown              ${String(census.capacityUnknownShown)}`);
  console.log(``);
  console.log(`  slots held back for awards to come   ${String(census.reservedSlotsTotal)}  (summed over every position; the award reservation)`);
  console.log(`  positions holding back at least one  ${String(census.positionsWithReservedSlots)} of ${String(census.positions)}`);
  console.log(``);
  console.log(`  Locked on the POOLED argument alone  ${String(census.lockedByPooledOnly)}  (the pooled argument's gain: the ceiling test did not reach these)`);
  console.log(`  positions where it fired alone       ${String(census.positionsWithPooledOnlyLock)} of ${String(census.positions)}`);
  console.log(`  district points still to hand out    ${String(census.pooledRemainingPointsTotal)}  (summed over every position; the pool the argument was asked against)`);
  console.log(``);
  console.log(
    `  violations landed on step kinds:    ${census.violationPositionKinds.length === 0 ? "(none)" : census.violationPositionKinds.join(", ")}`
  );
  console.log(
    `  seasons with a tie at the final line (contending at the finish): ${String(census.seasonsWithTieAtTheLine.length)}` +
      `${census.seasonsWithTieAtTheLine.length === 0 ? "" : ` — ${census.seasonsWithTieAtTheLine.join(", ")}`}`
  );
  console.log(
    `  seasons with an unfinished district-tier event at now:    ${String(census.seasonsNotFinishedAtNow.length)}` +
      `${census.seasonsNotFinishedAtNow.length === 0 ? "" : ` — ${census.seasonsNotFinishedAtNow.join(", ")}`}`
  );
  console.log(``);
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const asJson = argv.includes("--json");
  const dirFlag = argv.indexOf("--dir");
  const dir = dirFlag === -1 ? LOCAL_DISTRICT_DIR : (argv[dirFlag + 1] ?? LOCAL_DISTRICT_DIR);

  const loaded = loadDistrictArtifacts(dir);
  // One argument on purpose: `Array.map` would pass the index as the yardstick.
  const sweeps = loaded.artifacts.map((artifact) => sweepDistrict(artifact));
  const census = censusOf(sweeps);
  const violations = sweeps.flatMap((s) => s.violations);

  if (asJson) {
    console.log(JSON.stringify({ dir, census, skippedNoCapacity: loaded.skippedNoCapacity, sweeps, violations }, null, 2));
  } else {
    console.log(``);
    console.log(`LEDGER TENETS — the District Locks tab's own status code, at every stage position.`);
    console.log(`  tenet A:    a team shown "Locked" on points is inside the final points-qualified set`);
    console.log(`  tenet B:    a team shown "Locked out" is outside it`);
    console.log(`  outcome:    the tab's own verdict with every district tier category final, on district tier points`);
    console.log(`              only (no District Championship points on either side). "locked" is qualified on points;`);
    console.log(`              "lockedAward" is qualified by an award and INDETERMINATE on points, because`);
    console.log(`              computeLocksWithQualifiers short-circuits award qualifiers before the points math;`);
    console.log(`              "contending" is an unbroken tie at the line, which never counts as qualified.`);
    console.log(`  source:     ${dir} (read-only, no network, no credential)`);
    console.log(``);
    reportSeasonTable(sweeps);
    reportTotals(census, loaded);
    reportViolations(sweeps);
  }

  if (violations.length > 0) process.exitCode = 1;
}

  // Only run `main()` as the entry point, so the test can import the helpers.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err: unknown) => {
    console.error("measure:ledger-tenets failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
