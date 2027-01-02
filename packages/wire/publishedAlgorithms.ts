// Zero imports, so it is safe on the browser's import graph.
// `manifestSchemas.ts` re-exports this list but pulls in the whole algorithm graph.

/**
 * Published set, in display order. The site reads it to decide which algorithms to offer, so removing
 * an id retires it from the site. Only SPR publishes ranking point odds.
 */
export const PUBLISHED_ALGORITHM_IDS = ["opr", "epa", "spr"] as const;

export type PublishedAlgorithmId = (typeof PUBLISHED_ALGORITHM_IDS)[number];
