/**
 * Message contract and job logic for the rank simulation Web Worker. No draw or rank math lives
 * here. Kept out of the worker entry so Vitest can call it (jsdom has no `Worker`).
 */
import { simulateRanks, mulberry32 } from "../../../../packages/core/algorithms/simulation/rankSimulation.js";
import type { SimMatchInput, SimTeamBaseline } from "../../../../packages/core/algorithms/simulation/rankSimulation.js";

/** The fixed draw count. */
export const SIMULATION_DRAWS = 1000;

/** Draws per progress message. `simulateRanks` has no progress callback, so the job calls it in chunks. */
export const PROGRESS_CHUNK_DRAWS = 50;

/** Ceiling on `draws`, to bound the visitor's own CPU. */
export const MAX_SIMULATION_DRAWS = 10000;

/** Ceiling on `matches.length`. The largest real event has about 135 qualification matches. */
export const MAX_SIMULATION_MATCHES = 500;

/**
 * Fixed so the same event and start match always give the same result, and any visible change
 * comes from the data.
 */
export const DEFAULT_SIMULATION_SEED = 20260830;

/** The `name` an invalid `SimulationRequest` payload's `error` message carries. */
export const INVALID_REQUEST_ERROR_NAME = "InvalidSimulationRequest";

/** One posted request. */
export interface SimulationRequest {
  readonly type: "run";
  readonly matches: readonly SimMatchInput[];
  readonly baselines: readonly SimTeamBaseline[];
  readonly draws: number;
  /** A number, not an rng: a function cannot cross `postMessage`. */
  readonly seed: number;
}

/** One progress update: cumulative draws completed so far. */
export interface SimulationProgressMessage {
  readonly type: "progress";
  readonly completedDraws: number;
  readonly totalDraws: number;
}

/** The terminal success message: the complete per-team rank-distribution histogram. */
export interface SimulationResultMessage {
  readonly type: "result";
  /** `teamKey` to draw counts (not probabilities), indexed `rank - 1`. */
  readonly rankHistograms: ReadonlyMap<string, Int32Array>;
  readonly draws: number;
  /**
   * The draw loop's own duration, for splitting compute from startup cost. Never show it to users:
   * they see the time measured on the main thread.
   */
  readonly computeMs: number;
  /** As-of runs only: rows with no ranking point distribution, left out, and how many rows ran. */
  readonly excludedMatchKeys?: readonly string[];
  readonly simulatedMatches?: number;
}

/** The terminal failure message. No stack, no serialized object. */
export interface SimulationErrorMessage {
  readonly type: "error";
  readonly name: string;
  readonly message: string;
}

export type SimulationOutboundMessage = SimulationProgressMessage | SimulationResultMessage | SimulationErrorMessage;

/**
 * Bounds cost and shape only. Pmf validity is checked at publish and by `simulateRanks`. A second
 * copy of the tolerance here would drift.
 */
export function isSimulationRequest(value: unknown): value is SimulationRequest {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "run") return false;
  if (!Array.isArray(candidate.matches)) return false;
  if (candidate.matches.length > MAX_SIMULATION_MATCHES) return false;
  if (!Array.isArray(candidate.baselines)) return false;
  if (candidate.baselines.length < 1) return false;
  if (typeof candidate.draws !== "number" || !Number.isInteger(candidate.draws)) return false;
  if (candidate.draws < 1 || candidate.draws > MAX_SIMULATION_DRAWS) return false;
  if (typeof candidate.seed !== "number" || !Number.isFinite(candidate.seed)) return false;
  return true;
}

/**
 * Runs one job: a `progress` message per chunk, then `result`. Any failure gives exactly one
 * `error` and no partial result.
 *
 * Chunking is exact: every draw uses the same number of rng values and counts add, so chunks that
 * share one rng give the same histograms as one call. Takes `unknown` so the untrusted input
 * boundary stays in this tested module.
 */
export function runSimulationJob(message: unknown, emit: (outbound: SimulationOutboundMessage) => void): void {
  if (!isSimulationRequest(message)) {
    emit({
      type: "error",
      name: INVALID_REQUEST_ERROR_NAME,
      message: "runSimulationJob: payload did not conform to SimulationRequest",
    });
    return;
  }

  const { matches, baselines, draws, seed } = message;

  try {
    const rng = mulberry32(seed);
    const start = performance.now();
    const accumulator = new Map<string, Int32Array>();
    let completedDraws = 0;

    while (completedDraws < draws) {
      const chunkSize = Math.min(PROGRESS_CHUNK_DRAWS, draws - completedDraws);
      const chunkResult = simulateRanks(matches, baselines, chunkSize, rng);

      for (const [teamKey, chunkHistogram] of chunkResult.rankHistograms) {
        let accumulated = accumulator.get(teamKey);
        if (accumulated === undefined) {
          accumulated = new Int32Array(chunkHistogram.length);
          accumulator.set(teamKey, accumulated);
        } else if (accumulated.length !== chunkHistogram.length) {
          throw new Error(
            `runSimulationJob: histogram length mismatch for team "${teamKey}" across chunks (${accumulated.length} vs ${chunkHistogram.length})`
          );
        }
        for (let i = 0; i < chunkHistogram.length; i++) {
          accumulated[i]! += chunkHistogram[i]!;
        }
      }

      completedDraws += chunkSize;
      emit({ type: "progress", completedDraws, totalDraws: draws });
    }

    const computeMs = performance.now() - start;
    emit({ type: "result", rankHistograms: accumulator, draws, computeMs });
  } catch (error) {
    emit({
      type: "error",
      name: error instanceof Error ? error.name : "Error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
