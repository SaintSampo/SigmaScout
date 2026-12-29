/**
 * Virtualized Teams table with pinned columns. It needs exactly one scrolling
 * element: do not add another. Sort is controlled by the URL, so rows render in
 * the order given.
 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTable } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { SkeletonRows } from "@/components/Skeletons";
import { EmptyState, ErrorState } from "@/components/StateViews";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useIsMobile, useIsF3MetricFirstWidth } from "@/lib/breakpoints";
import { buildColumns, features, MOBILE_PINNED_COLUMN_IDS, PINNED_COLUMN_IDS, rankColumnAccessibleLabel, sortableColumnIds, type TeamsTableView } from "./columns";
import type { SortDirection, TeamRow } from "./rowModel";

const ROW_HEIGHT_PX = 44;
const VIRTUAL_OVERSCAN = 8;
const SKELETON_ROW_COUNT = 12;
// The scroll box fills the screen below the table's top edge, measured at run time.
const SCROLL_VIEWPORT_BOTTOM_GAP_PX = 24;
const SCROLL_CONTAINER_MIN_HEIGHT_PX = 320;

export type TeamsTableStatus = "loading" | "empty" | "error" | "success";

export interface TeamsTableProps {
  status: TeamsTableStatus;
  rows: readonly TeamRow[];
  algorithmId: string;
  season: number;
    /** Grouped (default) or full components. */
  view: TeamsTableView;
  sortKey: string;
  sortDirection: SortDirection;
  onSortChange: (columnId: string) => void;
  onRetry: () => void;
    /** A filtered to nothing list gets copy that blames the filters, not the year. */
  hasActiveFilter?: boolean;
  onClearFilters?: () => void;
  /** The season a roster-only list's ratings come from, for the rating header. */
  ratingsSeason?: number;
}

function cellClassName(columnId: string): string {
  return columnId === "nickname" ? "truncate text-role-body" : "numeric-cell text-role-body";
}

export function TeamsTable({ status, rows, algorithmId, season, view, sortKey, sortDirection, onSortChange, onRetry, hasActiveFilter, onClearFilters, ratingsSeason }: TeamsTableProps) {
  const parentRef = useRef<HTMLDivElement>(null);

    // Narrow screens pin less and tighten columns.
  const isNarrow = useIsMobile();
  const isF3Width = useIsF3MetricFirstWidth();

  const metricFirst = isNarrow && isF3Width;
  const columns = useMemo(
    () => buildColumns(algorithmId, season, isNarrow, metricFirst, view, ratingsSeason),
    [algorithmId, season, isNarrow, metricFirst, view, ratingsSeason],
  );
  const sortableIds = useMemo(() => new Set(sortableColumnIds(algorithmId, season, view)), [algorithmId, season, view]);
  const columnPinning = useMemo(
    () => ({ start: isNarrow ? [...MOBILE_PINNED_COLUMN_IDS] : [...PINNED_COLUMN_IDS], end: [] }),
    [isNarrow],
  );

  const table = useTable({
    features,
    columns,
    data: rows as TeamRow[],
    state: { columnPinning },
  });

  const tableRows = table.getRowModel().rows;

    // Must run before the early returns (rules of hooks).
  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT_PX,
    overscan: VIRTUAL_OVERSCAN,
        // Without this the first paint shows no rows until ResizeObserver fires.
    initialRect: { width: 960, height: 640 },
  });

    // Must stay above the early returns, or React throws error #310. Keyed on
    // `status` so it measures again once the scroll container exists.
  const [scrollHeight, setScrollHeight] = useState<number>(SCROLL_CONTAINER_MIN_HEIGHT_PX);
  useLayoutEffect(() => {
    const measure = (): void => {
      const el = parentRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      const available = window.innerHeight - top - SCROLL_VIEWPORT_BOTTOM_GAP_PX;
      setScrollHeight(Math.max(SCROLL_CONTAINER_MIN_HEIGHT_PX, Math.floor(available)));
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
    };
  }, [status]);

    // Outside the scroll region, so it shows on a phone with no sideways scroll.
  if (status === "empty") {
    if (hasActiveFilter) {
      return (
        <EmptyState heading="No teams match your filters" body="Try removing a filter, or check a different year." onClearFilters={onClearFilters} />
      );
    }
    return <EmptyState heading={`No teams for ${season}`} body={`No teams found for ${season}. Check a different year.`} />;
  }

  if (status === "error") {
    return <ErrorState resource="teams" year={season} onRetry={onRetry} />;
  }

  const isLoading = status === "loading";
  const virtualItems = isLoading ? [] : rowVirtualizer.getVirtualItems();
    // Spacer rows, not absolutely positioned rows: WebKit ignores
    // `position: relative` on `<tbody>` (bugs.webkit.org/show_bug.cgi?id=240961).
  const firstVirtual = virtualItems[0];
  const lastVirtual = virtualItems[virtualItems.length - 1];
  const paddingTop = firstVirtual ? firstVirtual.start : 0;
  const paddingBottom = lastVirtual ? rowVirtualizer.getTotalSize() - lastVirtual.end : 0;

  return (
    <div
      ref={parentRef}
      data-testid="teams-table-scroll"
            // The inline `overflow: auto` below beats `.data-card`'s `overflow: hidden`.
      className="data-card"
            // The card hugs the table, and scrolls once it is wider than the screen.
      style={{ overflow: "auto", height: scrollHeight, width: "fit-content", maxWidth: "100%", position: "relative" }}
    >
      <table
        style={{
                    // Fixed layout keeps real widths equal to declared ones, which the pinned columns' `left` depends on.
          tableLayout: "fixed",
                    // `max-content`, not `100%`, so the table never stretches.
          width: "max-content",
          minWidth: table.getTotalSize(),
          borderCollapse: "separate",
          borderSpacing: 0,
        }}
      >
        <TableHeader style={{ position: "sticky", top: 0, zIndex: 3 }}>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {headerGroup.headers.map((header) => {
                const pinned = header.column.getIsPinned();
                const isSortable = sortableIds.has(header.column.id);
                const isActive = isSortable && header.column.id === sortKey;
                const ariaSort = !isSortable ? undefined : isActive ? (sortDirection === "asc" ? "ascending" : "descending") : "none";
                                // Narrow headers just say "Rank", so the full name goes on the `<th>` (a span would drop `aria-label`).
                const rankAccessibleName = isNarrow && header.column.id === "rank" ? rankColumnAccessibleLabel(algorithmId) : undefined;

                return (
                  <TableHead
                    key={header.id}
                    data-testid={`teams-header-${header.column.id}`}
                    data-pinned={pinned ? "true" : "false"}
                    aria-sort={ariaSort}
                    aria-label={rankAccessibleName}
                    title={rankAccessibleName}
                    className="text-role-label truncate"
                    style={{
                                            // Equal min and max, as on body cells.
                      width: header.getSize(),
                      minWidth: header.getSize(),
                      maxWidth: header.getSize(),
                      position: pinned ? "sticky" : undefined,
                      left: pinned ? header.getStart("start") : undefined,
                      zIndex: pinned ? 4 : 3,
                      background: "var(--color-bg-surface)",
                    }}
                  >
                    {isSortable ? (
                      <button
                        type="button"
                        className="tap-target inline-flex items-center gap-[var(--spacing-xs)]"
                        onClick={() => onSortChange(header.column.id)}
                      >
                        <table.FlexRender header={header} />
                        {isActive && (
                          <span aria-hidden="true" className="text-[var(--color-accent)]">
                            {sortDirection === "asc" ? "▲" : "▼"}
                          </span>
                        )}
                      </button>
                    ) : (
                      <table.FlexRender header={header} />
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {isLoading ? (
            <SkeletonRows rows={SKELETON_ROW_COUNT} columns={columns.length} />
          ) : (
            <>
            {paddingTop > 0 && <tr aria-hidden="true" data-testid="teams-spacer-top" style={{ height: paddingTop }} />}
            {virtualItems.map((virtualRow) => {
              const row = tableRows[virtualRow.index];
              if (!row) return null;
              return (
                <TableRow
                  key={row.id}
                  data-testid="teams-row"
                  data-team-number={row.original.teamNumber}
                  // The whole row opens the team: a click anywhere but on a link follows the row's own first link.
                  className="cursor-pointer hover:bg-[var(--color-bg-inset)]"
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest("a") === null) event.currentTarget.querySelector("a")?.click();
                  }}
                                    // Must match the virtualizer's estimate.
                  style={{ height: ROW_HEIGHT_PX }}
                >
                  {row.getAllCells().map((cell) => {
                    const pinned = cell.column.getIsPinned();
                    return (
                      <TableCell
                        key={cell.id}
                        data-testid={`teams-cell-${cell.column.id}`}
                        data-pinned={pinned ? "true" : "false"}
                        className={cellClassName(cell.column.id)}
                        style={{
                                                    // The equal min and max widths are a backstop.
                          width: cell.column.getSize(),
                          minWidth: cell.column.getSize(),
                          maxWidth: cell.column.getSize(),
                          position: pinned ? "sticky" : undefined,
                          left: pinned ? cell.column.getStart("start") : undefined,
                          zIndex: pinned ? 1 : undefined,
                                                    // Opaque, matching the card.
                          background: pinned ? "var(--color-bg-surface)" : undefined,
                        }}
                      >
                        <table.FlexRender cell={cell} />
                      </TableCell>
                    );
                  })}
                  <TableCell aria-hidden="true" style={{ padding: 0 }} />
                </TableRow>
              );
            })}
            {paddingBottom > 0 && <tr aria-hidden="true" data-testid="teams-spacer-bottom" style={{ height: paddingBottom }} />}
            </>
          )}
        </TableBody>
      </table>
    </div>
  );
}
