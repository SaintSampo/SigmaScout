import { useCallback, useMemo, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/StateViews";
import { Surface } from "@/components/kit/Surface";
import { StartMatchPicker, type StartSelection } from "./StartMatchPicker.js";
import { RunControl } from "./RunControl.js";
import { useSimulationRun } from "./useSimulationRun.js";
import { RankDistributionTable } from "./RankDistributionTable.js";
import { buildRankDistributionRows } from "./rankRows.js";
import { decodePreScheduleResult } from "../../lib/preScheduleResult.js";
import { buildQualRows, buildSimulationInputs, defaultStartMatchKey, type SimulationInputs } from "../../../../../packages/client/simulation/simulationInputs.js";
import { loadSimulationAsOf, usesSimulationAsOf } from "../../../../../packages/client/simulation/simulationAsOf.js";
import type { AsOfFetchers } from "../../../../../packages/client/locks/asOfRewind.js";
import type { EventArtifact, PublishedPreScheduleArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/**
 * The Simulation tab. It holds the selected start match, which both the run
 * handler and the rank table need. It must never build a Web Worker itself:
 * every tab stays mounted, so this renders on every event page view.
 * `useSimulationRun` builds one only when `start` is called.
 */
export interface SimulationTabProps {
  artifact: EventArtifact;
  algorithmId: string;
  season: number;
  /**
   * The event's pre-schedule sidecar, or `null` if none. The route fetches it,
   * because a query here would run on every event page load.
   */
  preSchedule?: PublishedPreScheduleArtifact | null;
  /**
   * True only while the sidecar query is really in flight. A disabled query
   * reports `pending` forever, so the route must gate it first.
   */
  preScheduleIsPending?: boolean;
  /**
   * With these, an SPR rewind start prices the remaining rows from the model as
   * it stood before the start match. Nothing is fetched until Run.
   */
  asOfFetchers?: AsOfFetchers;
}

/** The event has no published qual matches. */
export const SIMULATION_EMPTY_STATE_HEADING = "No qualification matches to simulate";
export const SIMULATION_EMPTY_STATE_BODY =
  "This event doesn't have a qualification schedule yet. Check back once matches are published.";

/** For a played event with no qual schedule (such as 2026cmptx), where "yet" would be wrong. */
export const SIMULATION_EMPTY_STATE_PLAYED_BODY = "This event had no qualification matches, so there is no qualification tournament to simulate.";

/**
 * Qual matches exist but none has ranking point odds. Do not name an algorithm or
 * the dropdown here, and do not give a cause: it cannot be known for one event.
 */
export const SIMULATION_UNAVAILABLE_HEADING = "Rank simulation isn't available for this event";
export const SIMULATION_UNAVAILABLE_BODY =
  "This event's matches have no ranking point odds, and the simulation needs them. Not every rating has them.";

/** Shown before there is any simulation output. */
export const SIMULATION_PRE_RUN_BODY = "Pick a match to start from, then update the simulation to see likely ranks.";

export const SIMULATION_START_HEADING = "Start from";

/** The stack's testid. */
export const SIMULATION_STACK_TESTID = "simulation-stack";

export const SIMULATION_PRE_RUN_TESTID = "simulation-pre-run";

/** The picker's max height, so the skeleton matches its footprint. */
export const SIMULATION_SKELETON_PICKER_HEIGHT_PX = 320;

/**
 * Whether any qual row has both `redRpPmf` and `blueRpPmf`. Gaps in single rows
 * are handled by `simulationInputs.ts`, so do not make this stricter.
 *
 * Pmfs are missing for a season with no RP rules, an event type with no tier and
 * an algorithm that prices no ranking points (OPR). The publisher then leaves the
 * keys out rather than writing zeros.
 */
export function hasSimulatableRankInputs(artifact: EventArtifact): boolean {
  const hasBothPmfs = (row: { compLevel: string; redRpPmf?: readonly number[]; blueRpPmf?: readonly number[] }): boolean =>
    row.compLevel === "qm" && (row.redRpPmf?.length ?? 0) > 0 && (row.blueRpPmf?.length ?? 0) > 0;

  return artifact.matches.some(hasBothPmfs) || artifact.upcoming.some(hasBothPmfs);
}

/** Pending state with the stack's footprint. It asserts nothing about the data. */
export function SimulationTabSkeleton() {
  return (
    <div data-testid={SIMULATION_STACK_TESTID} className="flex flex-col gap-[var(--spacing-lg)]">
      <Skeleton className="w-full" style={{ height: `${SIMULATION_SKELETON_PICKER_HEIGHT_PX}px` }} />
      <Skeleton className="h-8 w-40" />
    </div>
  );
}

/**
 * Order matters: no qual matches first (it also has no pmfs and this message is
 * more accurate), then no pmfs, then the stack. Before a run the stack shows a
 * plain paragraph, not `EmptyState`, so the picker stays in place.
 */
export function SimulationTab({ artifact, algorithmId, season, preSchedule = null, preScheduleIsPending = false, asOfFetchers }: SimulationTabProps) {
  const qualRows = useMemo(() => buildQualRows(artifact), [artifact]);
  const hasPreSchedule = preSchedule !== null;

  // The reader's own choice; `null` until they make one.
  const [selection, setSelection] = useState<StartSelection | null>(null);

  // The unchosen default follows the artifact, so during a live event a later run
  // starts from the first unplayed match. The reader's choice is never moved.
  const defaultMatchKey = useMemo<string | null>(() => defaultStartMatchKey(qualRows), [qualRows]);

  // A sidecar outranks the default match. Derived at render, not in a lazy
  // initializer, because the sidecar lands after the first render.
  const effectiveSelection: StartSelection | null = useMemo(() => {
    if (selection !== null) return selection;
    if (hasPreSchedule) return { kind: "preSchedule" };
    return defaultMatchKey !== null ? { kind: "match", matchKey: defaultMatchKey } : null;
  }, [selection, hasPreSchedule, defaultMatchKey]);

  // A selected key that is gone resolves to no selection, but the state is kept
  // so a live refetch cannot throw away the reader's choice.
  const resolvedSelection: StartSelection | null =
    effectiveSelection === null
      ? null
      : effectiveSelection.kind === "preSchedule"
        ? hasPreSchedule
          ? effectiveSelection
          : null
        : qualRows.some((row) => row.matchKey === effectiveSelection.matchKey)
          ? effectiveSelection
          : null;

  const isPreScheduleSelected = resolvedSelection?.kind === "preSchedule";
  const resolvedMatchKey = resolvedSelection?.kind === "match" ? resolvedSelection.matchKey : null;

  const simulationInputs = useMemo(
    () => (resolvedMatchKey !== null ? buildSimulationInputs(artifact, resolvedMatchKey) : null),
    [artifact, resolvedMatchKey]
  );

  const startMatchNumber = useMemo(() => {
    const selectedRow = resolvedMatchKey !== null ? qualRows.find((row) => row.matchKey === resolvedMatchKey) : undefined;
    return selectedRow ? selectedRow.matchNumber : null;
  }, [qualRows, resolvedMatchKey]);

  // Checked at render. It misses a pmf that changes under the same match count and
  // algorithm version.
  const simulationSignature = useMemo(() => {
    const remainingCount = simulationInputs?.remainingMatches.length ?? 0;
    const baselineCount = simulationInputs?.baselines.length ?? 0;
    // The pre-schedule stop needs its own token, or a result could show as
    // current under the other selection.
    const selectionToken = isPreScheduleSelected ? "pre-schedule" : (resolvedMatchKey ?? "none");
    return `${artifact.algorithmVersion}|${selectionToken}|${remainingCount}|${baselineCount}`;
  }, [artifact.algorithmVersion, isPreScheduleSelected, resolvedMatchKey, simulationInputs]);

  const { state: runState, start: startRun } = useSimulationRun();

  const isResultCurrent = runState.status === "complete" && runState.signature === simulationSignature;
  const isRunning = runState.status === "running";
  // Pressable on the pre-schedule stop, where it does nothing: a disabled button
  // would read as broken.
  const canRun = simulationInputs !== null || isPreScheduleSelected;

  // Only for a current result.
  const rankResult = useMemo(() => {
    // Baked result: unpacking only, no Worker. It outranks any run state.
    if (isPreScheduleSelected && preSchedule !== null) {
      const decoded = decodePreScheduleResult(preSchedule);
      return { rows: buildRankDistributionRows(decoded, artifact.teams), teamCount: decoded.rankHistograms.size };
    }
    if (runState.status !== "complete" || !isResultCurrent) return null;
    return { rows: buildRankDistributionRows(runState.result, artifact.teams), teamCount: runState.teamCount };
  }, [isPreScheduleSelected, preSchedule, runState, isResultCurrent, artifact.teams]);

  const handleRun = useCallback((): void => {
    // The baked result is already on screen.
    if (isPreScheduleSelected) return;
    if (simulationInputs === null || resolvedMatchKey === null) return;
    // Commit the selection. A derived one would change if the sidecar landed mid
    // run, swapping the table under a running simulation.
    setSelection({ kind: "match", matchKey: resolvedMatchKey });
    // Keyed on the artifact's own algorithm, whose generation keys the as-of objects.
    const startMatchKey = resolvedMatchKey;
    const loadAsOf =
      asOfFetchers !== undefined && usesSimulationAsOf(artifact.algorithmId, simulationInputs.isRewindStart)
        ? async () => {
            const plan = await loadSimulationAsOf({ artifact, startMatchKey }, asOfFetchers);
            return plan.status === "ready" ? { block: plan.block, baselines: plan.baselines, incompleteBaselineTeamKeys: plan.incompleteBaselineTeamKeys } : null;
          }
        : undefined;
    startRun({
      matches: simulationInputs.remainingMatches,
      baselines: simulationInputs.baselines,
      signature: simulationSignature,
      ...(loadAsOf !== undefined ? { loadAsOf } : {}),
    });
  }, [isPreScheduleSelected, resolvedMatchKey, simulationInputs, simulationSignature, startRun, asOfFetchers, artifact]);

  // An as-of run prices its own rows, so its scope line counts its own gaps.
  const scopeInputs: SimulationInputs | null = useMemo(() => {
    if (simulationInputs === null || runState.status !== "complete" || !isResultCurrent || runState.source !== "asOf") return simulationInputs;
    return {
      ...simulationInputs,
      excludedMatchKeys: runState.excludedMatchKeys ?? [],
      incompleteBaselineTeamKeys: runState.incompleteBaselineTeamKeys ?? [],
    };
  }, [simulationInputs, runState, isResultCurrent]);

  // A baked result skips both early returns: a scheduleless event trips both.
  // While the sidecar is in flight, show the skeleton rather than an empty state
  // it may contradict, or a run button over inputs that may not exist. An event
  // that clears both checks never waits on the sidecar.
  if (!hasPreSchedule && qualRows.length === 0) {
    if (preScheduleIsPending) return <SimulationTabSkeleton />;
    return (
      <EmptyState
        heading={SIMULATION_EMPTY_STATE_HEADING}
        body={artifact.matches.length > 0 ? SIMULATION_EMPTY_STATE_PLAYED_BODY : SIMULATION_EMPTY_STATE_BODY}
      />
    );
  }

  if (!hasPreSchedule && !hasSimulatableRankInputs(artifact)) {
    if (preScheduleIsPending) return <SimulationTabSkeleton />;
    return <EmptyState heading={SIMULATION_UNAVAILABLE_HEADING} body={SIMULATION_UNAVAILABLE_BODY} />;
  }

  return (
    <div
      data-testid={SIMULATION_STACK_TESTID}
      data-simulation-source={rankResult !== null && !isPreScheduleSelected && runState.status === "complete" ? runState.source : undefined}
      className="flex flex-col gap-[var(--spacing-lg)]"
    >
      <Surface className="flex flex-col gap-[var(--spacing-md)] p-[var(--spacing-md)]">
      <h2 className="text-role-heading">{SIMULATION_START_HEADING}</h2>
      <StartMatchPicker
        rows={qualRows}
        selection={resolvedSelection}
        onSelect={setSelection}
        hasPreScheduleStop={hasPreSchedule}
        preScheduleScheduleCount={preSchedule?.scheduleCount}
        preScheduleDraws={preSchedule?.baked.draws}
        inputs={scopeInputs}
        startMatchNumber={startMatchNumber}
        // So a click mid run cannot change the start match.
        disabled={isRunning}
      />
      <RunControl state={runState} isResultCurrent={isResultCurrent} canRun={canRun} onRun={handleRun} />
      </Surface>
      {/* The placeholder holds for the whole run; results are not streamed. */}
      {rankResult !== null ? (
        <RankDistributionTable rows={rankResult.rows} teamCount={rankResult.teamCount} season={season} algorithmId={algorithmId} />
      ) : (
        <p data-testid={SIMULATION_PRE_RUN_TESTID} className="text-role-body text-muted-foreground">
          {SIMULATION_PRE_RUN_BODY}
        </p>
      )}
    </div>
  );
}
