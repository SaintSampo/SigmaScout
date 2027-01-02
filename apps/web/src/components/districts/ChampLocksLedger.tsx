/**
 * The Champ Locks tab (the first Championship tier): the District Locks ledger
 * with two rows per team, District points and DCMP points. Cells, chips and
 * drawer come from `LedgerParts.tsx`; do not copy them here.
 *
 * What differs:
 * - A team's place in the championship field is a fact only once the DCMP has
 *   started or TBA lists the team. Until then the DCMP cells show what it would
 *   earn if there, and the chance of being there is folded into the grand total
 *   exactly once.
 * - The artifact learns a championship key only from team rows. While some
 *   division or second championship may not be posted yet, a team with no row
 *   stays in the table (`fieldProven`).
 * - Before the championship starts, the DCMP is simulated in the Worker over the
 *   Locked, Prequalified and In range field. An estimate from past fields is
 *   used only where nothing can be simulated.
 * - Runs go in a fixed order: per event, district chance, district line, DCMP
 *   bake, champ. Each memo below reads only what is already resolved.
 * - Until the DCMP awards post, the cutoff is the simulated line: award winners
 *   take their slots first, then the line is read from the teams left. One
 *   `champRangeState` feeds both the cutoff and the chips. While anything
 *   upstream runs, the chips read Pending; a refusal reads No call, never the
 *   rank rule.
 *
 * A class list mixing `text-role-*` with a colour custom property must be a
 * plain string: `cn()` drops the role class.
 */
import { LedgerList, likelyTotalWords, listCell, type ListCell, type ListTeam } from "./LedgerList.js";
import { LocksFrame, teamGroupOf } from "./LocksChrome.js";
import { useCallback, useMemo } from "react";
import type { LocksTabLockedReport } from "./locksTabCounts.js";
import { EmptyState } from "@/components/StateViews";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { TableCell, TableRow } from "@/components/ui/table";
import type { DistrictArtifact } from "../../../../../packages/wire/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import {
  GrandTotalContent,
  LedgerCell,
  StatusBadge,
  StatusCell,
  TeamCell,
  UNAVAILABLE_CELL_CLASS,
  ledgerRangeCallChip,
  stageWordKey,
  type CellInteraction,
  type StatusPlaceholder,
} from "./LedgerParts.js";
import type { DistrictCellPricing } from "../../../../../packages/client/locks/districtLedgerOutcomes.js";
import { predictedCutoff, simulatedCutoffRange, type LedgerCutoffView } from "../../../../../packages/client/locks/predictedCutoff.js";
import { champCutoffTuning } from "../../../../../packages/core/districts/hypotheticalDcmp.js";
import {
  CHAMP_LEDGER_COLUMN_LABELS,
  CHAMP_LEDGER_DISTRICT_ONLY_LINE,
  CHAMP_LEDGER_ESTIMATED_DCMP_LINE,
  CHAMP_LEDGER_LOCKED_WINNER_LABEL,
  CHAMP_LEDGER_NOT_IN_FIELD_CELL,
  CHAMP_LEDGER_NOT_IN_FIELD_LINE,
  CHAMP_LEDGER_NOT_YET_PRICED_CELL,
  CHAMP_LEDGER_OUT_OF_RANGE_CELL,
  CHAMP_LEDGER_OUT_OF_RANGE_LINE,
  CHAMP_LEDGER_ROW_LABELS,
  CHAMP_LEDGER_TAB_LABEL,
  CHAMP_LEDGER_VERDICT_SUBTOTAL_TITLES,
  DISTRICT_LEDGER_VERDICT_CELL_TITLES,
  champLedgerDcmpStageLine,
  champLedgerDistrictSourceLine,
  champLedgerFieldChanceLine,
  districtLedgerChanceLine,
} from "./districtLedgerCopy.js";
import { buildVerdictModel, champGrandSourceChips, ledgerGrandVerdict, verdictCategoryChips } from "./ledgerVerdict.js";
import { VerdictDrawer } from "./LedgerVerdictDrawer.js";
import { applyLedgerRangeState, type LedgerRangeCall } from "../../../../../packages/client/locks/ledgerRangeState.js";
import {
  buildChampAdvancementChanceRun,
  buildChampAwardDraws,
  champCutoffView,
  champDcmpAwardsFinal,
  champFieldChances,
  champRangeState,
  dcmpSimulatedField,
  hypotheticalDcmpEstimates,
  reconcileChampAdvancementChances,
  simulatedDcmpState,
} from "../../../../../packages/client/locks/champLedgerChances.js";
import { useDistrictAdvancementChance } from "./useDistrictAdvancementChance.js";
import type { DistrictLedgerShownState } from "../../../../../packages/client/locks/districtFieldOverlay.js";
import { applyChampRangeState, computeChampLedgerStatuses, type ChampDisplayStatusModel } from "../../../../../packages/client/locks/champLedgerStatus.js";
import {
  buildChampLedgerRows,
  champCellNamesOutcomes,
  champContributions,
  champDcmpStageSource,
  champFieldMembership,
  champTeamHiddenAtDcmp,
  dcmpStartedForTeam,
  type ChampDcmpEstimate,
  type ChampLedgerCell,
  type ChampLedgerRow,
  type ChampLedgerRowKind,
  type ChampLedgerTeam,
  type SimulatedDcmpPricing,
} from "../../../../../packages/client/locks/champLedgerRows.js";
import { asOfNowChampionshipApplies } from "../../../../../packages/client/locks/asOfRewind.js";
import { useAsOfRewind } from "./useAsOfRewind.js";
import { useLocksModel, useLocksView } from "./useLocksModel.js";
import { useSimulatedDcmpBake } from "./useSimulatedDcmpBake.js";
import {
  type DistrictLedgerCell,
} from "../../../../../packages/client/locks/districtLedgerRows.js";

/** The Team, Status and Grand total cells span both rows. */
const CHAMP_ROW_SPAN = 2;

/** The Now load plans only the unstarted championship, which has no live artifact to wait for. */
const NO_EVENT_KEYS: readonly string[] = [];

/** Supplied while the estimate is not ready, so the real roster never prices a rewound position. */
const NO_ESTIMATES: ReadonlyMap<string, ChampDcmpEstimate> = new Map();

/** A champ cell for the phone list. The three kinds this tab adds print words. */
function champListCell(cell: ChampLedgerCell, options: Parameters<typeof listCell>[1]): ListCell {
  if (cell.kind === "notInField") return { kind: "words", text: CHAMP_LEDGER_NOT_IN_FIELD_CELL };
  if (cell.kind === "notYetPriced") return { kind: "words", text: CHAMP_LEDGER_NOT_YET_PRICED_CELL };
  if (cell.kind === "outOfRange") return { kind: "words", text: CHAMP_LEDGER_OUT_OF_RANGE_CELL };
  return listCell(cell, options);
}

export interface ChampLocksLedgerProps {
  artifact: DistrictArtifact;
  algorithm: PublishedAlgorithmId;
  season: number;
  /** Reports the Locked count so the tab strip shows the same number (`locksTabCounts.ts`). */
  onLockedCount?: (report: LocksTabLockedReport) => void;
}

/** A champ cell. The three kinds this tier adds say which one they are in words, never by colour alone. */
function ChampCell({
  cell,
  interaction,
  variant,
  pricing,
  least,
}: {
  cell: ChampLedgerCell;
  interaction: CellInteraction;
  variant?: "total";
  /** The DCMP row prices at the dcmp tier; the District points row passes none. */
  pricing?: DistrictCellPricing;
  /** The least a total may print (`LedgerParts.tsx`). Print only. */
  least?: number | undefined;
}) {
  if (cell.kind === "notInField" || cell.kind === "notYetPriced" || cell.kind === "outOfRange") {
    const dataCell = cell.kind === "notInField" ? "not-in-field" : cell.kind === "notYetPriced" ? "not-yet-priced" : "out-of-range";
    const text =
      cell.kind === "notInField"
        ? CHAMP_LEDGER_NOT_IN_FIELD_CELL
        : cell.kind === "notYetPriced"
          ? CHAMP_LEDGER_NOT_YET_PRICED_CELL
          : CHAMP_LEDGER_OUT_OF_RANGE_CELL;
    return (
      <TableCell data-cell={dataCell} data-cell-id={cell.id} className="numeric-cell">
        <span className={UNAVAILABLE_CELL_CLASS}>{text}</span>
      </TableCell>
    );
  }
  return <LedgerCell cell={cell} interaction={interaction} variant={variant} pricing={pricing} least={least} />;
}

/** The small line under a source's label. */
function sourceLine(row: ChampLedgerRow, team: ChampLedgerTeam): string {
  const sources = row.sources.map((source) => ({ eventName: source.eventName, week: source.week, stage: stageWordKey(source.stage) }));
  // Follows the event still being played: the division, then the finals.
  const dcmpSource = row.kind === "dcmp" ? champDcmpStageSource(row.sources) : undefined;
  const dcmp = dcmpSource === undefined ? undefined : { week: dcmpSource.week, stage: stageWordKey(dcmpSource.stage) };
  return row.kind === "district"
      ? champLedgerDistrictSourceLine(sources)
      : team.membership === "out" || row.subtotal.kind === "notInField"
        ? CHAMP_LEDGER_NOT_IN_FIELD_LINE
        : row.subtotal.kind === "outOfRange"
          ? CHAMP_LEDGER_OUT_OF_RANGE_LINE
          : team.fieldChance !== undefined
            ? champLedgerFieldChanceLine(team.fieldChance)
            : row.estimated
              ? CHAMP_LEDGER_ESTIMATED_DCMP_LINE
              : dcmp === undefined
                ? ""
                : champLedgerDcmpStageLine(dcmp);
}

/** The Source cell: the row's label and one small line. */
function SourceCell({ row, team }: { row: ChampLedgerRow; team: ChampLedgerTeam }) {
  const small = sourceLine(row, team);
  return (
    // `whitespace-normal` overrides `TableCell`'s nowrap, or the small line prints under the next cell.
    <TableCell data-testid="champ-ledger-source-cell" data-row={row.kind} className="align-middle whitespace-normal">
      {/* Capped and wrapping: this cell lists every district event, which would push the Awards column off screen. */}
      <div className="flex min-w-0 max-w-[230px] flex-col">
        <span className="district-ledger-event-name">{CHAMP_LEDGER_ROW_LABELS[row.kind]}</span>
        {small.length > 0 && <span className="district-ledger-event-stage">{small}</span>}
      </div>
    </TableCell>
  );
}

/**
 * The one open drawer. The tier follows the cell's row: a DCMP cell is priced at
 * the 3x weight; a District points cell sums several events, so it draws a
 * histogram instead of named outcomes.
 */
function ChampVerdict({
  team,
  row,
  cell,
  cutoff,
  chance,
  status,
  season,
  isRookie,
}: {
  team: ChampLedgerTeam;
  /** `undefined` for the grand total, which belongs to neither row. */
  row: ChampLedgerRowKind | undefined;
  cell: Extract<DistrictLedgerCell, { kind: "open" }>;
  cutoff: LedgerCutoffView;
  /** The raw chance the Status cell prints, if any. */
  chance: number | undefined;
  /** The displayed status, with any range call that withholds it. */
  status: { readonly status: DistrictLedgerShownState; readonly rangeCall?: LedgerRangeCall } | undefined;
  season: number;
  isRookie: boolean;
}) {
  const isGrandTotal = cell.cell === "grandTotal" || row === undefined;
  const cellTitle = isGrandTotal
    ? DISTRICT_LEDGER_VERDICT_CELL_TITLES.grandTotal
    : cell.cell === "eventTotal"
      ? CHAMP_LEDGER_VERDICT_SUBTOTAL_TITLES[row]
      : DISTRICT_LEDGER_VERDICT_CELL_TITLES[cell.cell];
  const model = buildVerdictModel({
    cell,
    cellTitle,
    teamNumber: team.teamNumber,
    nickname: team.nickname,
    season,
    isRookie,
    tier: row === "dcmp" ? "dcmp" : "district",
    namedOutcomes: champCellNamesOutcomes(row, cell),
    ...(isGrandTotal
      ? {
          grand: { verdict: ledgerGrandVerdict({ statusKey: status?.status, rangeCall: status?.rangeCall, chance }), cutoff },
          sourceChips: champGrandSourceChips(champContributions(team), {
            membership: team.membership,
            grandTotalIsDistrictOnly: team.grandTotalIsDistrictOnly,
            rookieBonus: team.rookieBonus,
          }),
        }
      : {}),
    ...(!isGrandTotal && cell.cell === "eventTotal"
      ? {
          total: row === "dcmp" ? { kind: "dcmp" as const, fieldChance: team.fieldChance } : { kind: "district" as const },
          sourceChips: verdictCategoryChips(
            (row === "dcmp" ? team.dcmpRow : team.districtRow).cells,
            row === "dcmp" ? { season, tier: "dcmp", isRookie } : undefined
          ),
        }
      : {}),
  });
  return <VerdictDrawer model={model} />;
}

function ChampDrawerRow({ columnCount, ...verdict }: Parameters<typeof ChampVerdict>[0] & { columnCount: number }) {
  return (
    <TableRow data-testid="champ-ledger-drawer" data-drawer-cell={verdict.cell.id} className="district-ledger-row--drawer">
      <TableCell colSpan={columnCount}>
        <ChampVerdict {...verdict} />
      </TableCell>
    </TableRow>
  );
}

/**
 * Whether the table lists a team. Once the championship is selected, a team with no DCMP row
 * leaves the table only (it stays in the run, the cutoff and the card). A team that holds a
 * place stays listed either way: a prequalified team can skip its district championship, and
 * hiding it left the Locked pill one short of the Locked card.
 */
export function champTeamListed(team: Parameters<typeof champTeamHiddenAtDcmp>[0], dcmpSelected: boolean, status: Parameters<typeof teamGroupOf>[0]): boolean {
  return !champTeamHiddenAtDcmp(team, dcmpSelected) || teamGroupOf(status) === "locked";
}

/** Wrapped in a boundary so a throwing helper costs this tab, not the whole page. */
export function ChampLocksLedger(props: ChampLocksLedgerProps) {
  return (
    <ErrorBoundary resource={`the ${CHAMP_LEDGER_TAB_LABEL} tab`}>
      <ChampLocksLedgerContent {...props} />
    </ErrorBoundary>
  );
}

function ChampLocksLedgerContent({ artifact, algorithm, season, onLockedCount }: ChampLocksLedgerProps) {
  const model = useLocksModel("champ", artifact);
  const { search, isRookieByTeam, dcmpEventKeys, artifacts, timeline, positionIndex, positionId, atNow, fieldProven, finalsMayBeAbsent, stageByEvent, allDistrictTeamKeys, candidates, asOf, startedDcmpEventKeys, data, distributionsPending, passOptions, runSignature, districtRows, districtStatuses, districtChanceRun, districtChanceState, districtRunCurrent, districtRange: districtShownRange } = model;

  /**
   * Before a championship starts, the Now view needs a championship only load
   * for the bake. It must reach `useSimulatedDcmpBake` and nothing else, so the
   * Live district events are untouched.
   */
  const nowChampionshipCandidates = useMemo(() => candidates.filter((candidate) => candidate.eventKey === dcmpEventKeys[0]), [candidates, dcmpEventKeys]);
  const nowChampionshipEnabled = atNow && asOf === undefined && asOfNowChampionshipApplies({ season: artifact.year, dcmpEventKeys, startedDcmpEventKeys });
  const nowChampionshipAsOf = useAsOfRewind({
    enabled: nowChampionshipEnabled,
    artifactsLoading: artifacts.isLoading,
    unloadedEventKeys: NO_EVENT_KEYS,
    districtArtifact: artifact,
    timeline,
    positionIndex,
    eventArtifacts: artifacts.eventArtifacts,
    stageByEvent,
    // Always the Now stop, never a stale `?at=` alias.
    at: undefined,
    candidates: nowChampionshipCandidates,
    cutAtLatestTailOf: allDistrictTeamKeys,
  });

  const districtLockedOut = useMemo(() => {
    const keys = new Set<string>();
    for (const [teamKey, result] of districtStatuses.byTeam) if (result.status === "lockedOut") keys.add(teamKey);
    return keys;
  }, [districtStatuses]);

  /**
   * Chance to be there: 1 if district locked, 0 if locked out, else the district
   * run's marginal, absent while it runs. With nothing open there is no run, and
   * In range and Out of range read 1 and 0.
   */
  const districtTierSettled = useMemo(() => !districtRows.teams.some((team) => team.hasOpenCategory), [districtRows.teams]);
  const fieldChanceByTeam = useMemo(
    () =>
      champFieldChances(
        districtStatuses,
        districtChanceState.status === "complete" && districtRunCurrent ? districtChanceState.chanceByTeam : undefined,
        districtTierSettled && districtChanceRun === undefined
      ),
    [districtStatuses, districtChanceState, districtRunCurrent, districtTierSettled, districtChanceRun]
  );

  // The District Locks tab's own range state, so In range here matches its chip.
  const districtShown = useMemo(
    () => applyLedgerRangeState(districtStatuses, districtRows.teams, districtShownRange),
    [districtStatuses, districtRows.teams, districtShownRange]
  );

  /**
   * Before any championship starts, the DCMP is baked over the Locked plus In
   * range field. Otherwise `simulatedDcmp` is undefined.
   */
  const dcmpAsOf = atNow ? nowChampionshipAsOf : asOf;
  const simulatedDcmpActive = dcmpAsOf !== undefined && dcmpEventKeys.length > 0 && startedDcmpEventKeys.size === 0;
  const simulatedField = useMemo(
    () => (simulatedDcmpActive ? dcmpSimulatedField(districtShown, districtShownRange) : undefined),
    [simulatedDcmpActive, districtShown, districtShownRange]
  );
  const simulatedBake = useSimulatedDcmpBake({
    active: simulatedDcmpActive,
    asOf: dcmpAsOf,
    artifact,
    eventKey: dcmpEventKeys[0],
    field: simulatedField,
    // The bake's award slate reads eligibility at the stop's field stage.
    stageByEvent,
  });
  const simulatedDcmp = useMemo(
    (): SimulatedDcmpPricing | undefined => (simulatedField === undefined ? undefined : { field: simulatedField, bake: simulatedBake.bake }),
    [simulatedField, simulatedBake.bake]
  );
  const simulatedDcmpStatus = simulatedDcmp === undefined ? undefined : simulatedDcmpState(simulatedDcmp);

  // The progress bar also covers the bake, as indeterminate.
  const runProgress = model.runProgress ?? (simulatedDcmpStatus === "pending" ? ({ kind: "indeterminate" } as const) : undefined);

  // The DCMP estimate by field rank, using only earlier seasons.
  const estimates = useMemo(() => {
    const sourceByKey = new Map(artifact.teams.map((team) => [team.teamKey, team] as const));
    return hypotheticalDcmpEstimates({
      season: artifact.year,
      districtTeams: districtRows.teams,
      fieldChanceFor: (teamKey) => {
        const team = sourceByKey.get(teamKey);
        if (team === undefined) return undefined;
        const membership = champFieldMembership(team, dcmpStartedForTeam(team, startedDcmpEventKeys, dcmpEventKeys, fieldProven), atNow);
        return membership === "in" ? 1 : membership === "out" ? 0 : fieldChanceByTeam.get(teamKey);
      },
      spreadScale: champCutoffTuning(artifact.year).setting.spreadScale,
    });
  }, [artifact, districtRows.teams, startedDcmpEventKeys, dcmpEventKeys, atNow, fieldChanceByTeam, fieldProven]);

  // Always a map: with one supplied, the real DCMP row prices a team only where
  // the field is a fact, so a rewound stop never reads the real roster.
  const rows = useMemo(
    () =>
      buildChampLedgerRows({
        ...passOptions,
        fieldChanceByTeam,
        startedDcmpEventKeys,
        atLivePosition: atNow,
        fieldProven,
        dcmpEstimateByTeam: estimates.kind === "ready" ? estimates.byTeam : NO_ESTIMATES,
        ...(simulatedDcmp === undefined ? {} : { simulatedDcmp }),
      }),
    [passOptions, fieldChanceByTeam, startedDcmpEventKeys, atNow, fieldProven, estimates, simulatedDcmp]
  );

  const statuses = useMemo(
    () => computeChampLedgerStatuses({ artifact, teams: rows.teams, districtLockedOut, distributions: data.distributions, fieldProven, finalsMayBeAbsent }),
    [artifact, rows.teams, districtLockedOut, data.distributions, fieldProven, finalsMayBeAbsent]
  );

  /** The award draws at the position. */
  const awardDraws = useMemo(
    () => buildChampAwardDraws({ artifact, ...(atNow ? {} : { stageByEvent }), fieldProven }),
    [artifact, atNow, stageByEvent, fieldProven]
  );

  // No champ run while any grand total is district only (the estimate could not
  // price a team); that reads pending or No call, never a silent zero. With the
  // simulated DCMP the run waits for the bake, and its signature carries the
  // bake's so a new bake reruns it.
  const champRunSignature =
    simulatedDcmpStatus === undefined
      ? runSignature
      : simulatedDcmpStatus === "ready" && runSignature !== null
        ? `${runSignature}#${simulatedBake.signature}`
        : null;
  const champChanceRun = useMemo(() => {
    if (rows.gaps.teamsWithDistrictOnlyGrandTotal.length > 0) return undefined;
    return buildChampAdvancementChanceRun({
      artifact,
      teams: rows.teams,
      statuses,
      runSignature: champRunSignature,
      positionId,
      dcmpEventKey: rows.dcmpEventKey,
      fieldChanceByTeam,
      awardDraws,
    });
  }, [artifact, rows, statuses, champRunSignature, positionId, fieldChanceByTeam, awardDraws]);

  const champChanceState = useDistrictAdvancementChance(champChanceRun);
  const champRunCurrent = champChanceState.status === "complete" && champChanceState.signature === champChanceRun?.signature;

  // Read by both the chips and the cutoff view, so they cannot disagree.
  const rangeState = useMemo(() => {
    // Never final while the field is not proven.
    const dcmpAwardsFinal = champDcmpAwardsFinal(dcmpEventKeys, stageByEvent, fieldProven);
    return champRangeState({
      dcmpAwardsFinal,
      cmpSlots: artifact.cmpSlots,
      // Not the bare `runSignature`: before the run starts and while data loads it
      // looks like "nothing to run" and would flash No call.
      perEventRunSignature: distributionsPending ? null : (runSignature ?? ""),
      perEventRunFailed: data.runState.status === "error",
      districtRun: {
        built: districtChanceRun !== undefined,
        status: districtChanceState.status,
        current: districtRunCurrent,
      },
      estimates: estimates.kind,
      ...(simulatedDcmpStatus === undefined ? {} : { simulatedDcmp: simulatedDcmpStatus }),
      unpricedInTeams: rows.teams.filter((team) => team.membership === "in" && team.grandTotalIsDistrictOnly).length,
      champRun: {
        built: champChanceRun !== undefined,
        status: champChanceState.status,
        current: champRunCurrent,
        excludedTeams: champChanceRun?.excludedTeams ?? [],
        ...(champChanceState.status === "complete" && champChanceState.cutoffByRun !== undefined ? { cutoffByRun: champChanceState.cutoffByRun } : {}),
        ...(champChanceState.status === "complete" ? { draws: champChanceState.draws } : {}),
      },
    });
  }, [
    dcmpEventKeys,
    stageByEvent,
    fieldProven,
    artifact.cmpSlots,
    runSignature,
    distributionsPending,
    data.runState.status,
    districtChanceRun,
    districtChanceState.status,
    districtRunCurrent,
    estimates.kind,
    simulatedDcmpStatus,
    rows.teams,
    champChanceRun,
    champChanceState,
    champRunCurrent,
  ]);

  /** What the chips show. The champ run reads `statuses`, so there is no cycle. */
  const displayStatuses: ChampDisplayStatusModel = useMemo(
    () => applyChampRangeState(statuses, rows.teams, rangeState),
    [statuses, rows.teams, rangeState]
  );

  const statusOf = useCallback((teamKey: string) => displayStatuses.byTeam.get(teamKey)?.status, [displayStatuses]);

  const chances = useMemo(
    () =>
      champChanceState.status === "complete" && champRunCurrent
        ? reconcileChampAdvancementChances(champChanceState.chanceByTeam, displayStatuses)
        : undefined,
    [champChanceState, champRunCurrent, displayStatuses]
  );
  const chanceLineFor = (teamKey: string): string | undefined => {
    const chance = chances?.byTeam.get(teamKey);
    return chance === undefined ? undefined : districtLedgerChanceLine(chance);
  };
  /** The withheld chip, from the mapping both tabs share. */
  const placeholderFor = (teamKey: string): StatusPlaceholder | undefined =>
    ledgerRangeCallChip(displayStatuses.byTeam.get(teamKey)?.rangeCall, displayStatuses.noCallReason);

  // One cutoff, for the stat line and every grand total rule. `settled` is the
  // midpoint rule, with the run's likely range if it ranked the same field.
  const cutoff = useMemo<LedgerCutoffView>(
    () =>
      champCutoffView({
        state: rangeState,
        teams: rows.teams,
        displayStatus: statusOf,
        settledView: () => {
          const value = predictedCutoff({
            teams: rows.teams,
            capacity: artifact.cmpSlots,
            qualifiers: { awardQualified: new Set(statuses.awardQualified), prequalified: new Set(statuses.prequalified) },
            reservedSlots: statuses.reservedSlots,
          });
          const likely =
            value.kind === "predicted" && champChanceState.status === "complete" && champRunCurrent && champChanceRun?.excludedTeams.length === 0
              ? simulatedCutoffRange(champChanceState.cutoffByRun, champChanceState.draws)
              : undefined;
          return { cutoff: value, likely, districtOnly: rows.gaps.teamsWithDistrictOnlyGrandTotal.length > 0 };
        },
      }),
    [rangeState, rows, statusOf, artifact.cmpSlots, statuses, champChanceState, champRunCurrent, champChanceRun]
  );

  // Nobody is hidden while the field is not proven.
  const dcmpSelected = startedDcmpEventKeys.size > 0 && fieldProven;
  const shownTeams = useMemo(() => rows.teams.filter((team) => champTeamListed(team, dcmpSelected, statusOf(team.teamKey))), [rows.teams, dcmpSelected, statusOf]);
  const view = useLocksView(model, { teams: shownTeams, statusOf, cutoff, districtKey: artifact.districtKey, locked: displayStatuses.counts.locked, onLockedCount });

  // One drawer across the table, held in the URL. An unknown team or cell reads
  // as closed. Champ cell ids are disjoint from the district tab's.
  const openDrawer = useMemo(() => {
    if (search.drawerTeam === undefined || search.drawerCell === undefined) return undefined;
    const team = rows.teams.find((entry) => entry.teamNumber === search.drawerTeam);
    if (team === undefined) return undefined;
    if (search.drawerCell === team.grandTotal.id && team.grandTotal.kind === "open") {
      return { team, cell: team.grandTotal, row: undefined };
    }
    for (const row of team.rows) {
      for (const cell of [...row.cells, row.subtotal]) {
        if (cell.id !== search.drawerCell) continue;
        if (cell.kind !== "open") return undefined;
        return { team, cell, row: row.kind };
      }
    }
    return undefined;
  }, [rows.teams, search.drawerTeam, search.drawerCell]);


  if (artifact.teams.length === 0) {
    return (
      <EmptyState
        heading={`No teams for ${artifact.displayName}`}
        body={`No district ranking data found for ${artifact.displayName}. Check back later.`}
      />
    );
  }

  return (
    <LocksFrame
      testId="champ-ledger-tab"
      caveatTestId="champ-ledger-caveat"
      model={model}
      runProgress={runProgress}
      view={view}
      stats={{ lockedOnPoints: displayStatuses.counts.locked, prequalified: displayStatuses.counts.prequalified, capacity: artifact.cmpSlots, cutoff }}
      columns={CHAMP_LEDGER_COLUMN_LABELS}
      // A phone gets the same data as one block per team.
      renderList={() => (
        <LedgerList season={season} algorithm={algorithm} onToggleCell={model.toggleCell} zone={view.zone} filter={model.filter} teams={view.placed.map(({ team, group }): ListTeam => {
            const status = displayStatuses.byTeam.get(team.teamKey);
            const isRookie = isRookieByTeam.get(team.teamKey) === true;
            const drawer = openDrawer?.team.teamKey === team.teamKey ? openDrawer : undefined;
            const grand = listCell(team.grandTotal, { least: statuses.floorByTeam?.get(team.teamKey), grand: true });
            return {
              teamKey: team.teamKey,
              teamNumber: team.teamNumber,
              nickname: team.nickname,
              position: team.position,
              group,
              prequalified: status?.status === "prequalified",
              median: team.projection,
              earned: team.earnedAtPosition,
              status: (
                <StatusBadge
                  status={status}
                  chanceLine={chanceLineFor(team.teamKey)}
                  awardLabel={status?.awardKind === "winner" ? CHAMP_LEDGER_LOCKED_WINNER_LABEL : undefined}
                  placeholder={placeholderFor(team.teamKey)}
                />
              ),
              grand,
              likely: likelyTotalWords(grand),
              sections: team.rows.map((row) => ({
                key: row.kind,
                title: CHAMP_LEDGER_ROW_LABELS[row.kind],
                note: sourceLine(row, team),
                total: champListCell(row.subtotal, { least: row.countedAtPosition }),
                cells: row.cells.map((cell) => champListCell(cell, row.kind === "dcmp" ? { pricing: { season, tier: "dcmp", isRookie } } : {})),
              })),
              openCellId: drawer?.cell.id,
              detail:
                drawer === undefined ? undefined : (
                  <ChampVerdict team={team} row={drawer.row} cell={drawer.cell} cutoff={cutoff} chance={chances?.byTeam.get(team.teamKey)} status={status} season={season} isRookie={isRookie} />
                ),
            };
          })} />
      )}
      renderTeam={({ team, group }) => {
        const interaction: CellInteraction = {
          openCellId: openDrawer?.team.teamKey === team.teamKey ? openDrawer.cell.id : undefined,
          onToggle: (cellId) => model.toggleCell(team.teamNumber, cellId),
        };
        const status = displayStatuses.byTeam.get(team.teamKey);
        // The status model's floor, what the lock math counts. For printing only.
        const floor = statuses.floorByTeam?.get(team.teamKey);
        const dataRows = team.rows.map((row, rowIndex) => (
          <TableRow
            key={`${team.teamKey}-${row.kind}`}
            data-testid="champ-ledger-row"
            data-team={team.teamKey}
                  data-group={group}
            data-row={row.kind}
            className={rowIndex === 0 ? "district-ledger-row--team-start" : "district-ledger-row--team-inner"}
          >
            {rowIndex === 0 && (
              <TeamCell
                team={{
                  teamNumber: team.teamNumber,
                  nickname: team.nickname,
                  rowCount: CHAMP_ROW_SPAN,
                  position: team.position,
                  // All tiers, and only what was earned by the position.
                  earnedAtPosition: team.earnedAtPosition,
                  hasOpenCategory: team.hasOpenCategory,
                  projection: team.projection,
                  rookieBonus: team.rookieBonus,
                }}
                season={season}
                algorithm={algorithm}
              />
            )}
            {rowIndex === 0 && (
              <StatusCell
                status={status}
                rowSpan={CHAMP_ROW_SPAN}
                chanceLine={chanceLineFor(team.teamKey)}
                awardLabel={status?.awardKind === "winner" ? CHAMP_LEDGER_LOCKED_WINNER_LABEL : undefined}
                placeholder={placeholderFor(team.teamKey)}
              />
            )}
            {rowIndex === 0 && (
              <TableCell rowSpan={CHAMP_ROW_SPAN} data-testid="champ-ledger-grand-total" className="numeric-cell align-middle">
                <GrandTotalContent cell={team.grandTotal} interaction={interaction} least={floor} />
                {team.grandTotalIsDistrictOnly && (
                  <span className="district-ledger-team-meta block whitespace-nowrap" data-testid="champ-ledger-district-only">
                    {CHAMP_LEDGER_DISTRICT_ONLY_LINE}
                  </span>
                )}
              </TableCell>
            )}
            <SourceCell row={row} team={team} />
            {/* Each Subtotal is held at what the lock math counts for that row. */}
            <ChampCell cell={row.subtotal} interaction={interaction} variant="total" least={row.countedAtPosition} />
            {row.cells.map((cell) => (
              <ChampCell
                key={cell.id}
                cell={cell}
                interaction={interaction}
                pricing={row.kind === "dcmp" ? { season, tier: "dcmp", isRookie: isRookieByTeam.get(team.teamKey) === true } : undefined}
              />
            ))}
          </TableRow>
        ));
        if (openDrawer?.team.teamKey !== team.teamKey) return dataRows;
        return [
          ...dataRows,
          <ChampDrawerRow
            key={`${team.teamKey}-drawer`}
            cell={openDrawer.cell}
            row={openDrawer.row}
            team={team}
            cutoff={cutoff}
            columnCount={CHAMP_LEDGER_COLUMN_LABELS.length}
            chance={chances?.byTeam.get(team.teamKey)}
            status={status}
            season={season}
            isRookie={isRookieByTeam.get(team.teamKey) === true}
          />,
        ];
      }}
    />
  );
}
