import { useEffect, useRef } from "react";
import type { TeamSeasonArtifact } from "../../../../../packages/wire/pageArtifacts.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import { markFirstRowsRendered, measureParseToPaint } from "../../lib/perfMarks.js";
import { computeAxisDomain } from "./matchAxis.js";
import { EventSection } from "./EventSection.js";
import { isBonusRpCompLevel } from "../../../../../packages/core/rankingPoints/constants.js";
import { BonusKey } from "./BonusRpDots.js";
import { StripCaption } from "./MatchCard.js";

/** One card per event with matches, newest first. The newest one with a played match starts open. */
export function EventSectionList({ artifact, algorithmId, season }: { artifact: TeamSeasonArtifact; algorithmId: PublishedAlgorithmId; season: number }) {
  const events = artifact.events.filter((event) => event.matches.length > 0).sort((a, b) => b.startDate.localeCompare(a.startDate));
  const openKey = (events.find((event) => event.matches.some((match) => match.actualWinner !== undefined)) ?? events.at(-1))?.eventKey;

  // One score scale for the season, so strips compare.
  const domain = computeAxisDomain(artifact.events);
  const hasBands = events.some((event) => event.matches.some((match) => match.redMatchBandVariance !== undefined));

  // Log parse to paint once per artifact.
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
      {/* The table shows earned and predicted dots side by side; a phone has its key inside each event. */}
      <BonusKey
        season={season}
        actual={events.some((event) => event.matches.some((match) => isBonusRpCompLevel(match.compLevel) && match.actualWinner !== undefined))}
        predicted={events.some((event) => event.matches.some((match) => isBonusRpCompLevel(match.compLevel)))}
        className="hidden md:block"
      />
    </div>
  );
}
