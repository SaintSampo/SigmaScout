/**
 * The only place the simulation Workers are constructed. Keep `new URL(...)`
 * inline in `new Worker(...)` with its `.ts` extension: hoisted to a const or
 * written `.js`, Vite silently emits no worker.
 *
 * Callers construct lazily, wrap in `try` (an unsupported browser throws from
 * the constructor), terminate on unmount, and cancel with `terminate()`: the
 * draw loop never reads messages mid run.
 */
export function createSimulationWorker(): Worker {
  return new Worker(new URL("./simulation.worker.ts", import.meta.url), { type: "module" });
}

/** For the SPR rewind: a separate chunk, so the default Worker carries no pricer. */
export function createSimulationAsOfWorker(): Worker {
  return new Worker(new URL("./simulationAsOf.worker.ts", import.meta.url), { type: "module" });
}
