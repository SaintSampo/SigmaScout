/**
 * The event Teams tab: teams in TBA's official rank order, or in the algorithm's
 * Total order when there is none.
 *
 * `buildTeamsRows` returns both the rows and `orderSource`, so "is there an
 * official ranking" is decided in one place.
 *
 * Sorting is local state, not a URL param, since it is not a view worth sharing.
 * Re-sorting never recomputes `displayRank`.
 */
import { Surface } from "@/components/kit/Surface";
import { formatRating, formatRatingNumber } from "@/lib/formatRating";
import { columnSizingFeature, createColumnHelper, tableFeatures, useTable } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { InfoIcon } from "lucide-react";
import { MetricValue } from "@/components/MetricValue";
import { TotalSigmaValue, totalColumnHeader, totalColumnWidth } from "@/components/TotalSigmaValue";
import { EmptyState, RosterRatingsNote } from "@/components/StateViews";
import { SkeletonRows } from "@/components/Skeletons";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TierKeyRow } from "@/components/team/TierKeyRow";
import { algorithmDisplayLabel } from "@/components/ribbon/AlgorithmSelect";
import {
  NICKNAME_COLUMN_WIDTH_NARROW_PX,
  RANK_COLUMN_WIDTH_NARROW_PX,
  RECORD_COLUMN_WIDTH_NARROW_PX,
  TEAM_NUMBER_COLUMN_WIDTH_NARROW_PX,
} from "@/components/teams-table/columns";
import { useIsMobile, useIsF3MetricFirstWidth } from "@/lib/breakpoints";
import { METRIC_GROUPS, withDerivedGroupMetrics } from "@/lib/metricGroups";
import { TOTAL_KEY } from "@/lib/metricKeys";
import { isRosterOnlySeason, NO_TEAMS_SIGNED_UP_HEADING, noTeamsSignedUpBody, rosterRatingHeader } from "@/lib/seasonGame";
import { teamNumberFromKey } from "../../../../../packages/client/teamKey";
import { resolveMetricTier, tierForPercentile, type Tier } from "@/lib/tiers";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import { SIGMA_METRIC_KEY } from "../../../../../packages/harness/sigmaScore.js";
import type { EventArtifact, SeasonTierCuts } from "../../../../../packages/harness/pageArtifacts.js";

type EventTeam = EventArtifact["teams"][number];
type EventTeamMetrics = EventTeam["metrics"];
type EventTeamRecord = NonNullable<EventTeam["record"]>;

export type TeamsOrderSource = "official" | "fallback" | "live";

/** One team's row. `record` and `rp` are never defaulted. */
export interface TeamsRow {
  teamKey: string;
  teamNumber: number;
  nickname: string;
  displayRank: number | undefined;
  record: EventTeamRecord | undefined;
  rp: number | undefined;
  metrics: EventTeamMetrics;
}

export interface TeamsRowModel {
  rows: TeamsRow[];
  orderSource: TeamsOrderSource;
}

function byTeamNumberAscending(a: { teamNumber: number }, b: { teamNumber: number }): number {
  return a.teamNumber - b.teamNumber;
}

interface TeamsRowBase {
  teamKey: string;
  teamNumber: number;
  nickname: string;
  rank: number | undefined;
  record: EventTeamRecord | undefined;
  rp: number | undefined;
  metrics: EventTeamMetrics;
}

/** By rank, unranked last, ties by team number. */
function byOfficialRank(a: TeamsRowBase, b: TeamsRowBase): number {
  if (a.rank === undefined && b.rank === undefined) return byTeamNumberAscending(a, b);
  if (a.rank === undefined) return 1;
  if (b.rank === undefined) return -1;
  if (a.rank !== b.rank) return a.rank - b.rank;
  return byTeamNumberAscending(a, b);
}

/** By Total descending, missing last, ties by team number. */
function byFallbackTotal(a: TeamsRowBase, b: TeamsRowBase): number {
  const totalA = a.metrics[TOTAL_KEY]?.value;
  const totalB = b.metrics[TOTAL_KEY]?.value;
  if (totalA === undefined && totalB === undefined) return byTeamNumberAscending(a, b);
  if (totalA === undefined) return 1;
  if (totalB === undefined) return -1;
  if (totalA !== totalB) return totalB - totalA;
  return byTeamNumberAscending(a, b);
}

/**
 * The ordered rows and their `orderSource`. "live" means the live tick counted
 * the ranks (a ranked `standings` marker) and behaves like "official". An
 * unranked marker counted only records, so it does not make "live". "official"
 * needs just one ranked team, since a withdrawn team can lack a rank.
 */
export function buildTeamsRows(artifact: EventArtifact, algorithmId: string): TeamsRowModel {
  void algorithmId; // reserved for signature symmetry with the column builder; the fallback ordering axis (TOTAL_KEY) is algorithm-agnostic once published

  const orderSource: TeamsOrderSource =
    artifact.standings?.ranked === true ? "live" : artifact.teams.some((team) => team.rank !== undefined) ? "official" : "fallback";

  const base: TeamsRowBase[] = artifact.teams.map((team) => {
    const teamNumber = team.teamNumber ?? teamNumberFromKey(team.teamKey);
    return {
      teamKey: team.teamKey,
      teamNumber,
      nickname: team.nickname ?? `Team ${teamNumber}`,
      rank: team.rank,
      record: team.record,
      rp: team.rp,
      // Adds any group entries this season supports. See `lib/metricGroups.ts`.
      metrics: withDerivedGroupMetrics(team.metrics, artifact.season),
    };
  });

  const ordered = [...base].sort(orderSource === "fallback" ? byFallbackTotal : byOfficialRank);

  const rows: TeamsRow[] = ordered.map((row, index) => ({
    teamKey: row.teamKey,
    teamNumber: row.teamNumber,
    nickname: row.nickname,
    // Fallback ranks are the position in this order.
    displayRank: orderSource === "fallback" ? index + 1 : row.rank,
    record: row.record,
    rp: row.rp,
    metrics: row.metrics,
  }));

  return { rows, orderSource };
}

/** "W-L-T", or "" when absent. */
export function formatEventRecord(record: EventTeamRecord | undefined): string {
  if (record === undefined) return "";
  return `${record.wins}-${record.losses}-${record.ties}`;
}

export function teamsFallbackNotice(algorithmLabel: string): string {
  return `This event has no official TBA ranking. Teams below are ordered by ${algorithmLabel}'s rank instead.`;
}

/** The live order can differ from TBA's on exact ties, surrogates and disqualifications. */
export function teamsLiveNotice(): string {
  return "These standings are counted from the results posted so far and can differ from the official order.";
}

/** For an event with no played qual match yet. */
export function teamsPreEventNotice(algorithmLabel: string): string {
  return `Official rankings appear once qualification results post. Until then teams are ordered by ${algorithmLabel}'s rank.`;
}

/** For counted records standing in before TBA's rankings arrive. */
export function teamsAwaitingOfficialNotice(algorithmLabel: string): string {
  return `Official rankings have not arrived yet. Teams are ordered by ${algorithmLabel}'s rank for now.`;
}

/** Which notice shows above the table. */
export type TeamsNotice = "none" | "counted" | "pre-event" | "awaiting-official" | "no-official";

/**
 * Picks the notice from `orderSource`, so notice and order agree. "no-official"
 * needs a played qual match: an event that has not started, or is still waiting
 * on rankings, is not one TBA declined to rank.
 */
export function teamsNoticeFor(artifact: EventArtifact, orderSource: TeamsOrderSource): TeamsNotice {
  if (orderSource === "official") return "none";
  if (orderSource === "live") return "counted";
  if (!artifact.matches.some((match) => match.compLevel === "qm")) return "pre-event";
  return artifact.standings !== undefined ? "awaiting-official" : "no-official";
}

/** Restores trailing zeros JSON drops. Mirrors `ROUNDING_RULE.rankingPoints`; change both together. */
export const TEAMS_RP_DECIMALS = 2;

export type TeamsSortDir = "asc" | "desc";

/** The active sort. `null` is the default order. */
export interface TeamsSort {
  readonly key: string;
  readonly dir: TeamsSortDir;
}

/** Columns whose headers sort. */
export const TEAMS_SORTABLE_COLUMN_IDS: readonly string[] = ["rank", "rp", "total", ...METRIC_GROUPS.map((group) => group.metricKey)];

/** The value a column sorts on, or `undefined`. */
export function teamsSortValue(row: TeamsRow, columnId: string): number | undefined {
  if (columnId === "rank") return row.displayRank;
  if (columnId === "rp") return row.rp;
  if (columnId === "total") return row.metrics[TOTAL_KEY]?.value;
  return row.metrics[columnId]?.value;
}

/** A sorted copy. Missing values go last in both directions; ties by team number. */
export function sortTeamsRows(rows: readonly TeamsRow[], sort: TeamsSort): TeamsRow[] {
  const direction = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const valueA = teamsSortValue(a, sort.key);
    const valueB = teamsSortValue(b, sort.key);
    if (valueA === undefined && valueB === undefined) return byTeamNumberAscending(a, b);
    if (valueA === undefined) return 1;
    if (valueB === undefined) return -1;
    if (valueA !== valueB) return (valueA - valueB) * direction;
    return byTeamNumberAscending(a, b);
  });
}

/** The active column flips direction; Rank starts ascending, others descending. */
export function nextTeamsSort(current: TeamsSort | null, columnId: string): TeamsSort {
  if (current !== null && current.key === columnId) {
    return { key: columnId, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { key: columnId, dir: columnId === "rank" ? "asc" : "desc" };
}

/** The sort applied: `null` if its column is not visible. */
export function effectiveTeamsSort(sort: TeamsSort | null, visibleIds: ReadonlySet<string>): TeamsSort | null {
  if (sort === null || !visibleIds.has(sort.key)) return null;
  return sort;
}

/**
 * A rating copied from an earlier season carries only its published `tier`, with
 * no percentile and no cuts to resolve one from.
 */
function metricTier(entry: EventTeamMetrics[string] | undefined, metricKey: string, tierCuts: SeasonTierCuts | undefined): Tier | undefined {
  return resolveMetricTier(entry, metricKey, tierCuts) ?? entry?.tier;
}

/** Module level. No column is frozen. */
const features = tableFeatures({ columnSizingFeature });
const columnHelper = createColumnHelper<typeof features, TeamsRow>();

function cellClassName(columnId: string): string {
  return columnId === "nickname" ? "truncate text-role-body" : "numeric-cell text-role-body";
}

/**
 * The column set comes from `METRIC_GROUPS`, never from a row's keys.
 * `ratingsSeason` is set when the ratings are an earlier season's, so the Total
 * header names that season.
 */
function buildTeamsColumns(
  algorithmId: string,
  season: number,
  orderSource: TeamsOrderSource,
  isNarrow: boolean,
  tierCuts: SeasonTierCuts | undefined,
  ratingsSeason: number | undefined = undefined,
  metricFirst: boolean = isNarrow
) {
  const linkYear = season;
  // `algorithmId` was validated by the route's search schema.
  const algorithm = algorithmId as PublishedAlgorithmId;
  const rankHeader = orderSource === "fallback" ? `${algorithmDisplayLabel(algorithm)} Rank` : "Rank";

  const recordColumn = columnHelper.accessor("record", {
    header: "Record",
    size: isNarrow ? RECORD_COLUMN_WIDTH_NARROW_PX : 100,
    cell: (info) => <span className="numeric-cell">{formatEventRecord(info.getValue())}</span>,
  });

  // RP is TBA's raw statistic with no percentile, so it is never tiered.
  const rpColumn = columnHelper.accessor("rp", {
    id: "rp",
    header: "RP",
    size: 84,
    cell: (info) => {
      const value = info.getValue();
      return <span className="numeric-cell">{value === undefined ? "" : value.toFixed(TEAMS_RP_DECIMALS)}</span>;
    },
  });

  // Total leads the metrics, so it is above the fold on a phone. Sigma comes from
  // the event's own standings, not from the large Teams artifact.
  const totalColumn = columnHelper.accessor((row) => row.metrics[TOTAL_KEY], {
    id: "total",
    header: ratingsSeason !== undefined ? rosterRatingHeader(algorithmDisplayLabel(algorithmId as PublishedAlgorithmId), ratingsSeason) : totalColumnHeader(algorithmId),
    size: totalColumnWidth(algorithmId, 120),
    cell: (info) => {
      const entry = info.getValue();
      const sigmaEntry = info.row.original.metrics[SIGMA_METRIC_KEY];
      return (
        <TotalSigmaValue whole
          total={entry}
          totalTier={metricTier(entry, TOTAL_KEY, tierCuts)}
          // No Sigma cut is published, so Sigma uses its percentile.
          sigma={sigmaEntry !== undefined ? { value: sigmaEntry.value, tier: tierForPercentile(sigmaEntry.percentile) ?? sigmaEntry.tier } : undefined}
        />
      );
    },
  });

  const metricGroupColumns = [totalColumn, ...METRIC_GROUPS.map((group) =>
    columnHelper.accessor((row) => row.metrics[group.metricKey], {
      id: group.metricKey,
      header: group.label,
      size: 120,
      cell: (info) => {
        const entry = info.getValue();
        return <MetricValue whole metric={entry} tier={resolveMetricTier(entry, group.metricKey, tierCuts)} />;
      },
    }),
  )];

  return columnHelper.columns([
    // In fallback mode the header names the algorithm, so its order is never read
    // as official. That longer header needs 96px at every width.
    columnHelper.accessor((row) => row.displayRank, {
      id: "rank",
      header: rankHeader,
      size: orderSource === "fallback" ? 96 : isNarrow ? RANK_COLUMN_WIDTH_NARROW_PX : 72,
      cell: (info) => {
        const value = info.getValue();
        return <span className="numeric-cell">{value === undefined ? "" : value}</span>;
      },
    }),
    columnHelper.accessor("teamNumber", {
      header: "Team #",
      size: isNarrow ? TEAM_NUMBER_COLUMN_WIDTH_NARROW_PX : 88,
      cell: (info) => (
        <Link to="/team/$teamNumber" params={{ teamNumber: String(info.getValue()) }} search={{ year: linkYear, algorithm, tab: "overview" }}>
          {info.getValue()}
        </Link>
      ),
    }),
    columnHelper.accessor("nickname", {
      // The column id stays "nickname": test ids and e2e selectors use it.
      header: "Team Name",
      size: isNarrow ? NICKNAME_COLUMN_WIDTH_NARROW_PX : 220,
      cell: (info) => (
        <Link
          to="/team/$teamNumber"
          params={{ teamNumber: String(info.row.original.teamNumber) }}
          search={{ year: linkYear, algorithm, tab: "overview" }}
          title={info.getValue()}
          // `truncate` must sit on the anchor itself, or the cell clips the text
          // with no ellipsis.
          className="block max-w-full truncate"
        >
          {info.getValue()}
        </Link>
      ),
    }),
    // On narrow screens the first metric leads Record and RP, so a tiered value
    // is on the first screen.
    ...(metricFirst ? metricGroupColumns.slice(0, 1) : []),
    recordColumn,
    rpColumn,
    ...(metricFirst ? metricGroupColumns.slice(1) : metricGroupColumns),
  ]);
}

export interface TeamsTabProps {
  artifact: EventArtifact;
  algorithmId: string;
  season: number;
}

/** The pending state's skeleton row count. */
export const TEAMS_SKELETON_ROW_COUNT = 8;

/**
 * Pending state. It always uses the bare "Rank" header, since the fallback is not
 * known yet.
 */
export function TeamsTabSkeleton({ algorithmId, season }: { algorithmId: string; season: number }) {
  // A roster only season loads as identity plus one rating column. The year the
  // rating is from is in the file, so the header names only the algorithm.
  const rosterOnly = isRosterOnlySeason(season);
  const headers = rosterOnly
    ? ["Team #", "Team Name", algorithmDisplayLabel(algorithmId as PublishedAlgorithmId)]
    : ["Rank", "Team #", "Team Name", "Record", "RP", totalColumnHeader(algorithmId), ...METRIC_GROUPS.map((group) => group.label)];

  return (
    <div className="flex flex-col gap-[var(--spacing-md)]">
      {!rosterOnly && <TierKeyRow />}
      <div className="data-card w-fit max-w-full min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
        <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0 }}>
          <TableHeader>
            <TableRow>
              {headers.map((label) => (
                <TableHead key={label} className="text-role-label truncate">
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            <SkeletonRows rows={TEAMS_SKELETON_ROW_COUNT} columns={headers.length} />
          </TableBody>
        </table>
      </div>
    </div>
  );
}

/**
 * The event Teams tab. A roster only season (listed before its game is out)
 * shows Team #, Team Name and, when the file carries `ratingsSeason`, that
 * earlier season's rating, highest first, under one banner. Artifact strings
 * render as text only.
 */
export function TeamsTab({ artifact, algorithmId, season }: TeamsTabProps) {
  const isNarrow = useIsMobile();
  const isF3Width = useIsF3MetricFirstWidth();
  const rosterOnly = isRosterOnlySeason(season);
  // A roster has no ranks, so the fallback order applies: rating high to low,
  // unrated teams last by number.
  const { rows, orderSource } = useMemo(() => buildTeamsRows(artifact, algorithmId), [artifact, algorithmId]);
  const ratingsSeason = rosterOnly ? artifact.ratingsSeason : undefined;
  const notice = teamsNoticeFor(artifact, orderSource);
  const algorithmLabel = algorithmDisplayLabel(algorithmId as PublishedAlgorithmId);
  const columns = useMemo(() => {
    const all = buildTeamsColumns(algorithmId, season, orderSource, isNarrow, artifact.tierCuts, ratingsSeason);
    if (!rosterOnly) return all;
    // Identity columns, plus the rating when the file has one.
    return all.filter((column) => {
      const def = column as { id?: string; accessorKey?: string };
      const id = def.id ?? def.accessorKey;
      return id === "teamNumber" || id === "nickname" || (id === "total" && ratingsSeason !== undefined);
    });
  }, [algorithmId, season, orderSource, isNarrow, artifact.tierCuts, rosterOnly, ratingsSeason]);

  // Both the click handler and the headers read the effective sort.
  const [sort, setSort] = useState<TeamsSort | null>(null);
  const visibleSortableIds = useMemo(() => {
    const ids = (columns as unknown as ReadonlyArray<{ id?: string; accessorKey?: string }>).map((column) => column.id ?? column.accessorKey);
    return new Set(ids.filter((id): id is string => id !== undefined && TEAMS_SORTABLE_COLUMN_IDS.includes(id)));
  }, [columns]);
  const activeSort = effectiveTeamsSort(sort, visibleSortableIds);
  const sortedRows = useMemo(() => (activeSort === null ? rows : sortTeamsRows(rows, activeSort)), [rows, activeSort]);

  const table = useTable({
    features,
    columns,
    data: sortedRows,
  });

  if (artifact.teams.length === 0) {
    const eventName = artifact.name ?? artifact.eventKey;
    if (rosterOnly) {
      return <EmptyState heading={NO_TEAMS_SIGNED_UP_HEADING} body={noTeamsSignedUpBody(eventName)} />;
    }
    return <EmptyState heading={`No teams for ${eventName}`} body={`No teams found for ${eventName}. Check back later.`} />;
  }

  return (
    <div className="flex flex-col gap-[var(--spacing-md)]">
      {(!rosterOnly || ratingsSeason !== undefined) && <TierKeyRow ratingsSeason={ratingsSeason} />}
      {rosterOnly && <RosterRatingsNote season={season} ratingsSeason={ratingsSeason} />}
      {!rosterOnly && notice === "no-official" && (
        <div
          data-testid="teams-fallback-banner"
          className="flex items-center gap-[var(--spacing-sm)] rounded-[var(--radius)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-role-body text-[var(--color-text-muted)]"
        >
          <InfoIcon aria-hidden="true" className="size-4 shrink-0" />
          <span>{teamsFallbackNotice(algorithmLabel)}</span>
        </div>
      )}
      {!rosterOnly && (notice === "pre-event" || notice === "awaiting-official") && (
        <div
          data-testid="teams-pending-banner"
          className="flex items-center gap-[var(--spacing-sm)] rounded-[var(--radius)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-role-body text-[var(--color-text-muted)]"
        >
          <InfoIcon aria-hidden="true" className="size-4 shrink-0" />
          <span>{notice === "pre-event" ? teamsPreEventNotice(algorithmLabel) : teamsAwaitingOfficialNotice(algorithmLabel)}</span>
        </div>
      )}
      {!rosterOnly && notice === "counted" && (
        <div
          data-testid="teams-live-banner"
          className="flex items-center gap-[var(--spacing-sm)] rounded-[var(--radius)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-role-body text-[var(--color-text-muted)]"
        >
          <InfoIcon aria-hidden="true" className="size-4 shrink-0" />
          <span>{teamsLiveNotice()}</span>
        </div>
      )}
      {isNarrow && (
        <TeamsPhoneRows rows={sortedRows} season={season} algorithm={algorithmId as PublishedAlgorithmId} tierCuts={artifact.tierCuts} rosterOnly={rosterOnly} ratingsSeason={ratingsSeason} sortKey={activeSort?.key} sortKeys={[...visibleSortableIds]} onSortChange={(key) => setSort(key === "rank" ? null : { key, dir: "desc" })} />
      )}
      {!isNarrow && (
      <div data-testid="teams-table-scroll" className="data-card w-fit max-w-full min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
        <table
          style={{
            // `fixed` keeps every column at its declared size.
            tableLayout: "fixed",
            width: "100%",
            minWidth: table.getTotalSize(),
            borderCollapse: "separate",
            borderSpacing: 0,
          }}
        >
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const isSortable = visibleSortableIds.has(header.column.id);
                  const isActive = isSortable && activeSort?.key === header.column.id;
                  const ariaSort = !isSortable ? undefined : isActive ? (activeSort?.dir === "asc" ? "ascending" : "descending") : "none";
                  return (
                    <TableHead
                      key={header.id}
                      data-testid={`teams-header-${header.column.id}`}
                      aria-sort={ariaSort}
                      className="text-role-label truncate"
                      style={{
                        width: header.getSize(),
                        background: "var(--color-bg-surface)",
                      }}
                    >
                      {isSortable ? (
                        <button
                          type="button"
                          className="tap-target inline-flex items-center gap-[var(--spacing-xs)]"
                          onClick={() => setSort(nextTeamsSort(activeSort, header.column.id))}
                        >
                          <table.FlexRender header={header} />
                          {isActive && (
                            <span aria-hidden="true" className="text-[var(--color-accent)]">
                              {activeSort?.dir === "asc" ? "▲" : "▼"}
                            </span>
                          )}
                        </button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </TableHead>
                  );
                })}
                {/* A sizeless filler takes the slack, so real columns keep their size. */}
                <TableHead aria-hidden="true" style={{ padding: 0, background: "var(--color-bg-surface)" }} />
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map((row) => (
              <TableRow key={row.id} data-testid="teams-row" data-team-number={row.original.teamNumber}>
                {row.getAllCells().map((cell) => (
                  <TableCell
                    key={cell.id}
                    data-testid={`teams-cell-${cell.column.id}`}
                    className={cellClassName(cell.column.id)}
                    style={{ width: cell.column.getSize() }}
                  >
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
                {/* Matches the header's filler. */}
                <TableCell aria-hidden="true" style={{ padding: 0 }} />
              </TableRow>
            ))}
          </TableBody>
        </table>
      </div>
      )}
    </div>
  );
}


function phoneSortLabel(key: string): string {
  if (key === "rank") return "Event rank";
  if (key === "rp") return "Ranking points";
  if (key === "total") return "Rating";
  return METRIC_GROUPS.find((group) => group.metricKey === key)?.label ?? key;
}

/**
 * The teams on a phone, one row each. The number on the right is the sort metric,
 * or the rating in rank order.
 */
function TeamsPhoneRows({
  rows,
  season,
  algorithm,
  tierCuts,
  rosterOnly,
  ratingsSeason,
  sortKey,
  sortKeys,
  onSortChange,
}: {
  rows: readonly TeamsRow[];
  season: number;
  algorithm: PublishedAlgorithmId;
  tierCuts: EventArtifact["tierCuts"];
  rosterOnly: boolean;
  /** Set when a roster's ratings are an earlier season's. */
  ratingsSeason: number | undefined;
  sortKey: string | undefined;
  sortKeys: readonly string[];
  onSortChange: (key: string) => void;
}) {
  const shownKey = sortKey === undefined || sortKey === "rank" || sortKey === "rp" ? "total" : sortKey;
  const metricKey = shownKey === "total" ? TOTAL_KEY : shownKey;
  return (
    <div className="flex flex-col gap-[var(--spacing-sm)]">
      {!rosterOnly && sortKeys.length > 0 && (
        <label className="flex items-center gap-[var(--spacing-sm)]">
          <span className="text-role-label text-[var(--color-text-muted)]">Sort by</span>
          <select
            value={sortKey ?? "rank"}
            onChange={(event) => onSortChange(event.target.value)}
            className="tap-target min-w-0 flex-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-md)] font-semibold text-[var(--color-text-primary)]"
          >
            {["rank", ...sortKeys.filter((key) => key !== "rank")].map((key) => (
              <option key={key} value={key}>
                {phoneSortLabel(key)}
              </option>
            ))}
          </select>
        </label>
      )}
      <Surface data-testid="teams-phone-list" className="overflow-hidden">
        {(!rosterOnly || ratingsSeason !== undefined) && (
          <div className="grid grid-cols-[32px_minmax(0,1fr)_auto] gap-x-[var(--spacing-sm)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-role-label text-[var(--color-text-muted)]">
            <span>{rosterOnly ? "" : "#"}</span>
            <span>{rosterOnly ? "Team" : "Team · record"}</span>
            <span>{ratingsSeason !== undefined ? `${ratingsSeason} rating` : phoneSortLabel(shownKey)}</span>
          </div>
        )}
        <ul className={rosterOnly && ratingsSeason === undefined ? "[&>li:first-child]:border-t-0" : undefined}>
          {rows.map((row) => {
            const metric = rosterOnly && ratingsSeason === undefined ? undefined : row.metrics[metricKey];
            const tier = metricTier(metric, metricKey, tierCuts);
            const record = formatEventRecord(row.record);
            return (
              <li key={row.teamKey} className="border-t border-[var(--color-border)]">
                <Link
                  to="/team/$teamNumber"
                  params={{ teamNumber: String(row.teamNumber) }}
                  search={{ year: season, algorithm, tab: "overview" }}
                  className="grid min-h-[56px] grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-[var(--spacing-sm)] px-[var(--spacing-md)] py-[var(--spacing-sm)]"
                >
                  <span className="text-[13px] text-[var(--color-text-muted)] tabular-nums">{rosterOnly ? "" : row.displayRank}</span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">
                      <span className="font-semibold tabular-nums">{row.teamNumber}</span> <span className="text-[var(--color-text-muted)]">{row.nickname}</span>
                    </span>
                    {!rosterOnly && (record !== "" || row.rp !== undefined) && (
                      <span className="text-[13px] text-[var(--color-text-muted)] tabular-nums">
                        {[record, row.rp === undefined ? "" : `${row.rp.toFixed(TEAMS_RP_DECIMALS)} RP`].filter((part) => part !== "").join(" · ")}
                      </span>
                    )}
                  </span>
                  {metric !== undefined && (
                    <span className={`metric-tier metric-tier--${tier ?? "common"} min-w-0! font-semibold whitespace-nowrap`}>
                      {metricKey === TOTAL_KEY ? formatRating(metric.value, row.metrics[SIGMA_METRIC_KEY]?.value) : formatRatingNumber(metric.value)}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </Surface>
    </div>
  );
}
