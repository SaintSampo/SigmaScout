/**
 * The `*-failed` log lines, kept for the alert pass (`alerts.ts`). No imports on purpose:
 * every stage logs through here, and some of those modules are type checked outside the Worker.
 */
const failures = new Map<string, { count: number; sample: string }>();

/**
 * Logs a `*-failed` line and keeps it for the next alert pass. Every swallowed failure goes
 * through here, so none is visible only to someone tailing the log.
 */
export function logFailure(msg: string, fields: Readonly<Record<string, unknown>>, level: "warn" | "error" = "warn"): void {
  const line = JSON.stringify({ msg, ...fields });
  console[level](line);
  const seen = failures.get(msg);
  if (seen === undefined) failures.set(msg, { count: 1, sample: line.slice(0, 300) });
  else seen.count += 1;
}

/** The failures logged since the last call. */
export function drainFailures(): Map<string, { count: number; sample: string }> {
  const drained = new Map(failures);
  failures.clear();
  return drained;
}
