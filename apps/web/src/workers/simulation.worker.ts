/**
 * Simulation Web Worker entry. All logic is in `simulationProtocol.ts`: jsdom has no `Worker`, so
 * nothing here is testable. `self` is typed locally because the `WebWorker` lib clashes with `DOM`.
 * Cancel with `terminate()`: the draw loop is synchronous, so a cancel message would never be read.
 */
import { runSimulationJob } from "../../../../packages/client/simulation/simulationProtocol.js";
import type { SimulationOutboundMessage } from "../../../../packages/client/simulation/simulationProtocol.js";

/** The part of the worker global this file uses, typed locally. */
interface SimulationWorkerScope {
  postMessage(message: SimulationOutboundMessage): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

const scope = self as unknown as SimulationWorkerScope;

scope.onmessage = (event) => {
  runSimulationJob(event.data, (message) => {
    scope.postMessage(message);
  });
};
