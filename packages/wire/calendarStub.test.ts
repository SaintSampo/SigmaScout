/**
 * The Worker's calendar writes stub event pages itself (`calendarStub.ts`).
 * This pins its stub to the publisher's, so the next full publish overwrites each
 * one with the same body.
 */
import { describe, expect, it } from "vitest";
import { calendarStubArtifact } from "./calendarStub.js";
import type { CorpusEvent } from "../ingest/normalize.js";
import { buildProbeStubArtifact } from "../harness/publish.js";

function event(eventKey: string, startDate: string, overrides: Partial<CorpusEvent> = {}): CorpusEvent {
  return { eventKey, year: 2026, eventType: 0, isOffseason: false, startDate, name: `${eventKey} name`, week: 1, country: "USA", stateProv: "CA", districtKey: null, ...overrides };
}

describe("calendarStubArtifact", () => {
  it("is the body the publisher's stub builder writes", () => {
    const tierCuts = { total: { cuts: [10, 20, 30] as [number, number, number] } };
    const stamp = { generation: "gen-1", computedAt: "2026-03-01T12:00:00.000Z" };
    for (const e of [event("2026new", "2026-03-10"), event("2026off", "2026-10-10", { eventType: 99, isOffseason: true, week: null, country: null, stateProv: null, name: "" })]) {
      const published = buildProbeStubArtifact({
        event: { event_key: e.eventKey, event_type: e.eventType, start_date: e.startDate, name: e.name, week: e.week, country: e.country, state_prov: e.stateProv },
        season: 2026,
        algorithmId: "spr",
        algorithmVersion: "1.0.0+baseline",
        ...stamp,
        tierCuts,
      });
      expect(JSON.stringify(calendarStubArtifact(e, "spr", "1.0.0+baseline", stamp, tierCuts))).toBe(JSON.stringify(published));
    }
  });
});
