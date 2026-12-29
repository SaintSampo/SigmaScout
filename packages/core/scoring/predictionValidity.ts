/**
 * Enforces `pRedWin` in [0, 1] where `predict()` returns, so a bad value is
 * caught before a sidecar is written and can be traced to its match. The
 * harness quarantines and counts it (`aggregateScores`); it does not abort the
 * run.
 */
/** True iff finite and in [0, 1]. */
export function isValidPRedWin(pRedWin: number): boolean {
  return Number.isFinite(pRedWin) && pRedWin >= 0 && pRedWin <= 1;
}

/** Throws unless valid, naming the value and `context`. */
export function assertValidPRedWin(pRedWin: number, context: string): void {
  if (!isValidPRedWin(pRedWin)) {
    throw new Error(
      `pRedWin ${pRedWin} is not a valid win probability (${context}) — must be finite and within the closed interval [0, 1]; refusing to publish this prediction`
    );
  }
}
