import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Surface } from "@/components/kit/Surface";
import { formatRating, formatRatingNumber } from "@/lib/formatRating";
import { TOTAL_KEY } from "@/lib/metricKeys";
import { metricDisplayLabel } from "@/lib/metricLabels";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import { WIN_RATE_SORT_KEY, type TeamRow } from "./rowModel.js";

/** How many teams a phone shows before "Show more". A season holds over 3,000. */
const PAGE_SIZE = 50;

/** What a sort choice is called on a phone. The total is the team's rating. */
export function phoneSortLabel(key: string): string {
  if (key === WIN_RATE_SORT_KEY) return "Win %";
  return key === TOTAL_KEY ? "Rating" : metricDisplayLabel(key);
}

/**
 * The Teams list on a phone: one row per team with its full name, its record
 * and one number, so nothing scrolls sideways. The number is whatever the
 * list is sorted by, in its tier colour; sorted by win rate it is the rating,
 * since the win rate is already on the row. The whole row opens the team.
 */
export function TeamsPhoneList({
  rows,
  season,
  algorithm,
  sortKey,
  sortKeys,
  onSortChange,
}: {
  rows: readonly TeamRow[];
  season: number;
  algorithm: PublishedAlgorithmId;
  sortKey: string;
  sortKeys: readonly string[];
  onSortChange: (key: string) => void;
}) {
  const [shown, setShown] = useState(PAGE_SIZE);
  const page = rows.slice(0, shown);
  const left = rows.length - page.length;
  const shownKey = sortKey === WIN_RATE_SORT_KEY ? TOTAL_KEY : sortKey;

  return (
    <div className="flex flex-col gap-[var(--spacing-sm)]">
      <label className="flex items-center gap-[var(--spacing-sm)]">
        <span className="text-role-label text-[var(--color-text-muted)]">Sort by</span>
        <select
          data-testid="teams-phone-sort"
          value={sortKey}
          onChange={(event) => onSortChange(event.target.value)}
          className="tap-target min-w-0 flex-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-md)] font-semibold text-[var(--color-text-primary)]"
        >
          {sortKeys.map((key) => (
            <option key={key} value={key}>
              {phoneSortLabel(key)}
            </option>
          ))}
        </select>
      </label>
      <Surface data-testid="teams-phone-list" className="overflow-hidden">
        <div className="grid grid-cols-[36px_minmax(0,1fr)_auto] gap-x-[var(--spacing-sm)] bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-role-label text-[var(--color-text-muted)]">
          <span>#</span>
          <span>Team · record</span>
          <span>{phoneSortLabel(shownKey)}</span>
        </div>
        <ul>
          {page.map((row) => {
            const metric = row.metrics[shownKey];
            const { wins, losses, ties } = row.record;
            return (
              <li key={row.teamKey} className="border-t border-[var(--color-border)]">
                <Link
                  to="/team/$teamNumber"
                  params={{ teamNumber: String(row.teamNumber) }}
                  search={{ year: season, algorithm, tab: "overview" }}
                  data-testid="teams-phone-row"
                  className="grid min-h-[56px] grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-x-[var(--spacing-sm)] px-[var(--spacing-md)] py-[var(--spacing-sm)]"
                >
                  <span className="text-[13px] text-[var(--color-text-muted)] tabular-nums">{row.rank}</span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">
                      <span className="font-semibold tabular-nums">{row.teamNumber}</span> <span className="text-[var(--color-text-muted)]">{row.nickname}</span>
                    </span>
                    <span className="text-[13px] text-[var(--color-text-muted)] tabular-nums">
                      {wins}-{losses}-{ties}
                      {row.winRate !== null && ` · ${Math.round(row.winRate * 100)}% won`}
                    </span>
                  </span>
                  {metric !== undefined && (
                    <span className={`metric-tier metric-tier--${metric.tier ?? "common"} min-w-0! font-semibold whitespace-nowrap`}>
                      {shownKey === TOTAL_KEY ? formatRating(metric.value, row.sigmaScore) : formatRatingNumber(metric.value)}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
        {left > 0 && (
          <button type="button" onClick={() => setShown(shown + PAGE_SIZE)} className="tap-target w-full border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-left font-semibold text-[var(--color-accent)]">
            Show {Math.min(PAGE_SIZE, left)} more · {left.toLocaleString()} not shown
          </button>
        )}
      </Surface>
    </div>
  );
}
