/**
 * Compares our walk forward EPA with published Statbotics numbers, per team and
 * on winner prediction. The statistics live in
 * `packages/harness/epaStatboticsCompare.ts`.
 *
 * Our value per team is `total`, which already excludes `foulsCommitted`, like
 * Statbotics `epa.total_points`. Demo team keys are never joined.
 *
 * Usage:
 *   npx tsx scripts/epaVsStatbotics.ts                                    # full range with offseason, writes reports/epa-vs-statbotics/
 *   npx tsx scripts/epaVsStatbotics.ts --seasons 2022-2026 --no-offseason --out reports/epa-vs-statbotics-nooff
 *   npx tsx scripts/epaVsStatbotics.ts --check                            # checks the default range against the committed baseline
 *
 * The two arms (with and without offseason) must cover the same seasons.
 * The published table uses `officialOnly` (each team's total as of its last
 * official match, which is what the site shows). The other arms gate `--check`.
 *
 * Reads the corpus read-only and uses no credentials.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { openCorpusReadOnly } from "../packages/ingest/db.js";
import { buildSeasonStream, WalkForwardSimulator, type MultiAlgorithmPredictionRecord } from "../packages/harness/replay.js";
import { seasonBoundaryFor } from "../packages/harness/seasonBoundary.js";
import { epa, type EpaState } from "../packages/core/algorithms/epa.js";
import { OFFSEASON_EVENT_TYPE, isOfficialEventType } from "../packages/core/algorithms/eventTypes.js";
import { fetchStatboticsTeamYears, statboticsReference, type StatboticsTeamYearRow } from "../packages/harness/statbotics.js";
import { isDemoTeamKey, DEMO_PSEUDO_TEAM_KEY } from "../packages/core/algorithms/demoTeams.js";
import { TOTAL_METRIC_KEY, type MatchResult } from "../packages/core/algorithms/types.js";
import { aggregateScores, ELIGIBILITY_NOT_CLAIMED, type HarnessPredictionInput, type ScoreSlice } from "../packages/harness/score.js";
import {
  compareSeason,
  checkAgainstTolerance,
  selectSpotCheckTeams,
  type OurTeamValue,
  type TheirTeamRow,
  type SeasonComparison,
  type ToleranceBand,
} from "../packages/harness/epaStatboticsCompare.js";

export const CORPUS_PATH = join("data", "corpus.sqlite");
export const STATBOTICS_TEAM_YEARS_CACHE_PATH = join("reports", "epa-vs-statbotics", "statbotics-team-years-cache.json");
/** Separate from the team years cache: a different Statbotics endpoint. */
export const STATBOTICS_YEAR_REFERENCE_CACHE_PATH = join("reports", "epa-vs-statbotics", "statbotics-year-reference-cache.json");
export const DEFAULT_BASELINE_PATH = join("data", "baselines", "epa-vs-statbotics-2026-09.json");

const DEFAULT_SEASONS_RANGE = "2022-2026";
const DEFAULT_MIN_MATCHES = 12;
const DEFAULT_OUT_DIR = join("reports", "epa-vs-statbotics");
/** Fixed so a re-run prints the same spot check teams. */
const SPOT_CHECK_SEED = 20260904;

interface CliOptions {
  readonly seasons: readonly number[];
  readonly minMatches: number;
  readonly includeOffseason: boolean;
  /**
   * Seasons replayed only to warm the carried EPA state, never reported on.
   * Without them the first reported season cold starts every team, which
   * Statbotics never does.
   */
  readonly warmupSeasons: readonly number[];
  /** Also score surrogate affected matches, as Statbotics does. Default false. */
  readonly scoreSurrogates: boolean;
  readonly outDir: string;
  readonly check: boolean;
}

/**
 * Parses `--seasons`: comma separated years and ranges, returned ascending and
 * unique. Gaps matter: 2021 has no component map, so a warm 2022 needs
 * `2016-2020,2022-2026`.
 */
export function parseSeasonRange(raw: string): number[] {
  const parts = raw.split(",").map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length === 0) {
    throw new Error(`epaVsStatbotics: --seasons must name at least one season, got "${raw}"`);
  }

  const seasons = new Set<number>();
  for (const part of parts) {
    const range = /^(\d{4})-(\d{4})$/.exec(part);
    if (range) {
      const start = Number.parseInt(range[1]!, 10);
      const end = Number.parseInt(range[2]!, 10);
      if (start > end) {
        throw new Error(`epaVsStatbotics: --seasons start (${start}) must be <= end (${end})`);
      }
      for (let season = start; season <= end; season++) seasons.add(season);
      continue;
    }

    const single = /^(\d{4})$/.exec(part);
    if (single) {
      seasons.add(Number.parseInt(single[1]!, 10));
      continue;
    }

    throw new Error(
      `epaVsStatbotics: --seasons takes comma-separated years and <start>-<end> ranges (e.g. 2016-2020,2022-2026), got "${part}"`
    );
  }

  // Must be ascending: the replay carries EPA state from season to season.
  return [...seasons].sort((a, b) => a - b);
}

function parseCliOptions(): CliOptions {
  const { values } = parseArgs({
    options: {
      seasons: { type: "string" },
      "min-matches": { type: "string" },
      "no-offseason": { type: "boolean" },
      warmup: { type: "string" },
      "score-surrogates": { type: "boolean" },
      out: { type: "string" },
      check: { type: "boolean" },
    },
  });

  return {
    seasons: parseSeasonRange(values.seasons ?? DEFAULT_SEASONS_RANGE),
    minMatches: values["min-matches"] ? Number.parseInt(values["min-matches"], 10) : DEFAULT_MIN_MATCHES,
    includeOffseason: !(values["no-offseason"] ?? false),
    warmupSeasons: values.warmup ? parseSeasonRange(values.warmup) : [],
    scoreSurrogates: values["score-surrogates"] ?? false,
    outDir: values.out ?? DEFAULT_OUT_DIR,
    check: values.check ?? false,
  };
}

function uniqueTeamKeysInOrder(matches: readonly MatchResult[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const match of matches) {
    for (const teamKey of [...match.redTeams, ...match.blueTeams]) {
      if (!seen.has(teamKey)) {
        seen.add(teamKey);
        result.push(teamKey);
      }
    }
  }
  return result;
}

/** One season's replay output, all from a single pass. */
export interface SeasonReplayResult {
  readonly finalState: EpaState;
  readonly records: readonly MultiAlgorithmPredictionRecord[];
  /**
   * Each team's `total` as of its last official match this season. A team with
   * no official match is absent, never zero.
   */
  readonly officialTotals: ReadonlyMap<string, number>;
}

/**
 * One chronological replay across `seasons`, keeping each season's final state
 * and prediction records. `finalState` is the measured value and includes
 * offseason play (the baseline assumes that). What carries across a season
 * boundary is `carryStates`, the same as the publisher.
 */
function replayEpaSeasonFinals(seasons: readonly number[], includeOffseason: boolean): Map<number, SeasonReplayResult> {
  const resultsBySeason = new Map<number, SeasonReplayResult>();
  const db = openCorpusReadOnly(CORPUS_PATH);
  try {
    let carriedStates: ReadonlyMap<string, unknown> | undefined;
    for (const [seasonIdx, season] of seasons.entries()) {
      const stream = buildSeasonStream(db, season, { includeOffseason });
      const teams = uniqueTeamKeysInOrder(stream);

      const boundary = seasonBoundaryFor(seasons, seasonIdx);
      let initialStates: ReadonlyMap<string, unknown> | undefined;
      if (!boundary.isColdStart && carriedStates) {
        const carried = new Map<string, unknown>();
        const prior = carriedStates.get(epa.id);
        if (epa.carrySeason && prior !== undefined) {
          carried.set(epa.id, epa.carrySeason(prior as EpaState, boundary));
        }
        initialStates = carried;
      }

      const officialTotals = new Map<string, number>();
      const onMatchComplete = (match: MatchResult, algorithmId: string, state: unknown): void => {
        if (algorithmId !== epa.id || !isOfficialEventType(match.eventType)) return;
        const involvedTeams = [...match.redTeams, ...match.blueTeams];
        const metrics = epa.teamMetrics(state as EpaState, involvedTeams);
        for (const teamKey of involvedTeams) {
          if (isDemoTeamKey(teamKey) || teamKey === DEMO_PSEUDO_TEAM_KEY) continue;
          const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
          if (total !== undefined) officialTotals.set(teamKey, total);
        }
      };

      const simulator = new WalkForwardSimulator(stream);
      const records = simulator.runAll([epa], teams, initialStates, onMatchComplete);
      carriedStates = records.carryStates;
      const finalState = records.finalStates.get(epa.id) as EpaState;
      // Spread drops the extra `finalStates`/`carryStates` properties.
      resultsBySeason.set(season, { finalState, records: [...records], officialTotals });
      console.log(`epaVsStatbotics: season ${season} replayed — ${stream.length} matches`);
    }
  } finally {
    db.close();
  }
  return resultsBySeason;
}

/**
 * Maps replayed records to `HarnessPredictionInput[]`, the same way
 * `publish.ts` does. `eventKey` comes off the match, never from splitting
 * `matchKey`.
 */
export function mapRecordsToHarnessPredictionInput(
  records: readonly MultiAlgorithmPredictionRecord[],
  season: number,
  options: { readonly scoreSurrogates?: boolean } = {}
): HarnessPredictionInput[] {
  return records.map((r) => ({
    matchKey: r.match.matchKey,
    season,
    eventKey: r.match.eventKey,
    compLevel: r.match.compLevel,
    algorithmId: r.algorithmId,
    pRedWin: r.prediction.pRedWin,
    predictedRedScore: r.prediction.redScore,
    predictedBlueScore: r.prediction.blueScore,
    actualWinner: r.match.winner,
    isOffseason: r.match.eventType === OFFSEASON_EVENT_TYPE,
    // `scoreSurrogates` marks surrogate matches as ordinary so they are scored,
    // to match Statbotics' match population. Only for this comparison.
    isSurrogateAffected: options.scoreSurrogates === true ? false : r.match.redSurrogates.length > 0 || r.match.blueSurrogates.length > 0,
    // Always false here: the simulator uses the default cold start index.
    isColdStart: r.coldStart === true,
  }));
}

/** The `"combined"` slice for one algorithm and season. Throws rather than hide a wrong season set or id. */
export function selectCombinedSlice(slices: readonly ScoreSlice[], algorithmId: string, season: number): ScoreSlice {
  const slice = slices.find((s) => s.algorithmId === algorithmId && s.season === season && s.compLevelView === "combined");
  if (!slice) {
    throw new Error(
      `epaVsStatbotics: no "combined" compLevelView slice for algorithm "${algorithmId}" season ${season} — aggregateScores did not produce one`
    );
  }
  return slice;
}

/** The version stamped on the report. Exported so a test can check it without running `main()`. */
export function currentEpaVersion(): string {
  return epa.version;
}

/** Our value per team: `total`. Demo keys are dropped. */
function ourTeamValuesFromState(state: EpaState): OurTeamValue[] {
  const metrics = epa.teamMetrics(state);
  const values: OurTeamValue[] = [];
  for (const [teamKey, perTeam] of Object.entries(metrics)) {
    if (isDemoTeamKey(teamKey) || teamKey === DEMO_PSEUDO_TEAM_KEY) continue;
    const total = perTeam[TOTAL_METRIC_KEY]?.value ?? 0;
    values.push({ teamKey, value: total });
  }
  return values;
}

function theirTeamRowsFromStatbotics(rows: readonly StatboticsTeamYearRow[]): TheirTeamRow[] {
  return rows.map((row) => ({ teamKey: `frc${row.team}`, value: row.totalPoints, matchCount: row.matchCount }));
}

/** The official only totals in the shape `compareSeason` takes. */
export function officialOnlyTeamValues(officialTotals: ReadonlyMap<string, number>): OurTeamValue[] {
  return [...officialTotals.entries()].map(([teamKey, value]) => ({ teamKey, value }));
}

export interface SpotCheckRow {
  readonly teamKey: string;
  readonly theirs: number;
  readonly ours: number;
  readonly difference: number;
}

/** One season's winner prediction figures, ours and Statbotics'. Ours are `null` when nothing was scored. */
export interface WinProbabilityComparison {
  readonly ourWinnerAccuracy: number | null;
  readonly ourBrierScore: number | null;
  readonly scoredCount: number;
  readonly statboticsWinnerAccuracy: number;
  readonly statboticsBrierScore: number | null;
  readonly statboticsCapturedAt: string;
  readonly statboticsFetched: boolean;
}

export interface SeasonReportEntry {
  readonly season: number;
  readonly allTeams: SeasonComparison;
  readonly minMatchesFiltered: SeasonComparison;
  /**
   * Like `minMatchesFiltered`, but using each team's rating as of its last
   * official match. The published comparison page reads this arm.
   */
  readonly officialOnly: SeasonComparison;
  readonly spotCheck: readonly SpotCheckRow[];
  readonly winProbability: WinProbabilityComparison;
}

export interface EpaVsStatboticsReport {
  readonly measuredAt: string;
  /**
   * `epa.version`, never typed by hand. `publishEpaComparison.ts` refuses to
   * combine reports with different versions.
   */
  readonly epaVersion: string;
  readonly seasons: readonly number[];
  readonly includeOffseason: boolean;
  /**
   * Warmup seasons, if any. Optional and omitted when empty, because a new
   * required key would land in the published artifact.
   */
  readonly warmupSeasons?: readonly number[];
  readonly minMatches: number;
  readonly seasonEntries: readonly SeasonReportEntry[];
}

function printSeasonRow(entry: SeasonReportEntry): void {
  const a = entry.allTeams;
  const f = entry.minMatchesFiltered;
  const o = entry.officialOnly;
  console.log(
    `season ${entry.season}: all-teams joined=${a.joinedCount} (our=${a.ourCount} their=${a.theirCount}) slope=${a.ordinaryLeastSquaresSlope.toFixed(3)} pearson=${a.pearson.toFixed(3)} mad=${a.meanAbsoluteDifference.toFixed(2)} ourSD=${a.ourStandardDeviation?.toFixed(2)} theirSD=${a.theirStandardDeviation?.toFixed(2)} | min-matches(${entry.minMatchesFiltered.minMatches}) joined=${f.joinedCount} slope=${f.ordinaryLeastSquaresSlope.toFixed(3)} pearson=${f.pearson.toFixed(3)} mad=${f.meanAbsoluteDifference.toFixed(2)} | official-only(${o.minMatches}) joined=${o.joinedCount} slope=${o.ordinaryLeastSquaresSlope.toFixed(3)} pearson=${o.pearson.toFixed(3)} mad=${o.meanAbsoluteDifference.toFixed(2)}`
  );
}

/** The statistics `--check` gates on, from the min matches arm (low match teams are noisy). See `docs/models/epa-vs-statbotics.md`. */
function toFlatStatistics(comparison: SeasonComparison): Record<string, number> {
  if (comparison.ourStandardDeviation === undefined || comparison.theirStandardDeviation === undefined) {
    throw new Error(
      `epaVsStatbotics: season ${comparison.season}'s min-matches arm joined fewer than 2 teams — cannot compute a standard deviation to check`
    );
  }
  return {
    ordinaryLeastSquaresSlope: comparison.ordinaryLeastSquaresSlope,
    pearson: comparison.pearson,
    meanAbsoluteDifference: comparison.meanAbsoluteDifference,
    ourStandardDeviation: comparison.ourStandardDeviation,
    theirStandardDeviation: comparison.theirStandardDeviation,
  };
}

interface EpaStatboticsBaseline {
  readonly createdAt: string;
  readonly rationale: string;
  readonly seasons: Readonly<Record<string, Readonly<Record<string, ToleranceBand>>>>;
}

function runCheck(seasonEntries: readonly SeasonReportEntry[]): boolean {
  if (!existsSync(DEFAULT_BASELINE_PATH)) {
    throw new Error(`epaVsStatbotics --check: baseline not found at ${DEFAULT_BASELINE_PATH} — run without --check first to establish one`);
  }
  const baseline = JSON.parse(readFileSync(DEFAULT_BASELINE_PATH, "utf8")) as EpaStatboticsBaseline;

  let passed = true;
  for (const entry of seasonEntries) {
    const bands = baseline.seasons[String(entry.season)];
    if (!bands) {
      console.error(`epaVsStatbotics --check: FAILED — no baseline band recorded for season ${entry.season}`);
      passed = false;
      continue;
    }
    const measured = toFlatStatistics(entry.minMatchesFiltered);
    const violations = checkAgainstTolerance(measured, bands);
    for (const violation of violations) {
      passed = false;
      console.error(
        `epaVsStatbotics --check: FAILED — season ${entry.season} ${violation.statistic}=${violation.value} outside [${violation.band.min}, ${violation.band.max}]`
      );
    }
  }
  return passed;
}

async function main(): Promise<void> {
  const options = parseCliOptions();

  // Warmup seasons contribute their carry only.
  const replaySeasons = [...new Set([...options.warmupSeasons, ...options.seasons])].sort((a, b) => a - b);
  const replayResultsBySeason = replayEpaSeasonFinals(replaySeasons, options.includeOffseason);

  // One call over every requested season: `corpusSeasons` must be the full list.
  // No headline eligibility claim is made here.
  const allPredictions: HarnessPredictionInput[] = options.seasons.flatMap((season) => {
    const replayed = replayResultsBySeason.get(season);
    if (!replayed) throw new Error(`epaVsStatbotics: no replayed records for season ${season}`);
    return mapRecordsToHarnessPredictionInput(replayed.records, season, { scoreSurrogates: options.scoreSurrogates });
  });
  const slices = aggregateScores(allPredictions, {
    corpusSeasons: options.seasons,
    eligibility: ELIGIBILITY_NOT_CLAIMED,
  });

  const statboticsBySeason = new Map<number, StatboticsTeamYearRow[]>();
  for (const season of options.seasons) {
    statboticsBySeason.set(season, await fetchStatboticsTeamYears(season, { cachePath: STATBOTICS_TEAM_YEARS_CACHE_PATH }));
  }

  const seasonEntries: SeasonReportEntry[] = [];
  for (const season of options.seasons) {
    const replayed = replayResultsBySeason.get(season);
    if (!replayed) throw new Error(`epaVsStatbotics: no replayed state for season ${season}`);
    const ours = ourTeamValuesFromState(replayed.finalState);
    const theirs = theirTeamRowsFromStatbotics(statboticsBySeason.get(season) ?? []);

    const allTeams = compareSeason(season, ours, theirs);
    const minMatchesFiltered = compareSeason(season, ours, theirs, { minMatches: options.minMatches });
    const officialOnlyOurs = officialOnlyTeamValues(replayed.officialTotals);
    const officialOnly = compareSeason(season, officialOnlyOurs, theirs, { minMatches: options.minMatches });
    const spotCheck: SpotCheckRow[] = selectSpotCheckTeams(allTeams.pairs, { seed: SPOT_CHECK_SEED }).map((pair) => ({
      teamKey: pair.teamKey,
      theirs: pair.theirs,
      ours: pair.ours,
      difference: pair.ours - pair.theirs,
    }));

    const combinedSlice = selectCombinedSlice(slices, epa.id, season);
    const statboticsRef = await statboticsReference(season, { cachePath: STATBOTICS_YEAR_REFERENCE_CACHE_PATH });
    const winProbability: WinProbabilityComparison = {
      ourWinnerAccuracy: combinedSlice.winnerAccuracy,
      ourBrierScore: combinedSlice.brierScore,
      scoredCount: combinedSlice.scoredCount,
      statboticsWinnerAccuracy: statboticsRef.value,
      statboticsBrierScore: statboticsRef.mse ?? null,
      statboticsCapturedAt: statboticsRef.capturedAt,
      statboticsFetched: statboticsRef.fetched,
    };

    const entry: SeasonReportEntry = { season, allTeams, minMatchesFiltered, officialOnly, spotCheck, winProbability };
    printSeasonRow(entry);
    seasonEntries.push(entry);
  }

  const report: EpaVsStatboticsReport = {
    measuredAt: new Date().toISOString(),
    epaVersion: currentEpaVersion(),
    seasons: options.seasons,
    includeOffseason: options.includeOffseason,
    // A cold start run writes no `warmupSeasons` key.
    ...(options.warmupSeasons.length > 0 ? { warmupSeasons: options.warmupSeasons } : {}),
    minMatches: options.minMatches,
    seasonEntries,
  };

  mkdirSync(options.outDir, { recursive: true });
  const outPath = join(options.outDir, "epa-vs-statbotics.json");
  writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
  console.log(`epaVsStatbotics: wrote ${outPath}`);

  if (options.check) {
    const passed = runCheck(seasonEntries);
    if (!passed) {
      console.error("epaVsStatbotics --check: FAILED — one or more statistics fell outside the committed baseline band (see above)");
      process.exitCode = 1;
      return;
    }
    console.log("epaVsStatbotics --check: PASSED — every measured statistic is within its committed baseline band");
  }
}

const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error("epaVsStatbotics failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
