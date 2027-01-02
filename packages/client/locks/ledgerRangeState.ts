/**
 * The one range state both Locks tabs read. The chips, the filter counts, the
 * stat line and every grand total dashed rule all come from it. Never derive one
 * of them a second way, or the page prints two different quantities side by side.
 * Pure: no React, no Worker type.
 */
import type { DistrictLedgerShownCounts, DistrictLedgerShownState } from "./districtFieldOverlay.js";
import {
  simulatedLine,
  type ChampNoCallReason,
  type LedgerCutoffView,
  type PredictedCutoff,
  type SimulatedCutoffRange,
} from "./predictedCutoff.js";

/**
 * - `settled`: the tab's own boundary rule stands and this state changes nothing.
 * - `pending`: something the line needs is still computing.
 * - `simulated`: the run is complete, left no team out and returned a line.
 * - `noCall`: a terminal refusal, with its reason.
 *
 * Every transient condition maps to `pending`, never `noCall`.
 */
export type LedgerRangeState =
  | { readonly kind: "settled" }
  | { readonly kind: "pending" }
  | { readonly kind: "simulated"; readonly points: number; readonly likely: SimulatedCutoffRange }
  | { readonly kind: "noCall"; readonly reason: ChampNoCallReason };

/** What a contending team's chip shows while there is no simulated line. */
export type LedgerRangeCall = "pending" | "noCall";

/** A Worker run as the range state sees it. */
export interface LedgerRangeRunInput {
  /** Whether the builder returned a run to post. */
  readonly built: boolean;
  readonly status: "idle" | "running" | "complete" | "error";
  /** For `complete`: whether the result's signature is the current run's. A stale result is still pending. */
  readonly current?: boolean;
}

/** The run the line is read from. */
export interface LedgerRangeLineRunInput extends LedgerRangeRunInput {
  readonly excludedTeams?: readonly string[];
  readonly cutoffByRun?: ArrayLike<number>;
  readonly draws?: number;
}

/** The state a line run alone decides. The order of the checks matters. */
export function rangeStateFromRun(run: LedgerRangeLineRunInput): LedgerRangeState {
  if (!run.built) return { kind: "noCall", reason: "runRefused" };
  if (run.status === "error") return { kind: "noCall", reason: "workerError" };
  if (run.status !== "complete" || run.current === false) return { kind: "pending" };
  if ((run.excludedTeams?.length ?? 0) > 0) return { kind: "noCall", reason: "teamsExcluded" };
  const line = run.draws === undefined ? undefined : simulatedLine(run.cutoffByRun, run.draws);
  if (line === undefined) return { kind: "noCall", reason: "noLine" };
  return { kind: "simulated", points: line.points, likely: line.likely };
}

export interface DistrictRangeStateInputs {
  /** The kind of `predictedCutoff` at this position. */
  readonly boundaryKind: PredictedCutoff["kind"];
  /** The per event run's signature, `null` while it is in flight. */
  readonly perEventRunSignature: string | null;
  /** The per event run failed in the Worker. Terminal, never `pending` forever. */
  readonly perEventRunFailed?: boolean;
  /** The district advancement chance run. */
  readonly run: LedgerRangeLineRunInput;
}

/**
 * The District Locks tab's range state.
 *
 * A run that landed but left a team out is `settled`, not `noCall`: its line is
 * ranked over a smaller field, so the boundary midpoint stands and every other
 * team's chance still prints. A failed or unbuilt run is `noCall`. Never build a
 * headline from fallback projections: it can print a cutoff of zero with every
 * team In range.
 *
 * The simulated line only ever replaces the boundary rule's `predicted` arm.
 *
 * "Not built" reads as `teamsExcluded` because, with a predicted boundary and a
 * landed per event run, `prepareChanceRanking` can only refuse when teams' grand
 * totals could not be built.
 */
export function districtRangeState(inputs: DistrictRangeStateInputs): LedgerRangeState {
  if (inputs.boundaryKind !== "predicted") return { kind: "settled" };
  if (inputs.perEventRunFailed === true) return { kind: "noCall", reason: "workerError" };
  if (inputs.perEventRunSignature === null) return { kind: "pending" };

  const { run } = inputs;
  if (!run.built) return { kind: "noCall", reason: "teamsExcluded" };
  // The excluded team fallback, only for a run that landed for the current inputs.
  const landed = run.status === "complete" && run.current !== false;
  if (landed && (run.excludedTeams?.length ?? 0) > 0) return { kind: "settled" };
  return rangeStateFromRun(run);
}

/** The least a team's status result must carry. `rangeCall` is optional so results with and without it both fit. */
export interface RangeCallableStatusResult {
  readonly status: DistrictLedgerShownState;
  readonly rangeCall?: LedgerRangeCall;
}

/** The least a status model must carry. Structural, so both tiers' models fit with no adapter. */
export interface RangeCallableStatusModel<Result extends RangeCallableStatusResult> {
  readonly byTeam: ReadonlyMap<string, Result>;
  readonly counts: DistrictLedgerShownCounts;
}

/** The team fields the chips and the cutoff view read. */
export interface RangeCallableTeam {
  readonly teamKey: string;
  readonly projection: number;
}

/** One team's displayed status. `rangeCall` is set only when the In range or Out of range call is withheld. */
export type LedgerDisplayStatusResult<Result extends RangeCallableStatusResult> = Result & { readonly rangeCall?: LedgerRangeCall };

/** The fields the range state decides. */
export interface LedgerDisplayFields<Result extends RangeCallableStatusResult> {
  readonly byTeam: ReadonlyMap<string, LedgerDisplayStatusResult<Result>>;
  readonly counts: DistrictLedgerShownCounts;
  /** Set while the In range and Out of range calls are withheld: their filter chips print an em dash. */
  readonly withheld: LedgerRangeCall | undefined;
  /** Set for the `noCall` arm only. */
  readonly noCallReason: ChampNoCallReason | undefined;
}

/** The statuses the chips render. */
export type LedgerDisplayStatusModel<Model, Result extends RangeCallableStatusResult> = Omit<Model, "byTeam" | "counts"> & LedgerDisplayFields<Result>;

function rangeCalledFields<Result extends RangeCallableStatusResult>(
  verdicts: ReadonlyMap<string, Result>,
  verdictCounts: DistrictLedgerShownCounts,
  teams: readonly RangeCallableTeam[],
  state: LedgerRangeState
): LedgerDisplayFields<Result> {
  if (state.kind === "settled") return { byTeam: verdicts, counts: verdictCounts, withheld: undefined, noCallReason: undefined };
  const projectionByTeam = new Map(teams.map((team) => [team.teamKey, team.projection] as const));
  const byTeam = new Map<string, LedgerDisplayStatusResult<Result>>();
  const counts: { -readonly [Key in keyof DistrictLedgerShownCounts]: DistrictLedgerShownCounts[Key] } = { ...verdictCounts, inRange: 0, outOfRange: 0 };
  for (const [teamKey, result] of verdicts) {
    if (result.status !== "inRange" && result.status !== "outOfRange") {
      byTeam.set(teamKey, result);
      continue;
    }
    if (state.kind === "simulated") {
      const projection = projectionByTeam.get(teamKey);
      const status = projection !== undefined && projection >= state.points ? "inRange" : "outOfRange";
      counts[status] += 1;
      byTeam.set(teamKey, { ...result, status });
      continue;
    }
    byTeam.set(teamKey, { ...result, status: "capacityUnknown", rangeCall: state.kind });
  }
  return {
    byTeam,
    counts,
    withheld: state.kind === "simulated" ? undefined : state.kind,
    noCallReason: state.kind === "noCall" ? state.reason : undefined,
  };
}

/**
 * Applies the range state to the chips. Only In range and Out of range teams can
 * change. In `pending` and `noCall` their call is withheld: the team is carried
 * as `capacityUnknown` (no chip call, no chance line, visible under every
 * filter) with `rangeCall` naming why.
 */
export function applyLedgerRangeState<Result extends RangeCallableStatusResult, Model extends RangeCallableStatusModel<Result>>(
  statuses: Model & RangeCallableStatusModel<Result>,
  teams: readonly RangeCallableTeam[],
  state: LedgerRangeState
): LedgerDisplayStatusModel<Model & RangeCallableStatusModel<Result>, Result> {
  const { byTeam, counts, ...verdictFields } = statuses;
  return { ...verdictFields, ...rangeCalledFields<Result>(byTeam, counts, teams, state) };
}

export interface LedgerCutoffViewOptions {
  /** The state the chips were cut with. */
  readonly state: LedgerRangeState;
  /** The tab's own sorted rows. */
  readonly teams: readonly RangeCallableTeam[];
  /** `applyLedgerRangeState`'s output for the same state. */
  readonly displayStatus: (teamKey: string) => string | undefined;
  /** The boundary view, built only for the `settled` arm. */
  readonly settledView: () => LedgerCutoffView;
  /** Whether the `simulated` arm carries its likely range. */
  readonly showLikelyRange: boolean;
}

/**
 * The cutoff view, from the same state the chips read. In the `simulated` arm
 * the boundary pair is the lowest In range median and the highest Out of range
 * median, with the line standing in for an empty side, so the line always sits
 * between the two groups.
 */
export function ledgerCutoffView(options: LedgerCutoffViewOptions): LedgerCutoffView {
  const { state } = options;
  if (state.kind === "settled") return options.settledView();
  if (state.kind === "pending") return { cutoff: { kind: "pending" }, likely: undefined, districtOnly: false };
  if (state.kind === "noCall") return { cutoff: { kind: "unavailable", reason: state.reason }, likely: undefined, districtOnly: false };
  let lowestIn = Number.POSITIVE_INFINITY;
  let highestOut = Number.NEGATIVE_INFINITY;
  for (const team of options.teams) {
    const status = options.displayStatus(team.teamKey);
    if (status === "inRange") lowestIn = Math.min(lowestIn, team.projection);
    else if (status === "outOfRange") highestOut = Math.max(highestOut, team.projection);
  }
  const boundary = {
    above: Number.isFinite(lowestIn) ? lowestIn : state.points,
    below: Number.isFinite(highestOut) ? highestOut : state.points,
  };
  return {
    cutoff: { kind: "predicted", points: state.points, boundary, source: "simulated" },
    likely: options.showLikelyRange ? state.likely : undefined,
    districtOnly: false,
  };
}
