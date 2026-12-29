/**
 * TBA v3 client with ETag conditional requests and a throttle. The API key is
 * passed in by the caller. Never log it or return it.
 */

const TBA_BASE = "https://www.thebluealliance.com/api/v3";
/** For callers that name the default in `TbaClientContext.baseUrl`. */
export const DEFAULT_TBA_BASE_URL = TBA_BASE;

/** Minimum gap between requests to a free, volunteer run service. Enforced in `tbaFetch` so no caller can skip it. */
export const THROTTLE_INTERVAL_MS = 100;

export type TbaFetchResult =
  | { status: 304 }
  // `lastModified` has no key at all when TBA sent no header.
  | { status: 200; etag: string | undefined; body: unknown; lastModified?: string };

/** Request counts for a run, saved to `ingest_runs`. */
export class TbaRequestCounter {
  #cacheHits = 0;
  #fresh = 0;

  recordCacheHit(): void {
    this.#cacheHits++;
  }

  recordFresh(): void {
    this.#fresh++;
  }

  /** 304 responses. */
  get cacheHits(): number {
    return this.#cacheHits;
  }

  /** 200 responses. */
  get fresh(): number {
    return this.#fresh;
  }

  /** cacheHits + fresh. */
  get total(): number {
    return this.#cacheHits + this.#fresh;
  }
}

let lastRequestAt = 0;

/**
 * The Worker fetches several events at once, so callers chain turns. Each waits
 * from the previous call's actual start, so a late timer cannot shrink the gap.
 */
let throttleQueue: Promise<void> = Promise.resolve();

function throttle(): Promise<void> {
  const turn = throttleQueue.then(async () => {
    const elapsed = Date.now() - lastRequestAt;
    if (elapsed < THROTTLE_INTERVAL_MS) {
      await new Promise((resolve) => setTimeout(resolve, THROTTLE_INTERVAL_MS - elapsed));
    }
    lastRequestAt = Date.now();
  });
  throttleQueue = turn;
  return turn;
}

export async function tbaFetch(
  path: string,
  apiKey: string,
  cachedEtag: string | undefined,
  counter?: TbaRequestCounter,
  baseUrl: string = TBA_BASE
): Promise<TbaFetchResult> {
  await throttle();

  const res = await fetch(`${baseUrl}${path}`, {
    headers: {
      "X-TBA-Auth-Key": apiKey,
      ...(cachedEtag ? { "If-None-Match": cachedEtag } : {}),
    },
  });

  if (res.status === 304) {
    counter?.recordCacheHit();
    return { status: 304 };
  }
  if (!res.ok) {
    throw new Error(`TBA request failed: ${path} -> HTTP ${res.status}`);
  }
  counter?.recordFresh();
  const lastModified = res.headers.get("last-modified");
  return { status: 200, etag: res.headers.get("etag") ?? undefined, body: await res.json(), ...(lastModified ? { lastModified } : {}) };
}

export interface TbaClientContext {
  apiKey: string;
  counter: TbaRequestCounter;
  /** Overrides the base URL so a test rig can serve recorded fixtures. Throttle and ETags still apply. Unset in production. */
  baseUrl?: string;
}

/** `GET /status` — datafeed health, checked once at the start of a run. */
export function fetchStatus(ctx: TbaClientContext, cachedEtag?: string): Promise<TbaFetchResult> {
  return tbaFetch("/status", ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /team/{key}` */
export function fetchTeamDetail(
  ctx: TbaClientContext,
  teamKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/team/${teamKey}`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /events/{year}` — bulk event list for a season. */
export function fetchEventsList(
  ctx: TbaClientContext,
  year: number,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/events/${year}`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /event/{key}` */
export function fetchEventDetail(
  ctx: TbaClientContext,
  eventKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/event/${eventKey}`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /event/{key}/teams` */
export function fetchEventTeams(
  ctx: TbaClientContext,
  eventKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/event/${eventKey}/teams`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /event/{key}/teams/simple`. Not validated here; the caller parses it. */
export function fetchEventTeamsSimple(
  ctx: TbaClientContext,
  eventKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/event/${eventKey}/teams/simple`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /event/{key}/matches` */
export function fetchEventMatches(
  ctx: TbaClientContext,
  eventKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/event/${eventKey}/matches`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /match/{key}` */
export function fetchMatchDetail(
  ctx: TbaClientContext,
  matchKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/match/${matchKey}`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /team/{key}/media/{year}` — the robot-photo source array for a team's season. */
export function fetchTeamMedia(
  ctx: TbaClientContext,
  teamKey: string,
  year: number,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/team/${teamKey}/media/${year}`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /event/{key}/rankings`: one request covers every team at the event. */
export function fetchEventRankings(
  ctx: TbaClientContext,
  eventKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/event/${eventKey}/rankings`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /event/{key}/alliances` */
export function fetchEventAlliances(
  ctx: TbaClientContext,
  eventKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/event/${eventKey}/alliances`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /districts/{year}`, including advancement slot counts. */
export function fetchDistrictsList(
  ctx: TbaClientContext,
  year: number,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/districts/${year}`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /district/{districtKey}/rankings`. `districtKey` is year prefixed (`2026fnc`). */
export function fetchDistrictRankings(
  ctx: TbaClientContext,
  districtKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/district/${districtKey}/rankings`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /district/{districtKey}/events/keys`: the district's event list. */
export function fetchDistrictEventKeys(
  ctx: TbaClientContext,
  districtKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/district/${districtKey}/events/keys`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /event/{eventKey}/teams/keys`: the registered teams. */
export function fetchEventTeamKeys(
  ctx: TbaClientContext,
  eventKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/event/${eventKey}/teams/keys`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/** `GET /event/{eventKey}/awards` */
export function fetchEventAwards(
  ctx: TbaClientContext,
  eventKey: string,
  cachedEtag?: string
): Promise<TbaFetchResult> {
  return tbaFetch(`/event/${eventKey}/awards`, ctx.apiKey, cachedEtag, ctx.counter, ctx.baseUrl);
}

/**
 * Every `/teams/{year}/{page}` until an empty page. No ETag on purpose: a 304
 * has no body, so the empty page could not be detected.
 */
export async function fetchAllTeams(
  ctx: TbaClientContext,
  year: number
): Promise<{ url: string; body: unknown[] }[]> {
  const pages: { url: string; body: unknown[] }[] = [];
  for (let page = 0; ; page++) {
    const url = `/teams/${year}/${page}`;
    const result = await tbaFetch(url, ctx.apiKey, undefined, ctx.counter, ctx.baseUrl);
    if (result.status !== 200) {
      // Unreachable: no ETag is sent.
      throw new Error(`Unexpected non-200 status while paginating teams for ${year}`);
    }
    const body = Array.isArray(result.body) ? result.body : [];
    pages.push({ url, body });
    if (body.length === 0) break;
  }
  return pages;
}
