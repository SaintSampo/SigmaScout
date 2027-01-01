import { useEffect, useRef, useState } from "react";
import { createDistrictAsOfSimulationWorker, createDistrictSimulationWorker } from "../../workers/createDistrictSimulationWorker.js";
import {
  DEFAULT_SIMULATION_SEED,
  SIMULATION_DRAWS,
  type DistrictSimulationEventRequest,
  type DistrictSimulationOutboundMessage,
  type DistrictSimulationRequest,
  type DistrictSimulationResultMessage,
} from "../../../../../packages/client/simulation/districtSimulationProtocol.js";

/**
 * The district ledger's run state and Worker lifecycle. One Worker at a time,
 * terminated on every terminal message and again on unmount. The run id guard
 * backs up `terminate()` and does not replace it.
 *
 * There is no Run button: the run starts from the request signature. The error
 * state carries no payload, so error text never reaches the screen. A failure of
 * one event is part of the result. With zero events no Worker is built.
 */

export interface DistrictSimulationRunIdleState {
  readonly status: "idle";
}

export interface DistrictSimulationRunRunningState {
  readonly status: "running";
  readonly completedEvents: number;
  readonly totalEvents: number;
  /** Events landed so far, on a rewound (as-of) run only, so the tab fills in event by event. */
  readonly events?: DistrictSimulationResultMessage["events"];
  /** The signature these partial events belong to. */
  readonly signature?: string;
}

export interface DistrictSimulationRunCompleteState {
  readonly status: "complete";
  readonly events: DistrictSimulationResultMessage["events"];
  readonly draws: number;
  readonly signature: string;
}

export interface DistrictSimulationRunErrorState {
  readonly status: "error";
}

export type DistrictSimulationRunState =
  | DistrictSimulationRunIdleState
  | DistrictSimulationRunRunningState
  | DistrictSimulationRunCompleteState
  | DistrictSimulationRunErrorState;

/** One run's events plus the signature the effect keys on. */
export interface DistrictSimulationRunRequest {
  readonly events: readonly DistrictSimulationEventRequest[];
  readonly signature: string;
}

const IDLE_STATE: DistrictSimulationRunState = { status: "idle" };
const ERROR_STATE: DistrictSimulationRunState = { status: "error" };

export function useDistrictSimulationRun(request: DistrictSimulationRunRequest): DistrictSimulationRunState {
  const [state, setState] = useState<DistrictSimulationRunState>(IDLE_STATE);
  const workerRef = useRef<Worker | null>(null);
  const runIdRef = useRef(0);
  const { signature } = request;
  const requestRef = useRef(request);
  requestRef.current = request;

  useEffect(() => {
    const current = requestRef.current;

    if (workerRef.current !== null) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    const runId = ++runIdRef.current;

    // Nothing to simulate: no Worker, no message.
    if (current.events.length === 0) {
      setState(IDLE_STATE);
      return;
    }

    setState({ status: "running", completedEvents: 0, totalEvents: current.events.length });

    // Built inside the effect. An unsupported browser throws from the constructor.
    let worker: Worker;
    try {
      // A rewound stop's request runs in the as-of Worker.
      worker = current.events.some((event) => event.asOf !== undefined) ? createDistrictAsOfSimulationWorker() : createDistrictSimulationWorker();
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

    // As-of events, in completion order.
    const landed: DistrictSimulationResultMessage["events"][number][] = [];

    worker.onmessage = (event: MessageEvent): void => {
      if (runIdRef.current !== runId) return;
      const message = event.data as DistrictSimulationOutboundMessage;
      if (message.type === "progress") {
        if (message.entry === undefined) {
          setState({ status: "running", completedEvents: message.completedEvents, totalEvents: message.totalEvents });
          return;
        }
        landed.push(message.entry);
        setState({
          status: "running",
          completedEvents: message.completedEvents,
          totalEvents: message.totalEvents,
          events: [...landed],
          signature: current.signature,
        });
        return;
      }
      if (message.type === "result") {
        terminate();
        setState({ status: "complete", events: message.events, draws: message.draws, signature: current.signature });
        return;
      }
      // Only a malformed request reaches here.
      terminate();
      setState(ERROR_STATE);
    };

    // The Worker script itself threw.
    worker.onerror = (): void => {
      if (runIdRef.current !== runId) return;
      terminate();
      setState(ERROR_STATE);
    };

    const outbound: DistrictSimulationRequest = {
      type: "run",
      events: current.events,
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
