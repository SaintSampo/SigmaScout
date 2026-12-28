import type { ReactNode } from "react";
import { PageHeader } from "@/components/kit/PageHeader";
import { hasOutOfBandWeek } from "@/components/events-list/filterModel.js";
import { isValidEventKey } from "../../lib/eventKey.js";
import type { EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/** A literal origin, so no event key can change the scheme or host. */
export const TBA_EVENT_URL_PREFIX = "https://www.thebluealliance.com/event/";

/** The link out to The Blue Alliance, or nothing for a key that is not an event key. */
export function tbaEventUrl(eventKey: string): string | undefined {
  if (!isValidEventKey(eventKey)) return undefined;
  return `${TBA_EVENT_URL_PREFIX}${eventKey}`;
}

/**
 * A `YYYY-MM-DD` date in the reader's own wording, or "" when absent. The
 * date has no time of day, so it is read as UTC: any zone west of that would
 * otherwise show the day before.
 */
export function formatEventStartDate(startDate: string | undefined): string {
  if (startDate === undefined) return "";
  const date = new Date(startDate);
  return new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

/**
 * Date, place and week, joined with middots. A fact the file does not carry
 * is left out; there are no placeholder dashes.
 *
 * Week 0 is a real week, so the week is tested for presence, never truthiness.
 * A null week, or one past the season's last week (Championship, offseason),
 * shows nothing: the event file does not say which of those it is, and a
 * guessed label would be wrong for one of them.
 */
export function eventMetaLine(parts: { startDate?: string; location?: string | null; week?: number | null }): string {
  const segments: string[] = [];
  const dateSegment = formatEventStartDate(parts.startDate);
  if (dateSegment !== "") segments.push(dateSegment);
  if (parts.location !== undefined && parts.location !== null) segments.push(parts.location);
  if (parts.week !== undefined && parts.week !== null && !hasOutOfBandWeek({ week: parts.week })) {
    // TBA weeks are 0-indexed; readers count from Week 1.
    segments.push(`Week ${parts.week + 1}`);
  }
  return segments.join(" · ");
}

/**
 * The top of an event page: its name, one line of when and where, a link out
 * to The Blue Alliance, and the page's tabs. The name wraps on a narrow
 * screen and is never cut short.
 *
 * Until the event's file loads, the key stands in for the name and an empty
 * line holds the meta line's place. It is one component for both states so
 * the tabs are not rebuilt when the file lands.
 */
export function EventHeader({ eventKey, artifact, tabs }: { eventKey: string; artifact: EventArtifact | undefined; tabs?: ReactNode }) {
  const metaLine = artifact === undefined ? "" : eventMetaLine({ startDate: artifact.startDate, location: artifact.location, week: artifact.week });
  const tbaUrl = artifact === undefined ? undefined : tbaEventUrl(artifact.eventKey);

  return (
    <PageHeader
      title={artifact?.name ?? eventKey}
      tabs={tabs}
      meta={
        artifact === undefined ? (
          "\u00a0"
        ) : (
          <>
            <span data-testid="event-header-meta">{metaLine}</span>
            {tbaUrl !== undefined && (
              <>
                {metaLine !== "" && " · "}
                <a href={tbaUrl} target="_blank" rel="noopener" className="text-[var(--color-accent)] hover:underline">
                  The Blue Alliance
                </a>
              </>
            )}
          </>
        )
      }
    />
  );
}
