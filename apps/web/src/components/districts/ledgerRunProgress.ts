import type { DistrictSimulationRunState } from "./useDistrictSimulationRun.js";

/**
 * Progress of a Locks tab's run, or `undefined` when nothing is pending. Only an
 * in flight run knows how far along it is; every other wait is indeterminate.
 */
export type LedgerRunProgress =
  | { readonly kind: "determinate"; readonly completed: number; readonly total: number }
  | { readonly kind: "indeterminate" };

export function ledgerRunProgress(input: {
  readonly artifactsLoading: boolean;
  readonly runPending: boolean;
  readonly runState: DistrictSimulationRunState;
}): LedgerRunProgress | undefined {
  const { artifactsLoading, runPending, runState } = input;
  if (!artifactsLoading && !runPending) return undefined;
  if (runState.status === "running" && runState.totalEvents > 0) {
    const total = runState.totalEvents;
    // Clamped so an over report cannot push the bar past its range.
    const completed = Math.min(Math.max(runState.completedEvents, 0), total);
    return { kind: "determinate", completed, total };
  }
  return { kind: "indeterminate" };
}
