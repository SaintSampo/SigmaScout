/** The events list fetcher. */
import { isCancelledEvent } from "../../../../../packages/core/algorithms/cancelledEvent.js";
import { artifactKey, EventsArtifactSchema, type EventsArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { artifactUrl } from "../artifactOrigin.js";
import { EVENT_POLL_INTERVAL_MS, shouldPollEventsList } from "../liveEvent.js";
import { markArtifactParsed } from "../perfMarks.js";
import type { Query } from "@tanstack/react-query";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";

export interface FetchEventsArtifactParams {
  year: number;
  algorithmId: string;
  version: string;
}

export async function fetchEventsArtifact({ year, algorithmId, version }: FetchEventsArtifactParams): Promise<EventsArtifact> {
  const key = artifactKey({ page: "events", year, algorithmId, version });
  const res = await fetch(artifactUrl(key));
  if (!res.ok) {
    throw new ArtifactFetchError("events", year, res.status);
  }
  const body: unknown = await res.json();
  try {
    const parsed = EventsArtifactSchema.parse(body);
    markArtifactParsed();
        // Drops cancelled events. Judged at the artifact's `computedAt`, never
        // `Date.now()`: rows the Worker never re-stamps would otherwise vanish a week
        // later. A bad date keeps every row.
    const publishedAtMs = Date.parse(parsed.computedAt);
    return { ...parsed, events: parsed.events.filter((row) => !isCancelledEvent(row, publishedAtMs)) };
  } catch (err) {
    throw new ArtifactValidationError("events", year, err);
  }
}

/** Polls while any event is in its live window, so match counts update. Hidden tabs do not poll. */
export function eventsQueryOptions(params: FetchEventsArtifactParams) {
  return {
    queryKey: ["events", params.year, params.algorithmId, params.version] as const,
    queryFn: () => fetchEventsArtifact(params),
    refetchInterval: (query: Query<EventsArtifact, Error, EventsArtifact, readonly ["events", number, string, string]>): number | false =>
      shouldPollEventsList(query.state.data, Date.now()) ? EVENT_POLL_INTERVAL_MS : false,
  };
}
