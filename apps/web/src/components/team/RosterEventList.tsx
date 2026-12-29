import { Link } from "@tanstack/react-router";
import { Surface } from "@/components/kit/Surface";
import { formatEventDate } from "@/lib/eventDates";
import { signedUpEventsHeading } from "@/lib/seasonGame";
import type { TeamSeasonArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";

/** The events a team is signed up for in a season with no matches yet, earliest first. */
export function RosterEventList({ events, season, algorithmId }: { events: TeamSeasonArtifact["events"]; season: number; algorithmId: PublishedAlgorithmId }) {
  const ordered = [...events].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.eventKey.localeCompare(b.eventKey));
  return (
    <Surface data-testid="roster-event-list" className="overflow-hidden">
      <h2 className="text-role-label bg-[var(--color-bg-inset)] px-[var(--spacing-md)] py-[var(--spacing-sm)] text-[var(--color-text-muted)]">{signedUpEventsHeading(season)}</h2>
      <ul>
        {ordered.map((event) => (
          <li key={event.eventKey} className="border-t border-[var(--color-border)]">
            <Link
              to="/event/$eventKey"
              params={{ eventKey: event.eventKey }}
              search={{ year: season, algorithm: algorithmId, tab: "teams" }}
              className="flex min-h-[56px] items-center justify-between gap-[var(--spacing-md)] px-[var(--spacing-md)] py-[var(--spacing-sm)] hover:bg-[var(--color-bg-inset)]"
            >
              <span className="min-w-0 truncate font-semibold text-[var(--color-accent)]">{event.eventName}</span>
              <span className="shrink-0 text-[var(--color-text-muted)] tabular-nums">{formatEventDate(event.startDate)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Surface>
  );
}
