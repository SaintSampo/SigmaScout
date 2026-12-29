/**
 * The Worker's own event calendar. Hourly it asks TBA for the season's events, so one added or moved
 * since the last publish is still watched: it adds, moves and drops windows, writes stub pages and
 * Events list rows. It only touches probe (`inferred`) windows; measured windows are the
 * publisher's. Only the D1 state's season is listed, since the tick refuses other seasons.
 *
 * Order is the safety property: stub pages are written before the manifest, so no window goes live
 * without a page, and the manifest is put back only if unchanged since it was read. It never
 * throws, so a calendar failure cannot cost the tick.
 */
import { tbaEventListSchema } from "../../../packages/ingest/schemas.js";
import { normalizeEvent, type CorpusEvent } from "../../../packages/ingest/normalize.js";
import { fetchEventsList } from "../../../packages/ingest/tbaClient.js";
import { artifactKey, EventsArtifactSchema } from "../../../packages/harness/pageArtifacts.js";
import { calendarStubArtifact } from "../../../packages/harness/calendarStub.js";
import { DISTRICT_AWARDS_WATCH_MS, LiveWindowsManifestSchema, probeWindowFor, stateSeasonOf, type LiveWindowEntry } from "../../../packages/harness/manifestSchemas.js";
import { ARTIFACT_CACHE_CONTROL, ARTIFACT_CONTENT_TYPE, readArtifactObject, readArtifactObjectWithEtag, writeArtifactObject } from "./artifactWriter.js";
import { LIVE_WINDOWS_MANIFEST_KEY, loadAlgorithmsManifest } from "./liveWindows.js";
import { SubrequestCounter } from "./subrequestCounter.js";
import { createTbaContext, TbaRequestCounter } from "./tbaPoll.js";
import type { Env } from "./env.js";

const ERROR_MESSAGE_MAX = 300;

export interface CalendarResult {
  readonly season: number;
  /** Events given a new probe window. */
  readonly added: readonly string[];
  /** Probe windows moved to a new start date. */
  readonly moved: readonly string[];
  /** Probe windows dropped because TBA no longer lists the event. */
  readonly removed: readonly string[];
  /** Closed windows dropped. */
  readonly pruned: number;
  readonly stubsWritten: number;
  readonly listRowsAdded: number;
  /** False when nothing changed, or when a publish replaced the manifest mid-run. */
  readonly manifestWritten: boolean;
}

/** What one calendar run decided about the windows, before anything is written. */
export interface CalendarPlan {
  readonly windows: LiveWindowEntry[];
  readonly added: string[];
  readonly moved: string[];
  readonly removed: string[];
  readonly pruned: number;
}

/**
 * The new window list for `season`. A district key is used only if a current window already has it,
 * so the manifest never names a district the publisher has not built.
 */
export function planCalendar(current: readonly LiveWindowEntry[], events: readonly (CorpusEvent & { readonly tbaDistrictKey: string | null })[], season: number, nowMs: number): CalendarPlan {
  const retentionClock = (districtKey: string | null | undefined): number => (districtKey != null ? nowMs - DISTRICT_AWARDS_WATCH_MS : nowMs);
  const knownDistrictKeys = new Set(current.map((w) => w.districtKey).filter((key): key is string => key != null));
  const listed = new Map(events.filter((e) => e.year === season).map((e) => [e.eventKey, e]));
  const added: string[] = [];
  const moved: string[] = [];
  const removed: string[] = [];
  let pruned = 0;

  const windows: LiveWindowEntry[] = [];
  const seen = new Set<string>();
  for (const window of current) {
    seen.add(window.eventKey);
    if (window.endMs <= retentionClock(window.districtKey)) {
      pruned++;
      continue;
    }
    if (window.season !== season || !window.inferred) {
      windows.push(window);
      continue;
    }
    const event = listed.get(window.eventKey);
    if (event === undefined) {
      removed.push(window.eventKey);
      continue;
    }
    const probe = probeWindowFor(event.startDate, retentionClock(window.districtKey));
    if (probe !== undefined && (probe.startMs !== window.startMs || probe.endMs !== window.endMs)) {
      moved.push(window.eventKey);
      windows.push({ ...window, startMs: probe.startMs, endMs: probe.endMs });
      continue;
    }
    windows.push(window);
  }

  for (const event of listed.values()) {
    if (seen.has(event.eventKey)) continue;
    const districtKey = event.tbaDistrictKey !== null && knownDistrictKeys.has(event.tbaDistrictKey) ? event.tbaDistrictKey : null;
    const probe = probeWindowFor(event.startDate, retentionClock(districtKey));
    if (probe === undefined) continue;
    added.push(event.eventKey);
    windows.push({ eventKey: event.eventKey, season, startMs: probe.startMs, endMs: probe.endMs, inferred: true, districtKey });
  }

  windows.sort((a, b) => (a.eventKey < b.eventKey ? -1 : a.eventKey > b.eventKey ? 1 : 0));
  return { windows, added, moved, removed, pruned };
}

/**
 * One algorithm's share: a list row for every windowed event that lacks one, and a stub page for
 * each new event. Tier cuts come from the most played event, or are empty before any match.
 */
async function writeAlgorithmPages(
  env: Env,
  counter: SubrequestCounter,
  algorithm: { readonly id: string; readonly version: string },
  season: number,
  events: readonly CorpusEvent[],
  addedKeys: ReadonlySet<string>,
  windowedKeys: ReadonlySet<string>,
  stamp: { generation: string; computedAt: string }
): Promise<{ stubsWritten: number; listRowsAdded: number }> {
  const listParams = { page: "events" as const, year: season, algorithmId: algorithm.id, version: algorithm.version };
  const listText = await readArtifactObject(env, counter, artifactKey(listParams));
  // No list means the season was never published for this algorithm version:
  // there is nothing to add a row to, and no page a stub would sit beside.
  if (listText === undefined) return { stubsWritten: 0, listRowsAdded: 0 };
  const list = EventsArtifactSchema.parse(JSON.parse(listText));

  let stubsWritten = 0;
  const toStub = events.filter((e) => addedKeys.has(e.eventKey));
  if (toStub.length > 0) {
    const donor = [...list.events].sort((a, b) => b.playedMatchCount - a.playedMatchCount)[0];
    let tierCuts: unknown = {};
    if (donor !== undefined && donor.playedMatchCount > 0) {
      const donorText = await readArtifactObject(env, counter, artifactKey({ page: "event", eventKey: donor.eventKey, algorithmId: algorithm.id, version: algorithm.version }));
      tierCuts = (donorText === undefined ? undefined : (JSON.parse(donorText) as { tierCuts?: unknown }).tierCuts) ?? {};
    }
    for (const event of toStub) {
      const params = { page: "event" as const, eventKey: event.eventKey, algorithmId: algorithm.id, version: algorithm.version };
      if ((await readArtifactObject(env, counter, artifactKey(params))) !== undefined) continue;
      await writeArtifactObject(env, counter, "event", params, calendarStubArtifact(event, algorithm.id, algorithm.version, stamp, tierCuts));
      stubsWritten++;
    }
  }

  const listedKeys = new Set(list.events.map((row) => row.eventKey));
  const newRows = events
    .filter((e) => windowedKeys.has(e.eventKey) && !listedKeys.has(e.eventKey))
    .map((e) => ({
      eventKey: e.eventKey,
      name: e.name.length > 0 ? e.name : e.eventKey,
      eventType: e.eventType,
      isOffseason: e.isOffseason,
      startDate: e.startDate,
      week: e.week,
      teamCount: 0,
      matchCount: 0,
      playedMatchCount: 0,
      country: e.country,
      stateProv: e.stateProv,
      districtKey: e.districtKey,
    }));
  // Keep the list's `computedAt`: the browser hides long past unplayed events by it.
  if (newRows.length > 0) await writeArtifactObject(env, counter, "events", listParams, { ...list, events: [...list.events, ...newRows] });
  return { stubsWritten, listRowsAdded: newRows.length };
}

export async function refreshCalendar(env: Env, deps: { readonly nowMs?: number } = {}): Promise<CalendarResult | undefined> {
  const nowMs = deps.nowMs ?? Date.now();
  const computedAt = new Date(nowMs).toISOString();
  const counter = new SubrequestCounter();
  try {
    const algorithms = await loadAlgorithmsManifest(env);
    const season = stateSeasonOf(algorithms);

    const live = await readArtifactObjectWithEtag(env, counter, LIVE_WINDOWS_MANIFEST_KEY);
    if (live === undefined) throw new Error(`${LIVE_WINDOWS_MANIFEST_KEY} is missing`);
    const manifest = LiveWindowsManifestSchema.parse(JSON.parse(live.text));

    const fetched = await fetchEventsList(createTbaContext(env, new TbaRequestCounter()), season);
    if (fetched.status !== 200) throw new Error(`TBA answered ${fetched.status} for the ${season} event list`);
    const tbaEvents = tbaEventListSchema.parse(fetched.body);
    // An empty list would read as "every event was cancelled". TBA never
    // publishes a season with no events, so treat it as a bad answer.
    if (tbaEvents.length === 0) throw new Error(`TBA listed no ${season} events`);
    const events = tbaEvents.map((e) => ({ ...normalizeEvent(e), tbaDistrictKey: e.district?.key ?? null }));

    const plan = planCalendar(manifest.windows, events, season, nowMs);

    let stubsWritten = 0;
    let listRowsAdded = 0;
    const addedKeys = new Set(plan.added);
    const windowedKeys = new Set(plan.windows.filter((w) => w.inferred).map((w) => w.eventKey));
    const seasonEvents = events.filter((e) => e.year === season);
    for (const algorithm of algorithms.algorithms) {
      const wrote = await writeAlgorithmPages(env, counter, algorithm, season, seasonEvents, addedKeys, windowedKeys, { generation: algorithms.generation, computedAt });
      stubsWritten += wrote.stubsWritten;
      listRowsAdded += wrote.listRowsAdded;
    }

    let manifestWritten = false;
    if (plan.added.length + plan.moved.length + plan.removed.length + plan.pruned > 0) {
      const body = JSON.stringify(LiveWindowsManifestSchema.parse({ ...manifest, computedAt, windows: plan.windows }));
      counter.spend(1);
      const put = await env.ARTIFACTS.put(LIVE_WINDOWS_MANIFEST_KEY, body, {
        httpMetadata: { contentType: ARTIFACT_CONTENT_TYPE, cacheControl: ARTIFACT_CACHE_CONTROL },
        ...(live.etag !== undefined ? { onlyIf: { etagMatches: live.etag } } : {}),
      });
      manifestWritten = put !== null;
    }

    const result: CalendarResult = { season, added: plan.added, moved: plan.moved, removed: plan.removed, pruned: plan.pruned, stubsWritten, listRowsAdded, manifestWritten };
    console.log(JSON.stringify({ msg: "calendar", ok: true, ...result, subrequestsUsed: counter.used }));
    return result;
  } catch (error) {
    console.error(JSON.stringify({ msg: "calendar", ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, ERROR_MESSAGE_MAX) }));
    return undefined;
  }
}
