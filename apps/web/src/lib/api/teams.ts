/** The teams artifact fetcher. */
import { artifactKey, TeamsArtifactSchema, type TeamsArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { artifactUrl } from "../artifactOrigin.js";
import { markArtifactParsed } from "../perfMarks.js";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";

export interface FetchTeamsArtifactParams {
  year: number;
  algorithmId: string;
  version: string;
}

export async function fetchTeamsArtifact({ year, algorithmId, version }: FetchTeamsArtifactParams): Promise<TeamsArtifact> {
  const key = artifactKey({ page: "teams", year, algorithmId, version });
  const res = await fetch(artifactUrl(key));
  if (!res.ok) {
    throw new ArtifactFetchError("teams", year, res.status);
  }
  const body: unknown = await res.json();
  try {
    const parsed = TeamsArtifactSchema.parse(body);
        // Right after the parse, so render time is not counted as parse time.
    markArtifactParsed();
    return parsed;
  } catch (err) {
    throw new ArtifactValidationError("teams", year, err);
  }
}

export function teamsQueryOptions(params: FetchTeamsArtifactParams) {
  return {
    queryKey: ["teams", params.year, params.algorithmId, params.version] as const,
    queryFn: () => fetchTeamsArtifact(params),
  };
}
