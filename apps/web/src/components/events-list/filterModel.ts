/**
 * Option lists, filtering and sorting for the Events page. No React.
 *
 * A null district, country or state is never an "Unknown" option, so no filter
 * matches an event with a null value on that dimension.
 */
import type { EventsArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/** One row of the published `events/{year}` artifact. */
export type EventRow = EventsArtifact["events"][number];

/** Non numeric week values. Keep in step with `EventsSearchSchema.week` in `lib/searchParams.ts`. */
export const WEEK_SPECIAL_VALUES = ["week0", "champs", "offseason", "other"] as const;
export type WeekFilterValue = number | (typeof WEEK_SPECIAL_VALUES)[number];

/**
 * Highest TBA `week` that is a real season week. TBA uses larger values for
 * districts on their own calendar; those go in the `"other"` bucket.
 */
export const MAX_SEASON_WEEK = 8;

/** The shape `hasOutOfBandWeek` needs. The optional fields let callers without them use it. */
export interface OutOfBandWeekCandidate {
  week: number | null;
  isOffseason?: boolean;
  eventType?: number;
}

/**
 * True when the week is outside the season scale. Offseason, Week 0 and
 * Championship events have their own buckets and win first.
 */
export function hasOutOfBandWeek(event: OutOfBandWeekCandidate): boolean {
  if (event.isOffseason) return false;
  if (event.eventType === 3 || event.eventType === 4) return false;
  if (event.eventType === 100) return false;
  return event.week !== null && event.week > MAX_SEASON_WEEK;
}

export interface EventFilterOptionLists {
  weeks: WeekFilterValue[];
  countries: string[];
  states: string[];
  districts: string[];
}

/** Distinct non null values per dimension, sorted. An empty list disables its control. */
export function filterOptions(events: readonly EventRow[]): EventFilterOptionLists {
  const weeks = new Set<number>();
  let hasWeek0 = false;
  let hasChamps = false;
  let hasOffseason = false;
  const countries = new Set<string>();
  const states = new Set<string>();
  const districts = new Set<string>();

  for (const event of events) {
    if (event.isOffseason) hasOffseason = true;
    else if (event.eventType === 3 || event.eventType === 4) hasChamps = true;
    else if (event.eventType === 100) hasWeek0 = true;
    else if (event.week !== null) weeks.add(event.week);
    if (event.country !== null) countries.add(event.country);
    // TBA's state_prov mixes codes, numbers and long names. Keep only two letter
    // codes; the country filter reaches the rest.
    if (event.stateProv !== null && /^[A-Za-z]{2}$/.test(event.stateProv)) states.add(event.stateProv);
    if (event.districtKey !== null) districts.add(event.districtKey);
  }

  // Out of band weeks leave the numeric list and become one "other" bucket last.
  const sortedWeeks = Array.from(weeks).sort((a, b) => a - b);
  const seasonWeeks = sortedWeeks.filter((week) => week <= MAX_SEASON_WEEK);
  const hasOther = sortedWeeks.some((week) => week > MAX_SEASON_WEEK);

  return {
    weeks: [
      ...(hasWeek0 ? ["week0" as const] : []),
      ...seasonWeeks,
      ...(hasChamps ? ["champs" as const] : []),
      ...(hasOffseason ? ["offseason" as const] : []),
      ...(hasOther ? ["other" as const] : []),
    ],
    countries: Array.from(countries).sort((a, b) => a.localeCompare(b)),
    states: Array.from(states).sort((a, b) => a.localeCompare(b)),
    districts: Array.from(districts).sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * Drops past unofficial events with no played matches (scrimmages TBA never
 * scored). Future ones and all official events stay. `todayIso` is
 * "YYYY-MM-DD", compared as text.
 */
export function isDisplayableEvent(event: EventRow, todayIso: string): boolean {
  const unofficial = event.isOffseason || event.eventType === 100;
  return !(unofficial && event.playedMatchCount === 0 && event.startDate < todayIso);
}

/** An unset dimension does not filter. */
export interface EventFilters {
  week?: WeekFilterValue;
  country?: string;
  state?: string;
  district?: string;
}

/** A numeric week means an official week only; other events have their own values. */
export function weekMatches(event: EventRow, week: WeekFilterValue): boolean {
  if (week === "offseason") return event.isOffseason;
  if (week === "champs") return event.eventType === 3 || event.eventType === 4;
  if (week === "week0") return event.eventType === 100;
  if (week === "other") return hasOutOfBandWeek(event);
  return event.week === week && !event.isOffseason && event.eventType !== 100;
}

export function applyEventFilters(events: readonly EventRow[], filters: EventFilters): EventRow[] {
  return events.filter((event) => {
    if (filters.week !== undefined && !weekMatches(event, filters.week)) return false;
    if (filters.country !== undefined && event.country !== filters.country) return false;
    if (filters.state !== undefined && event.stateProv !== filters.state) return false;
    if (filters.district !== undefined && event.districtKey !== filters.district) return false;
    return true;
  });
}

export type EventSortKey = "name" | "week" | "startDate" | "teamCount" | "matchCount" | "playedMatchCount";
export type EventSortDirection = "asc" | "desc";

/** A null week sorts last in either direction. */
function compareSortValues(a: number | string | null, b: number | string | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

/** Ties break by event key so the order is stable. Does not mutate the input. */
export function sortEvents(events: readonly EventRow[], key: EventSortKey, direction: EventSortDirection): EventRow[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...events].sort((a, b) => {
    const primary = compareSortValues(a[key], b[key]);
    if (primary !== 0) return sign * primary;
    return a.eventKey.localeCompare(b.eventKey);
  });
}
