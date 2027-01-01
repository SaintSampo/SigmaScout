/**
 * Seeds one state-baseline marker row per algorithm id into the fake D1's
 * `event_cursor` map, at a given generation. A marker that agrees with the
 * algorithms manifest is what lets a tick fold; an absent one suspends folding.
 *
 * See `packages/harness/stateBaseline.ts` for the key contract this mirrors.
 */
import { stateBaselineEventKey } from "../../../../packages/harness/stateBaseline.js";
import type { FakeEventCursorRow } from "./fakeD1.js";

/** Mutates `cursorMap` in place. Call it before any test-specific cursor rows are set, so an explicit per-test cursor at a different key never collides. */
export function seedStateBaselineMarkers(cursorMap: Map<string, FakeEventCursorRow>, algorithmIds: readonly string[], generation: string): void {
  for (const id of algorithmIds) {
    const eventKey = stateBaselineEventKey(id);
    cursorMap.set(eventKey, {
      event_key: eventKey,
      tba_etag: null,
      last_folded_match_key: generation,
      last_polled_at: null,
      last_advanced_at: null,
    });
  }
}
