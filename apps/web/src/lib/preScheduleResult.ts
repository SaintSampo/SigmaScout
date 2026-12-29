import type { SimResult } from "../../../../packages/core/algorithms/simulation/rankSimulation.js";
import type { PublishedPreScheduleArtifact } from "../../../../packages/harness/pageArtifacts.js";

/**
 * Unpacks a published pre-schedule result into the `SimResult` shape the Web
 * Worker returns, so both paths share one row builder. The artifact schema
 * already checks histogram counts and sums, so do not check them again here.
 */
export function decodePreScheduleResult(artifact: PublishedPreScheduleArtifact): SimResult {
  const rankHistograms = new Map<string, Int32Array>();
  // Roster order is the index: `histograms[i]` belongs to `roster[i]`.
  artifact.roster.forEach((teamKey, index) => {
    rankHistograms.set(teamKey, Int32Array.from(artifact.baked.histograms[index]!));
  });
  return { rankHistograms, draws: artifact.baked.draws };
}
