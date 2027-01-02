/**
 * The event lease. A tick longer than 60 s overlaps the next, and two folds would both rewrite each
 * algorithm's shared `league` row, losing one. Each tick leases one `event_lease` row per open
 * window and releases them when it ends. An expired lease (a killed tick) is taken over.
 *
 * Worker safe: no zod at runtime, no Node built in.
 */
import type { D1Database } from "@cloudflare/workers-types";
import { logFailure } from "./failureLog.js";

/** The Workers cron wall time ceiling, so an older row belongs to a killed tick. */
export const EVENT_LEASE_TTL_MS = 15 * 60 * 1000;

/**
 * Inserts the lease, or takes it over if expired. `meta.changes` is 1 when this tick holds it. ISO
 * UTC strings compare correctly as text, which the WHERE relies on.
 */
export const EVENT_LEASE_ACQUIRE_SQL =
  "INSERT INTO event_lease (event_key, tick_id, leased_at, expires_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(event_key) DO UPDATE SET tick_id = excluded.tick_id, leased_at = excluded.leased_at, expires_at = excluded.expires_at WHERE event_lease.expires_at <= excluded.leased_at";

/** Releases every lease one tick holds. */
export const EVENT_LEASE_RELEASE_SQL = "DELETE FROM event_lease WHERE tick_id = ?1";

/** Releases one lease, only while this tick still holds it. */
export const EVENT_LEASE_RELEASE_KEY_SQL = "DELETE FROM event_lease WHERE event_key = ?1 AND tick_id = ?2";

/**
 * The fold lease. The event lease does not stop two invocations folding two different events, and
 * both rewrite each algorithm's league row. So every Phase A section takes this one lease first,
 * and waits for it rather than skipping. A `#` key can never collide with a TBA event key.
 */
export const FOLD_LEASE_KEY = "#fold";

/** Phase A takes seconds, so a dead holder frees the section within a minute. */
export const FOLD_LEASE_TTL_MS = 60_000;

/** How long a tick waiting for the fold lease sleeps between attempts. */
export const FOLD_LEASE_POLL_MS = 250;

/** The fold lease was still held at the deadline. The event's claim is reverted and the next tick folds it. */
export class FoldLeaseTimeoutError extends Error {
  constructor(eventKey: string) {
    super(`FoldLeaseTimeoutError: another tick still held the fold lease at this tick's deadline; ${eventKey} folds on the next tick`);
    this.name = "FoldLeaseTimeoutError";
  }
}

/** The longest error message a lease warn line carries. */
const LEASE_ERROR_MESSAGE_MAX = 300;

function truncatedMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, LEASE_ERROR_MESSAGE_MAX);
}

/** A result without `meta.changes` counts as 0, so an incomplete fake fails loudly. */
function changesOf(result: unknown): number {
  const changes = (result as { meta?: { changes?: unknown } } | undefined)?.meta?.changes;
  return typeof changes === "number" ? changes : 0;
}

/** Returns the keys this tick now holds. Throws if D1 throws; the tick then folds unguarded. */
export async function acquireEventLeases(db: D1Database, eventKeys: readonly string[], tickId: string, nowMs: number): Promise<Set<string>> {
  const keys = [...new Set(eventKeys)].sort();
  const held = new Set<string>();
  if (keys.length === 0) return held;
  const leasedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + EVENT_LEASE_TTL_MS).toISOString();
  const statement = db.prepare(EVENT_LEASE_ACQUIRE_SQL);
  const results = await db.batch(keys.map((eventKey) => statement.bind(eventKey, tickId, leasedAt, expiresAt)));
  keys.forEach((eventKey, index) => {
    if (changesOf(results[index]) > 0) held.add(eventKey);
  });
  return held;
}

/** Never throws: unreleased leases expire on their own. */
export async function releaseEventLeases(db: D1Database, tickId: string): Promise<void> {
  try {
    await db.prepare(EVENT_LEASE_RELEASE_SQL).bind(tickId).run();
  } catch (error) {
    logFailure("event-lease-release-failed", { tickId, error: truncatedMessage(error) });
  }
}

/**
 * Waits for the fold lease on the real clock, since the loop sleeps. False at `deadlineMs`.
 * `onAttempt` runs before every statement so the caller can count subrequests. Throws if D1 throws.
 */
export async function acquireFoldLease(db: D1Database, tickId: string, clock: () => number, deadlineMs: number, onAttempt: () => void = () => undefined): Promise<boolean> {
  for (;;) {
    const leasedAtMs = clock();
    onAttempt();
    const result = await db
      .prepare(EVENT_LEASE_ACQUIRE_SQL)
      .bind(FOLD_LEASE_KEY, tickId, new Date(leasedAtMs).toISOString(), new Date(leasedAtMs + FOLD_LEASE_TTL_MS).toISOString())
      .run();
    if (changesOf(result) > 0) return true;
    if (clock() >= deadlineMs) return false;
    await new Promise((resolve) => setTimeout(resolve, FOLD_LEASE_POLL_MS));
  }
}

/** Never throws: the lease expires on its own. */
export async function releaseFoldLease(db: D1Database, tickId: string): Promise<void> {
  try {
    await db.prepare(EVENT_LEASE_RELEASE_KEY_SQL).bind(FOLD_LEASE_KEY, tickId).run();
  } catch (error) {
    logFailure("fold-lease-release-failed", { tickId, error: truncatedMessage(error) });
  }
}
