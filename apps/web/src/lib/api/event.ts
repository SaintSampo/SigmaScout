/**
 * The event artifact fetcher. The year for errors comes from the event key, not
 * `?year=`, so it always matches the event fetched.
 */
import { artifactKey, EventArtifactSchema, type EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { artifactUrl } from "../artifactOrigin.js";
import { seasonFromEventKey } from "../eventKey.js";
import { markArtifactParsed } from "../perfMarks.js";
import { EVENT_POLL_INTERVAL_MS, shouldPollEventArtifact } from "../liveEvent.js";
import type { Query } from "@tanstack/react-query";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";

export interface FetchEventArtifactParams {
  eventKey: string;
  algorithmId: string;
  version: string;
}

export async function fetchEventArtifact({ eventKey, algorithmId, version }: FetchEventArtifactParams): Promise<EventArtifact> {
  const key = artifactKey({ page: "event", eventKey, algorithmId, version });
  const res = await fetch(artifactUrl(key));
  if (!res.ok) {
    throw new ArtifactFetchError("event", seasonFromEventKey(eventKey), res.status);
  }
  const body: unknown = await res.json();
  let parsed: EventArtifact;
  try {
    parsed = EventArtifactSchema.parse(body);
    markArtifactParsed();
  } catch (err) {
    throw new ArtifactValidationError("event", seasonFromEventKey(eventKey), err);
  }
  return parsed;
}

/**
 * Shared by the event and match pages. Polls while upcoming matches remain and
 * the schedule is current (7 day rule). Hidden tabs do not poll.
 */
export function eventQueryOptions(params: FetchEventArtifactParams) {
  return {
    queryKey: ["event", params.eventKey, params.algorithmId, params.version] as const,
    queryFn: () => fetchEventArtifact(params),
    refetchInterval: (query: Query<EventArtifact, Error, EventArtifact, readonly ["event", string, string, string]>): number | false =>
      shouldPollEventArtifact(query.state.data, Date.now()) ? EVENT_POLL_INTERVAL_MS : false,
  };
}
