/**
 * The one "cancelled event" rule, shared by the publisher, the browser and the prune script.
 *
 * An event is cancelled only when it has zero played matches and it is well past. An upcoming or
 * running event with no matches yet must stay visible and pollable. There is no end date or
 * cancelled flag in the data, so the rule is: now >= start_date + 7 days (4 day span plus 3 days
 * of grace for late TBA uploads). That is past the 4 day probe window, so a cancelled event is
 * never also being polled.
 *
 * "Now" is the artifact's `computedAt`, never the clock here: published match counts can be old,
 * so a browser clock would hide live events a week after the last publish.
 *
 * Imports nothing: this code also runs in the Worker and the browser.
 */

/** A published events list row carries exactly these two fields. */
export interface CancellationFacts {
  readonly startDate: string;
  readonly playedMatchCount: number;
}

/** `start_date` midnight UTC plus this is the assumed end date. */
export const EVENT_SPAN_ALLOWANCE_MS = 4 * 24 * 60 * 60 * 1000;

export const CANCELLED_EVENT_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

/** An unparseable start date or `nowMs` returns false: when unsure, show the event. */
export function isCancelledEvent(facts: CancellationFacts, nowMs: number): boolean {
  if (facts.playedMatchCount > 0) return false;
  const startMs = Date.parse(facts.startDate);
  if (!Number.isFinite(startMs) || !Number.isFinite(nowMs)) return false;
  return nowMs >= startMs + EVENT_SPAN_ALLOWANCE_MS + CANCELLED_EVENT_GRACE_MS;
}
