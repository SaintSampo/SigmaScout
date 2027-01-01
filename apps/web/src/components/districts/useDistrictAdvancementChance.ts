import { useEffect, useRef, useState } from "react";
import { createDistrictSimulationWorker } from "../../workers/createDistrictSimulationWorker.js";
import {
  DEFAULT_SIMULATION_SEED,
  SIMULATION_DRAWS,
  type DistrictAdvancementChanceRequest,
  type DistrictWorkerOutboundMessage,
} from "../../../../../packages/client/simulation/districtSimulationProtocol.js";
import type { DistrictAdvancementChanceRun } from "../../../../../packages/client/locks/districtLedgerChances.js";

/**
 * The advancement chance's Worker lifecycle. It is a second Worker because its
 * inputs need the per event run's result convolved on the main thread, and the
 * first Worker is terminated by then. Same lifecycle as
 * `useDistrictSimulationRun`. With no `run`, no Worker is started. The error
 * state carries no payload, so no error text can reach the screen.
 */

export interface DistrictAdvancementChanceIdleState {
  readonly status: "idle";
}

export interface DistrictAdvancementChanceRunningState {
  readonly status: "running";
}

export interface DistrictAdvancementChanceCompleteState {
  readonly status: "complete";
  /** Every points competing team, before the verdicts narrow it. */
  readonly chanceByTeam: ReadonlyMap<string, number>;
  readonly draws: number;
  readonly lockSlots: number;
  /** The unreserved slot count the simulated line was taken against. */
  readonly pointsSlots: number;
  /** The simulated line, one entry per run. Absent when there is none. */
  readonly cutoffByRun?: Float64Array;
  readonly signature: string;
}

export interface DistrictAdvancementChanceErrorState {
  readonly status: "error";
}

export type DistrictAdvancementChanceState =
  | DistrictAdvancementChanceIdleState
  | DistrictAdvancementChanceRunningState
  | DistrictAdvancementChanceCompleteState
  | DistrictAdvancementChanceErrorState;

const IDLE_STATE: DistrictAdvancementChanceState = { status: "idle" };
const RUNNING_STATE: DistrictAdvancementChanceState = { status: "running" };
const ERROR_STATE: DistrictAdvancementChanceState = { status: "error" };

export function useDistrictAdvancementChance(run: DistrictAdvancementChanceRun | undefined): DistrictAdvancementChanceState {
  const [state, setState] = useState<DistrictAdvancementChanceState>(IDLE_STATE);
  const workerRef = useRef<Worker | null>(null);
  const runIdRef = useRef(0);
  const signature = run?.signature;
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    const current = runRef.current;

    if (workerRef.current !== null) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    const runId = ++runIdRef.current;

    if (current === undefined) {
      setState(IDLE_STATE);
      return;
    }

    setState(RUNNING_STATE);

    let worker: Worker;
    try {
      worker = createDistrictSimulationWorker();
    } catch {
      setState(ERROR_STATE);
      return;
    }
    workerRef.current = worker;

    const terminate = (): void => {
      if (workerRef.current !== null) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
    };

    worker.onmessage = (event: MessageEvent): void => {
      if (runIdRef.current !== runId) return;
      const message = event.data as DistrictWorkerOutboundMessage;
      if (message.type === "chance-result") {
        terminate();
        setState({
          status: "complete",
          chanceByTeam: message.chanceByTeam,
          draws: message.draws,
          lockSlots: message.lockSlots,
          pointsSlots: message.pointsSlots,
          ...(message.cutoffByRun === undefined ? {} : { cutoffByRun: message.cutoffByRun }),
          signature: current.signature,
        });
        return;
      }
      if (message.type === "error") {
        terminate();
        setState(ERROR_STATE);
      }
      // Other message types are ignored so a new one cannot blank the line.
    };

    worker.onerror = (): void => {
      if (runIdRef.current !== runId) return;
      terminate();
      setState(ERROR_STATE);
    };

    const outbound: DistrictAdvancementChanceRequest = {
      type: "chance",
      inputs: current.inputs,
      draws: SIMULATION_DRAWS,
      seed: DEFAULT_SIMULATION_SEED,
    };
    worker.postMessage(outbound);

    return () => {
      runIdRef.current++;
      terminate();
    };
  }, [signature]);

  return state;
}
