/**
 * The Champ Locks tab's row model: a District points row and a DCMP points row
 * per team, folded from two `buildDistrictLedgerRows` passes (one per tier) so
 * the two tabs cannot drift. It calls no simulator.
 *
 * While a place in the DCMP field is open, the DCMP cells print what the team
 * would earn if there. The chance of being there is folded in once, into the
 * grand total (`mixFieldMembership`).
 *
 * A team with no championship row reads out only once the field is proven
 * (`dcmpFieldProof.ts`). TBA can post one division or championship before the
 * others, and reading those teams as out would take back Locks.
 *
 * With no DCMP distribution (often the case until teams register), the grand
 * total is the district only figure and is labelled "district only", not blank. A
 * team outside the simulated field gets the same label, but that total is priced,
 * at zero championship points.
 */
import { convolveDistrictGrandTotal } from "../../../../../packages/core/districts/ledgerSimulation.js";
import { pointPercentiles, pointQuantile, type PointPercentiles } from "../../../../../packages/core/districts/pointSummary.js";
import { maxEventPoints, type DistrictTier } from "../../../../../packages/core/districts/pointModel.js";
import { dcmpFieldProof, fieldFixingDcmpKeys, type DcmpFieldProof } from "../../../../../packages/core/districts/dcmpFieldProof.js";
import type { DistrictArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import {
  DISTRICT_CATEGORIES,
  GRAND_TOTAL_CELL_ID,
  buildDistrictLedgerRows,
  deriveStageFromState,
  liveStageByEvent,
  openDistrictLedgerCell,
  openPlayoffBounds,
  pointMassDistribution,
  rowCountedPoints,
  securedBeyondPosted,
  tierEvents,
  type DistrictCategory,
  type DistrictCellKind,
  type DistrictEventDistributions,
  type DistrictEventStage,
  type DistrictLedgerCell,
  type DistrictLedgerEventRow,
  type DistrictLedgerGaps,
  type DistrictLedgerTeam,
  type DistrictPointDistribution,
  type DistrictStageFinality,
  type SettledPlayoffs,
} from "./districtLedgerRows.js";

type DistrictTeam = DistrictArtifact["teams"][number];

/** The two rows every team carries, in table order. */
export const CHAMP_LEDGER_ROWS = ["district", "dcmp"] as const;

export type ChampLedgerRowKind = (typeof CHAMP_LEDGER_ROWS)[number];

/**
 * A champ cell's drawer id. Never matches a `districtCellId`, so a `?drawerCell=`
 * resolves on only one of the two tabs.
 */
export function champCellId(row: ChampLedgerRowKind, cell: DistrictCellKind): string {
  return `${row}-row:${cell}`;
}

/** Whether a team is in the DCMP field at this position. */
export type ChampFieldMembership = "in" | "out" | "open";

/**
 * One rendered champ cell. The three extra kinds:
 * - `notInField`: an em dash.
 * - `notYetPriced`: no DCMP distribution exists, so nothing was predicted.
 * - `outOfRange`: outside the simulated Locked plus In range field.
 * `unavailable` still means a prediction was tried and refused.
 */
export type ChampLedgerCell =
  | DistrictLedgerCell
  | { readonly id: string; readonly cell: DistrictCellKind; readonly kind: "notInField" }
  | { readonly id: string; readonly cell: DistrictCellKind; readonly kind: "notYetPriced" }
  | { readonly id: string; readonly cell: DistrictCellKind; readonly kind: "outOfRange" };

/**
 * The simulated DCMP field before any championship has started, built by
 * `dcmpSimulatedField`. The Locked out set rides every arm so dashes render at
 * once.
 */
export type SimulatedDcmpField =
  | { readonly status: "pending"; readonly lockedOut: ReadonlySet<string> }
  | { readonly status: "refused"; readonly lockedOut: ReadonlySet<string> }
  | {
      readonly status: "ready";
      readonly roster: readonly string[];
      readonly outOfRange: ReadonlySet<string>;
      readonly lockedOut: ReadonlySet<string>;
    };

/** The Worker bake of the simulated championship. */
export type SimulatedDcmpBake =
  | { readonly status: "pending" }
  | { readonly status: "unavailable" }
  | { readonly status: "ready"; readonly distributions: DistrictEventDistributions };

/** The field and its bake. */
export interface SimulatedDcmpPricing {
  readonly field: SimulatedDcmpField;
  readonly bake: SimulatedDcmpBake;
}

/** One team's reading under the simulated field. */
type SimulatedDcmpReading =
  | { readonly kind: "lockedOut" }
  | { readonly kind: "outOfRange" }
  | { readonly kind: "pending" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "baked"; readonly record: Readonly<Record<DistrictCellKind, DistrictPointDistribution | undefined>> };

function simulatedDcmpReading(pricing: SimulatedDcmpPricing, teamKey: string): SimulatedDcmpReading {
  const { field, bake } = pricing;
  if (field.lockedOut.has(teamKey)) return { kind: "lockedOut" };
  if (field.status === "pending") return { kind: "pending" };
  if (field.status === "refused") return { kind: "unavailable" };
  if (field.outOfRange.has(teamKey)) return { kind: "outOfRange" };
  if (!field.roster.includes(teamKey)) return { kind: "unavailable" };
  if (bake.status === "pending") return { kind: "pending" };
  if (bake.status === "unavailable") return { kind: "unavailable" };
  const record = bake.distributions.byTeam.get(teamKey);
  return record === undefined ? { kind: "unavailable" } : { kind: "baked", record };
}

/** One event behind a row: what the row's small line and the status module read. */
export interface ChampLedgerSource {
  readonly eventKey: string;
  readonly eventName: string;
  readonly week: number | null;
  readonly stage: DistrictEventStage;
  /** The pass row's `settledElim`, present only where it has one. */
  readonly settledElim?: SettledPlayoffs;
  /** The pass row's `securedElim`, likewise. */
  readonly securedElim?: number;
}

/** One pass row as a source. Undefined fields are left out. */
function sourceOf(row: DistrictLedgerEventRow): ChampLedgerSource {
  return {
    eventKey: row.eventKey,
    eventName: row.eventName,
    week: row.week,
    stage: row.stage,
    ...(row.settledElim === undefined ? {} : { settledElim: row.settledElim }),
    ...(row.securedElim === undefined ? {} : { securedElim: row.securedElim }),
  };
}

/** One of a team's two rows: its four category cells, its subtotal and the events behind it. */
export interface ChampLedgerRow {
  readonly kind: ChampLedgerRowKind;
  readonly cells: readonly ChampLedgerCell[];
  readonly subtotal: ChampLedgerCell;
  readonly sources: readonly ChampLedgerSource[];
  /** True on a DCMP row priced from the field rank estimate: category cells read "not yet priced" and only the Subtotal is open. */
  readonly estimated: boolean;
  /**
   * What the lock math counts for this row at the position. Display only: the
   * least the Subtotal may print. A finals key adds no Playoffs floor, matching
   * `champLedgerStatus.ts`, so a Subtotal is never held above what the lock math
   * counts. Optional only for hand built rows.
   */
  readonly countedAtPosition?: number;
}

/** One team's DCMP part, as the champ run draws it. */
export interface ChampDcmpPart {
  readonly distribution: DistrictPointDistribution;
  /** 1 for a team in the field, else the supplied chance. */
  readonly fieldChance: number;
  /** The chance of being on the DCMP winning alliance. */
  readonly winChance: number;
}

/** One team's walk forward DCMP estimate. */
export interface ChampDcmpEstimate {
  readonly distribution: DistrictPointDistribution;
  readonly winChance: number;
}

/** One event at one tier. */
export interface ChampTierEvent {
  readonly eventKey: string;
  readonly eventName: string;
  readonly week: number | null;
  readonly tier: DistrictTier;
}

/** Every event the champ tab reads, both tiers, in first seen order. The tab and the backtest share it. */
export function champTierEvents(artifact: DistrictArtifact): ChampTierEvent[] {
  const byKey = new Map<string, ChampTierEvent>();
  for (const tier of ["district", "dcmp"] as const) {
    for (const team of artifact.teams) {
      for (const entry of tierEvents(team, tier)) {
        if (byKey.has(entry.eventKey)) continue;
        byKey.set(entry.eventKey, { eventKey: entry.eventKey, eventName: entry.eventName, week: entry.week, tier });
      }
    }
  }
  return [...byKey.values()];
}

/** One team's champ ledger entry. */
export interface ChampLedgerTeam {
  readonly teamKey: string;
  readonly teamNumber: number;
  readonly nickname: string;
  /** Exactly two rows, always `["district", "dcmp"]` in that order. */
  readonly rows: readonly ChampLedgerRow[];
  readonly districtRow: ChampLedgerRow;
  readonly dcmpRow: ChampLedgerRow;
  readonly membership: ChampFieldMembership;
  /** Set only for `"open"` membership. `undefined` where the run did not rank the team. */
  readonly fieldChance: number | undefined;
  /** Never one of the champ only kinds: it is a number, a prediction or a refusal. */
  readonly grandTotal: DistrictLedgerCell;
  /** True when the grand total is district only (no DCMP distribution, or outside the simulated field). */
  readonly grandTotalIsDistrictOnly: boolean;
  /** The continuous median of the predicted grand total, or the earned all-tier total for a team with no open category. */
  readonly projection: number;
  readonly hasOpenCategory: boolean;
  /** 1-based index in the sorted order: the `#` in the Team cell, and what the In range rank rule reads. */
  readonly position: number;
  readonly rookieBonus: number;
  /** The artifact's own `pointTotal`: the earned all-tier total at the end of the artifact. */
  readonly earnedAllTierTotal: number;
  /**
   * The earned total at the position, printed in the Team cell and used as the
   * first sort tie break. Rewound, it subtracts every category not final there,
   * so no later DCMP points show. It also adds the Playoffs floor the lock math
   * counts, so it matches `champLedgerStatus.ts`. A finals key, and the
   * championship rows of a team outside the field, add nothing.
   */
  readonly earnedAtPosition: number;
  /** The district subtotal plus rookie bonus and adjustments, as the champ run draws it. */
  readonly districtPart: DistrictPointDistribution | undefined;
  /** The DCMP part drawn beside it. `undefined` for a team out of the field or district only. */
  readonly dcmpPart: ChampDcmpPart | undefined;
  /**
   * True when the team has no row at a field fixing key and the field is still
   * open for such a team. Read only by the status module, for the ceiling.
   *
   * Not the same as `membership`: a team whose only championship row is at the
   * finals key (an award given there) had no row at all before that award, and
   * the ceiling must not read the future. Absent, the status module uses "not
   * out and no championship source".
   */
  readonly fieldRowOpen?: boolean;
}

/** One row's part of the grand total, for the grand total drawer. */
export interface ChampContribution {
  readonly row: ChampLedgerRowKind;
  readonly earned: number | undefined;
  readonly open: PointPercentiles | undefined;
  /** The DCMP row's field chance; `undefined` where the field is settled. */
  readonly fieldChance: number | undefined;
  /** True where the row was never priced, so the list does not call it settled. */
  readonly notYetPriced: boolean;
}

/** The gaps of both passes, plus this tab's own. */
export interface ChampLedgerGaps extends DistrictLedgerGaps {
  /**
   * Open teams with no field chance yet. Their DCMP row is folded in at a chance
   * of one: a silent zero would erase a bubble team's DCMP points.
   */
  readonly teamsWithoutFieldChance: readonly string[];
  /**
   * Teams whose total is district only because no DCMP distribution exists. While
   * non empty the champ advancement chance is suppressed, since it would rank a
   * different quantity. Teams outside the simulated field are not listed: their
   * total is priced.
   */
  readonly teamsWithDistrictOnlyGrandTotal: readonly string[];
}

export interface ChampLedgerRowsResult {
  readonly teams: readonly ChampLedgerTeam[];
  readonly gaps: ChampLedgerGaps;
  /** The first dcmp event key in sort order, for the chance run's signature. Others use `dcmpEventKeys`. */
  readonly dcmpEventKey: string | undefined;
  /** Every dcmp event key, sorted. 2026 California has two. */
  readonly dcmpEventKeys: readonly string[];
  /**
   * False only at the live position while a field fixing key has started and the
   * field is not proven. Pass it to `computeChampLedgerStatuses`: absent reads true.
   */
  readonly fieldProven: boolean;
}

/**
 * Every dcmp event key on the artifact, sorted. A district can have two
 * championships (2026 California), so never read only the first: the second's
 * award winners would stay in the points pool.
 */
export function dcmpEventKeysFor(artifact: DistrictArtifact): string[] {
  const keys = new Set<string>();
  for (const team of artifact.teams) for (const entry of tierEvents(team, "dcmp")) keys.add(entry.eventKey);
  return [...keys].sort();
}

// The keys whose start fixes the field: all but a divisioned championship's finals key.
export { fieldFixingDcmpKeys };

/** The field proof at Now, from the artifact alone. */
export function champFieldProofAtNow(artifact: DistrictArtifact, startedDcmpEventKeys: ReadonlySet<string>, nowYear: number): DcmpFieldProof {
  const awardsFinalKeys = new Set<string>();
  for (const [eventKey, final] of liveStageByEvent(artifact, ["dcmp"])) if (final.award) awardsFinalKeys.add(eventKey);
  return dcmpFieldProof({
    teams: artifact.teams,
    dcmpSlots: artifact.dcmpSlots,
    season: artifact.year,
    nowYear,
    startedKeys: startedDcmpEventKeys,
    awardsFinalKeys,
  });
}

/**
 * Whether this team's field question is settled at the position. A team with a
 * dcmp row reads its own first key. A team with no row is out once every field
 * fixing key has started and the field is proven. The finals key is not waited
 * for: finals admit nobody new, and waiting would leave a rowless team a whole
 * hypothetical DCMP it cannot earn.
 *
 * Known blind spot: a team registered but earning no points has no row. A
 * consuming award could still take a slot for it; the joint proof keeps such a
 * team in its pool, and `champLedgerStatus.test.ts` asserts that.
 */
export function dcmpStartedForTeam(team: DistrictTeam, startedDcmpEventKeys: ReadonlySet<string>, dcmpEventKeys: readonly string[], fieldProven = true): boolean {
  const own = tierEvents(team, "dcmp")[0]?.eventKey;
  if (own !== undefined) return startedDcmpEventKeys.has(own);
  return fieldSettledForRowlessTeam(startedDcmpEventKeys, dcmpEventKeys, fieldProven);
}

/** The rule for a team with no championship row. Shared with `ChampLedgerTeam.fieldRowOpen`. */
export function fieldSettledForRowlessTeam(startedDcmpEventKeys: ReadonlySet<string>, dcmpEventKeys: readonly string[], fieldProven = true): boolean {
  if (!fieldProven) return false;
  const fieldFixing = fieldFixingDcmpKeys(dcmpEventKeys);
  return fieldFixing.length > 0 && fieldFixing.every((key) => startedDcmpEventKeys.has(key));
}

/**
 * Whether the table (only the table) omits a team once the DCMP is the selected
 * event: it has no dcmp row. Pass `dcmpSelected` as false while the field is not
 * proven, since the team's event may not be posted yet.
 */
export function champTeamHiddenAtDcmp(team: Pick<ChampLedgerTeam, "dcmpRow">, dcmpSelected: boolean): boolean {
  return dcmpSelected && team.dcmpRow.sources.length === 0;
}

/**
 * Whether a team is in the DCMP field at a position:
 * - DCMP started: in only with a dcmp row or registration.
 * - Not started, live: a registration means invited, so in. No row is still open,
 *   because registrations arrive in batches.
 * - Not started, rewound: open, since a registration is future knowledge there.
 *   A district Locked team still reads chance 1 elsewhere.
 */
export function champFieldMembership(team: DistrictTeam, dcmpStarted: boolean, atLivePosition = false): ChampFieldMembership {
  const registered = tierEvents(team, "dcmp").length > 0;
  if (dcmpStarted) return registered ? "in" : "out";
  if (atLivePosition && registered) return "in";
  return "open";
}

/**
 * `chance * total + (1 - chance) * pointMass(0)`. The certain cases return early
 * so a settled field never picks up rounding error.
 */
export function mixFieldMembership(total: DistrictPointDistribution, chance: number): DistrictPointDistribution {
  if (!Number.isFinite(chance) || chance >= 1) return total;
  if (chance <= 0) return pointMassDistribution(0);
  const counts = new Float64Array(Math.max(total.counts.length, 1));
  for (let i = 0; i < total.counts.length; i++) counts[i] = (chance * (total.counts[i] ?? 0)) / total.denominator;
  counts[0]! += 1 - chance;
  return { counts, denominator: 1 };
}

export interface BuildChampLedgerRowsOptions {
  readonly artifact: DistrictArtifact;
  /** Both tiers. */
  readonly distributions: ReadonlyMap<string, DistrictEventDistributions>;
  /** The stage at the position. Absent falls back to each row's `state` block. */
  readonly stageByEvent?: ReadonlyMap<string, DistrictStageFinality>;
  /** What has happened on the field, used only to tell whether selection is over. */
  readonly fieldStageByEvent?: ReadonlyMap<string, DistrictStageFinality>;
  readonly unavailableEvents?: readonly { readonly eventKey: string; readonly name: string }[];
  readonly gaps?: Partial<DistrictLedgerGaps>;
  /** Field chances for `"open"` teams. A missing team is listed in the gaps and folded at one. */
  readonly fieldChanceByTeam?: ReadonlyMap<string, number>;
  /** Whether every championship has started. `startedDcmpEventKeys` wins where supplied. */
  readonly dcmpStarted?: boolean;
  /** The dcmp keys started at this position, so a rewind reopens the field. */
  readonly startedDcmpEventKeys?: ReadonlySet<string>;
  /** Absent reads false: a rewound position treats a registration as future knowledge. */
  readonly atLivePosition?: boolean;
  /** The estimate for teams whose field is not a fact or whose championship is unpriced. See `buildDcmpRow`. */
  readonly dcmpEstimateByTeam?: ReadonlyMap<string, ChampDcmpEstimate>;
  /**
   * The simulated DCMP, supplied only before any championship has started. A team
   * registered at the live position reads it only where its own row is unpriced.
   */
  readonly simulatedDcmp?: SimulatedDcmpPricing;
  /** The tab's pending condition, passed to both passes. */
  readonly distributionsPending?: boolean;
  /** See `ChampLedgerRowsResult.fieldProven`. Derived when absent. */
  readonly fieldProven?: boolean;
  /** For the field proof's season over test. Defaults to the clock. */
  readonly nowYear?: number;
}

/**
 * Folds the two passes into two rows and a grand total per team. Sorted by median
 * projection, then earned total, then team number; `position` is what the In
 * range rank rule reads.
 */
export function buildChampLedgerRows(options: BuildChampLedgerRowsOptions): ChampLedgerRowsResult {
  const { artifact, distributions, stageByEvent, unavailableEvents = [], fieldChanceByTeam } = options;
  const season = artifact.year;
  const districtCeilings = maxEventPoints(season, "district");
  const dcmpCeilings = maxEventPoints(season, "dcmp");
  const districtEventTotalCeiling =
    districtCeilings.qual + districtCeilings.alliance + districtCeilings.elim + districtCeilings.award;
  const dcmpEventTotalCeiling = dcmpCeilings.qual + dcmpCeilings.alliance + dcmpCeilings.elim + dcmpCeilings.award;

  const dcmpEventKeys = dcmpEventKeysFor(artifact);
  const dcmpEventKey = dcmpEventKeys[0];
  // Field fixing keys are a team's own championship, not divisioned finals.
  const fieldFixingKeys: ReadonlySet<string> = new Set(fieldFixingDcmpKeys(dcmpEventKeys));
  const startedDcmpEventKeys: ReadonlySet<string> =
    options.startedDcmpEventKeys ??
    (options.dcmpStarted === undefined ? startedDcmpEventKeysAtNow(artifact) : options.dcmpStarted ? new Set(dcmpEventKeys) : new Set<string>());
  // False only live, with a field fixing key started and the field unproven.
  const fieldProven =
    options.fieldProven ??
    ((options.atLivePosition ?? false) ? !champFieldProofAtNow(artifact, startedDcmpEventKeys, options.nowYear ?? new Date().getUTCFullYear()).unprovenAfterStart : true);

  const passOptions = {
    artifact,
    distributions,
    ...(stageByEvent === undefined ? {} : { stageByEvent }),
    ...(options.fieldStageByEvent === undefined ? {} : { fieldStageByEvent: options.fieldStageByEvent }),
    unavailableEvents,
    ...(options.gaps === undefined ? {} : { gaps: options.gaps }),
    // Both passes read the one pending condition.
    ...(options.distributionsPending === undefined ? {} : { distributionsPending: options.distributionsPending }),
  };
  const districtPass = buildDistrictLedgerRows({ ...passOptions, tier: "district" });
  const dcmpPass = buildDistrictLedgerRows({ ...passOptions, tier: "dcmp" });

  const districtByTeam = new Map(districtPass.teams.map((team) => [team.teamKey, team] as const));
  const dcmpByTeam = new Map(dcmpPass.teams.map((team) => [team.teamKey, team] as const));
  const sourceByKey = new Map(artifact.teams.map((team) => [team.teamKey, team] as const));

  const teamsWithoutFieldChance = new Set<string>();
  const teamsWithDistrictOnlyGrandTotal = new Set<string>();
  const teamsWithUnavailableGrandTotal = new Set([
    ...districtPass.gaps.teamsWithUnavailableGrandTotal,
    ...dcmpPass.gaps.teamsWithUnavailableGrandTotal,
  ]);

  const built: ChampLedgerTeam[] = [];
  // Same started set and flag as membership.
  const rowlessFieldSettled = fieldSettledForRowlessTeam(startedDcmpEventKeys, dcmpEventKeys, fieldProven);

  for (const team of artifact.teams) {
    const districtEntry = districtByTeam.get(team.teamKey);
    const dcmpEntry = dcmpByTeam.get(team.teamKey);
    if (districtEntry === undefined || dcmpEntry === undefined) continue;

    const dcmpStarted = dcmpStartedForTeam(team, startedDcmpEventKeys, dcmpEventKeys, fieldProven);
    const membership = champFieldMembership(team, dcmpStarted, options.atLivePosition ?? false);
    const suppliedChance = fieldChanceByTeam?.get(team.teamKey);
    if (membership === "open" && suppliedChance === undefined) teamsWithoutFieldChance.add(team.teamKey);
    const chance = membership === "in" ? 1 : membership === "out" ? 0 : (suppliedChance ?? 1);
    const fieldChance = membership === "open" ? suppliedChance : undefined;

    const districtRow: ChampLedgerRow = {
      ...foldDistrictRow(districtEntry, districtCeilings, districtEventTotalCeiling),
      countedAtPosition: districtEntry.rows.reduce((sum, row) => sum + rowCountedPoints(row), 0),
    };
    // With neither an estimate map nor a simulated DCMP, any priced championship
    // row is read. With one, only where the field is a fact.
    const fieldIsFact =
      (options.dcmpEstimateByTeam === undefined && options.simulatedDcmp === undefined) ||
      dcmpStarted ||
      ((options.atLivePosition ?? false) && membership === "in");
    // Where the field is a fact (registered, live) the bake is only a fallback:
    // Locked out, Out of range and refused would contradict the registration.
    const reading =
      options.simulatedDcmp !== undefined && !dcmpStarted ? simulatedDcmpReading(options.simulatedDcmp, team.teamKey) : undefined;
    const simulated = fieldIsFact ? (reading?.kind === "baked" || reading?.kind === "pending" ? reading : undefined) : reading;
    const { row: dcmpBuilt, winChance, outsideSimulatedField, finalsOpen } = buildDcmpRow(
      dcmpEntry,
      membership,
      dcmpEventTotalCeiling,
      fieldIsFact,
      options.dcmpEstimateByTeam?.get(team.teamKey),
      dcmpCeilings,
      simulated,
      fieldFixingKeys
    );
    const dcmpRow: ChampLedgerRow = {
      ...dcmpBuilt,
      // A finals key is read without its Playoffs floor, as the status floor does.
      countedAtPosition:
        membership === "out"
          ? 0
          : dcmpEntry.rows.reduce((sum, row) => sum + rowCountedPoints(fieldFixingKeys.has(row.eventKey) ? row : { stage: row.stage, earned: row.earned }), 0),
    };

    // Never priced: fall back to the district only total and say so.
    const unpriced = dcmpRow.subtotal.kind === "notYetPriced";
    if (unpriced) teamsWithDistrictOnlyGrandTotal.add(team.teamKey);
    // Outside the simulated field: priced at zero, so the champ run is not suppressed.
    const districtOnly = unpriced || outsideSimulatedField;

    const districtOpen = rowHasOpenCell(districtRow);
    // An open DCMP Subtotal counts: an estimated row has no open category cell.
    // Open finals count too, or the total would settle while finals can still pay.
    const dcmpOpen = rowHasOpenCell(dcmpRow) || dcmpRow.subtotal.kind === "open" || finalsOpen;
    const hasOpenCategory = districtOpen || dcmpOpen || (!districtOnly && membership === "open" && chance < 1);

    const shift = Math.max(0, Math.round(team.rookieBonus)) + Math.max(0, Math.round(team.adjustments));
    const grandCeiling =
      districtEventTotalCeiling * Math.max(districtRow.sources.length, 1) + (districtOnly ? 0 : dcmpEventTotalCeiling) + shift;

    let grandTotal: DistrictLedgerCell;
    let projection: number;
    const districtPart = distributionOf(districtRow.subtotal);
    const dcmpPart = districtOnly
      ? undefined
      : membership === "out"
        ? pointMassDistribution(0)
        : distributionOf(dcmpRow.subtotal);
    const earnedAll = team.pointTotal;
    // The header holds each Playoffs category at its floor: the open floor, or if
    // final the larger of TBA's number and the secured minimum. Finals keys and
    // teams outside the field add nothing, as in `champLedgerStatus.ts`.
    const playoffHeld = (rows: readonly DistrictLedgerEventRow[], wholeCeiling: number, isDcmp: boolean): number => {
      if (isDcmp && membership === "out") return 0;
      let held = 0;
      for (const row of rows) {
        const finals = isDcmp && !fieldFixingKeys.has(row.eventKey);
        if (finals) continue;
        if (row.stage.final.elim) {
          held += securedBeyondPosted(row);
          continue;
        }
        const posted = stageByEvent === undefined && row.earned !== undefined ? row.earned.elim : 0;
        held += Math.max(0, openPlayoffBounds(row, wholeCeiling).floor - posted);
      }
      return held;
    };
    const earnedAtPosition =
      earnedAtPositionOf(team, stageByEvent) + playoffHeld(districtEntry.rows, districtCeilings.elim, false) + playoffHeld(dcmpEntry.rows, dcmpCeilings.elim, true);

    // Drawn separately so the winner and DCMP points come from one draw.
    let districtRunPart: DistrictPointDistribution | undefined;
    if (districtPart !== undefined) {
      try {
        districtRunPart = { counts: convolveDistrictGrandTotal([districtPart], Math.round(team.rookieBonus), Math.round(team.adjustments)), denominator: 1 };
      } catch {
        districtRunPart = undefined;
      }
    }
    const dcmpRunPart: ChampDcmpPart | undefined =
      dcmpPart === undefined || membership === "out" ? undefined : { distribution: dcmpPart, fieldChance: chance, winChance };

    if (districtPart === undefined || (!districtOnly && dcmpPart === undefined)) {
      // Pending only when every missing part is still arriving.
      const missingSubtotals: ChampLedgerCell[] = [];
      if (districtPart === undefined) missingSubtotals.push(districtRow.subtotal);
      if (!districtOnly && dcmpPart === undefined) missingSubtotals.push(dcmpRow.subtotal);
      const pending = missingSubtotals.every((cell) => cell.kind === "unavailable" && cell.pending === true);
      grandTotal = pending
        ? { id: GRAND_TOTAL_CELL_ID, cell: "grandTotal", kind: "unavailable", pending: true }
        : { id: GRAND_TOTAL_CELL_ID, cell: "grandTotal", kind: "unavailable" };
      projection = earnedAtPosition;
      teamsWithUnavailableGrandTotal.add(team.teamKey);
    } else {
      try {
        const parts = dcmpPart === undefined ? [districtPart] : [districtPart, mixFieldMembership(dcmpPart, chance)];
        const counts = convolveDistrictGrandTotal(parts, Math.round(team.rookieBonus), Math.round(team.adjustments));
        const distribution: DistrictPointDistribution = { counts, denominator: 1 };
        if (hasOpenCategory) {
          grandTotal = openDistrictLedgerCell(GRAND_TOTAL_CELL_ID, "grandTotal", distribution, grandCeiling);
          projection = pointQuantile(counts, 0.5, 1);
        } else {
          // A point mass; skip the quantile.
          const earned =
            earnedOf(districtRow.subtotal) + (districtOnly || membership === "out" ? 0 : earnedOf(dcmpRow.subtotal)) + shift;
          grandTotal = { id: GRAND_TOTAL_CELL_ID, cell: "grandTotal", kind: "final", earned };
          projection = earned;
        }
      } catch {
        // Degrade per team, not per table.
        grandTotal = { id: GRAND_TOTAL_CELL_ID, cell: "grandTotal", kind: "unavailable" };
        projection = earnedAtPosition;
        teamsWithUnavailableGrandTotal.add(team.teamKey);
      }
    }

    built.push({
      teamKey: team.teamKey,
      teamNumber: districtEntry.teamNumber,
      nickname: districtEntry.nickname,
      rows: [districtRow, dcmpRow],
      districtRow,
      dcmpRow,
      membership,
      fieldChance,
      grandTotal,
      grandTotalIsDistrictOnly: districtOnly && grandTotal.kind !== "unavailable",
      projection,
      hasOpenCategory,
      position: 0,
      rookieBonus: districtEntry.rookieBonus,
      earnedAllTierTotal: earnedAll,
      earnedAtPosition,
      districtPart: districtRunPart,
      dcmpPart: dcmpRunPart,
      fieldRowOpen: !rowlessFieldSettled && !tierEvents(team, "dcmp").some((entry) => fieldFixingKeys.has(entry.eventKey)),
    });
  }

  built.sort((a, b) => {
    if (a.projection !== b.projection) return b.projection - a.projection;
    if (a.earnedAtPosition !== b.earnedAtPosition) return b.earnedAtPosition - a.earnedAtPosition;
    return a.teamNumber - b.teamNumber;
  });

  const teams = built.map((team, index) => ({ ...team, position: index + 1 }));

  return {
    teams,
    dcmpEventKey,
    dcmpEventKeys,
    fieldProven,
    gaps: {
      ...unionGaps(districtPass.gaps, dcmpPass.gaps),
      teamsWithUnavailableGrandTotal: [...teamsWithUnavailableGrandTotal].sort(),
      teamsWithoutFieldChance: [...teamsWithoutFieldChance].sort(),
      teamsWithDistrictOnlyGrandTotal: [...teamsWithDistrictOnlyGrandTotal].sort(),
    },
  };
}

/** `pointTotal` at Now; rewound, minus each category not final at the position, both tiers. */
export function earnedAtPositionOf(team: DistrictArtifact["teams"][number], stageByEvent: ReadonlyMap<string, DistrictStageFinality> | undefined): number {
  let earned = team.pointTotal;
  if (stageByEvent === undefined) return earned;
  for (const tier of ["district", "dcmp"] as const) {
    for (const entry of tierEvents(team, tier)) {
      if (entry.earned === undefined) continue;
      const final = stageByEvent.get(entry.eventKey) ?? deriveStageFromState(entry.state).final;
      for (const category of DISTRICT_CATEGORIES) if (!final[category]) earned -= entry.earned[category];
    }
  }
  return earned;
}

/** The grand total drawer's two rows, read from the same subtotal cells the table renders. */
export function champContributions(team: ChampLedgerTeam): readonly ChampContribution[] {
  return CHAMP_LEDGER_ROWS.map((kind) => {
    const row = kind === "district" ? team.districtRow : team.dcmpRow;
    const distribution = row.subtotal.kind === "open" ? row.subtotal.distribution : undefined;
    return {
      row: kind,
      earned: row.subtotal.kind === "final" ? row.subtotal.earned : undefined,
      open: distribution === undefined ? undefined : pointPercentiles(distribution.counts, distribution.denominator),
      fieldChance: kind === "dcmp" ? team.fieldChance : undefined,
      notYetPriced: row.subtotal.kind === "notYetPriced",
    };
  });
}

// ---------------------------------------------------------------------------
// The fold
/**
 * The District points row: district events summed per category. A category is
 * grey only when final at every event; otherwise it is the convolution of the
 * parts. One unbuildable part makes the sum unavailable.
 */
function foldDistrictRow(
  entry: DistrictLedgerTeam,
  ceilings: ReturnType<typeof maxEventPoints>,
  eventTotalCeiling: number
): ChampLedgerRow {
  const eventCount = Math.max(entry.rows.length, 1);
  const categoryCeiling: Readonly<Record<DistrictCategory, number>> = {
    qual: ceilings.qual,
    alliance: ceilings.alliance,
    elim: ceilings.elim,
    award: ceilings.award,
  };

  const cells = DISTRICT_CATEGORIES.map((category, index) =>
    foldCells(
      champCellId("district", category),
      category,
      entry.rows.map((row) => row.cells[index]),
      categoryCeiling[category] * eventCount
    )
  );

  const subtotal = foldCells(
    champCellId("district", "eventTotal"),
    "eventTotal",
    entry.rows.map((row) => row.eventTotal),
    eventTotalCeiling * eventCount
  );

  return {
    kind: "district",
    cells,
    subtotal,
    sources: entry.rows.map(sourceOf),
    estimated: false,
  };
}

/** One category's sum across events. Zero events is a grey zero: a settled fact. */
function foldCells(
  id: string,
  cell: DistrictCellKind,
  parts: readonly (DistrictLedgerCell | undefined)[],
  ceiling: number
): ChampLedgerCell {
  // One plainly unavailable part wins; otherwise any pending part makes it pending.
  let anyPending = false;
  for (const part of parts) {
    if (part === undefined || (part.kind === "unavailable" && part.pending !== true)) return { id, cell, kind: "unavailable" };
    if (part.kind === "unavailable") anyPending = true;
  }
  if (anyPending) return { id, cell, kind: "unavailable", pending: true };

  const distributions: DistrictPointDistribution[] = [];
  let earned = 0;
  let everyPartFinal = true;
  // A final sum is "up to" when any part is.
  let anyUpTo = false;
  for (const part of parts) {
    if (part === undefined || part.kind === "unavailable") return { id, cell, kind: "unavailable" };
    if (part.kind === "final") {
      earned += part.earned;
      if (part.upTo === true) anyUpTo = true;
      distributions.push(pointMassDistribution(part.earned));
      continue;
    }
    everyPartFinal = false;
    distributions.push(part.distribution);
  }
  if (everyPartFinal) return anyUpTo ? { id, cell, kind: "final", earned, upTo: true } : { id, cell, kind: "final", earned };
  try {
    const counts = convolveDistrictGrandTotal(distributions, 0, 0);
    return openDistrictLedgerCell(id, cell, { counts, denominator: 1 }, ceiling);
  } catch {
    return { id, cell, kind: "unavailable" };
  }
}

/**
 * The DCMP row and the team's winning alliance chance. In priority order:
 * 1. Out of the field: em dash.
 * 2. The field is a fact and the own row is priced: that row. At a divisioned
 *    championship read the field fixing (division) row, not simply the first:
 *    the pass can sort the finals row first. Finals cells that are final are
 *    added on; unfinished finals add nothing. The win chance is the primary
 *    row's, read before any addition.
 * 3. A simulated DCMP is supplied: the team's reading from it.
 * 4. An estimate is supplied: only the Subtotal is open, `estimated` true.
 * 5. Otherwise `notYetPriced`.
 */
function buildDcmpRow(
  entry: DistrictLedgerTeam,
  membership: ChampFieldMembership,
  eventTotalCeiling: number,
  fieldIsFact: boolean,
  estimate: ChampDcmpEstimate | undefined,
  ceilings: ReturnType<typeof maxEventPoints>,
  simulated: SimulatedDcmpReading | undefined,
  fieldFixingKeys: ReadonlySet<string>
): DcmpRowResult {
  // The primary row: the team's own championship, not the finals.
  const row = entry.rows.find((candidate) => fieldFixingKeys.has(candidate.eventKey)) ?? entry.rows[0];
  const finalsRows = row === undefined ? [] : entry.rows.filter((candidate) => candidate !== row && !fieldFixingKeys.has(candidate.eventKey));
  // Every pass row is a source, in pass order. Do not reorder: the status module
  // reads the first element.
  const sources: ChampLedgerSource[] = entry.rows.map(sourceOf);

  const wholeRow = (
    kind: "notInField" | "notYetPriced" | "outOfRange",
    outsideSimulatedField = false
  ): DcmpRowResult => ({
    row: {
      kind: "dcmp",
      cells: DISTRICT_CATEGORIES.map((category) => ({ id: champCellId("dcmp", category), cell: category, kind })),
      subtotal: { id: champCellId("dcmp", "eventTotal"), cell: "eventTotal", kind },
      sources,
      estimated: false,
    },
    winChance: 0,
    outsideSimulatedField,
    finalsOpen: false,
  });

  const unavailableRow = (pending: boolean): DcmpRowResult => {
    const cell = (id: string, kind: DistrictCellKind): ChampLedgerCell =>
      pending ? { id, cell: kind, kind: "unavailable", pending: true } : { id, cell: kind, kind: "unavailable" };
    return {
      row: {
        kind: "dcmp",
        cells: DISTRICT_CATEGORIES.map((category) => cell(champCellId("dcmp", category), category)),
        subtotal: cell(champCellId("dcmp", "eventTotal"), "eventTotal"),
        sources,
        estimated: false,
      },
      winChance: 0,
      outsideSimulatedField: false,
      finalsOpen: false,
    };
  };

  if (membership === "out") return wholeRow("notInField");

  if (fieldIsFact && row !== undefined) {
    const ownSubtotal = reId(row.eventTotal, champCellId("dcmp", "eventTotal"), "eventTotal", eventTotalCeiling);
    // An unavailable Subtotal means nothing was priced; fall through.
    if (ownSubtotal.kind !== "unavailable") {
      const elimIndex = DISTRICT_CATEGORIES.indexOf("elim");
      // Finals points already earned, added per category.
      let addedTotal = 0;
      let anyAdded = false;
      const cells = DISTRICT_CATEGORIES.map((category, index) => {
        const own = reId(row.cells[index], champCellId("dcmp", category), category);
        const added = finalsEarned(finalsRows.map((finals) => finals.cells[index]));
        if (added === undefined) return own;
        anyAdded = true;
        addedTotal += added;
        return withFinalsAdded(own, added, ceilings[category] + added);
      });
      return {
        row: {
          kind: "dcmp",
          cells,
          subtotal: anyAdded ? withFinalsAdded(ownSubtotal, addedTotal, eventTotalCeiling + addedTotal) : ownSubtotal,
          sources,
          estimated: false,
        },
        // Read before any addition.
        winChance: winChanceOf(row.cells[elimIndex], ceilings.elim),
        outsideSimulatedField: false,
        finalsOpen: finalsRows.some((finals) => finals.eventTotal.kind !== "final" || finals.cells.some((cell) => cell.kind !== "final")),
      };
    }
  }

  if (simulated !== undefined) {
    switch (simulated.kind) {
      case "lockedOut":
        return wholeRow("notInField", true);
      case "outOfRange":
        return wholeRow("outOfRange", true);
      case "pending":
        return unavailableRow(true);
      case "unavailable":
        return unavailableRow(false);
      case "baked": {
        const { record } = simulated;
        const total = record.eventTotal;
        if (total === undefined || DISTRICT_CATEGORIES.some((category) => record[category] === undefined)) return unavailableRow(false);
        const cells = DISTRICT_CATEGORIES.map((category) =>
          openDistrictLedgerCell(champCellId("dcmp", category), category, record[category]!, ceilings[category])
        );
        return {
          row: {
            kind: "dcmp",
            cells,
            subtotal: openDistrictLedgerCell(champCellId("dcmp", "eventTotal"), "eventTotal", total, eventTotalCeiling),
            sources,
            estimated: false,
          },
          winChance: winChanceOf(cells[DISTRICT_CATEGORIES.indexOf("elim")], ceilings.elim),
          outsideSimulatedField: false,
          finalsOpen: false,
        };
      }
    }
  }

  if (estimate !== undefined) {
    return {
      row: {
        kind: "dcmp",
        cells: DISTRICT_CATEGORIES.map((category) => ({ id: champCellId("dcmp", category), cell: category, kind: "notYetPriced" as const })),
        subtotal: openDistrictLedgerCell(champCellId("dcmp", "eventTotal"), "eventTotal", estimate.distribution, eventTotalCeiling),
        sources,
        estimated: true,
      },
      winChance: estimate.winChance,
      outsideSimulatedField: false,
      finalsOpen: false,
    };
  }

  return wholeRow("notYetPriced");
}

/** `finalsOpen` is set only in case 2. */
interface DcmpRowResult {
  readonly row: ChampLedgerRow;
  readonly winChance: number;
  readonly outsideSimulatedField: boolean;
  readonly finalsOpen: boolean;
}

/** The sum of `earned` over final cells, or `undefined` where none is. */
function finalsEarned(cells: readonly (DistrictLedgerCell | undefined)[]): number | undefined {
  let added: number | undefined;
  for (const cell of cells) {
    if (cell?.kind === "final") added = (added ?? 0) + cell.earned;
  }
  return added;
}

/**
 * Adds earned finals points to a cell. A shifted open cell becomes a plain one
 * flagged `shiftedByFinals`.
 */
function withFinalsAdded(cell: ChampLedgerCell, added: number, ceiling: number): ChampLedgerCell {
  if (cell.kind === "final") return { ...cell, earned: cell.earned + added };
  if (cell.kind !== "open" || added <= 0) return cell;
  const shifted = foldCells(cell.id, cell.cell, [cell, { id: cell.id, cell: cell.cell, kind: "final", earned: added }], ceiling);
  return shifted.kind === "open" ? { ...shifted, shiftedByFinals: true } : shifted;
}

/** Whether a cell's drawer lists named outcomes: DCMP row only, and not a cell shifted by finals. */
export function champCellNamesOutcomes(row: ChampLedgerRowKind | undefined, cell: ChampLedgerCell): boolean {
  if (row !== "dcmp") return false;
  return !(cell.kind === "open" && cell.shiftedByFinals === true);
}

/**
 * The source the DCMP row's stage line reads: divisions first, then finals, the
 * first with an open category, else the first. `sources` itself is not reordered.
 */
export function champDcmpStageSource(sources: readonly ChampLedgerSource[]): ChampLedgerSource | undefined {
  const divisionKeys = new Set(fieldFixingDcmpKeys(sources.map((source) => source.eventKey)));
  const ordered = [
    ...sources.filter((source) => divisionKeys.has(source.eventKey)),
    ...sources.filter((source) => !divisionKeys.has(source.eventKey)),
  ];
  return ordered.find((source) => DISTRICT_CATEGORIES.some((category) => !source.stage.final[category])) ?? ordered[0];
}

/** A Playoffs cell's mass at the winner value; 0 unless open. */
function winChanceOf(elim: ChampLedgerCell | undefined, winnerElimPoints: number): number {
  if (elim?.kind !== "open") return 0;
  return Math.min(Math.max((elim.distribution.counts[winnerElimPoints] ?? 0) / elim.distribution.denominator, 0), 1);
}

/** A pass cell under the champ tab's drawer id. */
function reId(
  cell: DistrictLedgerCell | undefined,
  id: string,
  kind: DistrictCellKind,
  ceiling?: number
): ChampLedgerCell {
  if (cell === undefined) return { id, cell: kind, kind: "unavailable" };
  if (cell.kind === "open" && ceiling !== undefined) return { ...cell, id, ceiling };
  return { ...cell, id };
}

function rowHasOpenCell(row: ChampLedgerRow): boolean {
  return row.cells.some((cell) => cell.kind === "open");
}

function distributionOf(cell: ChampLedgerCell): DistrictPointDistribution | undefined {
  if (cell.kind === "final") return pointMassDistribution(cell.earned);
  if (cell.kind === "open") return cell.distribution;
  return undefined;
}

function earnedOf(cell: ChampLedgerCell): number {
  return cell.kind === "final" ? cell.earned : 0;
}

/** The dcmp keys started at Now, from their `state` blocks. */
function startedDcmpEventKeysAtNow(artifact: DistrictArtifact): Set<string> {
  const started = new Set<string>();
  for (const team of artifact.teams) {
    for (const entry of tierEvents(team, "dcmp")) {
      if (deriveStageFromState(entry.state).started) started.add(entry.eventKey);
    }
  }
  return started;
}

function unionGaps(left: DistrictLedgerGaps, right: DistrictLedgerGaps): DistrictLedgerGaps {
  const union = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])].sort();
  const events = new Map<string, string>();
  for (const entry of [...left.unavailableEvents, ...right.unavailableEvents]) events.set(entry.eventKey, entry.name);
  return {
    missingEventArtifacts: union(left.missingEventArtifacts, right.missingEventArtifacts),
    eventsWithExcludedMatches: union(left.eventsWithExcludedMatches, right.eventsWithExcludedMatches),
    teamsWithoutAwardProfile: union(left.teamsWithoutAwardProfile, right.teamsWithoutAwardProfile),
    eventsWithFallbackFieldSize: union(left.eventsWithFallbackFieldSize, right.eventsWithFallbackFieldSize),
    eventsWithPartialAllianceList: union(left.eventsWithPartialAllianceList, right.eventsWithPartialAllianceList),
    eventsWithUnresolvedElimMatches: union(left.eventsWithUnresolvedElimMatches, right.eventsWithUnresolvedElimMatches),
    eventsWithUnknownSelectionRoutes: union(left.eventsWithUnknownSelectionRoutes, right.eventsWithUnknownSelectionRoutes),
    teamsWithUnavailableGrandTotal: union(left.teamsWithUnavailableGrandTotal, right.teamsWithUnavailableGrandTotal),
    unavailableEvents: [...events.entries()].map(([eventKey, name]) => ({ eventKey, name })).sort((a, b) => a.eventKey.localeCompare(b.eventKey)),
  };
}
