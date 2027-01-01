import { Button } from "@/components/ui/button";
import { SIMULATION_DRAWS } from "../../../../../packages/client/simulation/simulationInputs.js";
import type { SimulationRunState } from "./useSimulationRun.js";

/**
 * The run control, a pure function of props; the Worker and timer live in
 * `useSimulationRun.ts`. A complete result that is no longer current shows no
 * completion line.
 */

/** One label for both first and later runs: a baked result is already on screen. */
export const RUN_LABEL_UPDATE = "Update simulation";
export const RUN_ERROR_BODY = "The simulation did not run.";
export const RUN_RETRY_LABEL = "Retry";

/** Says draws, not matches, and reads `SIMULATION_DRAWS` so it matches the counter. */
export const RUN_COMPLETE_PREFIX = `Played it out ${SIMULATION_DRAWS.toLocaleString("en-US")} times in`;

/** Under 100 ms reads "<0.1", since "0.0" would claim the run took no time. */
export function formatElapsedSeconds(ms: number): string {
  if (ms < 100) return "<0.1";
  return (ms / 1000).toFixed(1);
}

function formatCompletionSentence(elapsedMs: number): string {
  return `${RUN_COMPLETE_PREFIX} ${formatElapsedSeconds(elapsedMs)}s`;
}

/** Its own value, so a change to the match plot's `BAND_H` does not resize this bar. */
export const PROGRESS_BAR_H_PX = 8;

export const RUN_CONTROL_TESTID = "run-control";

export interface RunControlProps {
  state: SimulationRunState;
  /** Whether a completed result still matches the current selection and artifact. */
  isResultCurrent: boolean;
  /** A start match is selected and the inputs are not empty. */
  canRun: boolean;
  onRun: () => void;
}

export function RunControl({ state, isResultCurrent, canRun, onRun }: RunControlProps) {
  if (state.status === "running") {
    const fraction = state.totalDraws > 0 ? state.completedDraws / state.totalDraws : 0;
    const counterText = `${state.completedDraws} of ${state.totalDraws} runs`;
    const timerText = `${formatElapsedSeconds(state.elapsedMs)}s elapsed`;
    return (
      <div data-testid={RUN_CONTROL_TESTID} className="flex flex-col gap-[var(--spacing-sm)]">
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={state.totalDraws}
          aria-valuenow={state.completedDraws}
          aria-valuetext={counterText}
          className="w-full overflow-hidden rounded-full bg-[var(--color-border)]"
          style={{ height: `${PROGRESS_BAR_H_PX}px` }}
        >
          <div className="h-full bg-[var(--color-accent)]" style={{ width: `${fraction * 100}%` }} />
        </div>
        <p className="text-role-body text-muted-foreground">
          <span className="numeric-cell">{counterText}</span>
        </p>
        <p className="text-role-body text-muted-foreground">
          <span className="numeric-cell">{timerText}</span>
        </p>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div data-testid={RUN_CONTROL_TESTID} className="flex flex-col gap-[var(--spacing-sm)]" role="status">
        {/* A fixed string: the thrown error's text never reaches the DOM. */}
        <p className="text-role-body text-destructive">{RUN_ERROR_BODY}</p>
        <Button type="button" variant="outline" onClick={onRun} className="tap-target w-fit border-destructive text-destructive">
          {RUN_RETRY_LABEL}
        </Button>
      </div>
    );
  }

  if (state.status === "complete" && isResultCurrent) {
    return (
      <div data-testid={RUN_CONTROL_TESTID} className="flex flex-col gap-[var(--spacing-sm)]" role="status">
        <p
          className="text-role-body text-[var(--color-text-primary)]"
          data-elapsed-ms={state.elapsedMs}
          data-compute-ms={state.computeMs}
          data-team-count={state.teamCount}
          data-remaining-matches={state.remainingMatches}
        >
          {formatCompletionSentence(state.elapsedMs)}
        </p>
        <Button type="button" variant="default" disabled={!canRun} onClick={onRun} className="tap-target w-fit">
          {RUN_LABEL_UPDATE}
        </Button>
      </div>
    );
  }

  // Idle, or a completed result whose inputs have since changed.
  return (
    <div data-testid={RUN_CONTROL_TESTID} className="flex flex-col gap-[var(--spacing-sm)]">
      <Button type="button" variant="default" disabled={!canRun} onClick={onRun} className="tap-target w-fit">
        {RUN_LABEL_UPDATE}
      </Button>
    </div>
  );
}
