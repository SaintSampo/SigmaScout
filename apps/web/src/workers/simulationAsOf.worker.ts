/**
 * The as-of simulation Worker entry (SPR rewind). A separate entry so the pricer loads only when a
 * visitor runs one. Otherwise the same as `simulation.worker.ts`.
 */
import { runSimulationAsOfJob } from "../../../../packages/client/simulation/simulationAsOfJob.js";
import type { SimulationOutboundMessage } from "../../../../packages/client/simulation/simulationProtocol.js";

/** The part of the worker global this file uses, typed locally. */
interface SimulationAsOfWorkerScope {
  postMessage(message: SimulationOutboundMessage): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

const scope = self as unknown as SimulationAsOfWorkerScope;

scope.onmessage = (event) => {
  runSimulationAsOfJob(event.data, (message) => {
    scope.postMessage(message);
  });
};
