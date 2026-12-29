/**
 * The predicted cutoff: one value per tab, read by both the stat line and every
 * grand total dashed rule.
 *
 * Boundary rule: narrow the tab's own sorted teams with `pointsRaceSlots`, then
 * take the midpoint of the median totals of the last team In range and the first
 * team Out of range. It uses `pointsSlots`, not `lockSlots`: the reservation
 * only holds a slot back for the Locked test.
 *
 * Every In range median is at or above the cutoff and every Out of range median
 * at or below it, because `teams` arrives sorted by descending median, so rank
 * order is value order.
 *
 * While something is still open, a tab prints the simulated line instead
 * (`ledgerRangeState.ts`), with the chips cut at that same number.
 */
import { pointsRaceSlots, type QualifierSets } from "../../../../../packages/core/districts/locks.js";
import { pointPercentiles, type PointPercentiles } from "../../../../../packages/core/districts/pointSummary.js";

/** What the cutoff needs from one team's row. Structural, so both tiers' rows fit. */
export interface CutoffRankingTeam {
  readonly teamKey: string;
  /** The median predicted grand total the tab sorts on. */
  readonly projection: number;
  readonly hasOpenCategory: boolean;
}

/** The two medians a cutoff was computed from. */
export interface CutoffBoundary {
  /** The last team In range. */
  readonly above: number;
  /** The first team Out of range. */
  readonly below: number;
}

/**
 * `capacityUnknown` means no capacity was published. `absent` means every pool
 * team is inside the slots, so there is no first team outside.
 */
export type PredictedCutoff =
  | { readonly kind: "capacityUnknown" }
  | { readonly kind: "absent" }
  | {
      readonly kind: "predicted";
      readonly points: number;
      readonly boundary: CutoffBoundary;
      /** `boundary` is the midpoint rule; `simulated` is the median of the per run line. */
      readonly source: CutoffSource;
    }
  | { readonly kind: "final"; readonly points: number; readonly boundary: CutoffBoundary }
  /** The simulated line is still being computed. */
  | { readonly kind: "pending" }
  /** No simulated line can be drawn. */
  | { readonly kind: "unavailable"; readonly reason: ChampNoCallReason };

export type CutoffSource = "boundary" | "simulated";

/** Why no simulated line can be drawn. Each is terminal. */
export type ChampNoCallReason =
  /** No earlier season to estimate the DCMP from (2016). */
  | "noHistoryTable"
  /** A team in the field whose DCMP could not be priced. */
  | "unpricedDcmp"
  /** The district run is not coming and an open team has no field chance. */
  | "noFieldChance"
  /** `buildChampAdvancementChanceRun` refused. */
  | "runRefused"
  /** The champ run left a team out because its grand total could not be built. */
  | "teamsExcluded"
  /** The champ run returned no line (`cutoffByRun` absent). */
  | "noLine"
  /** The district run or the champ run failed in the Worker. */
  | "workerError";

/**
 * Whether the champ tab's simulated line shows its 10 to 90 range. The measured
 * coverage (`scripts/measureChampCutoff.ts`) is quoted on the Methodology page
 * (`districtLedgerContent.ts`); update that sentence if calibration changes it.
 * The District Locks range is always shown and does not read this flag.
 */
export const SHOW_SIMULATED_CHAMP_LIKELY_RANGE = true;

export interface PredictedCutoffOptions {
  /** The tab's own sorted rows, never re-sorted here. */
  readonly teams: readonly CutoffRankingTeam[];
  /** `dcmpSlots` or `cmpSlots`. `null` when unpublished. */
  readonly capacity: number | null;
  /** The qualifier sets the verdicts were computed with. */
  readonly qualifiers: QualifierSets;
  /** Passed to `pointsRaceSlots`; the cutoff itself does not use it. */
  readonly reservedSlots: number;
}

/**
 * The midpoint as a whole number, clamped into the pair so rounding keeps the
 * line between the two teams whenever a whole number fits there.
 */
function midpointOf(above: number, below: number): number {
  const rounded = Math.round((above + below) / 2);
  const lowest = Math.ceil(below);
  const highest = Math.floor(above);
  if (lowest > highest) return rounded;
  return Math.min(Math.max(rounded, lowest), highest);
}

/** The cutoff at one position, on one tab. Never changes a verdict. */
export function predictedCutoff(options: PredictedCutoffOptions): PredictedCutoff {
  const { teams, capacity, qualifiers, reservedSlots } = options;
  if (capacity === null) return { kind: "capacityUnknown" };

  const narrowing = pointsRaceSlots(
    teams.map((team) => team.teamKey),
    capacity,
    qualifiers,
    reservedSlots
  );
  const poolKeys = new Set(narrowing.poolKeys);
  // The tab's own order, filtered. Never a second sort.
  const pool = teams.filter((team) => poolKeys.has(team.teamKey));
  const slots = narrowing.pointsSlots;

  if (slots <= 0) return { kind: "absent" };
  if (pool.length <= slots) return { kind: "absent" };

  const above = pool[slots - 1]!.projection;
  const below = pool[slots]!.projection;
  const points = midpointOf(above, below);
  const boundary: CutoffBoundary = { above, below };
  const settled = pool.every((team) => !team.hasOpenCategory);
  return settled ? { kind: "final", points, boundary } : { kind: "predicted", points, boundary, source: "boundary" };
}

/** The 10th and 90th percentiles of the simulated line across runs. */
export interface SimulatedCutoffRange {
  readonly p10: number;
  readonly p90: number;
}

/**
 * The likely range from the per run line. The values are counted into a histogram
 * indexed by point value so it uses the same `pointPercentiles` as every blue
 * cell. `undefined` for a missing or empty array, or a `draws` that does not
 * match its length.
 */
export function simulatedCutoffRange(
  cutoffByRun: ArrayLike<number> | undefined,
  draws: number
): SimulatedCutoffRange | undefined {
  const percentiles = runCutoffPercentiles(cutoffByRun, draws);
  return percentiles === undefined ? undefined : { p10: percentiles.p10, p90: percentiles.p90 };
}

function runCutoffPercentiles(cutoffByRun: ArrayLike<number> | undefined, draws: number): PointPercentiles | undefined {
  if (cutoffByRun === undefined) return undefined;
  if (cutoffByRun.length === 0) return undefined;
  if (!Number.isFinite(draws) || draws <= 0) return undefined;
  if (cutoffByRun.length !== draws) return undefined;

  let maxValue = 0;
  for (let i = 0; i < cutoffByRun.length; i++) {
    const value = cutoffByRun[i]!;
    if (!Number.isFinite(value)) return undefined;
    if (value > maxValue) maxValue = value;
  }

  const histogram = new Float64Array(Math.max(0, Math.round(maxValue)) + 1);
  for (let i = 0; i < cutoffByRun.length; i++) {
    const index = Math.max(0, Math.round(cutoffByRun[i]!));
    histogram[index] = histogram[index]! + 1;
  }

  return pointPercentiles(histogram, draws);
}

/** The median of the per run line and its 10 to 90 range. */
export interface SimulatedLine {
  readonly points: number;
  readonly likely: SimulatedCutoffRange;
}

/**
 * The simulated line. One call yields the figure and its range, so the figure
 * cannot fall outside the range.
 */
export function simulatedLine(cutoffByRun: ArrayLike<number> | undefined, draws: number): SimulatedLine | undefined {
  if (cutoffByRun === undefined || cutoffByRun.length !== draws) return undefined;
  // A NaN marks a run with no line (winners and award teams took every slot).
  // The line is read only over runs that have one.
  const withALine: number[] = [];
  for (let i = 0; i < cutoffByRun.length; i++) {
    const value = cutoffByRun[i]!;
    if (Number.isNaN(value)) continue;
    withALine.push(value);
  }
  const percentiles = runCutoffPercentiles(withALine, withALine.length);
  if (percentiles === undefined) return undefined;
  return { points: Math.round(percentiles.p50), likely: { p10: percentiles.p10, p90: percentiles.p90 } };
}

/** What both the stat line and the dashed rules render, so they cannot disagree. */
export interface LedgerCutoffView {
  readonly cutoff: PredictedCutoff;
  /** Set only for a `predicted` cutoff with a range to show. */
  readonly likely: SimulatedCutoffRange | undefined;
  /**
   * A settled champ cutoff built from district points alone. Never set while the
   * simulated line is in use: no district only number may print there.
   */
  readonly districtOnly: boolean;
}
