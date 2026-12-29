/**
 * Whether an artifact is live enough to keep polling. Uses the publisher's 7 day
 * currency rule, asked against the browser's clock.
 */
import { eventScheduleIsCurrent, SCHEDULE_STALE_AFTER_MS } from "../../../../packages/harness/eventSchedule.js";
import {
  districtEventStateFinished,
  districtEventStateStarted,
  type DistrictEventStateFacts as DistrictEventStateShape,
} from "../../../../packages/core/districts/reservedSlots.js";

/** The origin's `max-age` is 60, so polling faster is useless. */
export const EVENT_POLL_INTERVAL_MS = 60_000;

/** Some artifacts carry `sortTime` in seconds. Anything under 1e11 is seconds. */
export function sortTimeToEpochMs(sortTime: number): number {
  return sortTime > 1e11 ? sortTime : sortTime * 1000;
}

interface ScheduledRow {
  readonly sortTime?: number;
}

function scheduledTimesMs(rows: readonly ScheduledRow[]): number[] {
  return rows.flatMap((row) => (row.sortTime !== undefined ? [sortTimeToEpochMs(row.sortTime)] : []));
}

export function eventArtifactScheduleIsCurrent(
  artifact: { readonly matches: readonly ScheduledRow[]; readonly upcoming: readonly ScheduledRow[]; readonly startDate?: string },
  nowMs: number
): boolean {
  return eventScheduleIsCurrent({
    scheduledTimes: [...scheduledTimesMs(artifact.matches), ...scheduledTimesMs(artifact.upcoming)],
    startDate: artifact.startDate,
    computedAt: new Date(nowMs).toISOString(),
  });
}

export interface PlayedRowShape extends ScheduledRow {
  readonly compLevel?: string;
  readonly setNumber?: number;
  readonly actualWinner?: unknown;
}

/** Over when one colour has two wins in a finals set, as in the Worker's `eventPhase.ts`. */
export function eventArtifactLooksFinished(matches: readonly PlayedRowShape[]): boolean {
  const finalsWins = new Map<number, { red: number; blue: number }>();
  for (const row of matches) {
    if (row.compLevel !== "f") continue;
    if (row.actualWinner !== "red" && row.actualWinner !== "blue") continue;
    const setNumber = row.setNumber ?? 1;
    const wins = finalsWins.get(setNumber) ?? { red: 0, blue: 0 };
    wins[row.actualWinner]++;
    finalsWins.set(setNumber, wins);
  }
  for (const wins of finalsWins.values()) if (wins.red >= 2 || wins.blue >= 2) return true;
  return false;
}

/**
 * Polls while the schedule is current and the event is not over. An empty
 * `upcoming` is not enough: playoffs post after the last qualification match.
 */
export function shouldPollEventArtifact(
  artifact: { readonly matches: readonly PlayedRowShape[]; readonly upcoming: readonly ScheduledRow[]; readonly startDate?: string } | undefined,
  nowMs: number
): boolean {
  if (artifact === undefined) return false;
  if (!eventArtifactScheduleIsCurrent(artifact, nowMs)) return false;
  return artifact.upcoming.length > 0 || !eventArtifactLooksFinished(artifact.matches);
}

/**
 * Polls while an event with a current schedule has unplayed rows. The currency
 * test stops an abandoned event polling forever.
 */
export function shouldPollTeamArtifact(
  artifact: { readonly events: readonly { readonly startDate?: string; readonly matches: readonly (ScheduledRow & { readonly actualWinner?: unknown })[] }[] } | undefined,
  nowMs: number
): boolean {
  if (artifact === undefined) return false;
  return artifact.events.some(
    (event) => event.matches.some((match) => match.actualWinner === undefined) && eventArtifactScheduleIsCurrent({ matches: event.matches, upcoming: [], startDate: event.startDate }, nowMs)
  );
}

// Shared with core, where the slot reservation rule needs the same predicates.
export {
  districtEventStateFinished,
  districtEventStateStarted,
  type DistrictEventStateFacts,
} from "../../../../packages/core/districts/reservedSlots.js";

interface DistrictArtifactPollShape {
  readonly teams: readonly {
    readonly eventPoints: readonly { readonly tier: "district" | "dcmp"; readonly state?: DistrictEventStateShape }[];
    readonly remainingEvents: readonly { readonly tier: "district" | "dcmp"; readonly state?: DistrictEventStateShape }[];
  }[];
}

/**
 * Polls while a district tier event is started and not finished. The artifact
 * has no match times, so the 7 day rule cannot apply: an event abandoned before
 * alliance selection keeps an open page polling.
 */
export function shouldPollDistrictArtifact(artifact: DistrictArtifactPollShape | undefined): boolean {
  if (artifact === undefined) return false;
  for (const team of artifact.teams) {
    for (const row of [...team.eventPoints, ...team.remainingEvents]) {
      if (row.tier !== "district") continue;
      const state = row.state;
      if (state === undefined) continue;
      if (districtEventStateStarted(state) && !districtEventStateFinished(state)) return true;
    }
  }
  return false;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** `YYYY-MM-DD` plus `days`. `Date.UTC` is only a calendar here. */
function addDaysToDateString(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * Polls while any row started within the last 7 days, by the browser's local
 * date. No count check: counts can be equal or 0/0 while playoffs are still to
 * come. With no end date or finals in the row, a finished event polls until its
 * window closes. A malformed date is not live.
 */
export function shouldPollEventsList(artifact: { readonly events: readonly { readonly startDate: string }[] } | undefined, nowMs: number): boolean {
  if (artifact === undefined) return false;
  const today = new Date(nowMs).toLocaleDateString("en-CA");
  const windowDays = SCHEDULE_STALE_AFTER_MS / DAY_MS;
  return artifact.events.some((row) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.startDate)) return false;
    return row.startDate <= today && today <= addDaysToDateString(row.startDate, windowDays);
  });
}
