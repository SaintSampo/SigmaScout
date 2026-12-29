/**
 * Publishes the EPA vs Statbotics comparison from one `scripts/epaVsStatbotics.ts` report.
 * Agreement comes from the report's `officialOnly` arm, the ratings the site actually shows.
 * `--dry-run` composes and validates without uploading.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  epaComparisonKey,
  EpaComparisonArtifactSchema,
  PAGE_ARTIFACT_SCHEMA_VERSION,
  type EpaComparisonArtifact,
} from "../packages/harness/pageArtifacts.js";
import { putObject } from "../packages/harness/r2Client.js";
import type { EpaVsStatboticsReport } from "./epaVsStatbotics.js";

const DEFAULT_BUCKET = "sigmascout-artifacts";

// A report without the arm must fail loudly, or the wrong quantity gets published.

export class MissingOfficialOnlyArmError extends Error {
  constructor(season: number) {
    super(
      `publishEpaComparison: the report's season ${season} entry carries no officialOnly arm — refusing to ` +
        `publish a comparison against the wrong quantity (re-run scripts/epaVsStatbotics.ts to produce a report ` +
        `that carries it)`
    );
    this.name = "MissingOfficialOnlyArmError";
  }
}

export interface ComposeEpaComparisonOptions {
  readonly generation: string;
  readonly computedAt: string;
}

/** Pure: the caller reads the report file. */
export function composeEpaComparisonArtifact(report: EpaVsStatboticsReport, options: ComposeEpaComparisonOptions): EpaComparisonArtifact {
  for (const entry of report.seasonEntries) {
    if (!entry.officialOnly) {
      throw new MissingOfficialOnlyArmError(entry.season);
    }
  }

  // Agreement uses each team's rating as of its last official match, the number the site shows.
  // `minMatchesFiltered` is season final and nobody sees it.
  const agreement: EpaComparisonArtifact["agreement"] = report.seasonEntries.map((entry) => ({
    season: entry.season,
    basis: "last-official-match",
    joinedCount: entry.officialOnly.joinedCount,
    ordinaryLeastSquaresSlope: entry.officialOnly.ordinaryLeastSquaresSlope,
    pearson: entry.officialOnly.pearson,
    meanAbsoluteDifference: entry.officialOnly.meanAbsoluteDifference,
  }));

  // Head to head accuracy uses the offseason inclusive run, which is what the site runs.
  // Scoring still excludes offseason matches.
  const headToHead: EpaComparisonArtifact["headToHead"] = report.seasonEntries.map((entry) => ({
    season: entry.season,
    ourWinnerAccuracy: entry.winProbability.ourWinnerAccuracy,
    ourBrierScore: entry.winProbability.ourBrierScore,
    scoredCount: entry.winProbability.scoredCount,
    statboticsWinnerAccuracy: entry.winProbability.statboticsWinnerAccuracy,
    statboticsBrierScore: entry.winProbability.statboticsBrierScore,
    statboticsCapturedAt: entry.winProbability.statboticsCapturedAt,
    statboticsFetched: entry.winProbability.statboticsFetched,
  }));

  return EpaComparisonArtifactSchema.parse({
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: options.generation,
    computedAt: options.computedAt,
    measuredAt: report.measuredAt,
    epaVersion: report.epaVersion,
    minMatches: report.minMatches,
    agreement,
    headToHead,
  });
}

// I/O

function readReport(path: string): EpaVsStatboticsReport {
  return JSON.parse(readFileSync(path, "utf8")) as EpaVsStatboticsReport;
}

interface CliOptions {
  readonly reportPath: string;
  readonly bucket: string;
  readonly dryRun: boolean;
}

function parseOptions(argv: readonly string[]): CliOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      report: { type: "string" },
      bucket: { type: "string" },
      "dry-run": { type: "boolean" },
    },
  });

  if (values.report === undefined) {
    throw new Error("publishEpaComparison: --report <path> is required (the report JSON carrying the officialOnly arm)");
  }

  return {
    reportPath: values.report,
    bucket: values.bucket ?? DEFAULT_BUCKET,
    dryRun: values["dry-run"] === true,
  };
}

export async function run(options: CliOptions): Promise<void> {
  const report = readReport(options.reportPath);

  const generation = new Date().toISOString();
  const artifact = composeEpaComparisonArtifact(report, {
    generation,
    computedAt: generation,
  });

  const key = epaComparisonKey();
  const body = JSON.stringify(artifact);
  console.log(
    `publishEpaComparison: composed "${key}" (${body.length} bytes, epaVersion ${artifact.epaVersion}, ${artifact.agreement.length} agreement rows, ${artifact.headToHead.length} head-to-head rows)`
  );

  if (options.dryRun) {
    console.log("publishEpaComparison: --dry-run — nothing published.");
    return;
  }

  await putObject(options.bucket, key, body, { contentType: "application/json", cacheControl: "public, max-age=60" });
  console.log(`publishEpaComparison: published "${key}" to bucket "${options.bucket}"`);
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  await run(options);
}

// Run `main()` only as the entry point.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error("publishEpaComparison failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
