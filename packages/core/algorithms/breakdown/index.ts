/**
 * Season to component map table. A new season is a new `{year}.ts` file and an entry below, never a
 * branch. Shared types live in `constants.ts` to avoid an import cycle.
 */
export {
  ADJUST_COMPONENT,
  assertFiniteComponents,
  FOULS_COMMITTED_COMPONENT,
  type ParsedComponents,
  type SeasonComponentMap,
} from "./constants.js";
export {
  COMPONENT_GROUP_IDS,
  COMPONENT_GROUP_METRIC_KEYS,
  componentGroupsForSeason,
  componentsInGroup,
  UNGROUPED_COMPONENTS,
  type ComponentGroupId,
  type SeasonComponentGroups,
} from "./groups.js";
import type { ParsedComponents, SeasonComponentMap } from "./constants.js";
import { ZodError } from "zod";

import { breakdown2016 } from "./2016.js";
import { breakdown2017 } from "./2017.js";
import { breakdown2018 } from "./2018.js";
import { breakdown2019 } from "./2019.js";
import { breakdown2020 } from "./2020.js";
import { breakdown2022 } from "./2022.js";
import { breakdown2023 } from "./2023.js";
import { breakdown2024 } from "./2024.js";
import { breakdown2025 } from "./2025.js";
import { breakdown2026 } from "./2026.js";

const SEASON_COMPONENT_MAPS: Readonly<Record<number, SeasonComponentMap>> = {
  2016: breakdown2016,
  2017: breakdown2017,
  2018: breakdown2018,
  2019: breakdown2019,
  2020: breakdown2020,
  2022: breakdown2022,
  2023: breakdown2023,
  2024: breakdown2024,
  2025: breakdown2025,
  2026: breakdown2026,
};

/** Sorted registered seasons. Tests iterate this so a new season cannot be skipped. */
export const BREAKDOWN_REGISTERED_SEASONS = Object.keys(SEASON_COMPONENT_MAPS)
  .map(Number)
  .sort((a, b) => a - b) as readonly number[];

/** Throws for an unmapped season: there is no safe default. */
export function componentMapForSeason(season: number): SeasonComponentMap {
  const map = SEASON_COMPONENT_MAPS[season];
  if (!map) {
    throw new Error(
      `componentMapForSeason: no component map registered for season ${season} (registered: ${Object.keys(SEASON_COMPONENT_MAPS).join(", ")})`
    );
  }
  return map;
}

/**
 * Parses one side. Returns `null`, not zeros, when TBA left the breakdown out, so the fallback
 * path can tell the two apart.
 */
export function parseBreakdown(
  season: number,
  scoreBreakdownRaw: string | null,
  side: "red" | "blue"
): ParsedComponents | null {
  if (scoreBreakdownRaw === null) return null;
  const map = componentMapForSeason(season);
  const rawJson: unknown = JSON.parse(scoreBreakdownRaw);
  return map.parse(rawJson, side);
}

/**
 * True only for bad third party data (schema failure or invalid JSON). Every other error must keep
 * propagating, so never replace this with a bare `catch`.
 */
export function isRecoverableBreakdownParseError(err: unknown): boolean {
  return err instanceof ZodError || err instanceof SyntaxError;
}

export type BreakdownParsePairOutcome =
  | { readonly kind: "absent" }
  | { readonly kind: "parsed"; readonly red: ParsedComponents; readonly blue: ParsedComponents }
  | { readonly kind: "malformed"; readonly issueCount: number };

/**
 * Parses both alliances. An unregistered season still throws (the map is resolved outside the
 * `try`). Bad data returns `malformed` with only an issue count, so third party payload content
 * never reaches a log. `map` overrides the season's map, for measurement runs only.
 */
export function tryParseBreakdownPair(
  season: number,
  scoreBreakdownRaw: string | null,
  map?: SeasonComponentMap
): BreakdownParsePairOutcome {
  if (scoreBreakdownRaw === null) return { kind: "absent" };
  const resolved = map ?? componentMapForSeason(season);
  try {
    const rawJson: unknown = JSON.parse(scoreBreakdownRaw);
    const red = resolved.parse(rawJson, "red");
    const blue = resolved.parse(rawJson, "blue");
    return { kind: "parsed", red, blue };
  } catch (err) {
    if (!isRecoverableBreakdownParseError(err)) throw err;
    return { kind: "malformed", issueCount: err instanceof ZodError ? err.issues.length : 0 };
  }
}
