/**
 * Fetchers for the Districts page. District points do not depend on an
 * algorithm, so the keys have no algorithm or version. Do not add them.
 */
import {
  districtDetailKey,
  districtsIndexKey,
  DistrictArtifactSchema,
  DistrictsIndexArtifactSchema,
  type DistrictArtifact,
  type DistrictsIndexArtifact,
} from "../../../../../packages/harness/pageArtifacts.js";
import { artifactUrl } from "../artifactOrigin.js";
import { markArtifactParsed } from "../perfMarks.js";
import { EVENT_POLL_INTERVAL_MS, shouldPollDistrictArtifact } from "../liveEvent.js";
import type { Query } from "@tanstack/react-query";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";

export interface FetchDistrictsIndexArtifactParams {
  year: number;
}

export async function fetchDistrictsIndexArtifact({ year }: FetchDistrictsIndexArtifactParams): Promise<DistrictsIndexArtifact> {
  const key = districtsIndexKey(year);
  const res = await fetch(artifactUrl(key));
  if (!res.ok) {
    throw new ArtifactFetchError("districts", year, res.status);
  }
  const body: unknown = await res.json();
  try {
    const parsed = DistrictsIndexArtifactSchema.parse(body);
    markArtifactParsed();
    return parsed;
  } catch (err) {
    throw new ArtifactValidationError("districts", year, err);
  }
}

export function districtsIndexQueryOptions(params: FetchDistrictsIndexArtifactParams) {
  return {
    queryKey: ["districts-index", params.year] as const,
    queryFn: () => fetchDistrictsIndexArtifact(params),
  };
}

export interface FetchDistrictArtifactParams {
  districtKey: string;
    /** Only for the error message; the district key already holds the year. */
  year: number;
}

export async function fetchDistrictArtifact({ districtKey, year }: FetchDistrictArtifactParams): Promise<DistrictArtifact> {
  const key = districtDetailKey(districtKey);
  const res = await fetch(artifactUrl(key));
  if (!res.ok) {
    throw new ArtifactFetchError(`district ${districtKey}`, year, res.status);
  }
  const body: unknown = await res.json();
  try {
    const parsed = DistrictArtifactSchema.parse(body);
    markArtifactParsed();
    return parsed;
  } catch (err) {
    throw new ArtifactValidationError(`district ${districtKey}`, year, err);
  }
}

/** Polls while a district event is in progress, matching the edge cache's 60 s. The check ignores dates. */
export function districtQueryOptions(params: FetchDistrictArtifactParams) {
  return {
    queryKey: ["district", params.districtKey] as const,
    queryFn: () => fetchDistrictArtifact(params),
    refetchInterval: (query: Query<DistrictArtifact, Error, DistrictArtifact, readonly ["district", string]>): number | false =>
      shouldPollDistrictArtifact(query.state.data) ? EVENT_POLL_INTERVAL_MS : false,
  };
}
