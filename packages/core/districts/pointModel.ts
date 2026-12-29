/**
 * Declared point ceilings per component for the FIRST district point model.
 * The Locks guarantee rests on no real value exceeding them
 * (`reconciliation.test.ts`).
 *
 * A ceiling too low could publish a false "locked"; too high only delays one.
 * Award has no official cap, so it is 15, the largest stack seen (Impact plus
 * one judged award). DCMP is weighted 3x.
 *
 * Trap: read an `event_points_raw` entry's tier from its own `district_cmp`
 * flag, never from the event's type, or district maxima come out wrong.
 */

/** A regular district event or a District Championship (weighted). */
export type DistrictTier = "district" | "dcmp";

/** Thrown for a season with no declared ceiling. Never guess one. */
export class UnknownDistrictSeasonError extends Error {
  constructor(season: number) {
    super(
      `pointModel: no declared district point ceiling for season ${season} (registered: ${DISTRICT_REGISTERED_SEASONS.join(", ")}) — refusing to guess a maximum for an unlisted season`
    );
    this.name = "UnknownDistrictSeasonError";
  }
}

/** One season's district tier ceilings, before the DCMP weight. */
interface SeasonDistrictBaseMaxima {
  readonly qual: number;
  readonly alliance: number;
  readonly elim: number;
  readonly award: number;
}

/** The ceilings for one event at one tier. */
export interface EventPointMaxima {
  readonly qual: number;
  readonly alliance: number;
  readonly elim: number;
  readonly award: number;
}

/** District tier ceilings per season. */
const DISTRICT_BASE_MAXIMA: Readonly<Record<number, SeasonDistrictBaseMaxima>> = {
  2016: { qual: 22, alliance: 16, elim: 30, award: 15 },
  2017: { qual: 22, alliance: 16, elim: 30, award: 15 },
  2018: { qual: 22, alliance: 16, elim: 30, award: 15 },
  2019: { qual: 22, alliance: 16, elim: 30, award: 15 },
  2020: { qual: 22, alliance: 16, elim: 30, award: 15 },
  2022: { qual: 22, alliance: 16, elim: 30, award: 15 },
  2023: { qual: 22, alliance: 16, elim: 30, award: 15 },
  2024: { qual: 22, alliance: 16, elim: 30, award: 15 },
  2025: { qual: 22, alliance: 16, elim: 30, award: 15 },
  2026: { qual: 22, alliance: 16, elim: 30, award: 15 },
};

/** District Championship weight per season. */
const DCMP_WEIGHT: Readonly<Record<number, number>> = {
  2016: 3,
  2017: 3,
  2018: 3,
  2019: 3,
  2020: 3,
  2022: 3,
  2023: 3,
  2024: 3,
  2025: 3,
  2026: 3,
};

/** Every season with a declared ceiling. */
export const DISTRICT_REGISTERED_SEASONS: readonly number[] = Object.keys(DISTRICT_BASE_MAXIMA)
  .map(Number)
  .sort((a, b) => a - b);

/** Point ceilings for one event. `"dcmp"` is the district ceiling times the DCMP weight. */
export function maxEventPoints(season: number, tier: DistrictTier): EventPointMaxima {
  const base = DISTRICT_BASE_MAXIMA[season];
  if (base === undefined) throw new UnknownDistrictSeasonError(season);
  if (tier === "district") return { ...base };
  const weight = DCMP_WEIGHT[season];
  if (weight === undefined) throw new UnknownDistrictSeasonError(season);
  return {
    qual: base.qual * weight,
    alliance: base.alliance * weight,
    elim: base.elim * weight,
    award: base.award * weight,
  };
}

