/**
 * Measures the browser's alliance win probability
 * (`allianceWinProbability.ts`, built from published `total` and `sigma`)
 * against the site's own `pRedWin`. The published figure comes from SPR's raw
 * variance, which is not published, so the gap can only be measured.
 *
 * Walk forward: inputs come only from each team's state before the match
 * (`publishedSprSnapshots.ts`). Every arm is scored with `scoreSet`, which counts
 * ties; a scorer that drops them is not comparable. The multiplier diagnostic
 * scales the variance and promotes nothing: the shipped function uses 1.
 *
 * Read-only corpus, no network, no credentials.
 *
 * Usage:
 *   npx tsx scripts/measureAllianceWinProbability.ts [--seasons 2026] [--warmup-from 2026] [--json]
 *   pnpm measure:alliance-win-probability
 */

import { pathToFileURL } from "node:url";
import { openCorpusReadOnly, type Corpus } from "../packages/ingest/db.js";
import { scoreSet, type MatchOutcome, type ScoredPrediction, type ScoreSetResult } from "../packages/core/scoring/brier.js";
import { standardNormalCdf } from "../packages/core/rankingPoints/marginals.js";
import { isFullyDemoAlliance } from "../packages/core/algorithms/demoTeams.js";
import { isFullyDqZeroScoreAlliance } from "../packages/core/algorithms/dq.js";
import {
  allianceWinProbability,
  ALLIANCE_WIN_PROBABILITY_EPSILON,
} from "../packages/core/algorithms/simulation/allianceWinProbability.js";
import {
  ratingsFromSnapshot,
  replayPublishedSprSnapshots,
  type PublishedSprSnapshotRow,
} from "./publishedSprSnapshots.js";
import { parseSeasons } from "./scriptHelpers.js";

const CORPUS_PATH = "data/corpus.sqlite";

// Recorded results. `measureAllianceWinProbability.test.ts` re-measures and checks them to 1e-4,
// and the methodology page quotes them. To change one, re-run `MEASURED_COMMAND` and update all
// of them and the page copy in the same commit.

/** The season spec whose rows the recorded figures were measured over. */
export const MEASURED_WINDOW = "2026";
/**
 * Equal to the scored season, so there is no earlier warmup. A wider window made
 * the test too slow.
 */
export const MEASURED_WARMUP_FROM = 2026;
/** The exact command that produced every recorded constant below. */
export const MEASURED_COMMAND = "npx tsx scripts/measureAllianceWinProbability.ts --seasons 2026 --warmup-from 2026";
/** The date that command was run. */
export const MEASURED_DATE = "2026-12-28";

/** Rows scored by every arm over `MEASURED_WINDOW`. */
export const MEASURED_SCORED_ROWS = 23153;
/** Mean |browser-formula − published| over the scored rows. */
export const MEASURED_MEAN_ABSOLUTE_GAP = 0.05160514257240531;
/** Median |browser-formula − published|. */
export const MEASURED_MEDIAN_ABSOLUTE_GAP = 0.03993327376105116;
/** 90th-percentile |browser-formula − published|. */
export const MEASURED_P90_ABSOLUTE_GAP = 0.11517354845380945;
/** Share of scored rows where the two arms fall on OPPOSITE sides of 0.5. */
export const MEASURED_WINNER_DISAGREEMENT_RATE = 0.04215436444521228;
/** Brier of the new browser formula. */
export const MEASURED_BROWSER_FORMULA_BRIER = 0.1436327786593688;
/** Brier of the site's own published `pRedWin`, over the identical rows. */
export const MEASURED_PUBLISHED_BRIER = 0.14169365503419812;
/** Winner accuracy of the new browser formula. */
export const MEASURED_BROWSER_FORMULA_ACCURACY = 0.7915;
/** Winner accuracy of the site's own published `pRedWin`, over the identical rows. */
export const MEASURED_PUBLISHED_ACCURACY = 0.7958;

/** Rows the replay emitted for `MEASURED_WINDOW`, before any gate. */
export const MEASURED_TOTAL_ROWS = 24385;
/** Rows excluded because the whole match was a demo alliance. */
export const MEASURED_FULLY_DEMO_MATCH = 176;
/** Rows excluded because one side was a fully-DQ'd zero-score alliance. */
export const MEASURED_FULLY_DQ_ZERO_SCORE_SIDE = 50;
/** Rows excluded because `pRedWin` was forced to exactly 0.5 on a cold-start match. */
export const MEASURED_COLD_START = 0;
/** Rows the BROWSER could not price either: some team had no before-match `total`/`sigma`. */
export const MEASURED_UNPRICEABLE = 1006;
/** Brier of the coin floor, over the identical rows. */
export const MEASURED_COIN_BRIER = 0.24938452900272104;
/** Brier of the sign-only arm, over the identical rows. */
export const MEASURED_SIGN_ONLY_BRIER = 0.20778043290382062;

export const ARM_NAMES = ["browser-formula", "published", "coin", "sign-only"] as const;
export type ArmName = (typeof ARM_NAMES)[number];

/** The no-information floor: no preference, always. */
export function coinProbability(): number {
  return 0.5;
}

/** Only the sign of the mean difference. Shows how much skill comes from the mean alone. An exact tie is a no call. */
export function signOnlyProbability(meanDifference: number): number {
  const eps = ALLIANCE_WIN_PROBABILITY_EPSILON;
  if (!Number.isFinite(meanDifference) || meanDifference === 0) return 0.5;
  return meanDifference > 0 ? 1 - eps : eps;
}

/** The browser formula with the variance scaled, for the diagnostic. At 1 it equals `allianceWinProbability`. */
export function browserFormulaWithMultiplier(
  meanDifference: number,
  combinedVariance: number,
  multiplier: number
): number | undefined {
  const scaled = combinedVariance * multiplier;
  if (!Number.isFinite(scaled) || scaled <= 0) return undefined;
  const z = meanDifference / Math.sqrt(scaled);
  if (!Number.isFinite(z)) return undefined;
  const eps = ALLIANCE_WIN_PROBABILITY_EPSILON;
  return Math.min(1 - eps, Math.max(eps, standardNormalCdf(z)));
}

/** An exact 0.5 on either side is not a disagreement. */
export function disagreeOnWinner(a: number, b: number): boolean {
  return (a > 0.5 && b < 0.5) || (a < 0.5 && b > 0.5);
}

export interface GapStats {
  readonly mean: number;
  readonly median: number;
  readonly p90: number;
}

/** `undefined`, never NaN, for an empty vector. */
export function absoluteGapStats(gaps: readonly number[]): GapStats | undefined {
  if (gaps.length === 0) return undefined;
  const sorted = [...gaps].sort((a, b) => a - b);
  const n = sorted.length;
  let sum = 0;
  for (const g of sorted) sum += g;
  const median = n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
  const p90Index = Math.min(n - 1, Math.max(0, Math.ceil(0.9 * n) - 1));
  return { mean: sum / n, median, p90: sorted[p90Index]! };
}

/** Why a row was excluded from every arm. */
export type SkipReason = "fullyDemoMatch" | "fullyDqZeroScoreSide" | "coldStart" | "unpriceable";

export interface ScoredRow {
  readonly season: number;
  readonly matchKey: string;
  readonly meanDifference: number;
  readonly combinedVariance: number;
  readonly browserFormula: number;
  readonly published: number;
  readonly actualWinner: MatchOutcome;
}

export type RowVerdict = { readonly kind: "scored"; readonly row: ScoredRow } | { readonly kind: "skipped"; readonly reason: SkipReason };

export function classifyRow(snapshotRow: PublishedSprSnapshotRow): RowVerdict {
  const match = snapshotRow.match;
  if (isFullyDemoAlliance(match.redTeams) || isFullyDemoAlliance(match.blueTeams)) {
    return { kind: "skipped", reason: "fullyDemoMatch" };
  }
  if (
    isFullyDqZeroScoreAlliance(match.redTeams, match.redDqs, match.redScore) ||
    isFullyDqZeroScoreAlliance(match.blueTeams, match.blueDqs, match.blueScore)
  ) {
    return { kind: "skipped", reason: "fullyDqZeroScoreSide" };
  }
  // Cold start matches have `pRedWin` forced to 0.5.
  if (snapshotRow.coldStart === true) return { kind: "skipped", reason: "coldStart" };

  const red = ratingsFromSnapshot(match.redTeams, snapshotRow.before);
  const blue = ratingsFromSnapshot(match.blueTeams, snapshotRow.before);
  const browserFormula = allianceWinProbability(red, blue);
  const published = snapshotRow.prediction.pRedWin;
  if (browserFormula === undefined || !Number.isFinite(published)) {
    return { kind: "skipped", reason: "unpriceable" };
  }

  let meanDifference = 0;
  let combinedVariance = 0;
  for (const member of red) {
    meanDifference += member.total!;
    combinedVariance += member.sigma! * member.sigma!;
  }
  for (const member of blue) {
    meanDifference -= member.total!;
    combinedVariance += member.sigma! * member.sigma!;
  }

  return {
    kind: "scored",
    row: {
      season: snapshotRow.season,
      matchKey: match.matchKey,
      meanDifference,
      combinedVariance,
      browserFormula,
      published,
      actualWinner: match.winner,
    },
  };
}

export function scoreArms(rows: readonly ScoredRow[]): Record<ArmName, ScoreSetResult> {
  const by: Record<ArmName, ScoredPrediction[]> = {
    "browser-formula": [],
    published: [],
    coin: [],
    "sign-only": [],
  };
  for (const row of rows) {
    by["browser-formula"].push({ pRedWin: row.browserFormula, actualWinner: row.actualWinner });
    by.published.push({ pRedWin: row.published, actualWinner: row.actualWinner });
    by.coin.push({ pRedWin: coinProbability(), actualWinner: row.actualWinner });
    by["sign-only"].push({ pRedWin: signOnlyProbability(row.meanDifference), actualWinner: row.actualWinner });
  }
  return {
    "browser-formula": scoreSet(by["browser-formula"]),
    published: scoreSet(by.published),
    coin: scoreSet(by.coin),
    "sign-only": scoreSet(by["sign-only"]),
  };
}

export interface Census {
  totalRows: number;
  fullyDemoMatch: number;
  fullyDqZeroScoreSide: number;
  coldStart: number;
  unpriceable: number;
  scored: number;
}

export function emptyCensus(): Census {
  return { totalRows: 0, fullyDemoMatch: 0, fullyDqZeroScoreSide: 0, coldStart: 0, unpriceable: 0, scored: 0 };
}

export function winnerDisagreementRate(rows: readonly ScoredRow[]): number | undefined {
  if (rows.length === 0) return undefined;
  let disagree = 0;
  for (const row of rows) if (disagreeOnWinner(row.browserFormula, row.published)) disagree++;
  return disagree / rows.length;
}

export interface MultiplierDiagnosticRow {
  readonly multiplier: number;
  readonly meanAbsoluteGap: number | undefined;
  readonly brier: number | null;
  readonly winnerAccuracy: number | null;
}

export const DIAGNOSTIC_MULTIPLIERS = [1, 2, 3] as const;

export function multiplierDiagnostic(rows: readonly ScoredRow[]): MultiplierDiagnosticRow[] {
  return DIAGNOSTIC_MULTIPLIERS.map((multiplier) => {
    const gaps: number[] = [];
    const predictions: ScoredPrediction[] = [];
    for (const row of rows) {
      const p = browserFormulaWithMultiplier(row.meanDifference, row.combinedVariance, multiplier);
      if (p === undefined) continue;
      gaps.push(Math.abs(p - row.published));
      predictions.push({ pRedWin: p, actualWinner: row.actualWinner });
    }
    const scored = scoreSet(predictions);
    return {
      multiplier,
      meanAbsoluteGap: absoluteGapStats(gaps)?.mean,
      brier: scored.brierScore,
      winnerAccuracy: scored.winnerAccuracy,
    };
  });
}

export interface MeasurementResult {
  readonly rowsBySeason: Map<number, ScoredRow[]>;
  readonly censusBySeason: Map<number, Census>;
  readonly pooledRows: ScoredRow[];
  readonly pooledCensus: Census;
}

/** The caller owns `db`. */
export function measureAllianceWinProbability(
  db: Corpus,
  options: { readonly seasons: readonly number[]; readonly warmupFrom?: number }
): MeasurementResult {
  const rowsBySeason = new Map<number, ScoredRow[]>();
  const censusBySeason = new Map<number, Census>();
  const pooledRows: ScoredRow[] = [];
  const pooledCensus = emptyCensus();

  replayPublishedSprSnapshots(db, { seasons: options.seasons, warmupFrom: options.warmupFrom }, (snapshotRow) => {
    const season = snapshotRow.season;
    let census = censusBySeason.get(season);
    if (census === undefined) {
      census = emptyCensus();
      censusBySeason.set(season, census);
      rowsBySeason.set(season, []);
    }
    census.totalRows++;
    pooledCensus.totalRows++;

    const verdict = classifyRow(snapshotRow);
    if (verdict.kind === "skipped") {
      census[verdict.reason]++;
      pooledCensus[verdict.reason]++;
      return;
    }
    census.scored++;
    pooledCensus.scored++;
    rowsBySeason.get(season)!.push(verdict.row);
    pooledRows.push(verdict.row);
  });

  return { rowsBySeason, censusBySeason, pooledRows, pooledCensus };
}

function fmt(value: number | null | undefined, digits = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "n/a";
  return value.toFixed(digits);
}

function share(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "n/a";
  return `${(value * 100).toFixed(2)}%`;
}

function reportBlock(label: string, rows: readonly ScoredRow[], census: Census): void {
  const gaps = rows.map((r) => Math.abs(r.browserFormula - r.published));
  const stats = absoluteGapStats(gaps);
  const arms = scoreArms(rows);

  console.log(`── ${label} ──`);
  console.log(`   scored rows: ${census.scored} of ${census.totalRows} replayed`);
  console.log(
    `   |browser-formula − published|   mean ${fmt(stats?.mean)}   median ${fmt(stats?.median)}   p90 ${fmt(stats?.p90)}`
  );
  console.log(`   winner disagreement (opposite sides of 0.5): ${share(winnerDisagreementRate(rows))}`);
  console.log(`   ARM                 Brier      accuracy    no-calls   ties     n`);
  for (const arm of ARM_NAMES) {
    const s = arms[arm];
    console.log(
      `   ${arm.padEnd(18)} ${fmt(s.brierScore).padStart(8)}   ${share(s.winnerAccuracy).padStart(8)}   ` +
        `${String(s.noCallCount).padStart(8)}   ${String(s.tieCount).padStart(5)}   ${String(s.count).padStart(6)}`
    );
  }
  console.log(
    `   CENSUS  total ${census.totalRows}   fullyDemoMatch ${census.fullyDemoMatch}   fullyDqZeroScoreSide ${census.fullyDqZeroScoreSide}   ` +
      `coldStart ${census.coldStart}   unpriceable ${census.unpriceable} (${share(census.totalRows === 0 ? undefined : census.unpriceable / census.totalRows)} of total)`
  );
  console.log("");
}

function reportMultiplierDiagnostic(rows: readonly ScoredRow[]): void {
  console.log(`── VARIANCE MULTIPLIER DIAGNOSTIC ──`);
  console.log(`   multiplier   mean |gap|   Brier      accuracy`);
  for (const row of multiplierDiagnostic(rows)) {
    console.log(
      `   ${String(row.multiplier).padStart(10)}   ${fmt(row.meanAbsoluteGap).padStart(10)}   ${fmt(row.brier).padStart(8)}   ${share(
        row.winnerAccuracy
      ).padStart(8)}`
    );
  }
  console.log(`   Multiplier 3 is the roster size sigmaMatchBandVariance multiplies in for the DISPLAY band.`);
  console.log(`   THE SHIPPED FUNCTION USES MULTIPLIER 1. THIS MEASUREMENT PROMOTES NO MULTIPLIER.`);
  console.log("");
}

function reportPracticalAnswer(rows: readonly ScoredRow[]): void {
  const gaps = rows.map((r) => Math.abs(r.browserFormula - r.published));
  const stats = absoluteGapStats(gaps);
  const arms = scoreArms(rows);
  const disagreement = winnerDisagreementRate(rows);
  const brierGap =
    arms["browser-formula"].brierScore !== null && arms.published.brierScore !== null
      ? arms["browser-formula"].brierScore - arms.published.brierScore
      : null;

  console.log(`── PRACTICAL ANSWER ──`);
  console.log(
    `   Over ${rows.length} played matches, the number a visitor's browser can compute for itself from a\n` +
      `   published event artifact sits ${fmt(stats?.mean, 3)} away from the number the site itself shows, on average;\n` +
      `   half the time it is within ${fmt(stats?.median, 3)}, and one match in ten is off by more than ${fmt(stats?.p90, 3)}.\n` +
      `   The two pick DIFFERENT winners on ${share(disagreement)} of those matches. Scored against what actually\n` +
      `   happened, the browser formula's Brier is ${fmt(arms["browser-formula"].brierScore)} against the published\n` +
      `   ${fmt(arms.published.brierScore)} (a gap of ${fmt(brierGap)}), and it calls the winner right ${share(
        arms["browser-formula"].winnerAccuracy
      )} of the\n` +
      `   time against the published ${share(arms.published.winnerAccuracy)}. Both are far better than the coin floor\n` +
      `   (Brier ${fmt(arms.coin.brierScore)}), and better than the sign of the mean difference alone\n` +
      `   (Brier ${fmt(arms["sign-only"].brierScore)}), so the variance term is doing real work.\n` +
      `   For a bracket priced with it: the ORDER of two alliances is right the large majority of the time,\n` +
      `   but the CONFIDENCE is not the site's confidence, so a bracket probability built this way should be\n` +
      `   read as an approximation of the site's own number rather than as the same number.`
  );
  console.log("");
}

interface JsonOutput {
  window: string;
  warmupFrom: number | undefined;
  command: string;
  date: string;
  seasons: Array<{
    season: number;
    census: Census;
    gap: GapStats | undefined;
    winnerDisagreementRate: number | undefined;
    arms: Record<ArmName, ScoreSetResult>;
  }>;
  pooled: {
    census: Census;
    gap: GapStats | undefined;
    winnerDisagreementRate: number | undefined;
    arms: Record<ArmName, ScoreSetResult>;
    multiplierDiagnostic: MultiplierDiagnosticRow[];
  };
}

function flagValue(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const seasonSpec = flagValue(args, "--seasons") ?? MEASURED_WINDOW;
  const seasons = parseSeasons(seasonSpec);
  const warmupSpec = flagValue(args, "--warmup-from") ?? String(MEASURED_WARMUP_FROM);
  const parsedWarmup = Number.parseInt(warmupSpec, 10);
  const warmupFrom = Number.isFinite(parsedWarmup) ? parsedWarmup : undefined;
  const asJson = args.includes("--json");

  if (!asJson) {
    console.log(`ALLIANCE WIN PROBABILITY — the browser's formula against the site's own pRedWin.`);
    console.log(`seasons:    ${seasons.join(", ")} counted; warmup from ${warmupFrom ?? "none"} (replayed, not counted)`);
    console.log(`arms:       ${ARM_NAMES.join(", ")} — every one scored through packages/core/scoring/brier.ts's scoreSet`);
    console.log(`variance:   the UNCORRECTED sum of squared Sigma Scores, never sigmaMatchBandVariance's display band`);
    console.log(`credential: none. Read-only corpus, no network request, no environment variable.`);
    console.log(``);
  }

  const db = openCorpusReadOnly(CORPUS_PATH);
  try {
    const result = measureAllianceWinProbability(db, { seasons, warmupFrom });

    if (asJson) {
      const out: JsonOutput = {
        window: seasonSpec,
        warmupFrom,
        command: MEASURED_COMMAND,
        date: MEASURED_DATE,
        seasons: [...result.rowsBySeason.keys()]
          .sort((a, b) => a - b)
          .map((season) => {
            const rows = result.rowsBySeason.get(season)!;
            return {
              season,
              census: result.censusBySeason.get(season)!,
              gap: absoluteGapStats(rows.map((r) => Math.abs(r.browserFormula - r.published))),
              winnerDisagreementRate: winnerDisagreementRate(rows),
              arms: scoreArms(rows),
            };
          }),
        pooled: {
          census: result.pooledCensus,
          gap: absoluteGapStats(result.pooledRows.map((r) => Math.abs(r.browserFormula - r.published))),
          winnerDisagreementRate: winnerDisagreementRate(result.pooledRows),
          arms: scoreArms(result.pooledRows),
          multiplierDiagnostic: multiplierDiagnostic(result.pooledRows),
        },
      };
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    for (const season of [...result.rowsBySeason.keys()].sort((a, b) => a - b)) {
      reportBlock(`${season}`, result.rowsBySeason.get(season)!, result.censusBySeason.get(season)!);
    }
    if (result.rowsBySeason.size > 1) {
      reportBlock(`POOLED ${seasons[0]} to ${seasons[seasons.length - 1]}`, result.pooledRows, result.pooledCensus);
    }
    reportMultiplierDiagnostic(result.pooledRows);
    reportPracticalAnswer(result.pooledRows);
  } finally {
    db.close();
  }
}

// Only run `main()` as the entry point, so tests can import the helpers.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error("measure:alliance-win-probability failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
