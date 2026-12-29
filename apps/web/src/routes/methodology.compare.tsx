import { MethodologyPage } from "../components/methodology/MethodologyPage.js";
import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQueries } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { COMPARE_SEASONS, compareQueryOptions, type CompareCompLevelView } from "../lib/api/compare.js";
import { ArtifactFetchError } from "../lib/api/errors.js";
import { EmptyState, ErrorState } from "../components/StateViews.js";
import { AccuracyTable, AccuracyTableSkeleton } from "../components/compare/AccuracyTable.js";
import { CompLevelSwitcher, DEFAULT_COMP_LEVEL_VIEW } from "../components/compare/CompLevelSwitcher.js";
import { MethodologyNote } from "../components/compare/MethodologyNote.js";
import { COMPARE_LEAD, COMPARE_LEAD_TESTID, COMPARE_PAGE_TITLE } from "../components/compare/compareCopy.js";
import { CalibrationSection } from "../components/compare/CalibrationSection.js";
import type { CompareArtifact } from "../../../../packages/harness/pageArtifacts.js";

/**
 * The accuracy comparison page. It ignores `year` and `algorithm`: the seasons
 * shown come from `COMPARE_SEASONS`.
 */
export const Route = createFileRoute("/methodology/compare")({
  component: ComparePage,
});

const METHODOLOGY_NOTE_SKELETON_LINE_COUNT = 1;
const CALIBRATION_SECTION_SKELETON_TEXT_LINE_COUNT = 3;

function MethodologyNoteSkeleton() {
  return (
    <div className="mt-[var(--spacing-md)] flex flex-col gap-[var(--spacing-xs)]">
      {Array.from({ length: METHODOLOGY_NOTE_SKELETON_LINE_COUNT }, (_, index) => (
        <Skeleton key={index} className="h-4 w-full" />
      ))}
    </div>
  );
}

function CalibrationSectionSkeleton() {
  return (
    <div className="mt-[var(--spacing-xl)] flex flex-col gap-[var(--spacing-sm)]">
      <Skeleton className="h-7 w-40" />
      {Array.from({ length: CALIBRATION_SECTION_SKELETON_TEXT_LINE_COUNT }, (_, index) => (
        <Skeleton key={index} className="h-4 w-full" />
      ))}
      <Skeleton className="h-[220px] w-full" />
    </div>
  );
}

/** Same order as the loaded page, so nothing jumps. */
function ComparePendingSections() {
  return (
    <>
      <AccuracyTableSkeleton />
      <MethodologyNoteSkeleton />
      <CalibrationSectionSkeleton />
    </>
  );
}

function ComparePage() {
  // Shared by the accuracy table and the calibration section.
  const [compLevelView, setCompLevelView] = useState<CompareCompLevelView>(DEFAULT_COMP_LEVEL_VIEW);

  const results = useQueries({
    queries: COMPARE_SEASONS.map((year) => compareQueryOptions({ year })),
  });

  // One page state for all the year queries: 404, error, pending, loaded.
  const is404 = results.some((r) => r.error instanceof ArtifactFetchError && r.error.status === 404);
  const otherError = results.some((r) => r.error && !(r.error instanceof ArtifactFetchError && r.error.status === 404));
  const isPending = results.some((r) => r.isPending);

  const artifactsByYear = new Map<number, CompareArtifact>();
  COMPARE_SEASONS.forEach((year, index) => {
    const data = results[index]?.data as CompareArtifact | undefined;
    if (data !== undefined) artifactsByYear.set(year, data);
  });

  function retryFailed() {
    for (const r of results) {
      if (r.error) void r.refetch();
    }
  }

  return (
    <MethodologyPage title={COMPARE_PAGE_TITLE}>
      <p data-testid={COMPARE_LEAD_TESTID} className="mb-[var(--spacing-md)] max-w-[72ch] text-role-body text-[var(--color-text-primary)]">
        {COMPARE_LEAD}
      </p>

      <div className="mb-[var(--spacing-md)]">
        <CompLevelSwitcher value={compLevelView} onValueChange={setCompLevelView} />
      </div>

      {is404 && (
        <EmptyState
          heading="No published comparison data yet"
          body="This usually means results haven't published yet. Check back shortly."
        />
      )}

      {!is404 && otherError && <ErrorState resource="comparison data" onRetry={retryFailed} />}

      {!is404 && !otherError && isPending && <ComparePendingSections />}

      {!is404 && !otherError && !isPending && (
        <>
          <AccuracyTable artifactsByYear={artifactsByYear} compLevelView={compLevelView} />
          {/* Keep the note outside the table: it says words the table's test forbids. */}
          <div className="mt-[var(--spacing-md)]">
            <MethodologyNote />
          </div>
          <CalibrationSection artifactsByYear={artifactsByYear} compLevelView={compLevelView} />
        </>
      )}
    </MethodologyPage>
  );
}
