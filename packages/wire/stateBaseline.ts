/**
 * Reserved `event_cursor` keys shared by the offline publisher and the Worker.
 * No Node or Zod imports, so both can use it.
 *
 * A state baseline row holds a bare generation string in
 * `last_folded_match_key`, not JSON. No real TBA event key can collide with
 * these: TBA keys are year plus short name and never start with an underscore.
 *
 * The district rankings and event awards ETags live here too: same lifecycle
 * as `tba_etag`, and one read fetches them all.
 *
 * Declare every reserved key in this file. `emitCursorSeedSql` checks this set,
 * and a key missing from it can be clobbered by a seed.
 */

export const TICK_META_EVENT_KEY = "__scheduler_meta__";

/** Prefix for a state baseline marker's key. */
export const STATE_BASELINE_KEY_PREFIX = "__state_baseline__:";

/** The key a state baseline marker for `algorithmId` is stored under. */
export function stateBaselineEventKey(algorithmId: string): string {
  return `${STATE_BASELINE_KEY_PREFIX}${algorithmId}`;
}

/** The algorithm id a baseline key names, or `undefined` for any other key. */
export function parseStateBaselineAlgorithmId(eventKey: string): string | undefined {
  if (!eventKey.startsWith(STATE_BASELINE_KEY_PREFIX)) return undefined;
  const id = eventKey.slice(STATE_BASELINE_KEY_PREFIX.length);
  return id.length > 0 ? id : undefined;
}

/** Prefix for a district rankings ETag row. */
export const DISTRICT_RANKINGS_KEY_PREFIX = "__district_rankings__:";

/** `districtKey` is TBA's year prefixed key, e.g. `"2026pnw"`. */
export function districtRankingsCursorKey(districtKey: string): string {
  return `${DISTRICT_RANKINGS_KEY_PREFIX}${districtKey}`;
}

/** Prefix for an event awards ETag row. Separate from the event's own row, whose `tba_etag` belongs to the match poll. */
export const EVENT_AWARDS_KEY_PREFIX = "__event_awards__:";

export function eventAwardsCursorKey(eventKey: string): string {
  return `${EVENT_AWARDS_KEY_PREFIX}${eventKey}`;
}

/**
 * Prefix for an event's live ingest state (phase, rankings and alliance ETags),
 * a JSON blob in `last_folded_match_key`. Separate from the event's own row so
 * it never overwrites the match poll or fold anchor.
 */
export const LIVE_INGEST_KEY_PREFIX = "__live_ingest__:";

export function liveIngestCursorKey(eventKey: string): string {
  return `${LIVE_INGEST_KEY_PREFIX}${eventKey}`;
}

/** True for any reserved key. */
export function isReservedEventCursorKey(eventKey: string): boolean {
  return (
    eventKey === TICK_META_EVENT_KEY ||
    eventKey.startsWith(STATE_BASELINE_KEY_PREFIX) ||
    eventKey.startsWith(DISTRICT_RANKINGS_KEY_PREFIX) ||
    eventKey.startsWith(EVENT_AWARDS_KEY_PREFIX) ||
    eventKey.startsWith(LIVE_INGEST_KEY_PREFIX)
  );
}
