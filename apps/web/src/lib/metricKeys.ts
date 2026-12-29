import { ADJUST_COMPONENT, componentMapForSeason, COMPONENT_GROUP_IDS, COMPONENT_GROUP_METRIC_KEYS } from "../../../../packages/core/algorithms/breakdown/index.js";
import { TOTAL_METRIC_KEY } from "../../../../packages/core/algorithms/types.js";
import { isRosterOnlySeason } from "./seasonGame.js";

/** The one key every algorithm publishes. */
export const TOTAL_KEY = TOTAL_METRIC_KEY;

/**
 * The column set, from algorithm and season only, never from a fetched row: a
 * row missing a component shows a dash and the column stays. This order is the
 * Teams table column order, so Total comes first.
 *
 * A roster-only season has no game yet, so it declares only Total. Any other
 * unmapped season throws on purpose. `adjust` is TBA's manual scorekeeper
 * correction, not team skill, so it gets no column.
 */
export function metricKeysFor(algorithmId: string, season: number): readonly string[] {
  if (algorithmId === "opr") {
    return [TOTAL_KEY];
  }
  if (isRosterOnlySeason(season)) {
    return [TOTAL_KEY];
  }
  const { components } = componentMapForSeason(season);
  return [TOTAL_KEY, ...components.filter((key) => key !== ADJUST_COMPONENT)];
}

/** Auto, Teleop, Endgame column keys for the grouped Teams view. */
export const GROUP_METRIC_KEYS: readonly string[] = COMPONENT_GROUP_IDS.map((id) => COMPONENT_GROUP_METRIC_KEYS[id]);

/** False only for OPR, which publishes Total alone. */
export function hasGroupedTeamsView(algorithmId: string): boolean {
  return algorithmId !== "opr";
}

/** Every `sort` URL value valid across both table views, so a sort such as `phaseAuto` survives a year switch. */
export function teamsSortKeyUniverse(algorithmId: string, season: number): readonly string[] {
  const keys = metricKeysFor(algorithmId, season);
  return hasGroupedTeamsView(algorithmId) ? [...keys, ...GROUP_METRIC_KEYS] : keys;
}
