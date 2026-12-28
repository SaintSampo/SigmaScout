import { useEffect, useRef } from "react";
import type { TeamSeasonArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/harness/publishedAlgorithms.js";
import { markFirstRowsRendered, measureParseToPaint } from "../../lib/perfMarks.js";
import { computeAxisDomain } from "./matchAxis.js";
import { EventSection } from "./EventSection.js";
import { StripCaption } from "./MatchCard.js";

/**
 * One card per event the team has matches at, newest first, so the event a
 * visitor came for is at the top. The newest event with a played match starts
 * open; before the team has played at all, its first event does.
 */
export function EventSectionList({ artifact, algorithmId, season }: { artifact: TeamSeasonArtifact; algorithmId: PublishedAlgorithmId; season: number }) {
  // ISO dates sort correctly as plain strings.
  const events = artifact.events.filter((event) => event.matches.length > 0).sort((a, b) => b.startDate.localeCompare(a.startDate));
  const openKey = (events.find((event) => event.matches.some((match) => match.actualWinner !== undefined)) ?? events.at(-1))?.eventKey;

  // One score scale for the whole season, so every event's strips compare.
  const domain = computeAxisDomain(artifact.events);
  const hasBands = events.some((event) => event.matches.some((match) => match.redMatchBandVariance !== undefined));

  // Logs parse-to-paint once per loaded artifact, never on a re-render.
  const markedArtifactRef = useRef<typeof artifact>(undefined);
  useEffect(() => {
    if (markedArtifactRef.current === artifact) return;
    markedArtifactRef.current = artifact;
    markFirstRowsRendered();
    const durationMs = measureParseToPaint();
    console.log(JSON.stringify({ event: "team-parse-to-paint", teamKey: artifact.teamKey, season: artifact.season, eventCount: events.length, durationMs }));
  }, [artifact, events.length]);

  return (
    <div className="flex min-w-0 flex-col gap-[var(--spacing-md)]">
      {events.map((event) => (
        <EventSection key={event.eventKey} event={event} domain={domain} teamKey={artifact.teamKey} algorithmId={algorithmId} season={season} metricHistory={artifact.metricHistory} defaultOpen={event.eventKey === openKey} tierCuts={artifact.tierCuts} />
      ))}
      <StripCaption hasBands={hasBands} />
    </div>
  );
}
