/**
 * Curated FIRST Championship pre-qualified teams per season ("cmp" tier only).
 * `locks.ts` removes them from the champ points pool and they use no slot.
 *
 * 2016-2020 categories follow each season's manual. Those manuals name every
 * Hall of Fame member with no year window. 2020 omits original & sustaining
 * because the manual text is disputed.
 *
 * A missing team is safe: it is treated as a points team, which can never make
 * a false "locked". A wrongly listed team is unsafe, so add only sourced ones.
 */

/** Team numbers as `frcN` keys. */
function teamKeys(numbers: readonly number[]): string[] {
  return numbers.map((n) => `frc${n}`);
}

/** Original & sustaining teams (TBA's static list, which ends at 2019). */
const ORIGINAL_AND_SUSTAINING: readonly number[] = [20, 45, 126, 148, 151, 157, 190, 191, 250];
const ORIGINAL_AND_SUSTAINING_FIRST_SEASON = 2016;
const ORIGINAL_AND_SUSTAINING_LAST_SEASON = 2019;

/**
 * FIRST Hall of Fame teams through 2019, by the season they won the Chairman's
 * Award. From firsthalloffame.org, which is followed where TBA's award data
 * differs (teams 191 and 7).
 */
const HALL_OF_FAME_INDUCTIONS: Readonly<Record<number, readonly number[]>> = {
  1993: [7],
  1995: [151],
  1996: [144],
  1997: [47],
  1998: [23],
  1999: [120],
  2000: [16],
  2001: [22],
  2002: [175],
  2003: [103],
  2004: [254],
  2005: [67],
  2006: [111],
  2007: [365],
  2008: [842],
  2009: [236],
  2010: [341],
  2011: [359],
  2012: [1114],
  2013: [1538],
  2014: [27],
  2015: [597],
  2016: [987],
  2017: [2614, 3132],
  2018: [2834, 1311],
  2019: [1816, 1902],
};

/** Seasons whose manual pre-qualifies every Hall of Fame member. */
const WHOLE_HALL_OF_FAME_SEASONS: ReadonlySet<number> = new Set([2016, 2017, 2018, 2019, 2020]);

/** Hall of Fame teams per season. TBA's list is used, matching where the slot counts come from. */
const HALL_OF_FAME_BY_SEASON: Readonly<Record<number, readonly number[]>> = {
  2022: [27, 503, 597, 987, 1114, 1311, 1538, 1816, 1902, 2614, 2834, 3132, 4613],
  2023: [27, 359, 503, 597, 987, 1114, 1311, 1538, 1629, 1816, 1902, 2614, 2834, 3132, 4613],
  2024: [27, 321, 359, 503, 597, 987, 1114, 1538, 1629, 1816, 1902, 2614, 2834, 3132, 4613],
  2025: [27, 321, 503, 597, 987, 1114, 1538, 1629, 1816, 1902, 2486, 2614, 2834, 3132, 4613],
  2026: [5985, 2486, 321, 1629, 503, 4613, 1816, 1902, 1311, 2834],
};

/**
 * Prior-year (season-1) pre-qualifiers: 2016-2020 from TBA award rows,
 * 2023-2025 from the eligibility pages. 2017-2019 held two Championships.
 */
const PRIOR_YEAR_CMP_PREQUALIFIERS_BY_SEASON: Readonly<Record<number, readonly number[]>> = {
  2016: [
    // 2015 CMP Winners (2015cmp)
    118, 1678, 1671, 5012,
    // 2015 EI Winners (2015cars, 2015carv, 2015new, 2015tes)
    3478, 771, 195, 3132,
  ],
  2017: [
    // 2016 CMP Winners (2016cmp)
    330, 2481, 120, 1086,
    // 2016 EI Winners (2016arc, 2016cur, 2016gal, 2016new)
    3211, 3990, 2468, 1676,
  ],
  2018: [
    // 2017 CMP Winners (2017cmpmo, 2017cmptx)
    2767, 254, 862, 1676, 973, 1011, 2928, 5499,
    // 2017 EI Winners (2017dal, 2017dar, 2017gal, 2017new, 2017tes, 2017tur)
    27, 3324, 5437, 2096, 1023, 1540,
    // 2017 Chairman's Finalists (2017cmpmo, 2017cmptx)
    2169, 1885, 2614, 1902, 3646, 3132,
  ],
  2019: [
    // 2018 CMP Winners (2018cmpmi, 2018cmptx)
    2767, 27, 2708, 4027, 254, 148, 2976, 3075,
    // 2018 EI Winners (2018cars, 2018carv, 2018dal, 2018dar, 2018roe, 2018tur)
    2137, 5987, 4481, 772, 6348, 3847,
    // 2018 Chairman's Finalists (2018cmpmi, 2018cmptx)
    1816, 2220, 2834, 1311, 2096, 2468,
  ],
  2020: [
    // 2019 CMP Winners (2019cmpmi, 2019cmptx)
    3707, 217, 4481, 1218, 973, 1323, 5026, 4201,
    // 2019 EI Winners (2019arc, 2019cars, 2019carv, 2019cur, 2019roe, 2019tur)
    1325, 2096, 2905, 2834, 2557, 3284,
    // 2019 Chairman's Finalists (2019cmpmi, 2019cmptx)
    1629, 1816, 5672, 1902, 2682, 3646,
  ],
  2023: [
    // 2022 CMP Winners
    1619, 254, 3175, 6672,
    // 2022 Chairman's Finalists
    1511, 2438, 2468, 6429, 6652,
    // 2022 EI Winners
    2096, 2341, 2905, 3928, 4329, 5985,
    // 2022 Chairman's Winner
    1629,
  ],
  2024: [
    // 2023 CMP Winners
    1323, 2609, 4096, 4414,
    // 2023 Impact Finalists
    118, 3284, 5665, 5985, 6865,
    // 2023 EI Winners
    4, 1156, 1676, 2096, 2486, 3937, 5166, 7565,
    // 2023 Impact Winner
    321,
  ],
  2025: [
    // 2024 CMP Winners
    1690, 4522, 9432, 321,
    // 2024 Impact Finalists
    2438, 3990, 5614, 5985, 6429,
    // 2024 EI Winners
    2638, 2642, 3478, 4091, 4403, 6413, 8159, 9008,
    // 2024 Impact Winner
    2486,
    // one-off exception named by FIRST: "extreme outside factors"
    9739,
  ],
};

/** Every pre-qualified team for `season`. From 2026 there is no prior-year category. */
export function prequalifiedTeams(season: number): ReadonlySet<string> {
  const numbers = new Set<number>();

  if (season >= ORIGINAL_AND_SUSTAINING_FIRST_SEASON && season <= ORIGINAL_AND_SUSTAINING_LAST_SEASON) {
    for (const n of ORIGINAL_AND_SUSTAINING) numbers.add(n);
  }

  if (WHOLE_HALL_OF_FAME_SEASONS.has(season)) {
    for (const [inducted, teams] of Object.entries(HALL_OF_FAME_INDUCTIONS)) {
      if (Number(inducted) < season) for (const n of teams) numbers.add(n);
    }
  }

  const hof = HALL_OF_FAME_BY_SEASON[season];
  if (hof !== undefined) {
    for (const n of hof) numbers.add(n);
  }

  const priorYear = PRIOR_YEAR_CMP_PREQUALIFIERS_BY_SEASON[season];
  if (priorYear !== undefined) {
    for (const n of priorYear) numbers.add(n);
  }

  return new Set(teamKeys([...numbers]));
}
