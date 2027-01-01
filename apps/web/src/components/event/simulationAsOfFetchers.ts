// Kept apart from `simulationAsOf.ts` so that module stays free of the browser only
// artifact origin and runs under the root typecheck and tests.
import type { QueryClient } from "@tanstack/react-query";
import type { EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { asOfIndexQueryOptions, asOfLogQueryOptions, asOfSeasonQueryOptions, asOfStartQueryOptions } from "../../lib/api/asOf.js";
import type { AsOfFetchers } from "../../../../../packages/client/locks/asOfRewind.js";

/**
 * Fetchers that go through the query cache, keyed by the artifact's own
 * algorithm and version (the generation of its stored rows). A `fresh` fetch
 * skips the cache.
 */
export function simulationAsOfFetchers(queryClient: QueryClient, artifact: Pick<EventArtifact, "season" | "algorithmId" | "algorithmVersion">): AsOfFetchers {
  const algorithmId = artifact.algorithmId;
  const version = artifact.algorithmVersion;
  const season = artifact.season;
  return {
    index: (eventKey, options) => queryClient.fetchQuery(asOfIndexQueryOptions({ eventKey, algorithmId, version }, options)),
    log: (eventKey, options) => queryClient.fetchQuery(asOfLogQueryOptions({ eventKey, algorithmId, version }, options)),
    season: (options) => queryClient.fetchQuery(asOfSeasonQueryOptions({ season, algorithmId, version }, options)),
    start: () => queryClient.fetchQuery(asOfStartQueryOptions({ season, algorithmId, version })),
  };
}
