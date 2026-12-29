/**
 * The only place the district Workers are constructed. Keep `new URL(...)`
 * inline in `new Worker(...)` with its `.ts` extension: hoisted to a const or
 * written `.js`, Vite silently emits no worker.
 *
 * Callers construct lazily, wrap in `try` (an unsupported browser throws from
 * the constructor), and cancel with `terminate()`, never a message.
 */
export function createDistrictSimulationWorker(): Worker {
  return new Worker(new URL("./districtSimulation.worker.ts", import.meta.url), { type: "module" });
}

/** For rewound stops: a separate chunk, so the Live Worker carries no pricer. */
export function createDistrictAsOfSimulationWorker(): Worker {
  return new Worker(new URL("./districtAsOfSimulation.worker.ts", import.meta.url), { type: "module" });
}
