/**
 * The Simulation tab's rank list. Rows keep the order of
 * `buildRankDistributionRows`. There is no top 8 column because the captain
 * cutoff is not always 8, and nothing claims official tie breaking because only
 * TBA's first sort order is ingested.
 */
import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ExplainLink } from "../methodology/ExplainLink.js";
import { Surface } from "@/components/kit/Surface";
import { useIsMobile } from "@/lib/breakpoints";
import { cn } from "@/lib/utils";
import { PLOT_W, SIM_GEOMETRY, histBarExtent, medianTickLeft, rankAxisTicks, rankBandExtent, x } from "@/lib/simAxis";
import { histBarHeight, rankBandLabel, type RankDistributionRow } from "./rankRows.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";

/** The third heading is screen reader only; the axis ticks stand in on screen. */
export const RANK_TABLE_HEADERS = ["Team", "Likely rank", "Rank spread"] as const;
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
 * One row's plot: bars, then the 10th to 90th band, then the median tick, in
 * that order so the tick stays visible. `sim-band-overlay` has its own alpha, so
 * add no CSS opacity. The band is already clamped.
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
  // The unrounded median, not the display integer.
  const tickLeft = medianTickLeft(row.medianRank, teamCount, plotW);

  return (
    // Fixed to the plot's width so a long label cannot force sideways scroll.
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
      {/* A percentile range, never ±: that glyph means one standard deviation. */}
      <span data-testid={`rank-band-label-${row.teamKey}`} className="text-role-label truncate text-[var(--color-text-muted)]">
        {rankBandLabel(row.p10, row.p90)}
      </span>
    </div>
  );
}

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

/** The narrowest the bars stay readable. */
const MIN_PLOT_W = 72;

export function RankDistributionTable({ rows, teamCount, season, algorithmId }: RankDistributionTableProps) {
  const isNarrow = useIsMobile();
  const widths = isNarrow ? RANK_COLUMN_WIDTHS.narrow : RANK_COLUMN_WIDTHS.wide;
  const algorithm = algorithmId as PublishedAlgorithmId;

  // Measured in a layout effect so the first painted frame already fits.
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
      {/* No scroll box on a phone: it would trap the thumb. A wide screen keeps one so the axis stays in view. */}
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
      <p className="text-role-label text-[var(--color-text-muted)]">
        {RANK_TABLE_CAPTION} <ExplainLink card="rank-simulation" />
      </p>
    </div>
  );
}
