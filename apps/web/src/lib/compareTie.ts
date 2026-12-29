/**
 * Near tie rule for the Compare table. The two algorithms' standard errors are
 * treated as independent though they score the same matches: a deliberately
 * cautious shortcut, as the artifact lacks the disagreement count a paired test
 * needs. When the bound cannot be computed, no leader is bolded.
 */
import { PUBLISHED_ALGORITHM_IDS, type PublishedAlgorithmId } from "../../../../packages/harness/publishedAlgorithms.js";

export interface BrierCandidate {
  readonly algorithmId: PublishedAlgorithmId;
  readonly value: number | null;
}

export interface WinnerAccuracyCandidate {
  readonly algorithmId: PublishedAlgorithmId;
  readonly value: number | null;
  readonly scoredCount: number;
}

/** Used by both the cell and the tie test, so they cannot disagree. */
export function formatBrierDisplay(value: number): string {
  return value.toFixed(4);
}

export function formatWinnerAccuracyDisplay(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Not finite when `n` is 0; `isNearTie` handles that. */
export function naiveStandardError(p: number, n: number): number {
  return Math.sqrt((p * (1 - p)) / n);
}

export function combineStandardErrors(a: number, b: number): number {
  return Math.sqrt(a * a + b * b);
}

/** Strictly less: a gap equal to the bound is not a tie. A non finite bound counts as a tie. */
export function isNearTie(gap: number, combinedStandardError: number): boolean {
  if (!Number.isFinite(combinedStandardError)) return true;
  return gap < combinedStandardError;
}

function algorithmOrderIndex(id: PublishedAlgorithmId): number {
  return PUBLISHED_ALGORITHM_IDS.indexOf(id);
}

function sortByPublishedOrder(ids: readonly PublishedAlgorithmId[]): PublishedAlgorithmId[] {
  return [...ids].sort((a, b) => algorithmOrderIndex(a) - algorithmOrderIndex(b));
}

type LeaderPairResolution<T> =
  | { readonly kind: "empty" }
  | { readonly kind: "tied"; readonly ids: readonly PublishedAlgorithmId[] }
  | { readonly kind: "leader"; readonly leader: T; readonly runnerUp: T; readonly gap: number };

/**
 * Picks the top two, ordering equal values by published order. Fewer than two
 * finite values is "empty". Exactly equal values are all joint leaders.
 */
function resolveLeaderPair<T extends { readonly algorithmId: PublishedAlgorithmId; readonly value: number | null }>(
  candidates: readonly T[],
  direction: "ascending" | "descending",
): LeaderPairResolution<T & { readonly value: number }> {
  const finite = candidates.filter((c): c is T & { readonly value: number } => c.value !== null && Number.isFinite(c.value));
  if (finite.length < 2) return { kind: "empty" };

  const sign = direction === "ascending" ? 1 : -1;
  const sorted = [...finite].sort((a, b) => {
    const diff = sign * (a.value - b.value);
    if (diff !== 0) return diff;
    return algorithmOrderIndex(a.algorithmId) - algorithmOrderIndex(b.algorithmId);
  });

  const leader = sorted[0]!;
  const runnerUp = sorted[1]!;
  const gap = Math.abs(runnerUp.value - leader.value);

  if (gap === 0) {
    const tied = finite.filter((c) => c.value === leader.value).map((c) => c.algorithmId);
    return { kind: "tied", ids: sortByPublishedOrder(tied) };
  }

  return { kind: "leader", leader, runnerUp, gap };
}

/** Lower is better. A tie means the two print the same. */
export function resolveBrierLeaders(candidates: readonly BrierCandidate[]): readonly PublishedAlgorithmId[] {
  const resolution = resolveLeaderPair(candidates, "ascending");
  if (resolution.kind === "empty") return [];
  if (resolution.kind === "tied") return resolution.ids;
  const { leader, runnerUp } = resolution;
  if (formatBrierDisplay(leader.value) === formatBrierDisplay(runnerUp.value)) return [];
  return [leader.algorithmId];
}

/** Higher is better. The zero count check repeats `isNearTie`'s guard; keep both in agreement. */
export function resolveWinnerAccuracyLeaders(candidates: readonly WinnerAccuracyCandidate[]): readonly PublishedAlgorithmId[] {
  const resolution = resolveLeaderPair(candidates, "descending");
  if (resolution.kind === "empty") return [];
  if (resolution.kind === "tied") return resolution.ids;
  const { leader, runnerUp, gap } = resolution;
  if (leader.scoredCount === 0 || runnerUp.scoredCount === 0) return [];
  const combined = combineStandardErrors(
    naiveStandardError(leader.value, leader.scoredCount),
    naiveStandardError(runnerUp.value, runnerUp.scoredCount),
  );
  if (isNearTie(gap, combined)) return [];
  return [leader.algorithmId];
}
