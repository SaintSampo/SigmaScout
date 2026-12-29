/**
 * The shared rules for which events count, used by the publisher, the Worker and the browser.
 * The corpus `is_offseason` flag covers TBA type 99 only, not preseason Week 0 (100), so check
 * both. Imports nothing: this code also runs in the Worker and the browser.
 */

/** The corpus `is_offseason` column is this type. */
export const OFFSEASON_EVENT_TYPE = 99;

/** Preseason Week 0, not covered by `is_offseason`. */
export const PRESEASON_EVENT_TYPE = 100;

/**
 * Counts toward the official season. An unknown type (including the Worker's `-1` for a failed
 * fetch) counts, so the leaderboard does not silently freeze.
 */
export function isOfficialEventType(eventType: number): boolean {
  return eventType !== OFFSEASON_EVENT_TYPE && eventType !== PRESEASON_EVENT_TYPE;
}

/**
 * Whether a played match may teach the ratings: everything but preseason, which is still predicted.
 * Offseason does fold, because `carryFrom: "last-official-match"` discards it before the next
 * season. Nothing would discard preseason play. Every fold path must use this function, so the
 * publisher and the live tick agree.
 */
export function foldsIntoRatings(eventType: number): boolean {
  return eventType !== PRESEASON_EVENT_TYPE;
}
