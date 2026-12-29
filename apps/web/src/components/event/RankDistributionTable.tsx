/**
 * The Simulation tab's rank list: one row per team with its likely rank and a
 * small plot of where it finished across the runs, on a 1..N rank axis drawn
 * once in the header.
 *
 * Every position comes from `simAxis.ts` or `rankRows.ts`. The row order is
 * whatever `buildRankDistributionRows` produced; nothing is re-sorted here.
 *
 * There is no chance-of-top-8 column: the captain cutoff is not 8 at every
 * event. Nothing here claims official tie-breaking either, because only TBA's
 * first sort order is ingested.
 */
import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Surface } from "@/components/kit/Surface";
import { useIsMobile } from "@/lib/breakpoints";
import { cn } from "@/lib/utils";
import { PLOT_W, SIM_GEOMETRY, histBarExtent, medianTickLeft, rankAxisTicks, rankBandExtent, x } from "@/lib/simAxis";
import { histBarHeight, rankBandLabel, type RankDistributionRow } from "./rankRows.js";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";

/** Column headings, in order. The third is read out only; the axis ticks stand in for it on screen. */
export const RANK_TABLE_HEADERS = ["Team", "Likely rank", "Rank spread"] as const;
/** The middle heading where there is no room for two words. */
export const RANK_TABLE_NARROW_RANK_HEADER = "Rank";

export const RANK_TABLE_CAPTION =
  "Bars show how often a team finished at each rank. The shaded part holds 8 in 10 runs. The line is the middle run.";

function RankAxisHeader({ teamCount, plotW }: { teamCount: number; plotW: number }) {
  const ticks = rankAxisTicks(teamCount, plotW);
  return (
    <>
      <span className="sr-only">{RANK_TABLE_HEADERS[2]}</span>
      <div data-testid="rank-axis-ticks" className="relative h-4" style={{ width: plotW }}>
        {ticks.map((tick) => (
          <span
            key={tick}
            data-testid="rank-axis-tick"
            className="numeric-cell text-role-label absolute -translate-x-1/2 text-[var(--color-text-muted)]"
            style={{ left: x(tick, teamCount, plotW) }}
          >
            {tick}
          </span>
        ))}
      </div>
    </>
  );
}

/**
 * One row's plot cell: histogram bars, then the translucent 10th-90th band,
 * then the median tick — drawn in that DOM order so the tick is never
 * obscured. Bars are emitted only for ranks with a non-zero draw count (the
 * one real per-row node reduction available). The band carries the
 * `sim-band-overlay` class and nothing else — no inline opacity, no filter,
 * no blend mode: that token already carries its own alpha, and applying
 * `SIM_GEOMETRY.BAND_OPACITY` a second time as a CSS opacity would render the
 * band nearly invisible. The band's extents are already clamped inside
 * `rankBandExtent` against real measured overflows and are never re-clamped
 * or adjusted here.
 */
function RankDistributionPlotCell({ row, teamCount, plotW }: { row: RankDistributionRow; teamCount: number; plotW: number }) {
  const bars = [];
  for (let rank = 1; rank <= teamCount; rank++) {
    const count = row.histogram[rank - 1] ?? 0;
    if (count <= 0) continue;
    const extent = histBarExtent(rank, teamCount, plotW);
    bars.push(
      <div
        key={rank}
        data-testid={`rank-hist-bar-${row.teamKey}-${rank}`}
        className="sim-hist-bar absolute bottom-0"
        style={{ left: extent.left, width: extent.width, height: histBarHeight(count, row.maxBinCount) }}
      />
    );
  }

  const band = rankBandExtent(row.p10, row.p90, teamCount, plotW);
  // The continuous median, never the display integer — coupled geometry, not
  // a second computation.
  const tickLeft = medianTickLeft(row.medianRank, teamCount, plotW);

  return (
    // Bounded to the plot's own width so the percentile label below can never
    // be the thing that widens the column: a wide label can measure wider
    // than a shrunken plot and push overflow into a table that must never
    // scroll sideways.
    <div className="flex flex-col gap-[var(--spacing-xs)]" style={{ width: plotW }}>
      <div data-testid={`rank-plot-${row.teamKey}`} className="relative" style={{ width: plotW, height: SIM_GEOMETRY.ROW_PLOT_H }}>
        {bars}
        <div
          data-testid={`rank-band-${row.teamKey}`}
          className="sim-band-overlay absolute top-0"
          style={{ left: band.left, width: band.width, height: SIM_GEOMETRY.ROW_PLOT_H }}
        />
        <div
          data-testid={`rank-tick-${row.teamKey}`}
          className="sim-median-tick absolute top-0"
          style={{ left: tickLeft, width: SIM_GEOMETRY.MEDIAN_TICK_W, height: SIM_GEOMETRY.ROW_PLOT_H }}
        />
      </div>
      {/*
        An explicit percentile range, one decimal place, joined by an en
        dash — never a plus-or-minus quantity: that glyph is reserved for
        exactly one standard deviation of full predictive variance, and a
        rank spread is not that quantity, because rank is bounded, integer
        and skewed. `rankBandLabel` (rankRows.ts) is the one function that
        formats this string, and neither it nor this file ever types that
        glyph.
      */}
      <span data-testid={`rank-band-label-${row.teamKey}`} className="text-role-label truncate text-[var(--color-text-muted)]">
        {rankBandLabel(row.p10, row.p90)}
      </span>
    </div>
  );
}

/**
 * Registered once, module-level: only column sizing is registered (no
 * pinning feature — no column in this table is frozen). The column helper is
 * typed against this module's own `RankDistributionRow`, so it is declared
 * locally rather than imported across a module boundary.
 */
export interface RankDistributionTableProps {
  rows: readonly RankDistributionRow[];
  teamCount: number;
  season: number;
  algorithmId: string;
}

/** Fixed column widths in px. The plot takes whatever the card has left. */
const RANK_COLUMN_WIDTHS = {
  wide: { team: 264, rank: 88, gap: 16 },
  narrow: { team: 104, rank: 36, gap: 8 },
} as const;

const ROW_PADDING_X_PX = 16;

/** Below this the bars stop being readable, so the plot never shrinks further. */
const MIN_PLOT_W = 72;

export function RankDistributionTable({ rows, teamCount, season, algorithmId }: RankDistributionTableProps) {
  const isNarrow = useIsMobile();
  const widths = isNarrow ? RANK_COLUMN_WIDTHS.narrow : RANK_COLUMN_WIDTHS.wide;
  const algorithm = algorithmId as PublishedAlgorithmId;

  // The plot is drawn in px, so its width is measured from the card. Measured
  // in a layout effect so the first painted frame already fits.
  const containerRef = useRef<HTMLDivElement>(null);
  const [plotW, setPlotW] = useState<number>(PLOT_W);
  useLayoutEffect(() => {
    const measure = (): void => {
      const measured = containerRef.current?.clientWidth ?? 0;
      if (measured <= 0) return;
      const fixed = widths.team + widths.rank + 2 * widths.gap + 2 * ROW_PADDING_X_PX;
      setPlotW(Math.max(MIN_PLOT_W, Math.floor(measured - fixed)));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [widths]);

  const grid = {
    gridTemplateColumns: `${widths.team}px ${widths.rank}px ${plotW}px`,
    columnGap: widths.gap,
    paddingInline: ROW_PADDING_X_PX,
  };

  return (
    <div className="flex flex-col gap-[var(--spacing-sm)]">
      {/* A phone scrolls the page, since a scroll box inside a scrolling page traps the thumb. A wide screen keeps the box so the axis stays in view. */}
      <Surface
        ref={containerRef}
        data-testid="rank-distribution-table-scroll"
        className={cn("w-full min-w-0 overflow-x-hidden", isNarrow ? "overflow-y-hidden" : "max-h-[70vh] overflow-y-auto overscroll-contain")}
      >
        <div
          data-testid="rank-header"
          className={cn(
            "grid items-end bg-[var(--color-bg-inset)] py-[var(--spacing-sm)] text-role-label text-[var(--color-text-muted)]",
            !isNarrow && "sticky top-0 z-[4]"
          )}
          style={grid}
        >
          <span>{RANK_TABLE_HEADERS[0]}</span>
          <span>{isNarrow ? RANK_TABLE_NARROW_RANK_HEADER : RANK_TABLE_HEADERS[1]}</span>
          <RankAxisHeader teamCount={teamCount} plotW={plotW} />
        </div>
        <ul>
          {rows.map((row) => (
            <li
              key={row.teamKey}
              data-testid="rank-distribution-row"
              data-team-number={row.teamNumber}
              className="grid items-center border-t border-[var(--color-border)] py-[var(--spacing-sm)]"
              style={grid}
            >
              <Link
                to="/team/$teamNumber"
                params={{ teamNumber: String(row.teamNumber) }}
                search={{ year: season, algorithm, tab: "overview" }}
                title={row.nickname}
                className={cn("flex min-w-0 text-role-body", isNarrow ? "flex-col" : "items-baseline gap-[var(--spacing-sm)]")}
              >
                <span className="numeric-cell font-semibold text-[var(--color-text-primary)]">{row.teamNumber}</span>
                <span className="truncate text-[var(--color-text-muted)]">{row.nickname ?? ""}</span>
              </Link>
              <span data-testid="rank-median" className="numeric-cell text-role-body font-semibold">
                {row.medianDisplay}
              </span>
              <RankDistributionPlotCell row={row} teamCount={teamCount} plotW={plotW} />
            </li>
          ))}
        </ul>
      </Surface>
      <p className="text-role-label text-[var(--color-text-muted)]">{RANK_TABLE_CAPTION}</p>
    </div>
  );
}
