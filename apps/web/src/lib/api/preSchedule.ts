/**
 * Fetcher for the pre schedule rank simulation sidecar. A 404 returns `null`: no
 * sidecar is normal (ineligible event types, a cold start season's first event,
 * OPR), and the tab falls back to running the engine. Other failures throw. No
 * `markArtifactParsed()`: it loads after the page paints.
 */
import {
  preScheduleKey,
  PublishedPreScheduleArtifactSchema,
  type PublishedPreScheduleArtifact,
} from "../../../../../packages/harness/pageArtifacts.js";
import { artifactUrl } from "../artifactOrigin.js";
import { seasonFromEventKey } from "../eventKey.js";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";

export interface FetchPreScheduleArtifactParams {
  eventKey: string;
  algorithmId: string;
  version: string;
}

const PRE_SCHEDULE_RESOURCE = "pre-schedule simulation";

export async function fetchPreScheduleArtifact({
  eventKey,
  algorithmId,
  version,
}: FetchPreScheduleArtifactParams): Promise<PublishedPreScheduleArtifact | null> {
  const key = preScheduleKey({ eventKey, algorithmId, version });
  const res = await fetch(artifactUrl(key));
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new ArtifactFetchError(PRE_SCHEDULE_RESOURCE, seasonFromEventKey(eventKey), res.status);
  }
  const body: unknown = await res.json();
  try {
    return PublishedPreScheduleArtifactSchema.parse(body);
  } catch (err) {
    throw new ArtifactValidationError(PRE_SCHEDULE_RESOURCE, seasonFromEventKey(eventKey), err);
  }
}

export function preScheduleQueryOptions(params: FetchPreScheduleArtifactParams) {
  return {
    queryKey: ["preSchedule", params.eventKey, params.algorithmId, params.version] as const,
    queryFn: () => fetchPreScheduleArtifact(params),
  };
}
