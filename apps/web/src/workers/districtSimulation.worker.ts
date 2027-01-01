/**
 * District simulation Worker entry. All logic is in
 * `districtSimulationProtocol.ts`: jsdom has no `Worker`, so nothing here is
 * testable. `self` is typed locally because the `WebWorker` lib clashes with
 * `DOM`; do not add it to the tsconfig `lib`. Cancel with `terminate()`: the
 * loop is synchronous, so a cancel message would never be read.
 */
import { runDistrictWorkerJob } from "../../../../packages/client/simulation/districtSimulationProtocol.js";
import type { DistrictWorkerOutboundMessage } from "../../../../packages/client/simulation/districtSimulationProtocol.js";

/** The part of the worker global this file uses, typed locally. */
interface DistrictSimulationWorkerScope {
  postMessage(message: DistrictWorkerOutboundMessage): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

const scope = self as unknown as DistrictSimulationWorkerScope;

scope.onmessage = (event) => {
  runDistrictWorkerJob(event.data, (message) => {
    scope.postMessage(message);
  });
};
