import { useMemo } from "react";
import { EmptyState } from "@/components/StateViews";
import { Surface } from "@/components/kit/Surface";
import { EventMatchList, EventMatchTableSkeleton } from "./EventMatchTable.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";
import { isQualCompLevel, mergeEventMatches } from "../../../../../packages/client/eventMatchRows.js";
import { computeEventAxisDomain } from "./eventMatchAxis.js";
import type { EventArtifact } from "../../../../../packages/wire/pageArtifacts.js";

/**
 * The qualification matches, in one merged time ordered list, with an axis domain
 * of this tab's own. `touch-pan-xy` keeps vertical scroll and pinch zoom working
 * over the table.
 */
export interface QualsTabProps {
  artifact: EventArtifact;
  algorithmId: string;
  season: number;
}

/** Exported so the Elims tab shows the same sentence. */
export const QUALS_EMPTY_STATE_BODY = "This usually means results haven't published yet. Check back shortly.";

const QUALS_SKELETON_ROW_COUNT = 6;

/** Pending state, with the populated tab's footprint so nothing jumps. */
export function QualsTabSkeleton() {
  return (
    <Surface data-testid="quals-table-scroll" className="min-w-0 touch-pan-xy overflow-x-auto overscroll-x-contain">
      <EventMatchTableSkeleton rowCount={QUALS_SKELETON_ROW_COUNT} />
    </Surface>
  );
}

/**
 * `EmptyState` means the event has no qual matches at all (a real case at
 * Einstein), not that none has been played. The copy fits an unpublished
 * schedule; telling the two apart would need the event type.
 */
export function QualsTab({ artifact, season, algorithmId }: QualsTabProps) {
  const rows = useMemo(() => mergeEventMatches(artifact.matches, artifact.upcoming, isQualCompLevel), [artifact]);
  const domain = useMemo(() => computeEventAxisDomain(rows), [rows]);

  if (rows.length === 0) {
    const eventName = artifact.name ?? artifact.eventKey;
    return <EmptyState heading={`No matches found for ${eventName}`} body={QUALS_EMPTY_STATE_BODY} />;
  }

  return (
    <EventMatchList scrollTestId="quals-table-scroll" rows={rows} domain={domain} season={season} algorithm={algorithmId as PublishedAlgorithmId} />
  );
}
