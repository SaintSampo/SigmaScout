/**
 * Patches the match and team counts in the publisher's events list, so the Events page moves during
 * a live event. Each event records its counts in a per tick feed, and one rebuild after all events
 * writes them.
 *
 * Unlike the `teams` rebuild there is no officialness gate: offseason rows are shown too. Counts are
 * absolute, so a race between overlapping ticks heals on the next one. Re-stamping `computedAt` can
 * hide old zero played rows (`isCancelledEvent`), so nothing is written unless a count changed.
 *
 * It never adds a row, creates a list or throws. Warn lines carry ids, keys and a truncated message
 * only.
 */
import { z } from "zod";
import { artifactKey, EventsArtifactSchema } from "../../../packages/wire/pageArtifacts.js";
import type { AlgorithmModule } from "../../../packages/core/algorithms/types.js";
import { readArtifactObject, writeArtifactObject } from "./artifactWriter.js";
import type { Stamp } from "./artifactMerge.js";
import type { SubrequestCounter } from "./subrequestCounter.js";
import type { Env } from "./env.js";
import { logFailure } from "./failureLog.js";

/** As in `scheduled.ts`, which cannot be imported without a cycle. */
const ERROR_MESSAGE_MAX = 300;

/** The counts a list row carries. */
export interface EventsListCounts {
  readonly matchCount: number;
  readonly playedMatchCount: number;
  readonly teamCount: number;
}

/** The part of an event artifact the counts are read from. */
const CountsSourceSchema = z.object({
  matches: z.array(z.object({ redTeams: z.array(z.string()), blueTeams: z.array(z.string()) })),
  upcoming: z.array(z.object({ redTeams: z.array(z.string()), blueTeams: z.array(z.string()) })),
});

/**
 * Counts by the same rule as `computeEventCounts` in `publish.ts`, so a patched row matches the next
 * published one. `undefined` if the value is not event shaped.
 */
export function eventsListCountsOf(written: unknown): EventsListCounts | undefined {
  const parsed = CountsSourceSchema.safeParse(written);
  if (!parsed.success) return undefined;
  const { matches, upcoming } = parsed.data;
  const teams = new Set<string>();
  for (const m of [...matches, ...upcoming]) {
    for (const t of m.redTeams) teams.add(t);
    for (const t of m.blueTeams) teams.add(t);
  }
  return { playedMatchCount: matches.length, matchCount: matches.length + upcoming.length, teamCount: teams.size };
}

/** One algorithm season's fed counts. */
export interface EventsListFeedEntry {
  readonly algorithmId: string;
  readonly season: number;
  readonly counts: Map<string, EventsListCounts>;
}

/** Keyed like `touchedTeamsByAlgorithm`. */
export type EventsListFeed = Map<string, EventsListFeedEntry>;

/** Synchronous, so concurrent events cannot drop each other's entries. A later record replaces. */
export function recordEventsListCounts(feed: EventsListFeed, compositeKey: string, algorithmId: string, season: number, eventKey: string, counts: EventsListCounts): void {
  let entry = feed.get(compositeKey);
  if (entry === undefined) {
    entry = { algorithmId, season, counts: new Map() };
    feed.set(compositeKey, entry);
  }
  entry.counts.set(eventKey, counts);
}

interface CountedRow {
  readonly eventKey: string;
  readonly matchCount: number;
  readonly playedMatchCount: number;
  readonly teamCount: number;
}

/** Spreads the prior row so publisher fields survive. Never appends: unmatched keys go in `missingEventKeys`. */
export function patchEventsListRows<R extends CountedRow>(rows: readonly R[], counts: ReadonlyMap<string, EventsListCounts>): { rows: R[]; changed: boolean; missingEventKeys: string[] } {
  let changed = false;
  const seen = new Set<string>();
  const patched = rows.map((prior) => {
    const fed = counts.get(prior.eventKey);
    if (fed === undefined) return prior;
    seen.add(prior.eventKey);
    if (prior.matchCount !== fed.matchCount || prior.playedMatchCount !== fed.playedMatchCount || prior.teamCount !== fed.teamCount) changed = true;
    return { ...prior, matchCount: fed.matchCount, playedMatchCount: fed.playedMatchCount, teamCount: fed.teamCount };
  });
  const missingEventKeys = [...counts.keys()].filter((key) => !seen.has(key)).sort();
  return { rows: patched, changed, missingEventKeys };
}

/** Once per tick. An empty feed costs nothing. Never throws. */
export async function runEventsListRebuild(
  env: Env,
  counter: SubrequestCounter,
  algorithmModules: ReadonlyMap<string, AlgorithmModule<any>>,
  feed: EventsListFeed,
  stamp: Stamp
): Promise<void> {
  if (feed.size === 0) return;

  for (const { algorithmId, season, counts } of feed.values()) {
    const algorithm = algorithmModules.get(algorithmId);
    if (!algorithm) continue;
    try {
      const params = { page: "events" as const, year: season, algorithmId, version: algorithm.version };
      const text = await readArtifactObject(env, counter, artifactKey(params));
      if (text === undefined) {
        // The publisher owns the list's creation.
        console.warn(JSON.stringify({ msg: "events-list-missing", algorithmId, season }));
        continue;
      }
      const existing = EventsArtifactSchema.parse(JSON.parse(text));
      const patched = patchEventsListRows(existing.events, counts);
      if (patched.missingEventKeys.length > 0) {
        console.warn(JSON.stringify({ msg: "events-list-row-missing", algorithmId, season, eventKeys: patched.missingEventKeys }));
      }
      if (!patched.changed) continue; // nothing moved: write nothing and do not re-stamp
      const candidate = { ...existing, generation: stamp.generation, computedAt: stamp.computedAt, events: patched.rows };
      await writeArtifactObject(env, counter, "events", params, candidate);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logFailure("events-list-rebuild-failed", { algorithmId, season, error: message.slice(0, ERROR_MESSAGE_MAX) });
    }
  }
}
