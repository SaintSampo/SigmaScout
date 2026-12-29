/**
 * Fetcher for a district event's pre simulation sidecar. A 404 returns `null`
 * (normally only keys in `bakedEvents` are asked for, so this is a race). Other
 * failures throw. No `markArtifactParsed()`: it loads after the page paints.
 */
import {
  districtPreSimKey,
  DistrictPreSimArtifactSchema,
  type DistrictPreSimArtifact,
} from "../../../../../packages/harness/pageArtifacts.js";
import { artifactUrl } from "../artifactOrigin.js";
import { seasonFromEventKey } from "../eventKey.js";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";

const DISTRICT_PRESIM_RESOURCE = "district point projection";

export interface FetchDistrictPreSimArtifactParams {
  districtKey: string;
  eventKey: string;
}

export async function fetchDistrictPreSimArtifact({
  districtKey,
  eventKey,
}: FetchDistrictPreSimArtifactParams): Promise<DistrictPreSimArtifact | null> {
  const key = districtPreSimKey({ districtKey, eventKey });
  const res = await fetch(artifactUrl(key));
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new ArtifactFetchError(DISTRICT_PRESIM_RESOURCE, seasonFromEventKey(eventKey), res.status);
  }
  const body: unknown = await res.json();
  try {
    return DistrictPreSimArtifactSchema.parse(body);
  } catch (err) {
    throw new ArtifactValidationError(DISTRICT_PRESIM_RESOURCE, seasonFromEventKey(eventKey), err);
  }
}

export function districtPreSimQueryOptions(params: FetchDistrictPreSimArtifactParams) {
  return {
    queryKey: ["districtPreSim", params.districtKey, params.eventKey] as const,
    queryFn: () => fetchDistrictPreSimArtifact(params),
  };
}
