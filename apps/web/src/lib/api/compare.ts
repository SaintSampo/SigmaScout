/**
 * The Compare fetcher. Its key has no algorithm or version segment, so it needs
 * no version lookup. Do not add one to match the other fetchers.
 */
import { artifactKey, CompareArtifactSchema, type CompareArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { artifactUrl } from "../artifactOrigin.js";
import { markArtifactParsed } from "../perfMarks.js";
import { isRosterOnlySeason } from "../seasonGame.js";
import { SEASONS } from "../seasons.js";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";

export interface FetchCompareArtifactParams {
  year: number;
}

/** Derived from the schema so it cannot drift. */
export type CompareCompLevelView = CompareArtifact["slices"][number]["compLevelView"];

/**
 * Compare's seasons, ascending (`SEASONS` is descending). 2016 and 2017 are not
 * headline eligible but their figures are real. Roster only seasons have no
 * compare file, so they are dropped.
 */
export const COMPARE_FIRST_SEASON = 2016;

export const COMPARE_SEASONS: readonly number[] = [...SEASONS].filter((season) => season >= COMPARE_FIRST_SEASON && !isRosterOnlySeason(season)).sort((a, b) => a - b);

export async function fetchCompareArtifact({ year }: FetchCompareArtifactParams): Promise<CompareArtifact> {
  const key = artifactKey({ page: "compare", year });
  const res = await fetch(artifactUrl(key));
  if (!res.ok) {
    throw new ArtifactFetchError("comparison data", year, res.status);
  }
  const body: unknown = await res.json();
  try {
    const parsed = CompareArtifactSchema.parse(body);
    markArtifactParsed();
    return parsed;
  } catch (err) {
    throw new ArtifactValidationError("comparison data", year, err);
  }
}

export function compareQueryOptions(params: FetchCompareArtifactParams) {
  return {
    queryKey: ["compare", params.year] as const,
    queryFn: () => fetchCompareArtifact(params),
  };
}
