/**
 * The team search index: one small file per season with each team's number and name, so typing
 * in the search box does not load the whole teams list. The same for every algorithm.
 *
 * Node free: the web bundle imports it.
 */
import { z } from "zod";
import { isRealPublishedTeamKey } from "./teamRanks.js";

export const SEARCH_INDEX_SCHEMA_VERSION = 1;

export function searchIndexKey(year: number): string {
  return `v1/search/${year}.json`;
}

export const SearchIndexSchema = z.object({
  schemaVersion: z.literal(SEARCH_INDEX_SCHEMA_VERSION),
  generation: z.string().min(1),
  computedAt: z.string().min(1),
  season: z.number().int(),
  /** `[teamNumber, nickname]`, by team number. */
  teams: z.array(z.tuple([z.number().int().positive(), z.string()])),
});

export type SearchIndex = z.infer<typeof SearchIndexSchema>;

/** Real teams only: the same rule the Teams list and the search box apply. */
export function buildSearchIndex(params: {
  readonly season: number;
  readonly generation: string;
  readonly computedAt: string;
  readonly teams: readonly { readonly teamKey: string; readonly teamNumber: number; readonly nickname: string }[];
}): SearchIndex {
  const teams = params.teams
    .filter((team) => isRealPublishedTeamKey(team.teamKey))
    .map((team): [number, string] => [team.teamNumber, team.nickname])
    .sort((a, b) => a[0] - b[0]);
  return SearchIndexSchema.parse({ schemaVersion: SEARCH_INDEX_SCHEMA_VERSION, generation: params.generation, computedAt: params.computedAt, season: params.season, teams });
}
