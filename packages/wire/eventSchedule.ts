/**
 * The "is this event's schedule still current" rule. Browser safe: imports nothing, so the web
 * polling gates use the same rule as the publisher.
 */

/** How long after its latest scheduled match an event's unplayed matches stop counting as still-upcoming. */
export const SCHEDULE_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Whether an event's unplayed matches still count as upcoming: many long finished events hold
 * scheduled matches that were never played. Unknown staleness counts as current.
 */
export function eventScheduleIsCurrent(input: {
  readonly scheduledTimes: readonly number[];
  readonly startDate: string | undefined;
  readonly computedAt: string | undefined;
}): boolean {
  const now = input.computedAt !== undefined ? Date.parse(input.computedAt) : Number.NaN;
  if (!Number.isFinite(now)) return true;
  const latest =
    input.scheduledTimes.length > 0
      ? Math.max(...input.scheduledTimes)
      : input.startDate !== undefined
        ? Date.parse(input.startDate)
        : Number.NaN;
  if (!Number.isFinite(latest)) return true;
  return latest >= now - SCHEDULE_STALE_AFTER_MS;
}
