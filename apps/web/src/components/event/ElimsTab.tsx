import { useMemo } from "react";
import { Surface } from "@/components/kit/Surface";
import { EventMatchList, EventMatchTableSkeleton } from "./EventMatchTable.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import { isElimCompLevel, mergeEventMatches } from "../../../../../packages/client/eventMatchRows.js";
import { computeEventAxisDomain } from "./eventMatchAxis.js";
import { QUALS_EMPTY_STATE_BODY } from "./QualsTab.js";
import { EmptyState } from "../StateViews.js";
import type { EventArtifact } from "../../../../../packages/wire/pageArtifacts.js";

/**
 * Every playoff match as one flat list, with no bracket. The published fields
 * cannot rebuild the bracket: since 2023 nearly every playoff match is `sf`. A
 * guessed bracket would look real while being wrong.
 *
 * The axis domain is this tab's own, since playoff scores run higher than quals.
 * Bonus RP dots read `unknown` here because playoffs award none.
 */
export interface ElimsTabProps {
  artifact: EventArtifact;
  algorithmId: string;
  season: number;
}

const ELIMS_SKELETON_ROW_COUNT = 6;

/** Pending state, with the populated tab's footprint so nothing jumps. */
export function ElimsTabSkeleton() {
  return (
    <Surface data-testid="elims-table-scroll" className="min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
      <EventMatchTableSkeleton rowCount={ELIMS_SKELETON_ROW_COUNT} />
    </Surface>
  );
}

/**
 * `EmptyState` means the event has no playoff matches at all, not that none has
 * been played. The body text is shared with the Quals tab.
 */
export function ElimsTab({ artifact, season, algorithmId }: ElimsTabProps) {
  const rows = useMemo(() => mergeEventMatches(artifact.matches, artifact.upcoming, isElimCompLevel), [artifact]);
  const domain = useMemo(() => computeEventAxisDomain(rows), [rows]);

  if (rows.length === 0) {
    const eventName = artifact.name ?? artifact.eventKey;
    return <EmptyState heading={`No matches found for ${eventName}`} body={QUALS_EMPTY_STATE_BODY} />;
  }

  return (
    <EventMatchList scrollTestId="elims-table-scroll" rows={rows} domain={domain} season={season} algorithm={algorithmId as PublishedAlgorithmId} />
  );
}
