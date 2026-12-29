/**
 * Helpers for `--awards-all-only`, which fills the research table
 * `event_awards_all`; the site reads none of it. It is separate from
 * `normalizeEventAwards`, whose filter must not be widened because
 * `qualification.ts` throws on other award types.
 */
import type { Corpus } from "../corpus/db.js";
import type { TbaEventAwardsResponse } from "./schemas.js";

/**
 * Every event key for `year` in the corpus. Offseason and preseason are kept on
 * purpose: filtering at scoring time is easy, refetching later is not.
 */
export function selectAllEventKeysForYear(db: Corpus, year: number): string[] {
  const rows = db
    .prepare(`SELECT event_key FROM events WHERE year = ? ORDER BY event_key ASC`)
    .all(year) as { event_key: string }[];
  return rows.map((row) => row.event_key);
}

/** One recipient of one award. The two indexes and the event key are the table's primary key. */
export interface NormalizedEventAwardAll {
  awardType: number;
  awardIndex: number;
  recipientIndex: number;
  teamKey: string | null;
  awardee: string | null;
  name: string;
}

/**
 * Keeps every award type and every recipient, including people with no team. An
 * award with no recipients gives no rows. A `null` or empty body gives `[]`.
 */
export function normalizeEventAwardsAll(response: TbaEventAwardsResponse): NormalizedEventAwardAll[] {
  if (response === null || response.length === 0) return [];
  const result: NormalizedEventAwardAll[] = [];
  response.forEach((award, awardIndex) => {
    award.recipient_list.forEach((recipient, recipientIndex) => {
      result.push({
        awardType: award.award_type,
        awardIndex,
        recipientIndex,
        teamKey: recipient.team_key,
        awardee: recipient.awardee,
        name: award.name,
      });
    });
  });
  return result;
}

/**
 * This mode's ETag cache key, deliberately not the fetch URL. `--awards-only`
 * already caches `/event/{key}/awards`, so reusing it would get a 304 with no
 * body and store nothing. `awardsAll.test.ts` pins the difference.
 */
export function eventAwardsAllEtagKey(eventKey: string): string {
  return `/event/${eventKey}/awards#all`;
}
