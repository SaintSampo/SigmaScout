/**
 * Worker wrapper over the ingest TBA client. Do not write a second client: the
 * throttle and ETag handling must stay shared. A 304 costs one subrequest, the
 * same as a 200. Errors name only the event or district key, never the TBA key
 * or headers.
 */
import { fetchDistrictRankings, fetchEventAlliances, fetchEventAwards, fetchEventMatches, fetchEventRankings, fetchEventTeamsSimple, TbaRequestCounter, THROTTLE_INTERVAL_MS, type TbaClientContext, type TbaFetchResult } from "../../../packages/ingest/tbaClient.js";
import type { Env } from "./env.js";

export { TbaRequestCounter, THROTTLE_INTERVAL_MS };
export type { TbaClientContext, TbaFetchResult };

/** Share one counter across a whole tick. */
export function createTbaContext(env: Env, counter: TbaRequestCounter): TbaClientContext {
  return { apiKey: env.TBA_API_KEY, counter, baseUrl: env.TBA_BASE_URL };
}

export type PollEventMatchesResult =
  | { readonly status: "not-modified" }
  | { readonly status: "ok"; readonly etag: string | undefined; readonly matches: readonly unknown[]; readonly lastModified?: string };

export class TbaPollError extends Error {
  constructor(eventKey: string, cause: unknown) {
    super(`pollEventMatches: TBA poll failed for event "${eventKey}"${cause instanceof Error ? `: ${cause.message}` : ""}`);
    this.name = "TbaPollError";
  }
}

/** Conditional `GET /event/{key}/matches`. The caller validates the raw body. */
export async function pollEventMatches(ctx: TbaClientContext, eventKey: string, cachedEtag: string | undefined): Promise<PollEventMatchesResult> {
  let result: TbaFetchResult;
  try {
    result = await fetchEventMatches(ctx, eventKey, cachedEtag);
  } catch (err) {
    throw new TbaPollError(eventKey, err);
  }
  if (result.status === 304) {
    return { status: "not-modified" };
  }
  return { status: "ok", etag: result.etag, matches: result.body as unknown[], ...(result.lastModified !== undefined ? { lastModified: result.lastModified } : {}) };
}

/** `body` is unvalidated; the caller parses it, so a bad payload only affects its own event or district. */
export type TbaConditionalBody = { readonly status: "not-modified" } | { readonly status: "ok"; readonly etag: string | undefined; readonly body: unknown; readonly lastModified?: string };

export class TbaDistrictRankingsPollError extends Error {
  constructor(districtKey: string, cause: unknown) {
    super(`pollDistrictRankings: TBA poll failed for district "${districtKey}"${cause instanceof Error ? `: ${cause.message}` : ""}`);
    this.name = "TbaDistrictRankingsPollError";
  }
}

export class TbaEventAwardsPollError extends Error {
  constructor(eventKey: string, cause: unknown) {
    super(`pollEventAwards: TBA poll failed for event "${eventKey}"${cause instanceof Error ? `: ${cause.message}` : ""}`);
    this.name = "TbaEventAwardsPollError";
  }
}

/** `districtKey` must already be validated against `DISTRICT_KEY_PATTERN`. */
export async function pollDistrictRankings(ctx: TbaClientContext, districtKey: string, cachedEtag: string | undefined): Promise<TbaConditionalBody> {
  let result: TbaFetchResult;
  try {
    result = await fetchDistrictRankings(ctx, districtKey, cachedEtag);
  } catch (err) {
    throw new TbaDistrictRankingsPollError(districtKey, err);
  }
  if (result.status === 304) return { status: "not-modified" };
  return { status: "ok", etag: result.etag, body: result.body, ...(result.lastModified !== undefined ? { lastModified: result.lastModified } : {}) };
}

export async function pollEventAwards(ctx: TbaClientContext, eventKey: string, cachedEtag: string | undefined): Promise<TbaConditionalBody> {
  let result: TbaFetchResult;
  try {
    result = await fetchEventAwards(ctx, eventKey, cachedEtag);
  } catch (err) {
    throw new TbaEventAwardsPollError(eventKey, err);
  }
  if (result.status === 304) return { status: "not-modified" };
  return { status: "ok", etag: result.etag, body: result.body, ...(result.lastModified !== undefined ? { lastModified: result.lastModified } : {}) };
}

export class TbaEventTeamsPollError extends Error {
  constructor(eventKey: string, cause: unknown) {
    super(`pollEventTeams: TBA poll failed for event "${eventKey}"${cause instanceof Error ? `: ${cause.message}` : ""}`);
    this.name = "TbaEventTeamsPollError";
  }
}

export async function pollEventTeams(ctx: TbaClientContext, eventKey: string, cachedEtag: string | undefined): Promise<TbaConditionalBody> {
  let result: TbaFetchResult;
  try {
    result = await fetchEventTeamsSimple(ctx, eventKey, cachedEtag);
  } catch (err) {
    throw new TbaEventTeamsPollError(eventKey, err);
  }
  if (result.status === 304) return { status: "not-modified" };
  return { status: "ok", etag: result.etag, body: result.body, ...(result.lastModified !== undefined ? { lastModified: result.lastModified } : {}) };
}

export class TbaEventRankingsPollError extends Error {
  constructor(eventKey: string, cause: unknown) {
    super(`pollEventRankings: TBA poll failed for event "${eventKey}"${cause instanceof Error ? `: ${cause.message}` : ""}`);
    this.name = "TbaEventRankingsPollError";
  }
}

export class TbaEventAlliancesPollError extends Error {
  constructor(eventKey: string, cause: unknown) {
    super(`pollEventAlliances: TBA poll failed for event "${eventKey}"${cause instanceof Error ? `: ${cause.message}` : ""}`);
    this.name = "TbaEventAlliancesPollError";
  }
}

/** A bare `null` body is a real answer: no rankings yet. */
export async function pollEventRankings(ctx: TbaClientContext, eventKey: string, cachedEtag: string | undefined): Promise<TbaConditionalBody> {
  let result: TbaFetchResult;
  try {
    result = await fetchEventRankings(ctx, eventKey, cachedEtag);
  } catch (err) {
    throw new TbaEventRankingsPollError(eventKey, err);
  }
  if (result.status === 304) return { status: "not-modified" };
  return { status: "ok", etag: result.etag, body: result.body, ...(result.lastModified !== undefined ? { lastModified: result.lastModified } : {}) };
}

/** A bare `null` or empty array body is a real answer. */
export async function pollEventAlliances(ctx: TbaClientContext, eventKey: string, cachedEtag: string | undefined): Promise<TbaConditionalBody> {
  let result: TbaFetchResult;
  try {
    result = await fetchEventAlliances(ctx, eventKey, cachedEtag);
  } catch (err) {
    throw new TbaEventAlliancesPollError(eventKey, err);
  }
  if (result.status === 304) return { status: "not-modified" };
  return { status: "ok", etag: result.etag, body: result.body, ...(result.lastModified !== undefined ? { lastModified: result.lastModified } : {}) };
}
