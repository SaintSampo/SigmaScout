/**
 * Worker entry for rewound Locks stops. A separate entry so the pricer, bake
 * and schedule generator load only on a rewind. See
 * `districtSimulation.worker.ts`.
 */
import { runDistrictWorkerJob } from "./districtSimulationProtocol.js";
import type { DistrictWorkerOutboundMessage } from "./districtSimulationProtocol.js";
import { runAsOfEvent } from "./districtAsOfJob.js";

/** The part of the worker global this file uses, typed locally. */
interface DistrictAsOfWorkerScope {
  postMessage(message: DistrictWorkerOutboundMessage): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

const scope = self as unknown as DistrictAsOfWorkerScope;

scope.onmessage = (event) => {
  runDistrictWorkerJob(
    event.data,
    (message) => {
      scope.postMessage(message);
    },
    runAsOfEvent
  );
};
