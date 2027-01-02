/**
 * Writes `digest-slice.json`, the committed test fixture for `level1Digest.test.ts` and
 * `sigmaScoutLayer.matchBand.test.ts`, so CI can replay the slice without a corpus.
 * The slice is the one recorded in the digest baseline, never a fresh "first N events" query,
 * since the corpus may have grown. Matches are written unchanged: any transform could break
 * the bitwise replay.
 *
 * Usage: `pnpm tsx packages/harness/fixtures/extract-digest-slice.ts [--baseline <path>]`
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import type { MatchResult } from "../../core/algorithms/types.js";
import { openCorpusReadOnly, selectMatchesChronological } from "../../ingest/db.js";

const CORPUS_PATH = "data/corpus.sqlite";
const DEFAULT_BASELINE_PATH = join("data", "baselines", "level1-digest-2026-09.json");
const OUTPUT_PATH = join("packages", "harness", "fixtures", "digest-slice.json");

/** The committed fixture's on-disk shape. */
export interface DigestSliceFixture {
  sliceSeason: number;
  sliceEventKeys: string[];
  extractedAt: string;
  corpusIdentity: string;
  matches: MatchResult[];
}

/** The slice fields this script reads from the committed digest baseline. */
interface RecordedSlice {
  sliceSeason: number;
  sliceEventKeys: string[];
}

function readRecordedSlice(baselinePath: string): RecordedSlice {
  const raw = JSON.parse(readFileSync(baselinePath, "utf8")) as Partial<RecordedSlice>;
  if (
    typeof raw.sliceSeason !== "number" ||
    !Array.isArray(raw.sliceEventKeys) ||
    raw.sliceEventKeys.some((key) => typeof key !== "string")
  ) {
    throw new Error(`extract-digest-slice: ${baselinePath} does not record a sliceSeason and sliceEventKeys`);
  }
  return { sliceSeason: raw.sliceSeason, sliceEventKeys: raw.sliceEventKeys };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { baseline: { type: "string" } } });
  const baselinePath = values.baseline ?? DEFAULT_BASELINE_PATH;
  const slice = readRecordedSlice(baselinePath);

  const db = openCorpusReadOnly(CORPUS_PATH);
  let matches: MatchResult[];
  try {
    matches = selectMatchesChronological(db, {
      year: slice.sliceSeason,
      excludeOffseason: true,
    }).filter((match) => slice.sliceEventKeys.includes(match.eventKey));
  } finally {
    db.close();
  }

  // Guard against a drifted corpus overwriting a fixture that still reproduces the digests.
  if (existsSync(OUTPUT_PATH)) {
    const committed = JSON.parse(readFileSync(OUTPUT_PATH, "utf8")) as DigestSliceFixture;
    if (matches.length !== committed.matches.length) {
      throw new Error(
        `extract-digest-slice: corpus now returns ${matches.length} matches for ${baselinePath}'s recorded slice ` +
          `(sliceEventKeys=${JSON.stringify(slice.sliceEventKeys)}), but the committed fixture holds ` +
          `${committed.matches.length} — the corpus has drifted since extraction (a replay, a re-ingest, or ` +
          `corruption). Investigate before extracting a fixture that could no longer reproduce the committed digest.`
      );
    }
  }

  const fixture: DigestSliceFixture = {
    sliceSeason: slice.sliceSeason,
    sliceEventKeys: [...slice.sliceEventKeys],
    extractedAt: new Date().toISOString(),
    corpusIdentity: CORPUS_PATH,
    matches,
  };

  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  const serialized = JSON.stringify(fixture, null, 2);
  writeFileSync(OUTPUT_PATH, serialized, "utf8");
  const kb = Buffer.byteLength(serialized, "utf8") / 1024;
  console.log(`Wrote ${OUTPUT_PATH}: ${matches.length} matches across ${slice.sliceEventKeys.length} events, ${kb.toFixed(1)} KB`);
}

// Importing this module must never run a corpus read or write the fixture.
const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error("extract-digest-slice failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
