/**
 * The District Locks tab.
 *
 * Grey cells are TBA's own numbers, never derived from the simulation: our
 * ranking tiebreak is not TBA's, so derived points can disagree for tied teams.
 * Blue cells are predictions. Grey and blue also differ by shape (one line, or
 * two lines in a button), never by hue alone.
 *
 * The cutoff and the In range and Out of range chips all read one range state,
 * `districtRangeState`, so they cannot disagree. Locked, Locked out and
 * Prequalified come from the verdicts and render at once.
 *
 * A class list mixing `text-role-*` with a colour custom property must be a
 * plain string: `cn()` drops the role class.
 */
import { useEffect, useMemo, useState } from "react";
import { useIsMobile } from "@/lib/breakpoints";
import { LedgerList, likelyTotalWords, listCell, type ListTeam } from "./LedgerList.js";
import { countTeams, cutoffZoneOf, LocksKey, LocksStats, LocksToolbar, moreWords, teamGroupOf, useTeamLayout, ZoneWords, type TeamFilter } from "./LocksChrome.js";
import { Surface } from "@/components/kit/Surface";
import type { LocksTabLockedReport } from "./locksTabCounts.js";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { EmptyState } from "@/components/StateViews";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DistrictArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
// Shared with the Champ Locks tab; do not copy them here.
import {
  LedgerRunProgressBar,
  GrandTotalContent,
  LedgerCell,
  StatusBadge,
  StatusCell,
  TeamCell,
  ledgerRangeCallChip,
  stageWord,
  type CellInteraction,
  type DistrictLedgerNavigate,
} from "./LedgerParts.js";
import {
  DISTRICT_LEDGER_CAVEAT,
  DISTRICT_LEDGER_COLUMN_LABELS,
  DISTRICT_LEDGER_NO_MATCHES,
  DISTRICT_LEDGER_PROVENANCE,
  DISTRICT_LEDGER_TAB_LABEL,
  DISTRICT_LEDGER_UNAVAILABLE_CELL,
  DISTRICT_LEDGER_VERDICT_CELL_TITLES,
  districtLedgerChanceLine,
  districtLedgerShortEventName,
  districtLedgerVerdictEventCellTitle,
} from "./districtLedgerCopy.js";
import { buildVerdictModel, districtGrandSourceChips, ledgerGrandVerdict, verdictCategoryChips } from "./ledgerVerdict.js";
import { VerdictDrawer } from "./LedgerVerdictDrawer.js";
import { buildAdvancementChanceRun, reconcileAdvancementChances } from "../../../../../packages/client/locks/districtLedgerChances.js";
import { useDistrictAdvancementChance } from "./useDistrictAdvancementChance.js";
import { computeDistrictLedgerStatuses } from "../../../../../packages/client/locks/districtLedgerStatus.js";
import {
  applyChampionshipFieldOverlay,
  type DistrictLedgerShownState,
} from "../../../../../packages/client/locks/districtFieldOverlay.js";
import {
  DISTRICT_TIMELINE_NOW_ID,
  buildDistrictTimeline,
  districtStageAtPosition,
  resolveDistrictTimelinePosition,
  timelineEventsOf,
} from "../../../../../packages/client/locks/districtTimeline.js";
import { useAsOfRewind } from "./useAsOfRewind.js";
import {
  allDistrictTierEventKeys,
  buildDistrictLedgerRows,
  deriveStageFromState,
  districtEventContributions,
  districtTierEvents,
  filterDistrictLedgerTeams,
  inProgressDistrictEventKeys,
  liveStageByEvent,
  rowCountedPoints,
  type DistrictLedgerCell,
  type DistrictLedgerEventRow,
  type DistrictLedgerTeam,
  type DistrictStageFinality,
} from "../../../../../packages/client/locks/districtLedgerRows.js";
import { useDistrictEventArtifacts, useDistrictLedgerData } from "./useDistrictLedgerData.js";
import { LocksMilestonePicker } from "./LocksMilestonePicker.js";
import { districtMilestoneEvents } from "../../../../../packages/client/locks/districtMilestones.js";
import { applyLedgerRangeState, districtRangeState, ledgerCutoffView, type LedgerRangeCall } from "../../../../../packages/client/locks/ledgerRangeState.js";
import { ledgerRunProgress } from "./ledgerRunProgress.js";
import { predictedCutoff, type LedgerCutoffView } from "../../../../../packages/client/locks/predictedCutoff.js";

/** The text columns (Team, Status, Event). Other headers are centred. */
const TEXT_COLUMN_INDEXES: ReadonlySet<number> = new Set([0, 1, 3]);

export interface DistrictLedgerProps {
  artifact: DistrictArtifact;
  algorithm: PublishedAlgorithmId;
  season: number;
  /** Reports the Locked count so the tab strip shows the same number (`locksTabCounts.ts`). */
  onLockedCount?: (report: LocksTabLockedReport) => void;
}

function EventCell({ row }: { row: DistrictLedgerEventRow }) {
  return (
    <TableCell data-testid="district-ledger-event-cell" className="whitespace-nowrap align-middle">
      <span className="district-ledger-event-name">{districtLedgerShortEventName(row.eventName)}</span>
      <span className="district-ledger-event-stage">
        {row.week !== null && `Week ${String(row.week + 1)} · `}
        {stageWord(row.stage)}
      </span>
    </TableCell>
  );
}

/**
 * The one open drawer. `row` is undefined for the grand total. A team can have
 * two open event rows, so an event cell's eyebrow names its event.
 */
function Verdict({
  team,
  row,
  cell,
  cutoff,
  chance,
  status,
  season,
  isRookie,
}: {
  team: DistrictLedgerTeam;
  row: DistrictLedgerEventRow | undefined;
  cell: Extract<DistrictLedgerCell, { kind: "open" }>;
  cutoff: LedgerCutoffView;
  /** The raw chance the Status cell prints, if any. */
  chance: number | undefined;
  /** The displayed status, with any range call that withholds it. */
  status: { readonly status: DistrictLedgerShownState; readonly rangeCall?: LedgerRangeCall } | undefined;
  season: number;
  /** A veteran's Rookie All Star row is omitted, not shown at zero. */
  isRookie: boolean;
}) {
  const isGrandTotal = cell.cell === "grandTotal" || row === undefined;
  const cellTitle = isGrandTotal
    ? DISTRICT_LEDGER_VERDICT_CELL_TITLES.grandTotal
    : districtLedgerVerdictEventCellTitle(DISTRICT_LEDGER_VERDICT_CELL_TITLES[cell.cell], row.eventName);
  const model = buildVerdictModel({
    cell,
    cellTitle,
    teamNumber: team.teamNumber,
    nickname: team.nickname,
    season,
    isRookie,
    tier: "district",
    namedOutcomes: true,
    ...(isGrandTotal
      ? {
          grand: { verdict: ledgerGrandVerdict({ statusKey: status?.status, rangeCall: status?.rangeCall, chance }), cutoff },
          sourceChips: districtGrandSourceChips(districtEventContributions(team), team.rookieBonus),
        }
      : {}),
    ...(!isGrandTotal && cell.cell === "eventTotal"
      ? {
          total: { kind: "event" as const, eventName: row.eventName },
          sourceChips: verdictCategoryChips(row.cells, { season, tier: "district", isRookie }),
        }
      : {}),
  });
  return <VerdictDrawer model={model} />;
}

function DrawerRow({ columnCount, ...verdict }: Parameters<typeof Verdict>[0] & { columnCount: number }) {
  return (
    <TableRow data-testid="district-ledger-drawer" data-drawer-cell={verdict.cell.id} className="district-ledger-row--drawer">
      <TableCell colSpan={columnCount}>
        <Verdict {...verdict} />
      </TableCell>
    </TableRow>
  );
}

/**
 * Wrapped in a boundary: the grand total and point helpers throw rather than
 * invent a value, and that should cost this tab, not the whole page.
 */
export function DistrictLedger(props: DistrictLedgerProps) {
  return (
    <ErrorBoundary resource={`the ${DISTRICT_LEDGER_TAB_LABEL} tab`}>
      <DistrictLedgerContent {...props} />
    </ErrorBoundary>
  );
}

function DistrictLedgerContent({ artifact, algorithm, season, onLockedCount }: DistrictLedgerProps) {
  // `strict: false` with a local cast, since this control does not own the route's search type.
  const search = useSearch({ strict: false }) as { at?: string; drawerTeam?: number; drawerCell?: string };
  const navigate = useNavigate() as unknown as DistrictLedgerNavigate;

  const isMobile = useIsMobile();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TeamFilter>("all");

  /** The district tier events, in first seen order. */
  const districtEvents = useMemo(() => {
    const byKey = new Map<string, { eventKey: string; eventName: string; week: number | null }>();
    for (const team of artifact.teams) {
      for (const entry of districtTierEvents(team)) {
        if (!byKey.has(entry.eventKey)) byKey.set(entry.eventKey, { eventKey: entry.eventKey, eventName: entry.eventName, week: entry.week });
      }
    }
    return [...byKey.values()];
  }, [artifact]);

  /** Stage at Now, from the artifact's `state` blocks. */
  const nowStageByEvent = useMemo(() => {
    const map = new Map<string, DistrictStageFinality>();
    for (const team of artifact.teams) {
      for (const entry of districtTierEvents(team)) {
        if (map.has(entry.eventKey)) continue;
        map.set(entry.eventKey, deriveStageFromState(entry.state).final);
      }
    }
    return map;
  }, [artifact]);

  // A veteran's Rookie All Star row is omitted from the Awards drawer. No `awardProfile` means no entry.
  const isRookieByTeam = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const team of artifact.teams) {
      if (team.awardProfile !== undefined) map.set(team.teamKey, team.awardProfile.rookie);
    }
    return map;
  }, [artifact]);

  const inProgressKeys = useMemo(() => inProgressDistrictEventKeys(artifact), [artifact]);
  const startedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const team of artifact.teams) {
      for (const entry of districtTierEvents(team)) {
        if (deriveStageFromState(entry.state).started) keys.add(entry.eventKey);
      }
    }
    return [...keys].sort();
  }, [artifact]);

  // Chosen from the raw search param, not the resolved position, so artifacts,
  // timeline and stage do not form a cycle. A rewind needs every started
  // event's schedule; at Now only the events in progress are fetched.
  const rewinding = search.at !== undefined && search.at !== DISTRICT_TIMELINE_NOW_ID;
  const activeEventKeys = rewinding ? startedKeys : inProgressKeys;
  const artifacts = useDistrictEventArtifacts(activeEventKeys);
  const milestoneEvents = useMemo(() => districtMilestoneEvents(artifact, ["district"]), [artifact]);

  const timeline = useMemo(
    () => buildDistrictTimeline({ events: timelineEventsOf(districtEvents, milestoneEvents), eventArtifacts: artifacts.eventArtifacts }),
    [districtEvents, milestoneEvents, artifacts.eventArtifacts]
  );
  const positionIndex = resolveDistrictTimelinePosition(timeline, search.at);
  const atNow = positionIndex >= timeline.nowIndex;

  const stageByEvent = useMemo(
    () => districtStageAtPosition(timeline, positionIndex, nowStageByEvent),
    [timeline, positionIndex, nowStageByEvent]
  );

  /**
   * Two readings. `stageByEvent` is what has happened on the field: it feeds the
   * rewind and the run. `finalByEvent` is which categories' numbers are final:
   * it feeds the rows, the lock math and the points the run may take as known.
   */
  const nowFinalByEvent = useMemo(() => liveStageByEvent(artifact, ["district"]), [artifact]);
  const finalByEvent = useMemo(
    () => districtStageAtPosition(timeline, positionIndex, nowFinalByEvent),
    [timeline, positionIndex, nowFinalByEvent]
  );

  /**
   * A rewound stop simulates from the model as it stood then, never from a
   * stored prediction. Enabled from the raw `?at=` while loading, so no Live run
   * starts in between. An unknown id reads as Live.
   */
  const candidates = useMemo(() => districtEvents.map((event) => ({ eventKey: event.eventKey, tier: "district" as const, week: event.week })), [districtEvents]);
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

  // The drawer lives in the URL. An unknown team or cell id reads as closed.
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
    // `replace`: stepping through milestones should not fill the history.
    void navigate({ search: (prev) => ({ ...prev, at: id === DISTRICT_TIMELINE_NOW_ID ? undefined : id }), replace: true, resetScroll: false });
  }

  // The data hook credits a secured playoff minimum only to an event whose tier
  // it is given, never district by default.
  const tierByEvent = useMemo(() => new Map(allDistrictTierEventKeys(artifact).map((eventKey) => [eventKey, "district"] as const)), [artifact]);

  const data = useDistrictLedgerData({
    artifact,
    activeEventKeys,
    eventArtifacts: artifacts.eventArtifacts,
    stageByEvent,
    pointsFinalByEvent: finalByEvent,
    tierByEvent,
    asOf,
  });

  const runProgress = ledgerRunProgress({ artifactsLoading: artifacts.isLoading, runPending: data.runPending, runState: data.runState });

  // The one pending condition. The cells and the Status column both read it, so they cannot disagree.
  const distributionsPending = artifacts.isLoading || data.isLoading || data.runPending;

  const rows = useMemo(
    () =>
      buildDistrictLedgerRows({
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

  const statuses = useMemo(() => computeDistrictLedgerStatuses({ artifact, teams: rows.teams }), [artifact, rows.teams]);

  // A `null` run signature suppresses the chance run while the per event run is
  // in flight. "idle" is not in flight (nothing to simulate), so it passes "".
  const positionId = timeline.positions[positionIndex]?.id ?? DISTRICT_TIMELINE_NOW_ID;
  // While a rewound stop loads, the idle run is in flight, not "nothing to simulate".
  const runSignature =
    asOf?.status === "loading" ? null : data.runState.status === "complete" ? data.runState.signature : data.runState.status === "idle" ? "" : null;
  const chanceRun = useMemo(
    () =>
      buildAdvancementChanceRun({
        artifact,
        teams: rows.teams,
        statuses,
        runSignature,
        positionId,
        // The same map the rows were built from, so every event is drawn jointly.
        distributions: data.distributions,
      }),
    [artifact, rows.teams, statuses, runSignature, positionId, data.distributions]
  );

  const chanceState = useDistrictAdvancementChance(chanceRun);
  /** A result for a stale signature is still pending. */
  const chanceRunCurrent = chanceState.status === "complete" && chanceState.signature === chanceRun?.signature;

  // The midpoint rule's reading. It prints only where nothing is predicted (final,
  // absent, capacity unknown) or in the excluded team fallback. Its kind tells
  // the range state whether there is a prediction to make.
  const boundaryCutoff = useMemo(
    () =>
      predictedCutoff({
        teams: rows.teams,
        capacity: artifact.dcmpSlots,
        qualifiers: { awardQualified: new Set(statuses.awardQualified), prequalified: new Set(statuses.prequalified) },
        reservedSlots: statuses.reservedSlots,
      }),
    [rows.teams, artifact.dcmpSlots, statuses]
  );

  /**
   * Read by the chips, the counts, the stat line and every dashed rule. While
   * the boundary rule would predict:
   * 1. The chance run left no team out: the median of the simulated line, with
   *    its 10 to 90 range.
   * 2. It left a team out: the line would be over a smaller field, so the
   *    midpoint stands with no range, and other teams still get chances.
   * 3. Otherwise no figure (pending, or No call with its reason). Never print a
   *    line from fallback projections.
   */
  const rangeState = useMemo(
    () =>
      districtRangeState({
        boundaryKind: boundaryCutoff.kind,
        // Not the bare `runSignature`: before the run starts and while data loads
        // it looks like "nothing to run" and would flash No call.
        perEventRunSignature: distributionsPending ? null : (runSignature ?? ""),
        perEventRunFailed: data.runState.status === "error",
        run: {
          built: chanceRun !== undefined,
          status: chanceState.status,
          current: chanceRunCurrent,
          excludedTeams: chanceRun?.excludedTeams ?? [],
          ...(chanceState.status === "complete" && chanceState.cutoffByRun !== undefined ? { cutoffByRun: chanceState.cutoffByRun } : {}),
          ...(chanceState.status === "complete" ? { draws: chanceState.draws } : {}),
        },
      }),
    [boundaryCutoff.kind, distributionsPending, data.runState.status, runSignature, chanceRun, chanceState, chanceRunCurrent]
  );

  // Live only, once the championship has started: its field decides the shown
  // status (Locked, Declined or Locked out). `verdict`, the chance run and the
  // cutoff keep reading the raw `statuses`.
  const shownStatuses = useMemo(() => applyChampionshipFieldOverlay(statuses, artifact, { atLive: atNow }), [statuses, artifact, atNow]);

  // What the chips show. The chance run reads `statuses`, so there is no cycle.
  const displayStatuses = useMemo(() => applyLedgerRangeState(shownStatuses, rows.teams, rangeState), [shownStatuses, rows.teams, rangeState]);

  // The tab strip's Locked count.
  const lockedCount = displayStatuses.counts.locked;
  useEffect(() => {
    onLockedCount?.({ districtKey: artifact.districtKey, locked: lockedCount });
  }, [onLockedCount, artifact.districtKey, lockedCount]);

  const chances = useMemo(
    () =>
      chanceState.status === "complete" && chanceRunCurrent ? reconcileAdvancementChances(chanceState.chanceByTeam, displayStatuses) : undefined,
    [chanceState, chanceRunCurrent, displayStatuses]
  );
  /** `undefined` where nothing is printed. */
  const chanceLineFor = (teamKey: string): string | undefined => {
    const chance = chances?.byTeam.get(teamKey);
    return chance === undefined ? undefined : districtLedgerChanceLine(chance);
  };

  // One cutoff, for the stat line and every grand total rule. It describes the
  // whole district, not the filtered view.
  const cutoff = useMemo<LedgerCutoffView>(
    () =>
      ledgerCutoffView({
        state: rangeState,
        teams: rows.teams,
        displayStatus: (teamKey) => displayStatuses.byTeam.get(teamKey)?.status,
        settledView: () => ({ cutoff: boundaryCutoff, likely: undefined, districtOnly: false }),
        showLikelyRange: true,
      }),
    [rangeState, rows.teams, displayStatuses, boundaryCutoff]
  );
  const visibleTeams = useMemo(() => filterDistrictLedgerTeams(rows.teams, query), [rows.teams, query]);
  // Counts ignore the search box.
  const counts = useMemo(() => countTeams(rows.teams.map((team) => ({ group: teamGroupOf(displayStatuses.byTeam.get(team.teamKey)?.status) }))), [rows.teams, displayStatuses]);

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

  // At most one drawer. An unknown team or cell reads as closed.
  const openDrawer = useMemo(() => {
    if (search.drawerTeam === undefined || search.drawerCell === undefined) return undefined;
    const team = rows.teams.find((entry) => entry.teamNumber === search.drawerTeam);
    if (team === undefined) return undefined;
    // The row travels with the cell so the drawer can name the event.
    const candidates: { cell: DistrictLedgerCell; row: DistrictLedgerEventRow | undefined }[] = [
      ...team.rows.flatMap((row) => [...row.cells, row.eventTotal].map((cell) => ({ cell, row }))),
      { cell: team.grandTotal, row: undefined },
    ];
    const found = candidates.find((entry) => entry.cell.id === search.drawerCell);
    if (found === undefined || found.cell.kind !== "open") return undefined;
    return { team, cell: found.cell, row: found.row };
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
    <div className="flex flex-col gap-[var(--spacing-md)]" data-testid="district-ledger-tab">
      <Surface className="flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]" data-testid="district-ledger-controls">
        <LocksMilestonePicker timeline={timeline} events={milestoneEvents} at={search.at} positionIndex={positionIndex} onAtChange={handleAtChange} />
        {runProgress !== undefined && <LedgerRunProgressBar progress={runProgress} />}
      </Surface>
      <LocksToolbar query={query} onQueryChange={setQuery} filter={filter} onFilterChange={setFilter} counts={counts} />
      <LocksStats counts={counts} lockedOnPoints={displayStatuses.counts.locked} prequalified={displayStatuses.counts.prequalified} capacity={artifact.dcmpSlots} cutoff={cutoff} />
      {!isMobile && <LocksKey />}
      {visibleTeams.length === 0 && <p className="text-[var(--color-text-muted)]">{DISTRICT_LEDGER_NO_MATCHES}</p>}
      {/* A phone gets the same data as one block per team. */}
      {isMobile ? (
        <LedgerList season={season} algorithm={algorithm} onToggleCell={handleCellToggle} zone={zone} filter={filter} teams={placed.map(({ team, group }): ListTeam => {
            const status = displayStatuses.byTeam.get(team.teamKey);
            const isRookie = isRookieByTeam.get(team.teamKey) === true;
            const counted = team.rows.map((row) => rowCountedPoints(row));
            const drawer = openDrawer?.team.teamKey === team.teamKey ? openDrawer : undefined;
            const grand = listCell(team.grandTotal, { least: counted.reduce((sum, points) => sum + points, 0), grand: true });
            return {
              teamKey: team.teamKey,
              teamNumber: team.teamNumber,
              nickname: team.nickname,
              position: team.position,
              group,
              prequalified: status?.status === "prequalified",
              median: team.projection,
              earned: team.earnedAtPosition,
              status: <StatusBadge status={status} chanceLine={chanceLineFor(team.teamKey)} placeholder={ledgerRangeCallChip(status?.rangeCall, displayStatuses.noCallReason)} />,
              grand,
              likely: likelyTotalWords(grand),
              sections: team.rows.map((row, rowIndex) => ({
                key: row.eventKey,
                title: districtLedgerShortEventName(row.eventName),
                note: `${row.week !== null ? `Wk ${String(row.week + 1)} · ` : ""}${stageWord(row.stage)}`,
                total: listCell(row.eventTotal, { least: counted[rowIndex] }),
                cells: row.cells.map((cell) => listCell(cell, { pricing: { season, tier: "district", isRookie } })),
              })),
              openCellId: drawer?.cell.id,
              detail:
                drawer === undefined ? undefined : (
                  <Verdict team={team} row={drawer.row} cell={drawer.cell} cutoff={cutoff} chance={chances?.byTeam.get(team.teamKey)} status={status} season={season} isRookie={isRookie} />
                ),
            };
          })} />
      ) : (
      <div className="data-card w-full min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
        <Table className="district-ledger-table">
          <TableHeader>
            <TableRow>
              {DISTRICT_LEDGER_COLUMN_LABELS.map((label, index) => (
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
                    <TableCell colSpan={DISTRICT_LEDGER_COLUMN_LABELS.length}>{zone !== undefined && <ZoneWords zone={zone} />}</TableCell>
                  </TableRow>,
                ];
              }
              if (item.kind === "more") {
                return [
                  <TableRow key={`more-${item.group}`} className="district-ledger-row--more">
                    <TableCell colSpan={DISTRICT_LEDGER_COLUMN_LABELS.length}>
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
              // The chip that replaces an In range or Out of range call while it is withheld.
              const status = displayStatuses.byTeam.get(team.teamKey);
              const withheldChip = ledgerRangeCallChip(status?.rangeCall, displayStatuses.noCallReason);
              // What the lock math counts, for the cells that print a total and nothing else.
              const countedByRow = team.rows.map((row) => rowCountedPoints(row));
              const countedForTeam = countedByRow.reduce((sum, counted) => sum + counted, 0);
              const dataRows =
                team.rows.length === 0
                  ? [
                      <TableRow
                        key={team.teamKey}
                        data-testid="district-ledger-row"
                        data-team={team.teamKey}
                        data-group={group}
                        className="district-ledger-row--team-start"
                      >
                        <TeamCell team={team} season={season} algorithm={algorithm} />
                        <StatusCell status={status} rowSpan={1} chanceLine={chanceLineFor(team.teamKey)} placeholder={withheldChip} />
                        <LedgerCell cell={team.grandTotal} interaction={interaction} least={countedForTeam} />
                        <TableCell colSpan={DISTRICT_LEDGER_COLUMN_LABELS.length - 3} className="text-[var(--color-text-muted)]">
                          {DISTRICT_LEDGER_UNAVAILABLE_CELL}
                        </TableCell>
                      </TableRow>,
                    ]
                  : team.rows.map((row, rowIndex) => (
                      <TableRow
                        key={`${team.teamKey}-${row.eventKey}`}
                        data-testid="district-ledger-row"
                        data-team={team.teamKey}
                        data-group={group}
                        className={rowIndex === 0 ? "district-ledger-row--team-start" : "district-ledger-row--team-inner"}
                      >
                        {rowIndex === 0 && <TeamCell team={team} season={season} algorithm={algorithm} />}
                        {rowIndex === 0 && (
                          <StatusCell
                            status={status}
                            rowSpan={Math.max(team.rowCount, 1)}
                            chanceLine={chanceLineFor(team.teamKey)}
                            placeholder={withheldChip}
                          />
                        )}
                        {rowIndex === 0 && (
                          <TableCell rowSpan={Math.max(team.rowCount, 1)} data-testid="district-ledger-grand-total" className="numeric-cell align-middle">
                            <GrandTotalContent cell={team.grandTotal} interaction={interaction} least={countedForTeam} />
                          </TableCell>
                        )}
                        <EventCell row={row} />
                        <LedgerCell cell={row.eventTotal} interaction={interaction} variant="total" least={countedByRow[rowIndex]} />
                        {row.cells.map((cell) => (
                          <LedgerCell
                            key={cell.id}
                            cell={cell}
                            interaction={interaction}
                            pricing={{ season, tier: "district", isRookie: isRookieByTeam.get(team.teamKey) === true }}
                          />
                        ))}
                      </TableRow>
                    ));
              if (openDrawer?.team.teamKey !== team.teamKey) return dataRows;
              return [
                ...dataRows,
                <DrawerRow
                  key={`${team.teamKey}-drawer`}
                  team={team}
                  row={openDrawer.row}
                  cell={openDrawer.cell}
                  cutoff={cutoff}
                  columnCount={DISTRICT_LEDGER_COLUMN_LABELS.length}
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
      <p className="text-[var(--color-text-muted)]" data-testid="district-ledger-caveat">
        {DISTRICT_LEDGER_CAVEAT} {DISTRICT_LEDGER_PROVENANCE}
      </p>
    </div>
  );
}
