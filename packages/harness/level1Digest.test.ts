/**
 * Level 1 output (`pRedWin`, `redScore`, `blueScore`) must be byte identical across the
 * ranking point layer, on a 2022 slice, for every published algorithm. The digest is taken
 * after `SigmaScoutLayer.foldPlayed`; a raw simulator stream could never show a leak.
 *
 * Uses the corpus when present, else the committed fixture, and checks they agree when both
 * exist. A digest mismatch is a finding about the code: never regenerate, relax or hand edit
 * the baseline to make this pass.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openCorpusReadOnly, selectMatchesChronological } from "./../corpus/db.js";
import type { MatchResult } from "../core/algorithms/types.js";
import { RP_RULE_MODULES } from "../core/rankingPoints/rules.js";
import { SigmaScoutLayer } from "./sigmaScoutLayer.js";
import { WalkForwardSimulator, type PredictionRecord } from "./replay.js";
import { computePredictionStreamDigest } from "./predictionStreamDigest.js";
import { resolvePublishAlgorithms } from "./publish.js";

const CORPUS_PATH = "data/corpus.sqlite";
const DIGEST_SLICE_FIXTURE_PATH = join("packages", "harness", "fixtures", "digest-slice.json");
const LEVEL1_BASELINE_PATH = join("data", "baselines", "level1-digest-2026-09.json");

/** The frozen baseline records name SPR by its old id. This alias resolves it without editing the record. */
const LEGACY_ALGORITHM_ID_ALIASES: Readonly<Record<string, string>> = { bpr: "spr" };

function resolveByBaselineId<T extends { readonly id: string }>(resolved: readonly T[], baselineAlgorithmId: string): T | undefined {
  return (
    resolved.find((a) => a.id === baselineAlgorithmId) ??
    resolved.find((a) => a.id === LEGACY_ALGORITHM_ID_ALIASES[baselineAlgorithmId])
  );
}

const CORPUS_AVAILABLE = existsSync(CORPUS_PATH);
const FIXTURE_AVAILABLE = existsSync(DIGEST_SLICE_FIXTURE_PATH);

interface DigestSliceFixture {
  sliceSeason: number;
  sliceEventKeys: string[];
  extractedAt: string;
  corpusIdentity: string;
  matches: MatchResult[];
}

interface Level1DigestBaseline {
  measuredAt: string;
  sliceSeason: number;
  sliceEventKeys: string[];
  sliceMatchCount: number;
  entries: { algorithmId: string; algorithmVersion: string; predictionStreamSha256: string }[];
}

function loadFixture(): DigestSliceFixture | undefined {
  if (!FIXTURE_AVAILABLE) return undefined;
  return JSON.parse(readFileSync(DIGEST_SLICE_FIXTURE_PATH, "utf8")) as DigestSliceFixture;
}

function loadBaseline(): Level1DigestBaseline {
  return JSON.parse(readFileSync(LEVEL1_BASELINE_PATH, "utf8")) as Level1DigestBaseline;
}

/** The baseline slice's matches, from corpus and/or fixture. */
function resolveSliceMatches(baseline: Level1DigestBaseline): { fromCorpus?: MatchResult[]; fromFixture?: MatchResult[] } {
  const result: { fromCorpus?: MatchResult[]; fromFixture?: MatchResult[] } = {};

  if (CORPUS_AVAILABLE) {
    const db = openCorpusReadOnly(CORPUS_PATH);
    try {
      result.fromCorpus = selectMatchesChronological(db, { year: baseline.sliceSeason, excludeOffseason: true }).filter((match) =>
        baseline.sliceEventKeys.includes(match.eventKey)
      );
    } finally {
      db.close();
    }
  }

  const fixture = loadFixture();
  if (
    fixture &&
    fixture.sliceSeason === baseline.sliceSeason &&
    fixture.sliceEventKeys.length === baseline.sliceEventKeys.length &&
    fixture.sliceEventKeys.every((key) => baseline.sliceEventKeys.includes(key))
  ) {
    result.fromFixture = fixture.matches;
  }

  return result;
}

describe("level-1 output byte-identity gate", () => {
  if (!CORPUS_AVAILABLE && !FIXTURE_AVAILABLE) {
    it.skip(`skipped: neither ${CORPUS_PATH} (run the ingest pipeline, pnpm ingest) nor ${DIGEST_SLICE_FIXTURE_PATH} (should be committed) was found`, () => {});
  } else if (!existsSync(LEVEL1_BASELINE_PATH)) {
    it.skip(`skipped: ${LEVEL1_BASELINE_PATH} does not exist yet`, () => {});
  } else {
    const baseline = loadBaseline();
    const { fromCorpus, fromFixture } = resolveSliceMatches(baseline);
    const stream = fromCorpus ?? fromFixture;

    if (!stream) {
      it.skip(
        `skipped: data/corpus.sqlite is absent and no committed fixture slice matches the baseline's recorded ` +
          `sliceSeason (${baseline.sliceSeason}) / sliceEventKeys (${JSON.stringify(baseline.sliceEventKeys)})`,
        () => {}
      );
    } else {
      it(`re-runs on the recorded ${baseline.sliceSeason} slice and reproduces the committed digest bitwise, for every published algorithm`, () => {
        expect(stream.length).toBe(baseline.sliceMatchCount);

        const ruleModule = RP_RULE_MODULES[baseline.sliceSeason];
        expect(ruleModule, `RP_RULE_MODULES must have a registered module for season ${baseline.sliceSeason}`).toBeDefined();

        const resolved = resolvePublishAlgorithms(undefined);

        let anyRpPmf = false;

        for (const entry of baseline.entries) {
          const algorithm = resolveByBaselineId(resolved, entry.algorithmId);
          expect(algorithm, `baseline entry "${entry.algorithmId}" is not among the currently resolved published algorithms`).toBeDefined();

          // Version first, so a version bump does not read as a leak.
          expect(
            algorithm!.version,
            `algorithm "${entry.algorithmId}" is now at version "${algorithm!.version}" but the committed baseline recorded ` +
              `"${entry.algorithmVersion}" — the baseline predates this promotion. Regenerate the baseline deliberately (never to ` +
              `silence a real leak) if this version bump is expected.`
          ).toBe(entry.algorithmVersion);

          const simulator = new WalkForwardSimulator(stream);
          const teams = Array.from(new Set(stream.flatMap((m) => [...m.redTeams, ...m.blueTeams])));
          const raw = simulator.run(algorithm!, teams);

          const layer = new SigmaScoutLayer(ruleModule!, algorithm!.id);
          const folded: PredictionRecord[] = raw.map((r) => layer.foldPlayed(r.match, r.prediction));
          if (folded.some((r) => r.prediction.redRpPmf !== undefined)) anyRpPmf = true;

          const recomputedDigest = computePredictionStreamDigest(folded);
          expect(
            recomputedDigest,
            `level-1 output digest mismatch for "${entry.algorithmId}" — pRedWin/redScore/blueScore changed on this bounded slice. ` +
              `The RP layer does not feed back into level 1, so this is a real cross-level leak, not a tolerance question.`
          ).toBe(entry.predictionStreamSha256);
        }

        // Not vacuous: the RP layer ran on this stream.
        expect(anyRpPmf, "no folded prediction across any algorithm carried a defined redRpPmf — the RP layer never ran on this slice").toBe(true);
      });
    }

    if (CORPUS_AVAILABLE && FIXTURE_AVAILABLE && stream && fromFixture) {
      it("corpus-derived and fixture-derived slice match lists are identical (fixture is not stale)", () => {
        expect(fromCorpus).toEqual(fromFixture);
      });
    }
  }
});

describe("the gate's failure mode, demonstrated rather than asserted (this task's acceptance criterion)", () => {
  if (!CORPUS_AVAILABLE && !FIXTURE_AVAILABLE) {
    it.skip(`skipped: neither ${CORPUS_PATH} nor ${DIGEST_SLICE_FIXTURE_PATH} was found`, () => {});
  } else if (!existsSync(LEVEL1_BASELINE_PATH)) {
    it.skip(`skipped: ${LEVEL1_BASELINE_PATH} does not exist yet`, () => {});
  } else {
    it("mutating a folded prediction's pRedWin makes the digest assertion FAIL; the unmutated recomputation still passes", () => {
      const baseline = loadBaseline();
      const { fromCorpus, fromFixture } = resolveSliceMatches(baseline);
      const stream = fromCorpus ?? fromFixture;
      if (!stream) return;

      const ruleModule = RP_RULE_MODULES[baseline.sliceSeason]!;
      const entry = baseline.entries[0]!;
      const algorithm = resolveByBaselineId(resolvePublishAlgorithms(undefined), entry.algorithmId)!;
      const teams = Array.from(new Set(stream.flatMap((m) => [...m.redTeams, ...m.blueTeams])));

      const simulator = new WalkForwardSimulator(stream);
      const raw = simulator.run(algorithm, teams);
      const layer = new SigmaScoutLayer(ruleModule, algorithm.id);
      const folded: PredictionRecord[] = raw.map((r) => layer.foldPlayed(r.match, r.prediction));

      // Observation 1: the real, unmutated recomputation passes.
      const realDigest = computePredictionStreamDigest(folded);
      expect(realDigest).toBe(entry.predictionStreamSha256);

      // Mutate one pRedWin to see the gate fail.
      const mutated: PredictionRecord[] = folded.map((r, i) =>
        i === 0 ? { ...r, prediction: { ...r.prediction, pRedWin: r.prediction.pRedWin === 0.999 ? 0.001 : 0.999 } } : r
      );
      const mutatedDigest = computePredictionStreamDigest(mutated);
      expect(mutatedDigest).not.toBe(entry.predictionStreamSha256);
    });
  }
});

/**
 * Stream digests hardcoded here on purpose, so this pin survives a legitimate re-freeze of
 * the baseline file: if level 2 leaks into level 1, it still fails. `epa` is not pinned,
 * since its level 1 model changes on its own; the main gate covers it.
 */
const FROZEN_AT_09_01_STREAM_SHA256 = {
  opr: "223a3e0da5a81edff384367e67da2805cda502237336914386853967f66ff324",
  // SPR's pin is SPR 12.0.0, which changed level 1 on purpose. A level 2 change must not move it.
  bpr: "9316a15fd0bf2451b60f6385de853e1a2e7be7d82addcb4ff897df4e742cc576",
} as const;

describe("the RP layer moved no level-1 output: the algorithms it did not touch never moved", () => {
  if (!CORPUS_AVAILABLE && !FIXTURE_AVAILABLE) {
    it.skip(`skipped: neither ${CORPUS_PATH} nor ${DIGEST_SLICE_FIXTURE_PATH} was found`, () => {});
  } else if (!existsSync(LEVEL1_BASELINE_PATH)) {
    it.skip(`skipped: ${LEVEL1_BASELINE_PATH} does not exist yet`, () => {});
  } else {
    it("opr and bpr reproduce the frozen digests, bitwise — independent of how many times the baseline file has since been re-frozen", () => {
      const baseline = loadBaseline();
      const { fromCorpus, fromFixture } = resolveSliceMatches(baseline);
      const stream = fromCorpus ?? fromFixture;
      if (!stream) return;

      const ruleModule = RP_RULE_MODULES[baseline.sliceSeason]!;
      const teams = Array.from(new Set(stream.flatMap((m) => [...m.redTeams, ...m.blueTeams])));

      for (const [algorithmId, frozenSha] of Object.entries(FROZEN_AT_09_01_STREAM_SHA256)) {
        const algorithm = resolveByBaselineId(resolvePublishAlgorithms(undefined), algorithmId);
        expect(algorithm, `${algorithmId} must still be a published algorithm`).toBeDefined();

        const simulator = new WalkForwardSimulator(stream);
        const raw = simulator.run(algorithm!, teams);
        const layer = new SigmaScoutLayer(ruleModule, algorithm!.id);
        const folded: PredictionRecord[] = raw.map((r) => layer.foldPlayed(r.match, r.prediction));

        expect(
          computePredictionStreamDigest(folded),
          `${algorithmId}'s level-1 prediction stream (pRedWin/redScore/blueScore) no longer reproduces the digest ` +
            `frozen at commit 47df877d. The RP layer has no code path back into level 1 — ` +
            `SigmaScoutLayer.foldPlayed ATTACHES level-2 fields to the prediction it is handed and never mutates ` +
            `those three — so this is a REAL CROSS-LEVEL LEAK, not a tolerance question and not a baseline to ` +
            `refresh. Do NOT update FROZEN_AT_09_01_STREAM_SHA256 to make this pass: that would delete the only ` +
            `evidence that the leak happened. Find the write path into level 1 instead.`
        ).toBe(frozenSha);
      }
    });

    it("the pin is live, not decorative: it is checked against algorithms that are still published and still in the baseline", () => {
      const baseline = loadBaseline();
      const resolved = resolvePublishAlgorithms(undefined);
      for (const algorithmId of Object.keys(FROZEN_AT_09_01_STREAM_SHA256)) {
        expect(
          resolveByBaselineId(resolved, algorithmId),
          `${algorithmId} left the published set — this pin needs re-deciding, not deleting`
        ).toBeDefined();
        expect(
          baseline.entries.some((e) => e.algorithmId === algorithmId),
          `${algorithmId} is no longer in the baseline file`
        ).toBe(true);
      }
    });
  }
});
