/** The team search index fetcher. */
import { searchIndexKey, SearchIndexSchema } from "../../../../../packages/wire/searchIndex.js";
import { toTeamKey } from "../../../../../packages/client/teamKey.js";
import { artifactUrl } from "../artifactOrigin.js";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";

export interface SearchIndexTeam {
  readonly teamKey: string;
  readonly teamNumber: number;
  readonly nickname: string;
}

/**
 * `null` when the season has no index: one published before the index existed, or a season
 * listed for its rosters only. The caller then falls back to the teams list.
 */
export async function fetchSearchIndex(year: number): Promise<SearchIndexTeam[] | null> {
  const res = await fetch(artifactUrl(searchIndexKey(year)));
  if (res.status === 404) return null;
  if (!res.ok) throw new ArtifactFetchError("search", year, res.status);
  const body: unknown = await res.json();
  try {
    return SearchIndexSchema.parse(body).teams.map(([teamNumber, nickname]) => ({ teamKey: toTeamKey(teamNumber), teamNumber, nickname }));
  } catch (err) {
    throw new ArtifactValidationError("search", year, err);
  }
}

export function searchIndexQueryOptions(year: number) {
  return {
    queryKey: ["search-index", year] as const,
    queryFn: () => fetchSearchIndex(year),
    // Names change a few times a season.
    staleTime: 60 * 60 * 1000,
  };
}
