/**
 * Offline equivalence test: drives `runTick` over a small fixture, one match per
 * tick, replays the same matches offline, and checks the prediction streams
 * agree for every published algorithm. It catches code changes;
 * `scripts/replayRig.ts` catches platform differences.
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runTick } from "../src/scheduled.js";
import { artifactKey } from "../../../packages/harness/pageArtifacts.js";
import { toLeakProofUpcoming } from "../../../packages/core/algorithms/leakProof.js";
import { roundMetric, roundProbability, roundTo, ROUNDING_RULE } from "../../../packages/harness/rounding.js";
import { SigmaScoutLayer } from "../../../packages/harness/sigmaScoutLayer.js";
import { usesSigmaScore } from "../../../packages/harness/sigmaScore.js";
import type { AlgorithmModule, MatchResult, Prediction } from "../../../packages/core/algorithms/types.js";
import { FakeD1Database } from "./support/fakeD1.js";
import { FakeR2Bucket } from "./support/fakeR2.js";
import { NOW_MS, SEASON, THREE_ALGORITHMS, makeTbaFetchStub, openWindow, tickEnv, tickManifests } from "./support/tickFixtures.js";
import { buildOfflineModule, talentOf, toMatchResult, toTbaMatch, type MatchFixture } from "./support/matchFixtures.js";

/**
 * `replay.ts` and `predictionStreamDigest.ts` import `better-sqlite3`, whose
 * types clash in the Worker's program, so the two functions needed are copied
 * here byte for byte.
 */
interface OfflinePredictionRecord {
  readonly match: MatchResult;
  readonly prediction: Prediction;
}

function runOfflineWalkForward(matches: readonly MatchResult[], algorithm: AlgorithmModule<any>, teams: readonly string[]): OfflinePredictionRecord[] {
  let state = algorithm.initState([...teams]);
  const predictions: OfflinePredictionRecord[] = [];
  for (const result of matches) {
    const prediction = algorithm.predict(state, toLeakProofUpcoming(result));
    predictions.push({ match: result, prediction });
    state = algorithm.update(state, result);
  }
  return predictions;
}

/** Copy of `computePredictionStreamDigest`. */
function computePredictionStreamDigestLocal(records: readonly OfflinePredictionRecord[]): string {
  const lines = records.map((r) => JSON.stringify([r.match.matchKey, r.prediction.pRedWin, r.prediction.redScore, r.prediction.blueScore]));
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** Separate from the prediction digest, which covers no Match Band. */
function computeBandStreamDigestLocal(rows: readonly { matchKey: string; red: number | undefined; blue: number | undefined }[]): string {
  return createHash("sha256").update(rows.map((r) => JSON.stringify([r.matchKey, r.red ?? null, r.blue ?? null])).join("\n")).digest("hex");
}

// One fixture, projected into both TBA and `MatchResult` shapes so they cannot drift.

const EVENT_KEY = "2026casj";
const NOW_SEC = Math.floor(NOW_MS / 1000);
const ALGORITHM_IDS = ["opr", "epa", "spr"] as const;

function qm(matchNumber: number, redTeams: readonly string[], blueTeams: readonly string[], redScore: number, blueScore: number, redDqs?: readonly string[]): MatchFixture {
  return { eventKey: EVENT_KEY, matchNumber, redTeams, blueTeams, redScore, blueScore, redDqs };
}

const MATCH_FIXTURES: readonly MatchFixture[] = [
  qm(1, ["frc1", "frc2", "frc3"], ["frc4", "frc5", "frc6"], 120, 95),
  qm(2, ["frc7", "frc8", "frc1"], ["frc2", "frc3", "frc4"], 88, 110),
  // Match 3 is a fully DQ'd zero score red alliance. It must not be last: a
  // prediction is made before its match folds, so only later matches see the
  // effect. Those DQ'd teams play again in matches 4 to 7.
  qm(3, ["frc2", "frc6", "frc8"], ["frc1", "frc3", "frc5"], 0, 118, ["frc2", "frc6", "frc8"]),
  qm(4, ["frc5", "frc6", "frc7"], ["frc8", "frc1", "frc2"], 140, 130),
  qm(5, ["frc3", "frc4", "frc5"], ["frc6", "frc7", "frc8"], 75, 100),
  qm(6, ["frc1", "frc4", "frc7"], ["frc2", "frc5", "frc8"], 160, 155),
  qm(7, ["frc3", "frc6", "frc8"], ["frc1", "frc5", "frc7"], 99, 101),
];

const ALL_TOUCHED_TEAMS = [...new Set(MATCH_FIXTURES.flatMap((m) => [...m.redTeams, ...m.blueTeams]))].sort();

// The stubbed fetch returns the matches revealed so far.
let revealedCount = 0;

function revealingTbaStub() {
  return makeTbaFetchStub(() => ({
    matches: MATCH_FIXTURES.slice(0, revealedCount).map((f) => toTbaMatch(f, NOW_SEC + f.matchNumber * 60)),
    etag: `etag-${revealedCount}`,
    eventType: 0,
    season: SEASON,
    alwaysFresh: true,
  }));
}


afterEach(() => {
  vi.unstubAllGlobals();
  revealedCount = 0;
});

describe("scheduled.replay — offline equivalence", () => {
  it(
    "drives runTick over a recorded fixture slice, one match per tick, and matches an independent offline WalkForwardSimulator replay's prediction-stream digest for opr/epa/spr",
    async () => {
      const r2 = new FakeR2Bucket();
      vi.stubGlobal("fetch", revealingTbaStub());
      // All three algorithms stay live so each one's equivalence is covered.
      const env = tickEnv(tickManifests([openWindow(EVENT_KEY)], THREE_ALGORITHMS), new FakeD1Database(), r2, "opr,epa,spr");

      // One tick per revealed match, each with its own `nowMs`.
      for (let i = 0; i < MATCH_FIXTURES.length; i++) {
        revealedCount = i + 1;
        const result = await runTick(env, { nowMs: NOW_MS + i * 60_000 });
        expect(result.eventsFailed).toBe(0);
        expect(result.eventsAdvanced).toBe(1);
      }

      const matchResults = MATCH_FIXTURES.map((f) => toMatchResult(f));

      for (const algorithmId of ALGORITHM_IDS) {
        const offlineModule = buildOfflineModule(algorithmId);
        const offlineRecords = runOfflineWalkForward(matchResults, offlineModule, [...ALL_TOUCHED_TEAMS]);
        const offlineRounded = offlineRecords.map((r) => ({
          match: r.match,
          prediction: { ...r.prediction, pRedWin: roundProbability(r.prediction.pRedWin), redScore: roundMetric(r.prediction.redScore), blueScore: roundMetric(r.prediction.blueScore) },
        }));
        const offlineDigest = computePredictionStreamDigestLocal(offlineRounded);

        const key = artifactKey({ page: "event", eventKey: EVENT_KEY, algorithmId, version: offlineModule.version });
        const publishedText = await r2.get(key);
        expect(publishedText, `no published event artifact found at ${key} for algorithm "${algorithmId}"`).not.toBeNull();
        const published = JSON.parse(await publishedText!.text()) as { matches: { matchKey: string; pRedWin: number; predictedRedScore: number; predictedBlueScore: number; redMatchBandVariance?: number; blueMatchBandVariance?: number }[] };
        expect(published.matches).toHaveLength(MATCH_FIXTURES.length);

        // The digest is order sensitive.
        const byKey = new Map(published.matches.map((m) => [m.matchKey, m]));
        const onlineOrdered = matchResults.map((m) => byKey.get(m.matchKey)!);
        const onlineDigestInput = onlineOrdered.map((row) => ({
          match: { matchKey: row.matchKey } as MatchResult,
          prediction: { winner: "red" as const, pRedWin: row.pRedWin, redScore: row.predictedRedScore, blueScore: row.predictedBlueScore },
        }));
        const onlineDigest = computePredictionStreamDigestLocal(onlineDigestInput);

        expect(onlineDigest, `algorithm "${algorithmId}": online (deployed-tick) and offline (WalkForwardSimulator) prediction-stream digests diverged`).toBe(offlineDigest);

        // The Match Band, built offline with the real `SigmaScoutLayer`. Talent
        // is applied after folding, as `publish.ts` does.
        const layer = new SigmaScoutLayer(undefined, algorithmId);
        let offlineState: unknown = offlineModule.initState([...ALL_TOUCHED_TEAMS]);
        // Sigma read after each `foldPlayed`. One match per tick makes this
        // equal to the Worker's end of tick read.
        const offlineSigmaByTeam = new Map<string, number[]>();
        const offlineBands = offlineRecords.map((r) => {
          offlineState = offlineModule.update(offlineState, r.match);
          const roster = [...r.match.redTeams, ...r.match.blueTeams];
          const enriched = layer.foldPlayed(r.match, r.prediction, talentOf(offlineModule, offlineState, roster));
          if (usesSigmaScore(algorithmId)) {
            for (const teamKey of roster) {
              const list = offlineSigmaByTeam.get(teamKey) ?? [];
              list.push(roundMetric(layer.sigmaFor(teamKey)!));
              offlineSigmaByTeam.set(teamKey, list);
            }
          }
          const red = enriched.matchBand?.red;
          const blue = enriched.matchBand?.blue;
          return {
            matchKey: r.match.matchKey,
            red: red === undefined ? undefined : roundTo(red, ROUNDING_RULE.variance),
            blue: blue === undefined ? undefined : roundTo(blue, ROUNDING_RULE.variance),
          };
        });
        const onlineBands = onlineOrdered.map((row) => ({ matchKey: row.matchKey, red: row.redMatchBandVariance, blue: row.blueMatchBandVariance }));

        const offlineBanded = offlineBands.filter((b) => b.red !== undefined || b.blue !== undefined).length;
        const onlineBanded = onlineBands.filter((b) => b.red !== undefined || b.blue !== undefined).length;
        if (usesSigmaScore(algorithmId)) {
          // Guard against passing with no band at all.
          expect(offlineBanded, `algorithm "${algorithmId}": the fixture produced no band at all, so the band digest below would be vacuous`).toBeGreaterThan(0);
        } else {
          // OPR and EPA publish no band.
          expect(offlineBanded, `algorithm "${algorithmId}": offline published a band for a non-Sigma algorithm`).toBe(0);
          expect(onlineBanded, `algorithm "${algorithmId}": the live tick published a band for a non-Sigma algorithm`).toBe(0);
        }
        expect(
          computeBandStreamDigestLocal(onlineBands),
          `algorithm "${algorithmId}": online (deployed-tick) and offline Match Band streams diverged`
        ).toBe(computeBandStreamDigestLocal(offlineBands));

        // The Sigma stream from the team artifact's `metricHistory` must equal
        // the offline one.
        const eventText = await r2.get(artifactKey({ page: "event", eventKey: EVENT_KEY, algorithmId, version: offlineModule.version }));
        expect(eventText, `algorithm "${algorithmId}": no event artifact was written`).not.toBeNull();

        const historyByTeam = new Map<string, { metrics: Record<string, { value: number } | undefined> }[]>();
        for (const teamKey of ALL_TOUCHED_TEAMS) {
          const teamArtifactKey = artifactKey({ page: "team", teamKey, year: SEASON, algorithmId, version: offlineModule.version });
          const teamText = await r2.get(teamArtifactKey);
          expect(teamText, `${teamArtifactKey} was not written by the live tick`).not.toBeNull();
          const parsed = JSON.parse(await teamText!.text()) as { metricHistory: { metrics: Record<string, { value: number } | undefined> }[] };
          historyByTeam.set(teamKey, parsed.metricHistory);
        }

        if (usesSigmaScore(algorithmId)) {
          let comparedRows = 0;
          for (const [teamKey, expectedSigmas] of offlineSigmaByTeam) {
            const actualSigmas = (historyByTeam.get(teamKey) ?? []).map((row) => row.metrics.sigma?.value);
            expect(actualSigmas, `algorithm "${algorithmId}" team "${teamKey}": live vs offline sigma stream diverged`).toEqual(expectedSigmas);
            comparedRows += actualSigmas.length;
          }
          // Non-vacuous, and EXACT: 7 matches x 6 roster teams per match.
          expect(comparedRows, `algorithm "${algorithmId}": expected exactly 42 compared sigma rows`).toBe(42);
        } else {
          // OPR/EPA: no metric-history row carries a sigma key at all.
          let checkedRows = 0;
          for (const teamKey of ALL_TOUCHED_TEAMS) {
            for (const row of historyByTeam.get(teamKey) ?? []) {
              expect(row.metrics, `algorithm "${algorithmId}" team "${teamKey}": no sigma key on a non-Sigma algorithm's row`).not.toHaveProperty("sigma");
              checkedRows++;
            }
          }
          expect(checkedRows, `algorithm "${algorithmId}": non-vacuous — metric-history rows were actually checked`).toBeGreaterThan(0);
        }
      }
    },
    60_000
  );
});
