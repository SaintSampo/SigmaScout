/**
 * Statbotics figures shown beside our own numbers in harness reports.
 * The year endpoint sometimes returns HTTP 500, so `statboticsReference`
 * tries a live fetch and falls back to a dated constant. `fetched` says which.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

export interface StatboticsReference {
  season: number;
  /** Winner prediction accuracy in [0, 1]. */
  value: number;
  /** Statbotics' winner prediction Brier score (`metrics.win_prob.season.mse`). */
  mse?: number;
  sourceLabel: string;
  matchPopulation: string;
  /** ISO date (YYYY-MM-DD) this value was captured or fetched. */
  capturedAt: string;
  /** `true` iff this value came from a live fetch this run; `false` iff the dated fallback was used. */
  fetched: boolean;
}

const StatboticsYearResponseSchema = z.object({
  metrics: z.object({
    win_prob: z.object({
      season: z.object({
        acc: z.number(),
        mse: z.number(),
      }),
    }),
  }),
});

/**
 * Fallback values, fetched and verified from `/v3/year/{season}`. 2021 is
 * excluded. Only harness reports read these; no site page does.
 */
export const STATBOTICS_REFERENCE_FALLBACK: Readonly<Record<number, StatboticsReference>> = {
  2016: {
    season: 2016,
    value: 0.7312,
    mse: 0.1799,
    sourceLabel: "Statbotics API (v3/year, fetched and verified 2026-09-07 — dated manual constant, not a live call)",
    matchPopulation: "all 2016 qualification + elimination matches (Statbotics EPA model)",
    capturedAt: "2026-09-07",
    fetched: false,
  },
  2017: {
    season: 2017,
    value: 0.6694,
    mse: 0.2023,
    sourceLabel: "Statbotics API (v3/year, fetched and verified 2026-09-07 — dated manual constant, not a live call)",
    matchPopulation: "all 2017 qualification + elimination matches (Statbotics EPA model)",
    capturedAt: "2026-09-07",
    fetched: false,
  },
  2018: {
    season: 2018,
    value: 0.7435,
    mse: 0.1747,
    sourceLabel: "Statbotics API (v3/year, fetched and verified 2026-09-07 — dated manual constant, not a live call)",
    matchPopulation: "all 2018 qualification + elimination matches (Statbotics EPA model)",
    capturedAt: "2026-09-07",
    fetched: false,
  },
  2019: {
    season: 2019,
    value: 0.7322,
    mse: 0.1763,
    sourceLabel: "Statbotics API (v3/year, fetched and verified 2026-09-07 — dated manual constant, not a live call)",
    matchPopulation: "all 2019 qualification + elimination matches (Statbotics EPA model)",
    capturedAt: "2026-09-07",
    fetched: false,
  },
  2020: {
    season: 2020,
    value: 0.7262,
    mse: 0.1834,
    sourceLabel: "Statbotics API (v3/year, fetched and verified 2026-09-07 — dated manual constant, not a live call)",
    matchPopulation: "all 2020 qualification + elimination matches (Statbotics EPA model)",
    capturedAt: "2026-09-07",
    fetched: false,
  },
  2022: {
    season: 2022,
    value: 0.7815,
    mse: 0.1502,
    sourceLabel: "Statbotics API (v3/year, fetched and verified 2026-09-04 — dated manual constant, not a live call)",
    matchPopulation: "all 2022 qualification + elimination matches (Statbotics EPA model)",
    capturedAt: "2026-09-04",
    fetched: false,
  },
  2023: {
    season: 2023,
    value: 0.7647,
    mse: 0.1608,
    sourceLabel: "Statbotics API (v3/year, fetched and verified 2026-09-04 — dated manual constant, not a live call)",
    matchPopulation: "all 2023 qualification + elimination matches (Statbotics EPA model)",
    capturedAt: "2026-09-04",
    fetched: false,
  },
  2024: {
    season: 2024,
    value: 0.7627,
    mse: 0.162,
    sourceLabel: "Statbotics API (v3/year, fetched and verified 2026-09-04 — dated manual constant, not a live call)",
    matchPopulation: "all 2024 qualification + elimination matches (Statbotics EPA model)",
    capturedAt: "2026-09-04",
    fetched: false,
  },
  2025: {
    season: 2025,
    value: 0.7839,
    mse: 0.1537,
    sourceLabel: "Statbotics API (v3/year, fetched and verified 2026-09-04 — dated manual constant, not a live call)",
    matchPopulation: "all 2025 qualification + elimination matches (Statbotics EPA model)",
    capturedAt: "2026-09-04",
    fetched: false,
  },
  2026: {
    season: 2026,
    value: 0.7978,
    mse: 0.1483,
    sourceLabel: "Statbotics API (v3/year, fetched and verified 2026-09-04 — dated manual constant, not a live call)",
    matchPopulation: "all 2026 qualification + elimination matches (Statbotics EPA model)",
    capturedAt: "2026-09-04",
    fetched: false,
  },
};

async function fetchStatboticsYear(season: number, fetchImpl: typeof fetch): Promise<StatboticsReference> {
  const response = await fetchImpl(`https://api.statbotics.io/v3/year/${season}`);
  if (!response.ok) {
    throw new Error(`Statbotics /v3/year/${season} returned HTTP ${response.status}`);
  }
  const body: unknown = await response.json();
  const parsed = StatboticsYearResponseSchema.parse(body);
  return {
    season,
    value: parsed.metrics.win_prob.season.acc,
    mse: parsed.metrics.win_prob.season.mse,
    sourceLabel: "Statbotics API (v3/year, live fetch)",
    matchPopulation: `all ${season} qualification + elimination matches (Statbotics EPA model)`,
    capturedAt: new Date().toISOString().slice(0, 10),
    fetched: true,
  };
}

function readCache(cachePath: string): Record<number, StatboticsReference> {
  if (!existsSync(cachePath)) return {};
  try {
    return JSON.parse(readFileSync(cachePath, "utf8")) as Record<number, StatboticsReference>;
  } catch {
    return {};
  }
}

function writeCache(cachePath: string, cache: Record<number, StatboticsReference>): void {
  mkdirSync(dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, JSON.stringify(cache, null, 2), "utf8");
}

export interface StatboticsReferenceOptions {
  /** Injectable for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** When set, a live fetched value is cached to this path and reused. */
  cachePath?: string;
}

/**
 * The Statbotics reference row for a season. Never throws for a Statbotics
 * failure. Throws only if `season` has neither a live result nor a fallback.
 */
export async function statboticsReference(
  season: number,
  options: StatboticsReferenceOptions = {}
): Promise<StatboticsReference> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const cache = options.cachePath ? readCache(options.cachePath) : {};

  const cached = cache[season];
  if (cached?.fetched) return cached;

  try {
    const fetched = await fetchStatboticsYear(season, fetchImpl);
    if (options.cachePath) {
      cache[season] = fetched;
      writeCache(options.cachePath, cache);
    }
    return fetched;
  } catch {
    const fallback = STATBOTICS_REFERENCE_FALLBACK[season];
    if (!fallback) {
      const covered = Object.keys(STATBOTICS_REFERENCE_FALLBACK)
        .map(Number)
        .sort((a, b) => a - b)
        .join(", ");
      throw new Error(`statboticsReference: no fallback constant for season ${season} (covered: ${covered})`);
    }
    return fallback;
  }
}

// Per team Statbotics EPA. Unlike `statboticsReference` this throws on any
// failure: an empty series would read as perfect agreement over zero teams.

/**
 * One Statbotics team year row. `totalPoints` (`epa.total_points`) excludes
 * fouls, so subtract `foulsCommitted` from our `total` before comparing.
 */
export interface StatboticsTeamYearRow {
  readonly team: number;
  readonly totalPoints: number;
  readonly autoPoints: number;
  readonly teleopPoints: number;
  readonly endgamePoints: number;
  /** Played match count (`record.count`), for a minimum match filter. */
  readonly matchCount: number;
}

const StatboticsTeamYearRawSchema = z.object({
  team: z.number(),
  epa: z.object({
    total_points: z.number(),
    breakdown: z.object({
      auto_points: z.number(),
      teleop_points: z.number(),
      endgame_points: z.number(),
    }),
  }),
  record: z.object({
    count: z.number(),
  }),
});

const StatboticsTeamYearsPageSchema = z.array(StatboticsTeamYearRawSchema);

const TEAM_YEARS_DEFAULT_PAGE_SIZE = 1000;

/**
 * `/v3/team_years` sometimes returns a transient 503. Retry non 2xx pages only;
 * a retry cannot fix a schema mismatch.
 */
const TEAM_YEARS_MAX_FETCH_ATTEMPTS = 3;
const TEAM_YEARS_RETRY_DELAY_MS = 2000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface FetchStatboticsTeamYearsOptions {
  /** Injectable for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** When set, a season's rows are cached to this path and reused. */
  cachePath?: string;
  /** Defaults to 1000, the API's maximum. */
  pageSize?: number;
}

function readTeamYearsCache(cachePath: string): Record<number, StatboticsTeamYearRow[]> {
  if (!existsSync(cachePath)) return {};
  try {
    return JSON.parse(readFileSync(cachePath, "utf8")) as Record<number, StatboticsTeamYearRow[]>;
  } catch {
    return {};
  }
}

function writeTeamYearsCache(cachePath: string, cache: Record<number, StatboticsTeamYearRow[]>): void {
  mkdirSync(dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, JSON.stringify(cache, null, 2), "utf8");
}

/**
 * Every Statbotics team year row for `season`, paged until a short page.
 * Throws on a non 2xx status or a schema failure; no partial series.
 */
export async function fetchStatboticsTeamYears(
  season: number,
  options: FetchStatboticsTeamYearsOptions = {}
): Promise<StatboticsTeamYearRow[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const pageSize = options.pageSize ?? TEAM_YEARS_DEFAULT_PAGE_SIZE;
  const cache = options.cachePath ? readTeamYearsCache(options.cachePath) : {};

  const cached = cache[season];
  if (cached) return cached;

  const rows: StatboticsTeamYearRow[] = [];
  let offset = 0;
  for (;;) {
    const url = `https://api.statbotics.io/v3/team_years?year=${season}&limit=${pageSize}&offset=${offset}`;

    let response: Response | undefined;
    let lastStatus = 0;
    for (let attempt = 1; attempt <= TEAM_YEARS_MAX_FETCH_ATTEMPTS; attempt++) {
      const candidate = await fetchImpl(url);
      if (candidate.ok) {
        response = candidate;
        break;
      }
      lastStatus = candidate.status;
      if (attempt < TEAM_YEARS_MAX_FETCH_ATTEMPTS) {
        await delay(TEAM_YEARS_RETRY_DELAY_MS);
      }
    }
    if (!response) {
      throw new Error(
        `fetchStatboticsTeamYears: ${url} returned HTTP ${lastStatus} after ${TEAM_YEARS_MAX_FETCH_ATTEMPTS} attempts`
      );
    }

    const body: unknown = await response.json();
    const page = StatboticsTeamYearsPageSchema.parse(body);
    for (const raw of page) {
      rows.push({
        team: raw.team,
        totalPoints: raw.epa.total_points,
        autoPoints: raw.epa.breakdown.auto_points,
        teleopPoints: raw.epa.breakdown.teleop_points,
        endgamePoints: raw.epa.breakdown.endgame_points,
        matchCount: raw.record.count,
      });
    }
    if (page.length < pageSize) break;
    offset += pageSize;
  }

  if (options.cachePath) {
    cache[season] = rows;
    writeTeamYearsCache(options.cachePath, cache);
  }

  return rows;
}
