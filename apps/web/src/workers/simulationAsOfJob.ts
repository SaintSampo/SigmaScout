/**
 * The Simulation tab's as-of run: an SPR rewind. The request carries model tuples and unpriced
 * rows. This prices them with the model as it stood before the start match, then runs the
 * unchanged `runSimulationJob`. Only the as-of Worker imports it, so the default chunk carries
 * no pricer.
 */
import { buildAsOfPricer, priceRowsForSimulation, type AsOfSimulationRows } from "../../../../packages/harness/asOfPricing.js";
import type { AsOfTeamTuple } from "../../../../packages/harness/asOfState.js";
import type { UpcomingMatch } from "../../../../packages/core/algorithms/types.js";
import type { SimTeamBaseline } from "../../../../packages/core/algorithms/simulation/rankSimulation.js";
import { INVALID_REQUEST_ERROR_NAME, MAX_SIMULATION_MATCHES, runSimulationJob, type SimulationOutboundMessage } from "./simulationProtocol.js";
import { isAsOfModelBlock, isAsOfRow } from "./asOfBlockGuards.js";

/** Ceiling on an as-of block's `teams.length` (roster plus the demo pseudo team), far above any real event. */
export const MAX_SIMULATION_AS_OF_TEAMS = 257;

/** The model as it stood at the cut, and the qualification rows still to play after it, in `(t, eventKey, i)` order. */
export interface SimulationAsOfBlock {
  readonly season: number;
  readonly vars: readonly string[];
  readonly league: readonly number[];
  /** Every roster team's tuple (and the demo pseudo team's when the roster holds a demo key), sorted by key. */
  readonly teams: readonly (readonly [string, AsOfTeamTuple])[];
  readonly rows: readonly UpcomingMatch[];
}

/** One posted as-of request: `SimulationRequest` with the as-of block in place of priced matches. */
export interface SimulationAsOfRequest {
  readonly type: "runAsOf";
  readonly asOf: SimulationAsOfBlock;
  readonly baselines: readonly SimTeamBaseline[];
  readonly draws: number;
  readonly seed: number;
}

/** Shape and cost only. `runSimulationJob` checks draws, seed and baselines next. */
export function isSimulationAsOfRequest(value: unknown): value is SimulationAsOfRequest {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "runAsOf") return false;
  const block = candidate.asOf;
  if (typeof block !== "object" || block === null) return false;
  const fields = block as Record<string, unknown>;
  if (!isAsOfModelBlock(fields, MAX_SIMULATION_AS_OF_TEAMS)) return false;
  if (!Array.isArray(fields.rows) || fields.rows.length > MAX_SIMULATION_MATCHES) return false;
  return fields.rows.every(isAsOfRow);
}

/** The rows the run simulates. Exported for tests. */
export function priceSimulationAsOfRows(block: SimulationAsOfBlock): AsOfSimulationRows {
  const pricer = buildAsOfPricer({ season: block.season, vars: block.vars, league: [...block.league], teams: new Map(block.teams) });
  return priceRowsForSimulation(pricer, block.rows);
}

/** Validates, prices, then runs. A pricing failure ends the run with one `error` message. */
export function runSimulationAsOfJob(message: unknown, emit: (outbound: SimulationOutboundMessage) => void): void {
  if (!isSimulationAsOfRequest(message)) {
    emit({ type: "error", name: INVALID_REQUEST_ERROR_NAME, message: "runSimulationAsOfJob: payload did not conform to SimulationAsOfRequest" });
    return;
  }
  let priced: AsOfSimulationRows;
  try {
    priced = priceSimulationAsOfRows(message.asOf);
  } catch (error) {
    emit({ type: "error", name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) });
    return;
  }
  runSimulationJob({ type: "run", matches: priced.matches, baselines: message.baselines, draws: message.draws, seed: message.seed }, (outbound) => {
    emit(outbound.type === "result" ? { ...outbound, excludedMatchKeys: priced.excludedMatchKeys, simulatedMatches: priced.matches.length } : outbound);
  });
}
