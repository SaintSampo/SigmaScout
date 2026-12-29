/** Shared by algorithm and year changes. An invalid key falls back to Total; callers keep the direction. */
import { TOTAL_KEY } from "./metricKeys.js";

export function resolveSortKey(currentSort: string | undefined, validKeys: readonly string[]): string {
  if (currentSort !== undefined && validKeys.includes(currentSort)) {
    return currentSort;
  }
  return TOTAL_KEY;
}
