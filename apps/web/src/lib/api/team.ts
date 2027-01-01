/** The team season artifact fetcher. `teamKey` comes from `toTeamKey` in `packages/client/teamKey.ts`. */
import { artifactKey, TeamSeasonArtifactSchema, type TeamSeasonArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { artifactUrl } from "../artifactOrigin.js";
import { markArtifactParsed } from "../perfMarks.js";
import { EVENT_POLL_INTERVAL_MS, shouldPollTeamArtifact } from "../liveEvent.js";
import type { Query } from "@tanstack/react-query";
import { ArtifactFetchError, ArtifactValidationError } from "./errors.js";

export interface FetchTeamArtifactParams {
  teamKey: string;
  year: number;
  algorithmId: string;
  version: string;
}

export async function fetchTeamArtifact({ teamKey, year, algorithmId, version }: FetchTeamArtifactParams): Promise<TeamSeasonArtifact> {
  const key = artifactKey({ page: "team", teamKey, year, algorithmId, version });
  const res = await fetch(artifactUrl(key));
  if (!res.ok) {
    throw new ArtifactFetchError("team", year, res.status);
  }
  const body: unknown = await res.json();
  try {
    const parsed = TeamSeasonArtifactSchema.parse(body);
    markArtifactParsed();
    return parsed;
  } catch (err) {
    throw new ArtifactValidationError("team", year, err);
  }
}

/** Polls while an event with a current schedule has unplayed rows, so live updates arrive. Hidden tabs do not poll. */
export function teamQueryOptions(params: FetchTeamArtifactParams) {
  return {
    queryKey: ["team", params.teamKey, params.year, params.algorithmId, params.version] as const,
    queryFn: () => fetchTeamArtifact(params),
    refetchInterval: (query: Query<TeamSeasonArtifact, Error, TeamSeasonArtifact, readonly ["team", string, number, string, string]>): number | false =>
      shouldPollTeamArtifact(query.state.data, Date.now()) ? EVENT_POLL_INTERVAL_MS : false,
  };
}
