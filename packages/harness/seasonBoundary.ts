import type { SeasonBoundary } from "../core/algorithms/types.js";

/**
 * The one constructor of a production `SeasonBoundary`. `fromSeason` is the actual previous entry of
 * `seasons`, not `season - 1`, so a gap (2021) reports two years. Cold start is positional
 * (`index === 0`), never a remembered year. At index 0 `season - 1` is only a label.
 */
export function seasonBoundaryFor(seasons: readonly number[], index: number): SeasonBoundary {
  const season = seasons[index]!;
  return {
    fromSeason: index > 0 ? seasons[index - 1]! : season - 1,
    toSeason: season,
    isColdStart: index === 0,
  };
}
