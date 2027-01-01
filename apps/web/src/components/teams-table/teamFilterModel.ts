/**
 * Country, State and District options and filtering, mirroring
 * `events-list/filterModel.ts` without importing it. A team's regions are
 * guessed from the events it attended (`deriveTeamRegions`), not its address. A
 * row with no value never matches a set filter.
 */
import type { TeamsArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { isRealTeamKey } from "../../../../../packages/client/teamKey.js";

export type TeamFilterRow = TeamsArtifact["teams"][number];

export interface TeamFilters {
  country?: string;
  state?: string;
  district?: string;
}

/** Sorted distinct values per dimension. */
export interface TeamFilterOptionLists {
  countries: string[];
  states: string[];
  districts: string[];
}

/** An empty list disables that control. Only real team keys count. */
export function teamFilterOptions(rows: readonly TeamFilterRow[]): TeamFilterOptionLists {
  const countries = new Set<string>();
  const states = new Set<string>();
  const districts = new Set<string>();

  for (const row of rows) {
    if (!isRealTeamKey(row.teamKey)) continue;
    if (row.country !== undefined) countries.add(row.country);
        // `state_prov` mixes codes with numbers and long names; keep only codes.
    if (row.stateProv !== undefined && /^[A-Za-z]{2}$/.test(row.stateProv)) states.add(row.stateProv);
    if (row.districtKey !== undefined) districts.add(row.districtKey);
  }

  return {
    countries: Array.from(countries).sort((a, b) => a.localeCompare(b)),
    states: Array.from(states).sort((a, b) => a.localeCompare(b)),
    districts: Array.from(districts).sort((a, b) => a.localeCompare(b)),
  };
}

/** Rows matching every set filter. */
export function applyTeamFilters(rows: readonly TeamFilterRow[], filters: TeamFilters): TeamFilterRow[] {
  return rows.filter((row) => {
    if (filters.country !== undefined && row.country !== filters.country) return false;
    if (filters.state !== undefined && row.stateProv !== filters.state) return false;
    if (filters.district !== undefined && row.districtKey !== filters.district) return false;
    return true;
  });
}
