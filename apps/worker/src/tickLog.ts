/**
 * The one `msg: "tick"` line each tick ends with. Counts and durations only,
 * never a key, an artifact body or a TBA response. The cron passes no extras.
 * Import only types from `scheduled.ts`: it imports this module by value.
 */
import type { TickResult } from "./scheduled.js";

/** Waits for the tick and logs it. Rethrows, so the dashboard records the failure. */
export function reportTick(run: Promise<TickResult>, startedMs: number, extra: Readonly<Record<string, string>> = {}, now: () => number = Date.now): Promise<void> {
  return run.then(
    (result) => {
      console.log(JSON.stringify({ msg: "tick", ok: true, durationMs: now() - startedMs, ...extra, ...result }));
    },
    (error: unknown) => {
      // A rejected waitUntil is otherwise swallowed silently.
      console.error(
        JSON.stringify({
          msg: "tick",
          ok: false,
          durationMs: now() - startedMs,
          ...extra,
          error: error instanceof Error ? error.message : String(error),
        })
      );
      throw error;
    }
  );
}
