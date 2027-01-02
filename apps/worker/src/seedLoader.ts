/**
 * Loads the D1 seed from R2 when a publish has landed, so nobody has to run the seed by hand.
 *
 * Every cron minute it compares the published generation with the markers in D1. When they
 * differ and the publish left a seed bundle (`packages/wire/seedBundle.ts`), it replaces each
 * algorithm's state, writes the cursors, and writes the markers last. The tick refuses to fold
 * until the markers match, so a load that stops half way is safe and the next minute starts it
 * again from the top.
 *
 * It never throws.
 */
import { parseSeedIndex, seedChunkKey, seedIndexKey, SEED_STATUS_KEY, type SeedIndex, type SeedStatus } from "../../../packages/wire/seedBundle.js";
import { isReservedEventCursorKey, stateBaselineEventKey } from "../../../packages/wire/stateBaseline.js";
import type { StateRow } from "../../../packages/wire/stateSnapshot.js";
import { EVENT_LEASE_ACQUIRE_SQL, EVENT_LEASE_RELEASE_KEY_SQL } from "./eventLease.js";
import { logFailure } from "./failureLog.js";
import { loadAlgorithmsManifest } from "./liveWindows.js";
import { readEventCursors, writeScopedState } from "./stateStore.js";
import type { Env } from "./env.js";

const SEED_LEASE_KEY = "#seed";
/** Longer than any load should take. An abandoned load is picked up again after this. */
const SEED_LEASE_TTL_MS = 10 * 60 * 1000;
/** Rows per D1 batch. A full seed is about 66,000 rows, and an invocation has a limit on calls, so not too small. */
const ROWS_PER_BATCH = 250;

const CURSOR_UPSERT_SQL = `INSERT INTO event_cursor (event_key, tba_etag, last_folded_match_key, last_polled_at, last_advanced_at)
VALUES (?1, NULL, ?2, ?3, ?3)
ON CONFLICT(event_key) DO UPDATE SET tba_etag = excluded.tba_etag, last_folded_match_key = excluded.last_folded_match_key,
  last_polled_at = excluded.last_polled_at, last_advanced_at = excluded.last_advanced_at`;

/** Lands only when that algorithm's rows of this generation exist, as the SQL seed's marker does. */
const MARKER_UPSERT_SQL = `INSERT INTO event_cursor (event_key, tba_etag, last_folded_match_key, last_polled_at, last_advanced_at)
SELECT ?1, NULL, ?2, ?3, ?3
WHERE EXISTS (SELECT 1 FROM algorithm_state WHERE algorithm_id = ?4 AND generation = ?2)
ON CONFLICT(event_key) DO UPDATE SET tba_etag = excluded.tba_etag, last_folded_match_key = excluded.last_folded_match_key,
  last_polled_at = excluded.last_polled_at, last_advanced_at = excluded.last_advanced_at`;

export type SeedOutcome =
  /** D1 already holds the published generation. */
  | "current"
  /** The publish left no bundle: seed by hand. */
  | "no-bundle"
  /** Another invocation is loading. */
  | "busy"
  | "loaded"
  | "failed";

async function markersMatch(env: Env, generation: string, algorithmIds: readonly string[]): Promise<boolean> {
  const cursors = await readEventCursors(env.DB, algorithmIds.map(stateBaselineEventKey));
  return algorithmIds.every((id) => cursors.get(stateBaselineEventKey(id))?.lastFoldedMatchKey === generation);
}

async function loadBundle(env: Env, index: SeedIndex): Promise<number> {
  let rows = 0;
  for (const algorithm of index.algorithms) {
    await env.DB.prepare(`DELETE FROM algorithm_state WHERE algorithm_id = ?`).bind(algorithm.id).run();
    let loaded = 0;
    for (let chunk = 0; chunk < algorithm.chunks; chunk++) {
      const key = seedChunkKey(index.generation, algorithm.id, chunk);
      const object = await env.ARTIFACTS.get(key);
      if (object === null) throw new Error(`${key} is missing`);
      const chunkRows = JSON.parse(await object.text()) as StateRow[];
      for (let start = 0; start < chunkRows.length; start += ROWS_PER_BATCH) await writeScopedState(env.DB, chunkRows.slice(start, start + ROWS_PER_BATCH));
      loaded += chunkRows.length;
    }
    if (loaded !== algorithm.rows) throw new Error(`${algorithm.id}: the index names ${algorithm.rows} rows and the chunks held ${loaded}`);
    rows += loaded;
  }

  const cursors = index.cursors.filter((cursor) => !isReservedEventCursorKey(cursor.eventKey));
  for (let start = 0; start < cursors.length; start += ROWS_PER_BATCH) {
    await env.DB.batch(cursors.slice(start, start + ROWS_PER_BATCH).map((cursor) => env.DB.prepare(CURSOR_UPSERT_SQL).bind(cursor.eventKey, cursor.lastFoldedMatchKey, index.computedAt)));
  }
  // Last: the markers are the permission to fold.
  await env.DB.batch(index.algorithms.map((algorithm) => env.DB.prepare(MARKER_UPSERT_SQL).bind(stateBaselineEventKey(algorithm.id), index.generation, index.computedAt, algorithm.id)));
  return rows;
}

export async function ensureSeeded(env: Env, nowMs: number = Date.now()): Promise<SeedOutcome> {
  try {
    const manifest = await loadAlgorithmsManifest(env);
    const { generation } = manifest;
    if (await markersMatch(env, generation, manifest.algorithms.map((algorithm) => algorithm.id))) return "current";

    const indexObject = await env.ARTIFACTS.get(seedIndexKey(generation));
    const index = indexObject === null ? undefined : parseSeedIndex(await indexObject.text());
    if (index === undefined || index.generation !== generation) return "no-bundle";
    // A publish may seed fewer algorithms than the manifest lists.
    if (await markersMatch(env, generation, index.algorithms.map((algorithm) => algorithm.id))) return "current";

    const leaseId = `seed-${nowMs}`;
    const lease = await env.DB.prepare(EVENT_LEASE_ACQUIRE_SQL).bind(SEED_LEASE_KEY, leaseId, new Date(nowMs).toISOString(), new Date(nowMs + SEED_LEASE_TTL_MS).toISOString()).run();
    if ((lease.meta?.changes ?? 0) === 0) return "busy";
    try {
      const startedMs = Date.now();
      const rows = await loadBundle(env, index);
      const status: SeedStatus = { generation, loadedAt: new Date(nowMs).toISOString(), rows };
      await env.ARTIFACTS.put(SEED_STATUS_KEY, JSON.stringify(status), { httpMetadata: { contentType: "application/json", cacheControl: "no-store" } });
      console.log(JSON.stringify({ msg: "seed-loaded", generation, rows, durationMs: Date.now() - startedMs }));
      return "loaded";
    } finally {
      await env.DB.prepare(EVENT_LEASE_RELEASE_KEY_SQL).bind(SEED_LEASE_KEY, leaseId).run();
    }
  } catch (error) {
    logFailure("seed-load-failed", { error: (error instanceof Error ? error.message : String(error)).slice(0, 300) });
    return "failed";
  }
}
