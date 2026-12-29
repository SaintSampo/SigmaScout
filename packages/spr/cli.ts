/** Walk forward evaluation of the defaults over the design years (2016-2022). */
import { pathToFileURL } from "node:url";
import { loadMatches, type BprMatch } from "./data.js";
import { runEval, formatResult } from "./evaluate.js";
import { DEFAULTS, type BprParams } from "./model.js";

export const DESIGN_YEARS = new Set([2016, 2017, 2018, 2019, 2020, 2022]);
export const HOLDOUT_YEARS = new Set([2023, 2024, 2025, 2026]);
export const LAST_DESIGN_YEAR = 2022;

const CORPUS = "data/corpus.sqlite";

let cached: BprMatch[] | null = null;
export function matches(): BprMatch[] {
  if (cached === null) {
    const t = Date.now();
    cached = loadMatches(CORPUS);
    process.stderr.write(`[bpr] loaded ${cached.length} matches in ${Date.now() - t}ms\n`);
  }
  return cached;
}

export interface EvalExtra {
  qualsOnly?: boolean;
  useRawScore?: boolean;
  /** Called per scored match after predicting and before updating, for paired comparisons. Cannot affect either. */
  onScored?: (m: BprMatch, pRed: number) => void;
}

export function evalYears(
  params: BprParams,
  scoreYears: ReadonlySet<number>,
  stopAfterYear: number,
  extra: EvalExtra = {},
) {
  return runEval(matches(), params, { scoreYears, stopAfterYear, ...extra });
}

export function evalDesign(params: BprParams, extra: EvalExtra = {}) {
  return evalYears(params, DESIGN_YEARS, LAST_DESIGN_YEAR, extra);
}

function main(): void {
  const r = evalDesign(DEFAULTS);
  console.log(formatResult(r, "BPR defaults - DESIGN years (2016-2022)"));
}

// Run only when invoked directly, so importing this module does not run a full evaluation.
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main();
}
