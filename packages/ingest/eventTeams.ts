/** Helpers for `--event-teams-only`, which fills `event_teams` for every official event, not just district events. */
import { isOfficialEventType } from "../core/algorithms/eventTypes.js";
import type { Corpus } from "../corpus/db.js";

/** Official event keys for `year` (not offseason or preseason), from the corpus. */
export function selectOfficialEventKeysForYear(db: Corpus, year: number): string[] {
  const rows = db
    .prepare(`SELECT event_key, event_type FROM events WHERE year = ? ORDER BY event_key ASC`)
    .all(year) as { event_key: string; event_type: number }[];
  return rows.filter((row) => isOfficialEventType(row.event_type)).map((row) => row.event_key);
}

/** Both the fetch path and the ETag cache key. */
export function eventTeamsUrlFor(eventKey: string): string {
  return `/event/${eventKey}/teams/keys`;
}
