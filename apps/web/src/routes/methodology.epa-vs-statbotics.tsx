import { MethodologyPage } from "../components/methodology/MethodologyPage.js";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { epaComparisonQueryOptions, EpaComparisonFetchError } from "../lib/api/epaComparison.js";
import { EmptyState, ErrorState } from "../components/StateViews.js";
import { EpaComparisonPage, EpaHeadToHeadResults, EpaHeadToHeadSkeleton } from "../components/methodology/EpaComparisonPage.js";
import { EPA_COMPARISON_PAGE_TITLE } from "../components/methodology/epaComparisonContent.js";

/** Our EPA compared with Statbotics'. Only the results table waits on the query; the rest renders at once. */
export const Route = createFileRoute("/methodology/epa-vs-statbotics")({
  component: EpaComparisonRoute,
});

function EpaComparisonRoute() {
  const query = useQuery(epaComparisonQueryOptions());

  const is404 = query.error instanceof EpaComparisonFetchError && query.error.status === 404;
  const otherError = query.error !== null && !(query.error instanceof EpaComparisonFetchError && query.error.status === 404);

  let results;
  if (is404) {
    results = (
      <EmptyState
        heading="No published comparison data yet"
        body="This usually means the measurement hasn't been published yet. Check back shortly."
      />
    );
  } else if (otherError) {
    results = <ErrorState resource="EPA comparison data" onRetry={() => void query.refetch()} />;
  } else if (query.data !== undefined) {
    results = <EpaHeadToHeadResults artifact={query.data} />;
  } else {
    results = <EpaHeadToHeadSkeleton />;
  }

  return (
    <MethodologyPage title={EPA_COMPARISON_PAGE_TITLE}>

      <EpaComparisonPage results={results} />
    </MethodologyPage>
  );
}
