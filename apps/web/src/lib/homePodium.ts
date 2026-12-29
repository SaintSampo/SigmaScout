/**
 * Pooled winner accuracy for the home podium: total correct calls over total
 * scored matches (not a mean of means), from `combined` slices. The artifact
 * has no season of its own, so the caller passes it and each slice is checked.
 */
import type { CompareArtifact } from "../../../../packages/harness/pageArtifacts.js";
import { PUBLISHED_ALGORITHM_IDS, type PublishedAlgorithmId } from "../../../../packages/harness/publishedAlgorithms.js";

/** The three most recent full seasons. */
export const PODIUM_SEASONS: readonly number[] = [2024, 2025, 2026];

export interface PodiumEntry {
  readonly algorithmId: PublishedAlgorithmId;
    /** 0 to 1. */
  readonly accuracy: number;
  readonly scoredCount: number;
}

export interface SeasonedCompareArtifact {
  readonly season: number;
  readonly artifact: CompareArtifact;
}

/** Sorted best first. Throws on a missing slice rather than show a wrong podium. */
export function pooledAccuracyPodium(seasonedArtifacts: readonly SeasonedCompareArtifact[]): PodiumEntry[] {
  const entries = PUBLISHED_ALGORITHM_IDS.map((algorithmId) => {
    let correct = 0;
    let scored = 0;
    for (const { season, artifact } of seasonedArtifacts) {
      const slice = artifact.slices.find((s) => s.algorithmId === algorithmId && s.compLevelView === "combined" && s.season === season);
      if (slice === undefined) throw new Error(`pooledAccuracyPodium: no combined ${season} slice for ${algorithmId}`);
      if (slice.winnerAccuracy === null) continue;
      correct += slice.winnerAccuracy * slice.scoredCount;
      scored += slice.scoredCount;
    }
    if (scored === 0) throw new Error(`pooledAccuracyPodium: zero scored matches for ${algorithmId}`);
    return { algorithmId, accuracy: correct / scored, scoredCount: scored };
  });
  return entries.sort((a, b) => b.accuracy - a.accuracy);
}
