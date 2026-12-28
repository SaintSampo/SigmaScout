import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { Rating } from "@/components/kit/Rating";
import { formatRatingNumber } from "@/lib/formatRating";
import { cn } from "@/lib/utils";
import { Surface } from "@/components/kit/Surface";
import { formatEventDate } from "../../lib/eventDates.js";
import { METRIC_GROUPS } from "../../lib/metricGroups.js";
import { metricKeysFor, TOTAL_KEY } from "../../lib/metricKeys.js";
import { resolveMetricTier, type Tier } from "../../lib/tiers.js";
import { MatchCard } from "./MatchCard.js";
import { MatchTable } from "./MatchTable.js";
import type { AxisDomain, TeamSeasonEvent } from "./matchAxis.js";
import type { MetricHistoryRow } from "../../../../../packages/harness/metricHistorySchema.js";
import type { SeasonTierCuts } from "../../../../../packages/harness/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import { SIGMA_METRIC_KEY } from "../../../../../packages/harness/sigmaScore.js";

export interface EventSectionProps {
  event: TeamSeasonEvent;
  domain: AxisDomain;
  teamKey: string;
  algorithmId: PublishedAlgorithmId;
  season: number;
  metricHistory: readonly MetricHistoryRow[];
  /** Whether the matches show before the reader asks. The list opens one event and folds the rest, so a long season stays a short page. */
  defaultOpen: boolean;
  /** The season's tier cut points, from the team file. They tier a row the live tick wrote, which has a value and no percentile. Absent on an older file, which then shows that row untiered. */
  tierCuts?: SeasonTierCuts;
}

/** A small tier-coloured box. No tier means a plain one, never a guessed colour. */
function Tile({ tier, children }: { tier: Tier | undefined; children: ReactNode }) {
  return <span className={cn("rounded-md px-2 py-0.5 whitespace-nowrap", tier === undefined ? "bg-[var(--color-bg-inset)]" : `metric-tier--${tier}`)}>{children}</span>;
}

/**
 * The team's metrics when this event ended: the last history row for the
 * event, never the season's final values. Undefined for an event with no
 * played match yet.
 */
export function endOfEventMetrics(metricHistory: readonly MetricHistoryRow[], eventKey: string): MetricHistoryRow | undefined {
  let last: MetricHistoryRow | undefined;
  for (const row of metricHistory) {
    if (row.eventKey === eventKey) last = row;
  }
  return last;
}

/** One event: its name, one line of context, and the team's matches there behind a fold. */
export function EventSection({ event, domain, teamKey, algorithmId, season, metricHistory, defaultOpen, tierCuts }: EventSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = `event-matches-${event.eventKey}`;
  const isUpcoming = event.matches.every((match) => match.actualWinner === undefined);
  const snapshot = endOfEventMetrics(metricHistory, event.eventKey)?.metrics;
  const total = snapshot?.[TOTAL_KEY];
  // An algorithm that publishes only a total (OPR) has no parts.
  const parts = snapshot === undefined || metricKeysFor(algorithmId, season).length <= 1 ? [] : METRIC_GROUPS.map((group) => ({ ...group, metric: snapshot[group.metricKey] })).filter((part) => part.metric !== undefined);

  return (
    <Surface data-testid={`event-section-${event.eventKey}`} className="min-w-0 overflow-hidden">
      <div className="flex min-w-0 items-center gap-[var(--spacing-sm)] p-[var(--spacing-md)]">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 md:flex-row md:flex-wrap md:items-baseline md:gap-x-[var(--spacing-md)]">
          <h2 className="text-role-heading min-w-0 text-balance md:truncate">
            <Link to="/event/$eventKey" params={{ eventKey: event.eventKey }} search={{ year: season, algorithm: algorithmId, tab: "teams" }} title={event.eventName} className="text-[var(--color-accent)] hover:underline">
              {event.eventName}
            </Link>
          </h2>
          <p className="text-role-body text-[var(--color-text-muted)]">
            {formatEventDate(event.startDate)}
            {isUpcoming && " · not played yet"}
            {/* Only when both halves are published: a rank without its field size is not a claim a reader can check. */}
            {event.rank !== undefined && event.totalTeams !== undefined && (
              <span data-testid={`event-standing-${event.eventKey}`}>
                {" · ranked "}
                {event.rank} of {event.totalTeams}
              </span>
            )}
          </p>
          {/* Where the team stood when this event ended. Each tier comes from this row's own percentile, or the cut points for a live row, never from the season's final numbers. The Sigma carries no tier of its own. */}
          {total !== undefined && (
            <div data-testid={`event-snapshot-${event.eventKey}`} className="text-role-body flex w-full flex-wrap gap-[var(--spacing-xs)] pt-1">
              <Tile tier={resolveMetricTier(total, TOTAL_KEY, tierCuts)}>
                Rating <Rating value={total.value} sigma={snapshot?.[SIGMA_METRIC_KEY]?.value} />
              </Tile>
              {parts.map((part) => (
                <Tile key={part.id} tier={resolveMetricTier(part.metric, part.metricKey, tierCuts)}>
                  {part.label} <span className="font-semibold tabular-nums">{formatRatingNumber(part.metric!.value)}</span>
                </Tile>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={`${open ? "Hide" : "Show"} matches at ${event.eventName}`}
          onClick={() => setOpen(!open)}
          className="tap-target inline-flex shrink-0 items-center gap-1 rounded-lg px-[var(--spacing-sm)] text-role-label text-[var(--color-text-muted)] hover:bg-[var(--color-bg-inset)]"
        >
          {event.matches.length} {event.matches.length === 1 ? "match" : "matches"}
          <ChevronDown aria-hidden="true" className={open ? "size-4 rotate-180" : "size-4"} />
        </button>
      </div>

      {/* Closed events render no rows at all, which keeps a long season light. */}
      {open && (
        <div id={panelId}>
          <ul className="md:hidden">
            {event.matches.map((match) => (
              <MatchCard key={match.matchKey} match={match} domain={domain} teamKey={teamKey} season={season} algorithm={algorithmId} />
            ))}
          </ul>
          {/* `touch-pan-xy`, not `touch-pan-x`: the plain one blocks every vertical swipe that starts on the table. */}
          <div data-testid={`match-table-scroll-${event.eventKey}`} className="hidden min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain border-t border-[var(--color-border)] md:block">
            <MatchTable matches={event.matches} domain={domain} teamKey={teamKey} season={season} algorithm={algorithmId} />
          </div>
        </div>
      )}
    </Surface>
  );
}
