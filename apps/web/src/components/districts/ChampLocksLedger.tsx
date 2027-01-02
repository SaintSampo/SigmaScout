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
import { useIsMobile } from "@/lib/breakpoints";
import { LedgerList, likelyTotalWords, listCell, type ListCell, type ListTeam } from "./LedgerList.js";
import { countTeams, cutoffZoneOf, LocksKey, LocksStats, LocksToolbar, moreWords, teamGroupOf, useTeamLayout, ZoneWords, type TeamFilter } from "./LocksChrome.js";
import { Surface } from "@/components/kit/Surface";
import { useEffect, useMemo, useState } from "react";
import type { LocksTabLockedReport } from "./locksTabCounts.js";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { EmptyState } from "@/components/StateViews";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DistrictArtifact } from "../../../../../packages/wire/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import {
  LedgerRunProgressBar,
  GrandTotalContent,
  LedgerCell,
  StatusBadge,
  StatusCell,
  TeamCell,
  UNAVAILABLE_CELL_CLASS,
  ledgerRangeCallChip,
  stageWordKey,
  type CellInteraction,
  type DistrictLedgerNavigate,
  type StatusPlaceholder,
} from "./LedgerParts.js";
import type { DistrictCellPricing } from "../../../../../packages/client/locks/districtLedgerOutcomes.js";
import { predictedCutoff, simulatedCutoffRange, type LedgerCutoffView } from "../../../../../packages/client/locks/predictedCutoff.js";
import { ledgerRunProgress } from "./ledgerRunProgress.js";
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
  DISTRICT_LEDGER_CAVEAT,
  DISTRICT_LEDGER_NO_MATCHES,
  DISTRICT_LEDGER_PROVENANCE,
  DISTRICT_LEDGER_VERDICT_CELL_TITLES,
  champLedgerDcmpStageLine,
  champLedgerDistrictSourceLine,
  champLedgerFieldChanceLine,
  districtLedgerChanceLine,
} from "./districtLedgerCopy.js";
import { buildVerdictModel, champGrandSourceChips, ledgerGrandVerdict, verdictCategoryChips } from "./ledgerVerdict.js";
import { VerdictDrawer } from "./LedgerVerdictDrawer.js";
import { applyLedgerRangeState, districtRangeState, type LedgerRangeCall } from "../../../../../packages/client/locks/ledgerRangeState.js";
import { buildAdvancementChanceRun } from "../../../../../packages/client/locks/districtLedgerChances.js";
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
import { computeDistrictLedgerStatuses } from "../../../../../packages/client/locks/districtLedgerStatus.js";
import type { DistrictLedgerShownState } from "../../../../../packages/client/locks/districtFieldOverlay.js";
import { applyChampRangeState, computeChampLedgerStatuses, type ChampDisplayStatusModel } from "../../../../../packages/client/locks/champLedgerStatus.js";
import {
  buildChampLedgerRows,
  champCellNamesOutcomes,
  champContributions,
  champDcmpStageSource,
  champFieldMembership,
  champFieldProofAtNow,
  champTeamHiddenAtDcmp,
  champTierEvents,
  dcmpEventKeysFor,
  dcmpStartedForTeam,
  type ChampDcmpEstimate,
  type ChampLedgerCell,
  type ChampLedgerRow,
  type ChampLedgerRowKind,
  type ChampLedgerTeam,
  type SimulatedDcmpPricing,
} from "../../../../../packages/client/locks/champLedgerRows.js";
import {
  DISTRICT_TIMELINE_NOW_ID,
  buildDistrictTimeline,
  districtStageAtPosition,
  eventStartedAtPosition,
  resolveDistrictTimelinePosition,
  timelineEventsOf,
} from "../../../../../packages/client/locks/districtTimeline.js";
import { asOfNowChampionshipApplies, asOfScheduleStopEventKey } from "../../../../../packages/client/locks/asOfRewind.js";
import { useAsOfRewind } from "./useAsOfRewind.js";
import { useSimulatedDcmpBake } from "./useSimulatedDcmpBake.js";
import {
  buildDistrictLedgerRows,
  deriveStageFromState,
  liveStageByEvent,
  tierEvents,
  type DistrictLedgerCell,
  type DistrictStageFinality,
} from "../../../../../packages/client/locks/districtLedgerRows.js";
import { useDistrictEventArtifacts, useDistrictLedgerData } from "./useDistrictLedgerData.js";
import { champLiveFetchKeys } from "../../../../../packages/client/locks/ledgerRequestFacts.js";
import { LocksMilestonePicker } from "./LocksMilestonePicker.js";
import { districtMilestoneEvents } from "../../../../../packages/client/locks/districtMilestones.js";

/** The text columns (Team, Status, Source). Other headers are centred. */
const TEXT_COLUMN_INDEXES: ReadonlySet<number> = new Set([0, 1, 3]);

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

/** Wrapped in a boundary so a throwing helper costs this tab, not the whole page. */
export function ChampLocksLedger(props: ChampLocksLedgerProps) {
  return (
    <ErrorBoundary resource={`the ${CHAMP_LEDGER_TAB_LABEL} tab`}>
      <ChampLocksLedgerContent {...props} />
    </ErrorBoundary>
  );
}

function ChampLocksLedgerContent({ artifact, algorithm, season, onLockedCount }: ChampLocksLedgerProps) {
  // `strict: false` with a local cast, since this control does not own the route's search type.
  const search = useSearch({ strict: false }) as { at?: string; drawerTeam?: number; drawerCell?: string };
  const navigate = useNavigate() as unknown as DistrictLedgerNavigate;

  const isMobile = useIsMobile();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TeamFilter>("all");

  const events = useMemo(() => champTierEvents(artifact), [artifact]);
  const dcmpEventKeys = useMemo(() => dcmpEventKeysFor(artifact), [artifact]);
  const tierByEvent = useMemo(() => new Map(events.map((event) => [event.eventKey, event.tier] as const)), [events]);
  const allowedEventKeys = useMemo(() => events.map((event) => event.eventKey).sort(), [events]);

  /** Stage at Now, across both tiers, from the artifact's `state` blocks. */
  const nowStageByEvent = useMemo(() => {
    const map = new Map<string, DistrictStageFinality>();
    for (const tier of ["district", "dcmp"] as const) {
      for (const team of artifact.teams) {
        for (const entry of tierEvents(team, tier)) {
          if (map.has(entry.eventKey)) continue;
          map.set(entry.eventKey, deriveStageFromState(entry.state).final);
        }
      }
    }
    return map;
  }, [artifact]);

  /** Started and not finished at Now. */
  const inProgressKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const tier of ["district", "dcmp"] as const) {
      for (const team of artifact.teams) {
        for (const entry of tierEvents(team, tier)) {
          const stage = deriveStageFromState(entry.state);
          if (stage.started && !stage.finished) keys.add(entry.eventKey);
        }
      }
    }
    return [...keys].sort();
  }, [artifact]);

  const startedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const tier of ["district", "dcmp"] as const) {
      for (const team of artifact.teams) {
        for (const entry of tierEvents(team, tier)) {
          if (deriveStageFromState(entry.state).started) keys.add(entry.eventKey);
        }
      }
    }
    return [...keys].sort();
  }, [artifact]);

  /** Championships started at the live position. */
  const startedDcmpKeysNow = useMemo(() => new Set(dcmpEventKeys.filter((key) => startedKeys.includes(key))), [dcmpEventKeys, startedKeys]);

  // A division or second championship TBA has not posted yet is invisible, so
  // every reader of the field takes `fieldProven`. The year is the clock's, so
  // a tab left open over 1 January keeps the season over line off until reload.
  const fieldProofNow = useMemo(() => champFieldProofAtNow(artifact, startedDcmpKeysNow, new Date().getUTCFullYear()), [artifact, startedDcmpKeysNow]);

  // A veteran's Rookie All Star row is omitted from the Awards drawer, not shown at zero.
  const isRookieByTeam = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const team of artifact.teams) {
      if (team.awardProfile !== undefined) map.set(team.teamKey, team.awardProfile.rookie);
    }
    return map;
  }, [artifact]);

  const rewinding = search.at !== undefined && search.at !== DISTRICT_TIMELINE_NOW_ID;
  // TBA writes the first finals row only when the finals pay. If the field is
  // proven by capacity, the shape may be read without that key. Live only.
  const finalsMayBeAbsentNow = fieldProofNow.completeBy === "capacity";
  // At Live a divisioned championship's keys stay fetched until every event has
  // finished, for the joint proof.
  const liveFetchKeys = useMemo(
    () => champLiveFetchKeys(inProgressKeys, startedKeys, dcmpEventKeys, finalsMayBeAbsentNow),
    [inProgressKeys, startedKeys, dcmpEventKeys, finalsMayBeAbsentNow]
  );
  const activeEventKeys = rewinding ? startedKeys : liveFetchKeys;
  const artifacts = useDistrictEventArtifacts(activeEventKeys);

  const milestoneEvents = useMemo(() => districtMilestoneEvents(artifact, ["district", "dcmp"]), [artifact]);
  const timeline = useMemo(
    () => buildDistrictTimeline({ events: timelineEventsOf(events, milestoneEvents), eventArtifacts: artifacts.eventArtifacts }),
    [events, milestoneEvents, artifacts.eventArtifacts]
  );
  const positionIndex = resolveDistrictTimelinePosition(timeline, search.at);
  const atNow = positionIndex >= timeline.nowIndex;
  // False only at Now, while something has started and the field is not proven.
  const fieldProven = !atNow || !fieldProofNow.unprovenAfterStart;
  // Never at a rewound stop: the season's final rows always have the parent key.
  const finalsMayBeAbsent = atNow && finalsMayBeAbsentNow;

  const stageByEvent = useMemo(
    () => districtStageAtPosition(timeline, positionIndex, nowStageByEvent),
    [timeline, positionIndex, nowStageByEvent]
  );

  /**
   * Two readings. `stageByEvent` is what has happened on the field: it feeds the
   * rewind, the run and the award draws. `finalByEvent` is which categories'
   * numbers are final: it feeds the rows, the lock math and the points the run
   * may take as known.
   */
  const nowFinalByEvent = useMemo(() => liveStageByEvent(artifact, ["district", "dcmp"]), [artifact]);
  const finalByEvent = useMemo(
    () => districtStageAtPosition(timeline, positionIndex, nowFinalByEvent),
    [timeline, positionIndex, nowFinalByEvent]
  );

  /** The roster the first championship is planned over. */
  const allDistrictTeamKeys = useMemo(() => artifact.teams.map((team) => team.teamKey).sort(), [artifact]);

  /**
   * The first championship carries every district team as its roster, so one
   * load resolves each at the cut. Only a generated plan reads the override.
   */
  const candidates = useMemo(
    () =>
      events.map((event) => ({
        eventKey: event.eventKey,
        tier: event.tier,
        week: event.week,
        ...(event.eventKey === dcmpEventKeys[0] ? { roster: allDistrictTeamKeys } : {}),
      })),
    [events, dcmpEventKeys, allDistrictTeamKeys]
  );
  const asOf = useAsOfRewind({
    enabled: rewinding && (artifacts.isLoading || !atNow),
    artifactsLoading: artifacts.isLoading,
    unloadedEventKeys: artifacts.missingEventArtifacts,
    districtArtifact: artifact,
    timeline,
    positionIndex,
    eventArtifacts: artifacts.eventArtifacts,
    stageByEvent,
    at: search.at,
    candidates,
  });

  /**
   * Championships whose field is a fact at the position (2026 California has
   * two). Rewound, read the rail, since a finished event's state says "started"
   * at every earlier position. A championship's own Schedule stop counts: its
   * schedule is posted, so the field is known.
   */
  const scheduleStopEventKey = asOfScheduleStopEventKey(search.at);
  const startedDcmpEventKeys = useMemo(
    () =>
      atNow
        ? startedDcmpKeysNow
        : new Set(dcmpEventKeys.filter((key) => eventStartedAtPosition(timeline, positionIndex, key) || key === scheduleStopEventKey)),
    [dcmpEventKeys, atNow, startedDcmpKeysNow, timeline, positionIndex, scheduleStopEventKey]
  );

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

  function handleCellToggle(teamNumber: number, cellId: string): void {
    void navigate({
      search: (prev) => {
        const alreadyOpen = prev.drawerTeam === teamNumber && prev.drawerCell === cellId;
        return alreadyOpen
          ? { ...prev, drawerTeam: undefined, drawerCell: undefined }
          : { ...prev, drawerTeam: teamNumber, drawerCell: cellId };
      },
      resetScroll: false,
    });
  }

  function handleAtChange(id: string): void {
    void navigate({ search: (prev) => ({ ...prev, at: id === DISTRICT_TIMELINE_NOW_ID ? undefined : id }), replace: true, resetScroll: false });
  }

  // An unstarted championship stays out of the main run and is baked separately,
  // so the main run's signature does not move when the field lands. The Live
  // assembly never reads this.
  const skipEventKeys = useMemo(() => {
    if (atNow) return undefined;
    const notStarted = dcmpEventKeys.filter((key) => !startedDcmpEventKeys.has(key));
    return notStarted.length === 0 ? undefined : new Set(notStarted);
  }, [atNow, startedDcmpEventKeys, dcmpEventKeys]);

  const data = useDistrictLedgerData({
    artifact,
    activeEventKeys,
    eventArtifacts: artifacts.eventArtifacts,
    stageByEvent,
    pointsFinalByEvent: finalByEvent,
    allowedEventKeys,
    tierByEvent,
    asOf,
    skipEventKeys,
    finalsMayBeAbsent,
  });

  const mainRunProgress = ledgerRunProgress({ artifactsLoading: artifacts.isLoading, runPending: data.runPending, runState: data.runState });

  // The one pending condition. The tier passes, the champ fold and the Status
  // column all read it, so they cannot disagree.
  const distributionsPending = artifacts.isLoading || data.isLoading || data.runPending;

  const passOptions = useMemo(
    () => ({
      artifact,
      distributions: data.distributions,
      // Rewound, rows read the number and the field stage separately. At Now the builder derives both.
      stageByEvent: atNow ? undefined : finalByEvent,
      fieldStageByEvent: atNow ? undefined : stageByEvent,
      unavailableEvents: data.unavailableEvents,
      gaps: { ...data.gaps, missingEventArtifacts: artifacts.missingEventArtifacts },
      distributionsPending,
    }),
    [artifact, data.distributions, atNow, stageByEvent, finalByEvent, data.unavailableEvents, data.gaps, artifacts.missingEventArtifacts, distributionsPending]
  );

  // The district pass, for the field chance alone.
  const districtRows = useMemo(() => buildDistrictLedgerRows({ ...passOptions, tier: "district" }), [passOptions]);
  const districtStatuses = useMemo(
    () => computeDistrictLedgerStatuses({ artifact, teams: districtRows.teams }),
    [artifact, districtRows.teams]
  );
  const districtLockedOut = useMemo(() => {
    const keys = new Set<string>();
    for (const [teamKey, result] of districtStatuses.byTeam) if (result.status === "lockedOut") keys.add(teamKey);
    return keys;
  }, [districtStatuses]);

  const positionId = timeline.positions[positionIndex]?.id ?? DISTRICT_TIMELINE_NOW_ID;
  // While a rewound stop loads, the idle run is in flight, not "nothing to simulate".
  const runSignature =
    asOf?.status === "loading" ? null : data.runState.status === "complete" ? data.runState.signature : data.runState.status === "idle" ? "" : null;

  const districtChanceRun = useMemo(
    () =>
      buildAdvancementChanceRun({
        artifact,
        teams: districtRows.teams,
        statuses: districtStatuses,
        runSignature,
        positionId,
        // The same map the district rows were built from.
        distributions: data.distributions,
      }),
    [artifact, districtRows.teams, districtStatuses, runSignature, positionId, data.distributions]
  );
  const districtChanceState = useDistrictAdvancementChance(districtChanceRun);

  /**
   * Chance to be there: 1 if district locked, 0 if locked out, else the district
   * run's marginal, absent while it runs. With nothing open there is no run, and
   * In range and Out of range read 1 and 0.
   */
  const districtTierSettled = useMemo(() => !districtRows.teams.some((team) => team.hasOpenCategory), [districtRows.teams]);
  const districtRunCurrent = districtChanceState.status === "complete" && districtChanceState.signature === districtChanceRun?.signature;
  const fieldChanceByTeam = useMemo(
    () =>
      champFieldChances(
        districtStatuses,
        districtChanceState.status === "complete" && districtRunCurrent ? districtChanceState.chanceByTeam : undefined,
        districtTierSettled && districtChanceRun === undefined
      ),
    [districtStatuses, districtChanceState, districtRunCurrent, districtTierSettled, districtChanceRun]
  );

  // The District Locks tab's own recipe, so In range here matches its chip.
  const districtBoundaryKind = useMemo(
    () =>
      predictedCutoff({
        teams: districtRows.teams,
        capacity: artifact.dcmpSlots,
        qualifiers: { awardQualified: new Set(districtStatuses.awardQualified), prequalified: new Set(districtStatuses.prequalified) },
        reservedSlots: districtStatuses.reservedSlots,
      }).kind,
    [districtRows.teams, artifact.dcmpSlots, districtStatuses]
  );
  const districtShownRange = useMemo(
    () =>
      districtRangeState({
        boundaryKind: districtBoundaryKind,
        perEventRunSignature: distributionsPending ? null : (runSignature ?? ""),
        perEventRunFailed: data.runState.status === "error",
        run: {
          built: districtChanceRun !== undefined,
          status: districtChanceState.status,
          current: districtRunCurrent,
          excludedTeams: districtChanceRun?.excludedTeams ?? [],
          ...(districtChanceState.status === "complete" && districtChanceState.cutoffByRun !== undefined
            ? { cutoffByRun: districtChanceState.cutoffByRun }
            : {}),
          ...(districtChanceState.status === "complete" ? { draws: districtChanceState.draws } : {}),
        },
      }),
    [districtBoundaryKind, distributionsPending, runSignature, data.runState.status, districtChanceRun, districtChanceState, districtRunCurrent]
  );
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
  const runProgress = mainRunProgress ?? (simulatedDcmpStatus === "pending" ? ({ kind: "indeterminate" } as const) : undefined);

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

  // The tab strip's Locked count.
  const lockedCount = displayStatuses.counts.locked;
  useEffect(() => {
    onLockedCount?.({ districtKey: artifact.districtKey, locked: lockedCount });
  }, [onLockedCount, artifact.districtKey, lockedCount]);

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
        displayStatus: (teamKey) => displayStatuses.byTeam.get(teamKey)?.status,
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
    [rangeState, rows, displayStatuses, artifact.cmpSlots, statuses, champChanceState, champRunCurrent, champChanceRun]
  );

  // Once the championship is selected, a team with no DCMP row leaves the table
  // only. It stays in `rows.teams` for the run, cutoff and counts. Nobody is
  // hidden while the field is not proven.
  const dcmpSelected = startedDcmpEventKeys.size > 0 && fieldProven;
  const shownTeams = useMemo(() => rows.teams.filter((team) => !champTeamHiddenAtDcmp(team, dcmpSelected)), [rows.teams, dcmpSelected]);
  const visibleTeams = useMemo(() => {
    const trimmed = query.trim();
    return trimmed.length === 0 ? shownTeams : shownTeams.filter((team) => String(team.teamNumber).startsWith(trimmed));
  }, [shownTeams, query]);
  // Counts ignore the search box.
  const counts = useMemo(() => countTeams(shownTeams.map((team) => ({ group: teamGroupOf(displayStatuses.byTeam.get(team.teamKey)?.status) }))), [shownTeams, displayStatuses]);

  // Grouped once, for the order and folding both widths share.
  const placed = useMemo(
    () =>
      visibleTeams.map((team) => ({
        team,
        teamKey: team.teamKey,
        group: teamGroupOf(displayStatuses.byTeam.get(team.teamKey)?.status),
        median: team.projection,
        position: team.position,
      })),
    [visibleTeams, displayStatuses]
  );
  const zone = useMemo(() => cutoffZoneOf(cutoff), [cutoff]);
  const layout = useTeamLayout(placed, zone, filter);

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
    <div className="flex flex-col gap-[var(--spacing-md)]" data-testid="champ-ledger-tab">
      <Surface className="flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]" data-testid="district-ledger-controls">
        <LocksMilestonePicker timeline={timeline} events={milestoneEvents} at={search.at} positionIndex={positionIndex} onAtChange={handleAtChange} />
        {runProgress !== undefined && <LedgerRunProgressBar progress={runProgress} />}
      </Surface>
      <LocksToolbar query={query} onQueryChange={setQuery} filter={filter} onFilterChange={setFilter} counts={counts} />
      <LocksStats counts={counts} lockedOnPoints={displayStatuses.counts.locked} prequalified={displayStatuses.counts.prequalified} capacity={artifact.cmpSlots} cutoff={cutoff} />
      {!isMobile && <LocksKey />}
      {visibleTeams.length === 0 && <p className="text-[var(--color-text-muted)]">{DISTRICT_LEDGER_NO_MATCHES}</p>}
      {/* A phone gets the same data as one block per team. */}
      {isMobile ? (
        <LedgerList season={season} algorithm={algorithm} onToggleCell={handleCellToggle} zone={zone} filter={filter} teams={placed.map(({ team, group }): ListTeam => {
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
      ) : (
      <div className="data-card w-full min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
        <Table className="district-ledger-table">
          <TableHeader>
            <TableRow>
              {CHAMP_LEDGER_COLUMN_LABELS.map((label, index) => (
                <TableHead key={label} className={TEXT_COLUMN_INDEXES.has(index) ? undefined : "text-center"}>
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {layout.items.flatMap((item) => {
              if (item.kind === "zone") {
                return [
                  <TableRow key="zone" data-testid="ledger-zone" className="district-ledger-row--zone">
                    <TableCell colSpan={CHAMP_LEDGER_COLUMN_LABELS.length}>{zone !== undefined && <ZoneWords zone={zone} />}</TableCell>
                  </TableRow>,
                ];
              }
              if (item.kind === "more") {
                return [
                  <TableRow key={`more-${item.group}`} className="district-ledger-row--more">
                    <TableCell colSpan={CHAMP_LEDGER_COLUMN_LABELS.length}>
                      <button type="button" data-testid={`ledger-more-${item.group}`} onClick={() => layout.showMore(item.group)} className="font-semibold text-[var(--color-accent)] hover:underline">
                        {moreWords(item.group, item.left, item.next)}
                      </button>
                    </TableCell>
                  </TableRow>,
                ];
              }
              const { team, group } = item.team;
              const interaction: CellInteraction = {
                openCellId: openDrawer?.team.teamKey === team.teamKey ? openDrawer.cell.id : undefined,
                onToggle: (cellId) => handleCellToggle(team.teamNumber, cellId),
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
            })}
          </TableBody>
        </Table>
      </div>
      )}
      <p className="text-[var(--color-text-muted)]" data-testid="champ-ledger-caveat">
        {DISTRICT_LEDGER_CAVEAT} {DISTRICT_LEDGER_PROVENANCE}
      </p>
    </div>
  );
}
