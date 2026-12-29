/**
 * Teams table columns. Metric columns come from the declared keys, never from
 * the fetched rows, so a missing value is a blank cell and the column stays.
 */
import { columnPinningFeature, columnSizingFeature, createColumnHelper, tableFeatures } from "@tanstack/react-table";
import { Link } from "@tanstack/react-router";
import { MetricValue } from "@/components/MetricValue";
import { TotalSigmaValue, totalColumnHeader, TOTAL_SIGMA_COLUMN_WIDTH_PX } from "@/components/TotalSigmaValue";
import { GROUP_METRIC_KEYS, hasGroupedTeamsView, metricKeysFor, TOTAL_KEY } from "@/lib/metricKeys";
import { metricDisplayLabel } from "@/lib/metricLabels";
import { algorithmDisplayLabel } from "@/components/ribbon/AlgorithmSelect";
import { isRosterOnlySeason, rosterRatingHeader } from "@/lib/seasonGame";
import { EVENT_COUNT_SORT_KEY, WIN_RATE_SORT_KEY, type TeamRow } from "./rowModel";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import { usesSigmaScore } from "../../../../../packages/harness/sigmaScore.js";

/** The leading pinned columns. */
export const PINNED_COLUMN_IDS = ["rank", "teamNumber", "nickname"] as const;

/** Narrow screens unpin the nickname, so a data column fits on a phone. */
export const MOBILE_PINNED_COLUMN_IDS = PINNED_COLUMN_IDS.filter((id) => id !== "nickname");

/** Narrow widths that fit rank "9999" and a five digit team number. */
export const RANK_COLUMN_WIDTH_NARROW_PX = 56;
export const TEAM_NUMBER_COLUMN_WIDTH_NARROW_PX = 72;

/** Narrow nickname width. 90 is the most that still shows a whole metric column before scrolling on a phone. */
export const NICKNAME_COLUMN_WIDTH_NARROW_PX = 90;

/**
 * Narrow `record` width, fitting `WWW-LL-T`. It sits after the nickname on a
 * phone because a metric column cannot be squeezed that small without clipping.
 */
export const RECORD_COLUMN_WIDTH_NARROW_PX = 80;

/**
 /** Shared with `useTable`. Pinning offsets need `columnSizingFeature` too. */
export const features = tableFeatures({ columnPinningFeature, columnSizingFeature });

const columnHelper = createColumnHelper<typeof features, TeamRow>();

/**
 /** "grouped" (default) is Total, Auto, Teleop, Endgame. EPA always shows components; OPR has only a Total. */
export type TeamsTableView = "grouped" | "components";

/**
 /** Wide screen metric column width; narrow screens use 120. */
export const METRIC_COLUMN_WIDTH_PX = 88;

/**
 /** Total is wider when it holds the Sigma split pill. */
function metricColumnWidthFor(key: string, algorithmId: string, isNarrow: boolean): number {
  if (key === TOTAL_KEY && usesSigmaScore(algorithmId)) return TOTAL_SIGMA_COLUMN_WIDTH_PX;
  return isNarrow ? 120 : METRIC_COLUMN_WIDTH_PX;
}

function metricColumnHeaderFor(key: string, algorithmId: string): string {
  return key === TOTAL_KEY ? totalColumnHeader(algorithmId) : metricDisplayLabel(key);
}

/**
 /** The metric keys shown. Total comes first in both views. */
export function displayedMetricKeys(algorithmId: string, season: number, view: TeamsTableView): readonly string[] {
  // A roster-only season has no game, so no scoring parts: `metricKeysFor` answers Total alone.
  if (view === "grouped" && hasGroupedTeamsView(algorithmId) && !isRosterOnlySeason(season)) {
    return [TOTAL_KEY, ...GROUP_METRIC_KEYS];
  }
  return metricKeysFor(algorithmId, season);
}

/**
 /**
  * Sortable ids: shown metrics and win rate. `sortTeamRows` cannot sort anything
  * else. A roster-only season has no matches, so it sorts by event count instead.
  */
export function sortableColumnIds(algorithmId: string, season: number, view: TeamsTableView = "grouped"): string[] {
  return [...displayedMetricKeys(algorithmId, season, view), isRosterOnlySeason(season) ? EVENT_COUNT_SORT_KEY : WIN_RATE_SORT_KEY];
}

/**
 /** For the `<th>` when the narrow header only says "Rank". */
export function rankColumnAccessibleLabel(algorithmId: string): string {
  return `${algorithmDisplayLabel(algorithmId as PublishedAlgorithmId)} Rank`;
}

function formatWinRate(value: number | null): string {
  if (value === null) return "";
  return `${(value * 100).toFixed(1)}%`;
}

function formatRecord(record: TeamRow["record"]): string {
  return `${record.wins}-${record.losses}-${record.ties}`;
}

/**
 /**
  * Pinned rank, team number and nickname, then metrics, record and win rate.
  * Long names are cut by CSS, never by slicing the string.
  *
  * A roster-only season shows team number, name, last season's rating and the
  * event count. It has no rank: a rank over borrowed ratings would place new
  * teams last as if they had been measured. `ratingsSeason` names the season in
  * the rating header.
  */
export function buildColumns(
  algorithmId: string,
  season: number,
  isNarrow: boolean,
  metricFirst: boolean = isNarrow,
  view: TeamsTableView = "grouped",
  ratingsSeason?: number,
) {
  const metricKeys = displayedMetricKeys(algorithmId, season, view);
  const algorithm = algorithmId as PublishedAlgorithmId;
  const rosterOnly = isRosterOnlySeason(season);

  const metricColumns = metricKeys.map((key) => {
    const isTotal = key === TOTAL_KEY;
        // Rating and its parts are whole numbers. A small component keeps decimals.
    const whole = isTotal || GROUP_METRIC_KEYS.includes(key);
    return columnHelper.accessor((row) => row.metrics[key], {
      id: key,
      header: rosterOnly && ratingsSeason !== undefined ? rosterRatingHeader(algorithmDisplayLabel(algorithm), ratingsSeason) : metricColumnHeaderFor(key, algorithmId),
      size: metricColumnWidthFor(key, algorithmId, isNarrow),
            // Tiers come from the artifact, as on the team page. An absent tier means
            // Common or unranked; during a live event it can be a not yet ranked row.
            // Sigma shows inside the Total cell, with no `?? "common"` since absent
            // means unranked. The algorithm's `spread` is never shown.
      cell: (info) =>
        isTotal ? (
          <TotalSigmaValue
            total={info.getValue()}
            totalTier={info.getValue()?.tier ?? "common"}
            whole
            sigma={
              info.row.original.sigmaScore !== undefined
                ? { value: info.row.original.sigmaScore, tier: info.row.original.sigmaTier }
                : undefined
            }
          />
        ) : (
          <MetricValue metric={info.getValue()} tier={info.getValue()?.tier ?? "common"} whole={whole} />
        ),
    });
  });

    // Total is always first, so it leads on narrow screens. The Sigma pill
    // overflows a 390px screen by about 16px; that is accepted.
  const leadMetricIndex = 0;
  const leadMetricColumns = [metricColumns[leadMetricIndex]!];
  const restMetricColumns = metricColumns.filter((_, index) => index !== leadMetricIndex);

    // Narrow screens put `record` before the other metrics.
  const recordColumn = columnHelper.accessor("record", {
    header: "Record",
    size: isNarrow ? RECORD_COLUMN_WIDTH_NARROW_PX : 100,
    cell: (info) => formatRecord(info.getValue()),
  });

  const winRateColumn = columnHelper.accessor("winRate", {
    id: WIN_RATE_SORT_KEY,
    header: "Win %",
    size: isNarrow ? 84 : 150,
    cell: (info) => {
      const value = info.getValue();
      if (isNarrow || value === null) return formatWinRate(value);
      return (
        <span className="flex items-center gap-[var(--spacing-sm)]">
          <span aria-hidden="true" className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--color-bg-inset)]">
            <span className="block h-1.5 rounded-full bg-[var(--loser-ink)]" style={{ width: `${value * 100}%` }} />
          </span>
          <span className="w-12 text-right">{formatWinRate(value)}</span>
        </span>
      );
    },
  });

  const eventCountColumn = columnHelper.accessor("eventCount", {
    id: EVENT_COUNT_SORT_KEY,
    header: "Events",
    size: 96,
  });

  const all = columnHelper.columns([
        // Rank is by the selected algorithm's Total, whatever the sort. Narrow shows
        // just "Rank" so it is not cut off, with the full name on the `<th>`. Keep
        // both. The size sets the pinned `left` offsets, so it must fit the header.
    columnHelper.accessor("rank", {
      header: isNarrow ? "Rank" : rankColumnAccessibleLabel(algorithm),
      size: isNarrow ? RANK_COLUMN_WIDTH_NARROW_PX : 96,
    }),
    columnHelper.accessor("teamNumber", {
      header: "Team #",
      size: isNarrow ? TEAM_NUMBER_COLUMN_WIDTH_NARROW_PX : 88,
      cell: (info) => (
        <Link to="/team/$teamNumber" params={{ teamNumber: String(info.getValue()) }} search={{ year: season, algorithm, tab: "overview" }}>
          {info.getValue()}
        </Link>
      ),
    }),
    columnHelper.accessor("nickname", {
            // The column id stays "nickname": pinning, test ids and e2e use it.
      header: "Team Name",
      size: isNarrow ? NICKNAME_COLUMN_WIDTH_NARROW_PX : 300,
      cell: (info) => (
        <span className="flex min-w-0 items-baseline gap-[var(--spacing-sm)]">
          <Link
            to="/team/$teamNumber"
            params={{ teamNumber: String(info.row.original.teamNumber) }}
            search={{ year: season, algorithm, tab: "overview" }}
            title={info.getValue()}
                        // The link truncates itself; the cell's ellipsis would not fire.
            className="block min-w-0 truncate"
          >
            {info.getValue()}
          </Link>
          {!isNarrow && info.row.original.region !== undefined && (
            <span data-testid="teams-cell-region" className="shrink-0 text-[13px] text-[var(--color-text-muted)]">
              {info.row.original.region}
            </span>
          )}
        </span>
      ),
    }),
        // Narrow order: first metric, record, other metrics.
    ...(metricFirst ? leadMetricColumns : []),
    ...(isNarrow ? [recordColumn] : []),
    ...(metricFirst ? restMetricColumns : metricColumns),
    ...(isNarrow ? [] : [recordColumn]),
    winRateColumn,
    eventCountColumn,
  ]);

  const hidden = rosterOnly ? ["rank", "record", WIN_RATE_SORT_KEY] : [EVENT_COUNT_SORT_KEY];
  return all.filter((column) => {
    const def = column as { id?: string; accessorKey?: string };
    return !hidden.includes(def.id ?? def.accessorKey ?? "");
  });
}
