/**
 * The team header shows stats as of the last official match, because season
 * final values keep moving through offseason and Week 0 play. The team file
 * does not say which events are official, so the caller passes the events rows.
 */
import type { EventsArtifact, TeamSeasonArtifact } from "../../../../packages/harness/pageArtifacts.js";
import { isOfficialEventType } from "../../../../packages/core/algorithms/eventTypes.js";

type MetricHistoryRows = TeamSeasonArtifact["metricHistory"];
type EventRows = EventsArtifact["events"];

/** Also checks `isOffseason`, so a file whose two fields disagree counts as unofficial. */
function isOfficialEvent(row: EventRows[number]): boolean {
  return !row.isOffseason && isOfficialEventType(row.eventType);
}

/**
 * The last official history row, or undefined for an offseason-only team (the
 * caller then shows season final values). The whole row is returned because its
 * `matchKey` also bounds the window of the consistency figure shown beside it.
 */
export function officialSnapshotRow(
  metricHistory: MetricHistoryRows,
  eventRows: EventRows,
): MetricHistoryRows[number] | undefined {
  const officialKeys = new Set(eventRows.filter(isOfficialEvent).map((row) => row.eventKey));
  let last: MetricHistoryRows[number] | undefined;
  for (const row of metricHistory) {
    if (officialKeys.has(row.eventKey)) last = row;
  }
  return last;
}
