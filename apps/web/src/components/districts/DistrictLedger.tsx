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
import { useCallback, useMemo } from "react";
import { LedgerList, likelyTotalWords, listCell, type ListTeam } from "./LedgerList.js";
import { LocksFrame } from "./LocksChrome.js";
import type { LocksTabLockedReport } from "./locksTabCounts.js";
import { EmptyState } from "@/components/StateViews";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { TableCell, TableRow } from "@/components/ui/table";
import type { DistrictArtifact } from "../../../../../packages/wire/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
// Shared with the Champ Locks tab; do not copy them here.
import { GrandTotalContent, LedgerCell, StatusBadge, StatusCell, TeamCell, ledgerRangeCallChip, stageWord, type CellInteraction } from "./LedgerParts.js";
import {
  DISTRICT_LEDGER_COLUMN_LABELS,
  DISTRICT_LEDGER_TAB_LABEL,
  DISTRICT_LEDGER_UNAVAILABLE_CELL,
  DISTRICT_LEDGER_VERDICT_CELL_TITLES,
  districtLedgerChanceLine,
  districtLedgerShortEventName,
  districtLedgerVerdictEventCellTitle,
} from "./districtLedgerCopy.js";
import { buildVerdictModel, districtGrandSourceChips, ledgerGrandVerdict, verdictCategoryChips } from "./ledgerVerdict.js";
import { VerdictDrawer } from "./LedgerVerdictDrawer.js";
import { reconcileAdvancementChances } from "../../../../../packages/client/locks/districtLedgerChances.js";
import { applyChampionshipFieldOverlay, type DistrictLedgerShownState } from "../../../../../packages/client/locks/districtFieldOverlay.js";
import {
  districtEventContributions,
  rowCountedPoints,
  type DistrictLedgerCell,
  type DistrictLedgerEventRow,
  type DistrictLedgerTeam,
} from "../../../../../packages/client/locks/districtLedgerRows.js";
import { applyLedgerRangeState, ledgerCutoffView, type LedgerRangeCall } from "../../../../../packages/client/locks/ledgerRangeState.js";
import type { LedgerCutoffView } from "../../../../../packages/client/locks/predictedCutoff.js";
import { useLocksModel, useLocksView } from "./useLocksModel.js";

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
  const model = useLocksModel("district", artifact);
  const { search, isRookieByTeam, atNow, districtRows: rows, districtStatuses: statuses, districtChanceState: chanceState, districtRange: rangeState, districtBoundary: boundaryCutoff } = model;

  // Live only, once the championship has started: its field decides the shown
  // status (Locked, Declined or Locked out). `verdict`, the chance run and the
  // cutoff keep reading the raw `statuses`.
  const shownStatuses = useMemo(() => applyChampionshipFieldOverlay(statuses, artifact, { atLive: atNow }), [statuses, artifact, atNow]);

  // What the chips show. The chance run reads `statuses`, so there is no cycle.
  const displayStatuses = useMemo(() => applyLedgerRangeState(shownStatuses, rows.teams, rangeState), [shownStatuses, rows.teams, rangeState]);
  const statusOf = useCallback((teamKey: string) => displayStatuses.byTeam.get(teamKey)?.status, [displayStatuses]);

  const chances = useMemo(
    () => (chanceState.status === "complete" && model.districtRunCurrent ? reconcileAdvancementChances(chanceState.chanceByTeam, displayStatuses) : undefined),
    [chanceState, model.districtRunCurrent, displayStatuses]
  );
  /** `undefined` where nothing is printed. */
  const chanceLineFor = (teamKey: string): string | undefined => {
    const chance = chances?.byTeam.get(teamKey);
    return chance === undefined ? undefined : districtLedgerChanceLine(chance);
  };

  const cutoff = useMemo<LedgerCutoffView>(
    () =>
      ledgerCutoffView({
        state: rangeState,
        teams: rows.teams,
        displayStatus: statusOf,
        settledView: () => ({ cutoff: boundaryCutoff, likely: undefined, districtOnly: false }),
        showLikelyRange: true,
      }),
    [rangeState, rows.teams, statusOf, boundaryCutoff]
  );

  const view = useLocksView(model, { teams: rows.teams, statusOf, cutoff, districtKey: artifact.districtKey, locked: displayStatuses.counts.locked, onLockedCount });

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
    <LocksFrame
      testId="district-ledger-tab"
      caveatTestId="district-ledger-caveat"
      model={model}
      runProgress={model.runProgress}
      view={view}
      stats={{ lockedOnPoints: displayStatuses.counts.locked, prequalified: displayStatuses.counts.prequalified, capacity: artifact.dcmpSlots, cutoff }}
      columns={DISTRICT_LEDGER_COLUMN_LABELS}
      // A phone gets the same data as one block per team.
      renderList={() => (
        <LedgerList season={season} algorithm={algorithm} onToggleCell={model.toggleCell} zone={view.zone} filter={model.filter} teams={view.placed.map(({ team, group }): ListTeam => {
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
      )}
      renderTeam={({ team, group }) => {
        const interaction: CellInteraction = {
          openCellId: openDrawer?.team.teamKey === team.teamKey ? openDrawer.cell.id : undefined,
          onToggle: (cellId) => model.toggleCell(team.teamNumber, cellId),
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
                <TableRow key={team.teamKey} data-testid="district-ledger-row" data-team={team.teamKey} data-group={group} className="district-ledger-row--team-start">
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
                  {rowIndex === 0 && <StatusCell status={status} rowSpan={Math.max(team.rowCount, 1)} chanceLine={chanceLineFor(team.teamKey)} placeholder={withheldChip} />}
                  {rowIndex === 0 && (
                    <TableCell rowSpan={Math.max(team.rowCount, 1)} data-testid="district-ledger-grand-total" className="numeric-cell align-middle">
                      <GrandTotalContent cell={team.grandTotal} interaction={interaction} least={countedForTeam} />
                    </TableCell>
                  )}
                  <EventCell row={row} />
                  <LedgerCell cell={row.eventTotal} interaction={interaction} variant="total" least={countedByRow[rowIndex]} />
                  {row.cells.map((cell) => (
                    <LedgerCell key={cell.id} cell={cell} interaction={interaction} pricing={{ season, tier: "district", isRookie: isRookieByTeam.get(team.teamKey) === true }} />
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
      }}
    />
  );
}
