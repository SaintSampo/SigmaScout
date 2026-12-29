/**
 * Fetchers for the as of objects (event index and log, season, season start).
 * A 404 returns `null`, meaning "not published", which `resolveAsOf` relies on.
 * Other failures throw, so an outage is never read as unpublished. No
 * `markArtifactParsed()`: these load after the page has painted.
 */
import {
  asOfIndexKey,
  asOfLogKey,
  asOfSeasonKey,
  asOfStartKey,
} from "../../../../../packages/harness/pageArtifacts.js";
import {
  AsOfIndexSchema,
  AsOfLogSchema,
  AsOfSeasonSchema,
  AsOfStartSchema,
  type AsOfIndex,
  type AsOfLog,
  type AsOfSeason,
  type AsOfStart,
} from "../../../../../packages/harness/asOfState.js";
import { artifactUrl } from "../artifactOrigin.js";
import { seasonFromEventKey } from "../eventKey.js";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";

const AS_OF_RESOURCE = "rewound forecast state";

/**
 * How long an object is reused. Objects cached at different ages can disagree;
 * `resolveAsOf` then reports one stale and it is fetched again with `fresh`.
 */
export const AS_OF_STALE_TIME_MS = 60_000;

/** `fresh`: skip the query cache and revalidate the HTTP cache. */
export interface AsOfFetchOptions {
  readonly fresh?: boolean;
}

/** `fresh` cannot get past the CDN edge copy, which lives 60 s. */
async function fetchAsOfObject<T>(key: string, year: number, parse: (body: unknown) => T, options?: AsOfFetchOptions): Promise<T | null> {
  const res = options?.fresh === true ? await fetch(artifactUrl(key), { cache: "no-cache" }) : await fetch(artifactUrl(key));
  if (res.status === 404) return null;
  if (!res.ok) throw new ArtifactFetchError(AS_OF_RESOURCE, year, res.status);
  const body: unknown = await res.json();
  try {
    return parse(body);
  } catch (err) {
    throw new ArtifactValidationError(AS_OF_RESOURCE, year, err);
  }
}

export interface AsOfEventObjectParams {
  readonly eventKey: string;
  readonly algorithmId: string;
  readonly version: string;
}

export interface AsOfSeasonObjectParams {
  readonly season: number;
  readonly algorithmId: string;
  readonly version: string;
}

export function fetchAsOfIndex(params: AsOfEventObjectParams, options?: AsOfFetchOptions): Promise<AsOfIndex | null> {
  return fetchAsOfObject(asOfIndexKey(params), seasonFromEventKey(params.eventKey), (body) => AsOfIndexSchema.parse(body), options);
}

export function fetchAsOfLog(params: AsOfEventObjectParams, options?: AsOfFetchOptions): Promise<AsOfLog | null> {
  return fetchAsOfObject(asOfLogKey(params), seasonFromEventKey(params.eventKey), (body) => AsOfLogSchema.parse(body), options);
}

export function fetchAsOfSeason(params: AsOfSeasonObjectParams, options?: AsOfFetchOptions): Promise<AsOfSeason | null> {
  return fetchAsOfObject(asOfSeasonKey(params), params.season, (body) => AsOfSeasonSchema.parse(body), options);
}

export function fetchAsOfStart(params: AsOfSeasonObjectParams): Promise<AsOfStart | null> {
  return fetchAsOfObject(asOfStartKey(params), params.season, (body) => AsOfStartSchema.parse(body));
}

/** With `fresh`, `staleTime` 0 makes `fetchQuery` refetch and replace the cached copy. */
export function asOfIndexQueryOptions(params: AsOfEventObjectParams, options?: AsOfFetchOptions) {
  return {
    queryKey: ["asOfIndex", params.eventKey, params.algorithmId, params.version] as const,
    queryFn: () => fetchAsOfIndex(params, options),
    staleTime: options?.fresh === true ? 0 : AS_OF_STALE_TIME_MS,
  };
}

export function asOfLogQueryOptions(params: AsOfEventObjectParams, options?: AsOfFetchOptions) {
  return {
    queryKey: ["asOfLog", params.eventKey, params.algorithmId, params.version] as const,
    queryFn: () => fetchAsOfLog(params, options),
    staleTime: options?.fresh === true ? 0 : AS_OF_STALE_TIME_MS,
  };
}

export function asOfSeasonQueryOptions(params: AsOfSeasonObjectParams, options?: AsOfFetchOptions) {
  return {
    queryKey: ["asOfSeason", params.season, params.algorithmId, params.version] as const,
    queryFn: () => fetchAsOfSeason(params, options),
    staleTime: options?.fresh === true ? 0 : AS_OF_STALE_TIME_MS,
  };
}

/** Never changes within a generation. It is large, so fetch only on `missingStart`. */
export function asOfStartQueryOptions(params: AsOfSeasonObjectParams) {
  return {
    queryKey: ["asOfStart", params.season, params.algorithmId, params.version] as const,
    queryFn: () => fetchAsOfStart(params),
    staleTime: Number.POSITIVE_INFINITY,
  };
}
