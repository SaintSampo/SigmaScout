/**
 * The weighted pick draft every Locks simulation uses: a season's pick position
 * pmf. A season reads the table at or below it, which counts only earlier
 * drafts. A season older than every table gets none. Rerun
 * `scripts/buildPickPositionTables.ts` once a season's drafts are in the corpus.
 * Pure and browser safe.
 */

import { PICK_POSITION_COUNTS, type PickPositionCounts } from "./pickPositionTables.js";
import type { PickPositionPmf } from "./ledgerSimulation.js";

/** Raised when the table chosen for a season holds that season's own (or later) drafts. */
export class PickTableLeakError extends Error {
  constructor(season: number, tableSeason: number, seasonsTo: number) {
    super(
      `pickDraft: season ${String(season)} would read table ${String(tableSeason)}, ` +
        `which counts drafts through ${String(seasonsTo)}; a season may only read drafts before it`
    );
    this.name = "PickTableLeakError";
  }
}

const TABLE_SEASONS: readonly number[] = Object.keys(PICK_POSITION_COUNTS)
  .map(Number)
  .sort((a, b) => a - b);

/** The greatest table key at or below `season`, or `undefined`. */
export function pickPositionTableSeason(season: number): number | undefined {
  let chosen: number | undefined;
  for (const key of TABLE_SEASONS) {
    if (key <= season) chosen = key;
    else break;
  }
  return chosen;
}

/** Counts over total, as `scripts/buildPickPositionTables.ts` checks them. */
function roundPmf(counts: readonly number[]): readonly number[] {
  const total = counts.reduce((x, y) => x + y, 0);
  return Object.freeze(counts.map((count) => count / total));
}

const memo = new Map<number, PickPositionPmf>();

/** The season's pick position pmf, memoised and frozen, or `undefined`. */
export function pickPositionPmfForSeason(season: number): PickPositionPmf | undefined {
  const key = pickPositionTableSeason(season);
  if (key === undefined) return undefined;
  const table: PickPositionCounts = PICK_POSITION_COUNTS[key]!;
  if (table.seasonsTo >= season) throw new PickTableLeakError(season, key, table.seasonsTo);
  const cached = memo.get(key);
  if (cached !== undefined) return cached;
  const pmf: PickPositionPmf = Object.freeze({
    firstPick: roundPmf(table.firstPick),
    secondPick: roundPmf(table.secondPick),
  });
  memo.set(key, pmf);
  return pmf;
}
