/**
 * The stub event page the Worker's calendar writes for a newly listed event
 * (`apps/worker/src/calendar.ts`). It lives here, free of Node and Worker
 * imports, so the Worker can build it and `calendarStub.test.ts` can hold it
 * equal to the publisher's own stub.
 */
import type { CorpusEvent } from "../ingest/normalize.js";
import { composeEventLocation, PAGE_ARTIFACT_SCHEMA_VERSION } from "./pageArtifacts.js";

/** The stub page of an event nothing has been played or registered at: identity and the season's tier cuts. The same body the publisher's `buildProbeStubArtifact` builds. */
export function calendarStubArtifact(event: CorpusEvent, algorithmId: string, algorithmVersion: string, stamp: { generation: string; computedAt: string }, tierCuts: unknown): unknown {
  return {
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: stamp.generation,
    computedAt: stamp.computedAt,
    algorithmId,
    algorithmVersion,
    eventKey: event.eventKey,
    season: event.year,
    name: event.name.length > 0 ? event.name : event.eventKey,
    ...(event.startDate.length > 0 ? { startDate: event.startDate } : {}),
    location: composeEventLocation(event.stateProv, event.country),
    week: event.week,
    eventType: event.eventType,
    matches: [],
    upcoming: [],
    teams: [],
    alliances: [],
    tierCuts,
  };
}
