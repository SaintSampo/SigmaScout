/**
 * Message contract and job logic for the district ledger's Web Worker: validate the request, run
 * each event, isolate per event failures. No point or draw math lives here. Kept out of the worker
 * entry so Vitest can call it (jsdom has no `Worker`).
 *
 * Nothing in a request or result may be a function or a class instance: `postMessage` would throw
 * `DataCloneError`, which no typecheck catches.
 */
import {
  advancementChances,
  type AdvancementChanceInputs,
} from "../../../../packages/core/districts/advancementChance.js";
import {
  simulateDistrictEvent,
  type DistrictEventTotalByRun,
  type DistrictLedgerEventInput,
  type DistrictLedgerResult,
} from "../../../../packages/core/districts/ledgerSimulation.js";
import {
  DEFAULT_SIMULATION_SEED,
  MAX_SIMULATION_DRAWS,
  MAX_SIMULATION_MATCHES,
  SIMULATION_DRAWS,
} from "./simulationProtocol.js";
import type { AsOfTeamTuple } from "../../../../packages/harness/asOfState.js";
import { asOfLeagueTupleLength, isAsOfModelBlock, isAsOfRow, MAX_AS_OF_VARS } from "./asOfBlockGuards.js";
import type { DistrictBakeRow } from "../../../../packages/harness/districtBake.js";
import type { UpcomingMatch } from "../../../../packages/core/algorithms/types.js";

/**
 * One draw count and one seed across the whole site, so this tab and the event page's Simulation
 * tab agree and any visible change comes from the data, not the draw.
 */
export { DEFAULT_SIMULATION_SEED, SIMULATION_DRAWS };

/**
 * Upper bound on `events.length`, a ceiling on the visitor's own CPU. The largest real case is
 * about 27 district events plus a divided championship, so keep well above that: a refused request
 * shows every cell as unavailable.
 */
export const MAX_DISTRICT_SIMULATION_EVENTS = 64;

/** CPU ceiling on one event's `baselines.length`. Real rosters are well under 100. */
export const MAX_DISTRICT_SIMULATION_ROSTER = 256;

/** A pick position can never exceed the roster, so the roster bound is the pmf's bound. */
export const MAX_PICK_POSITION_PMF_LENGTH = MAX_DISTRICT_SIMULATION_ROSTER;

/** The `name` an invalid `DistrictSimulationRequest` payload's `error` message carries. */
export const INVALID_DISTRICT_REQUEST_ERROR_NAME = "InvalidDistrictSimulationRequest";

/** The `name` an invalid `DistrictAdvancementChanceRequest` payload's `error` message carries. */
export const INVALID_DISTRICT_CHANCE_REQUEST_ERROR_NAME = "InvalidDistrictAdvancementChanceRequest";

/** CPU ceiling on a chance request's `teams.length`. A district has a few hundred teams. */
export const MAX_DISTRICT_CHANCE_TEAMS = 1024;

/** Ceiling on one team's grand total array length. A real total is a few hundred points at most. */
export const MAX_DISTRICT_CHANCE_POINTS = 4096;

/**
 * Ceiling on the per run cells in one chance request's `jointEvents`, to bound memory and CPU. The
 * worst real case (2026 Michigan at season start) is about 4.3 million, a quarter of this.
 */
export const MAX_DISTRICT_CHANCE_JOINT_CELLS = 2 ** 24;

/** The `name` used when the core threw something that is not an `Error`. */
export const UNKNOWN_DISTRICT_ERROR_NAME = "Error";

/**
 * The state one event had at a rewound stop. The Worker builds the pricer (`buildAsOfPricer`) from
 * it. `real` prices the qualification `rows` still to play. `generated` bakes generated schedules
 * with `bake`'s parameters. Live requests never carry this.
 */
export interface DistrictAsOfBlock {
  /** The stop's cut id (`asOfRewind.ts` `asOfCutId`), folded into the run signature. */
  readonly cutId: string;
  readonly mode: "real" | "generated";
  readonly season: number;
  readonly vars: readonly string[];
  readonly league: readonly number[];
  /** Every roster team's tuple (and the demo pseudo team's), sorted by key. */
  readonly teams: readonly (readonly [string, AsOfTeamTuple])[];
  /** `real` only. */
  readonly rows?: readonly UpcomingMatch[];
  /** `generated` only: `scripts/publishDistricts.ts`'s own bake parameters for this event. */
  readonly bake?: {
    readonly districtKey: string;
    readonly eventType: number;
    readonly week: number | null;
    readonly matchesPerTeam: number;
    readonly algorithmId: string;
    readonly algorithmVersion: string;
  };
}

/** One event to simulate. */
export interface DistrictSimulationEventRequest {
  readonly eventKey: string;
  readonly input: DistrictLedgerEventInput;
  /** A rewound stop's as-of state; see `DistrictAsOfBlock`. */
  readonly asOf?: DistrictAsOfBlock;
}

/**
 * One posted request. The same `seed` is used for every event. That is safe because the grand total
 * is an exact convolution of the per event marginals. The one per run sum across events
 * (`advancementChance.ts`) draws run indices independently per event, so no correlation leaks in.
 * Any other per run sum across events must do the same.
 */
export interface DistrictSimulationRequest {
  readonly type: "run";
  readonly events: readonly DistrictSimulationEventRequest[];
  readonly draws: number;
  readonly seed: number;
}

/**
 * One progress update. Progress is per event, not per chunk of draws: `simulateDistrictEvent` builds
 * its generators from `seed`, so chunks would repeat draws or give a result no single call matches.
 */
export interface DistrictSimulationProgressMessage {
  readonly type: "progress";
  readonly completedEvents: number;
  readonly totalEvents: number;
  /** The event that just completed, on an as-of run only, so a rewound stop fills in event by event. */
  readonly entry?: DistrictSimulationEventEntry;
}

/** One event that ran. The core's result is forwarded unchanged so the two cannot drift. */
export interface DistrictSimulationEventSuccess {
  readonly status: "ok";
  readonly eventKey: string;
  readonly result: DistrictLedgerResult;
  /** AS-OF REAL events only: the remaining rows the as-of pricer returned no RP pmf pair for, left out of the run and disclosed. */
  readonly excludedMatchKeys?: readonly string[];
}

/** One event that could not be simulated. `name` is the error class. The UI prints fixed copy, never `message`. */
export interface DistrictSimulationEventUnavailable {
  readonly status: "unavailable";
  readonly eventKey: string;
  readonly name: string;
  readonly message: string;
}

/** One generated event baked at a rewound stop. Decodes through `distributionsFromPreSim` like a published sidecar. */
export interface DistrictSimulationEventBaked {
  readonly status: "baked";
  readonly eventKey: string;
  readonly roster: readonly string[];
  readonly rows: readonly DistrictBakeRow[];
  readonly draws: number;
  /** Pooled per run record, present only when the request asked for it. */
  readonly eventTotalByRun?: DistrictEventTotalByRun;
}

export type DistrictSimulationEventEntry = DistrictSimulationEventSuccess | DistrictSimulationEventUnavailable | DistrictSimulationEventBaked;

/** The terminal success message: one entry per requested event, in request order. */
export interface DistrictSimulationResultMessage {
  readonly type: "result";
  readonly events: readonly DistrictSimulationEventEntry[];
  readonly draws: number;
  /** The event loop's own duration. Never show it to users. */
  readonly computeMs: number;
}

/** The terminal failure message, for a malformed request only. No stack, no serialized object. */
export interface DistrictSimulationErrorMessage {
  readonly type: "error";
  readonly name: string;
  readonly message: string;
}

export type DistrictSimulationOutboundMessage =
  | DistrictSimulationProgressMessage
  | DistrictSimulationResultMessage
  | DistrictSimulationErrorMessage;

/**
 * One chance request: a district's grand totals, the capacity and the facts that narrow the points
 * race. It is a second message because the grand totals are convolutions of the run's results,
 * which the main thread builds anyway and posts back.
 */
export interface DistrictAdvancementChanceRequest {
  readonly type: "chance";
  readonly inputs: AdvancementChanceInputs;
  readonly draws: number;
  readonly seed: number;
}

/** The terminal chance message. */
export interface DistrictAdvancementChanceResultMessage {
  readonly type: "chance-result";
  readonly chanceByTeam: ReadonlyMap<string, number>;
  readonly draws: number;
  /** The reserved slot count (`locks.ts` `lockSlots`) the runs were ranked against. */
  readonly lockSlots: number;
  /** The unreserved slot count (`locks.ts` `pointsSlots`) the simulated line was taken against. */
  readonly pointsSlots: number;
  /** The simulated line, one entry per run. Absent where the core produced none. */
  readonly cutoffByRun?: Float64Array;
  /** Champ mode only: the core's per run diagnostics. */
  readonly awardSlotsByRun?: Int32Array;
  readonly outsideAwardSlotsByRun?: Int32Array;
  readonly runsWithoutLine?: number;
  /** The job's own duration. Never show it to users. */
  readonly computeMs: number;
}

/** What a chance job may emit: its own result, or the shared error shape. */
export type DistrictAdvancementChanceOutboundMessage = DistrictAdvancementChanceResultMessage | DistrictSimulationErrorMessage;

/** Everything the district Worker can post, whichever request it was handed. */
export type DistrictWorkerOutboundMessage = DistrictSimulationOutboundMessage | DistrictAdvancementChanceResultMessage;

function isEventRequest(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.eventKey !== "string" || candidate.eventKey.length === 0) return false;
  const input = candidate.input;
  if (typeof input !== "object" || input === null) return false;
  const eventInput = input as Record<string, unknown>;
  if (!Array.isArray(eventInput.remainingMatches)) return false;
  if (eventInput.remainingMatches.length > MAX_SIMULATION_MATCHES) return false;
  if (!Array.isArray(eventInput.baselines)) return false;
  if (eventInput.baselines.length < 1) return false;
  if (eventInput.baselines.length > MAX_DISTRICT_SIMULATION_ROSTER) return false;
  // Award only teams are drawn per team, so they count against the roster bound. Bad keys are the
  // core's refusal, which becomes a per event unavailable entry.
  if (eventInput.awardOnlyTeams !== undefined) {
    if (!Array.isArray(eventInput.awardOnlyTeams)) return false;
    if (eventInput.baselines.length + eventInput.awardOnlyTeams.length > MAX_DISTRICT_SIMULATION_ROSTER) return false;
  }
  // Shape and cost only. A wrong or missing slate is the core's per event refusal.
  if (eventInput.awardSlate !== undefined && !isAwardSlate(eventInput.awardSlate)) return false;
  // Shape and cost only. Bad weights are the core's per event refusal.
  if (eventInput.pickPositionPmf !== undefined && !isPickPositionPmf(eventInput.pickPositionPmf)) return false;
  // Absent or exactly `true`.
  if (eventInput.recordEventTotalByRun !== undefined && eventInput.recordEventTotalByRun !== true) return false;
  if (candidate.asOf !== undefined && !isAsOfBlock(candidate.asOf)) return false;
  return true;
}

/** One round of a pick position pmf: an array of 1 to `MAX_PICK_POSITION_PMF_LENGTH` numbers. */
function isPickPositionRound(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_PICK_POSITION_PMF_LENGTH &&
    value.every((weight) => typeof weight === "number")
  );
}

/** A `PickPositionPmf`'s shape, bounded: both rounds present and each a bounded array of numbers. */
function isPickPositionPmf(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return isPickPositionRound(candidate.firstPick) && isPickPositionRound(candidate.secondPick);
}

/** Upper bound on an award slate's eligibility entries: a whole district's teams, with room to spare. */
export const MAX_DCMP_SLATE_ELIGIBILITY = 2048;

/** The district tier's role and the four DCMP tier roles. */
const AWARD_SLATE_ROLES: ReadonlySet<unknown> = new Set(["district", "single", "division", "finals", "wholeChampionship"]);

/** The five slot counts a slate carries. */
const AWARD_SLATE_COUNT_KEYS = ["impact", "engineeringInspiration", "rookieAllStar", "judgedRookie", "judged"] as const;

function isFiniteChance(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** An award slate's shape: one of the five roles, five finite non negative expected counts, and a bounded list of per team chances. */
function isAwardSlate(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const slate = value as Record<string, unknown>;
  if (!AWARD_SLATE_ROLES.has(slate.role)) return false;
  const expected = slate.expected;
  if (typeof expected !== "object" || expected === null) return false;
  const counts = expected as Record<string, unknown>;
  if (!AWARD_SLATE_COUNT_KEYS.every((key) => isFiniteChance(counts[key]))) return false;
  if (!Array.isArray(slate.eligibility) || slate.eligibility.length > MAX_DCMP_SLATE_ELIGIBILITY) return false;
  return slate.eligibility.every((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return false;
    const team = entry as Record<string, unknown>;
    return (
      typeof team.teamKey === "string" &&
      team.teamKey.length > 0 &&
      isFiniteChance(team.impact) &&
      isFiniteChance(team.engineeringInspiration) &&
      isFiniteChance(team.rookieAllStar)
    );
  });
}

// The as-of block.

export { MAX_AS_OF_VARS, asOfLeagueTupleLength };

/** Upper bound on an as-of block's `teams.length`: the roster, plus the demo pseudo team. */
export const MAX_AS_OF_TEAMS = MAX_DISTRICT_SIMULATION_ROSTER + 1;

/** The largest matches per team the schedule generator is ever asked for (`matchesPerTeamFor`'s clamp). */
const MAX_AS_OF_MATCHES_PER_TEAM = 14;

/**
 * Shape and cost only. Other numeric checks are `buildAsOfPricer`'s typed refusal, which becomes a
 * per event unavailable entry.
 */
function isAsOfBlock(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const block = value as Record<string, unknown>;
  if (typeof block.cutId !== "string" || block.cutId.length === 0) return false;
  if (block.mode !== "real" && block.mode !== "generated") return false;
  if (!isAsOfModelBlock(block, MAX_AS_OF_TEAMS)) return false;
  if (block.mode === "real") {
    if (block.bake !== undefined) return false;
    if (!Array.isArray(block.rows) || block.rows.length > MAX_SIMULATION_MATCHES) return false;
    return block.rows.every(isAsOfRow);
  }
  if (block.rows !== undefined) return false;
  const bake = block.bake;
  if (typeof bake !== "object" || bake === null) return false;
  const params = bake as Record<string, unknown>;
  if (typeof params.districtKey !== "string" || typeof params.algorithmId !== "string" || typeof params.algorithmVersion !== "string") return false;
  if (!Number.isInteger(params.eventType)) return false;
  if (params.week !== null && !Number.isInteger(params.week)) return false;
  const matchesPerTeam = params.matchesPerTeam;
  return Number.isInteger(matchesPerTeam) && (matchesPerTeam as number) >= 1 && (matchesPerTeam as number) <= MAX_AS_OF_MATCHES_PER_TEAM;
}

/**
 * Bounds cost and shape only. Pmf validity is checked at publish and by `simulateDistrictEvent`,
 * whose typed errors become per event unavailable entries. A second copy of those tolerances here
 * would drift.
 */
export function isDistrictSimulationRequest(value: unknown): value is DistrictSimulationRequest {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "run") return false;
  if (!Array.isArray(candidate.events)) return false;
  if (candidate.events.length < 1) return false;
  if (candidate.events.length > MAX_DISTRICT_SIMULATION_EVENTS) return false;
  if (typeof candidate.draws !== "number" || !Number.isInteger(candidate.draws)) return false;
  if (candidate.draws < 1 || candidate.draws > MAX_SIMULATION_DRAWS) return false;
  if (typeof candidate.seed !== "number" || !Number.isFinite(candidate.seed)) return false;
  for (const event of candidate.events) {
    if (!isEventRequest(event)) return false;
  }
  return true;
}

/** An event request that carries an as-of block. */
export type DistrictAsOfEventRequest = DistrictSimulationEventRequest & { readonly asOf: DistrictAsOfBlock };

/** Runs one as-of event and returns its entry, or throws a typed error the job isolates into an unavailable entry. */
export type DistrictAsOfRunner = (event: DistrictAsOfEventRequest, draws: number, seed: number) => DistrictSimulationEventEntry;

/** Raised for an as-of event handed to a job with no as-of runner (the Live Worker): unavailable, never simulated from stored inputs. */
export class AsOfRunnerMissingError extends Error {
  constructor(eventKey: string) {
    super(`${eventKey}: this Worker carries no as-of runner`);
    this.name = "AsOfRunnerMissingError";
  }
}

/**
 * Runs one district simulation job: one `progress` per event, then one `result`. One event's failure
 * becomes an unavailable entry and never blanks the others. Only a malformed request produces
 * `error`. Takes `unknown` so the untrusted input boundary stays in this tested module.
 *
 * `runAsOf` is injected, not imported, so the Live Worker chunk and the main bundle carry none of
 * the pricer, bake or schedule generator. Without it an as-of event is unavailable, never run Live.
 */
export function runDistrictSimulationJob(
  message: unknown,
  emit: (outbound: DistrictSimulationOutboundMessage) => void,
  runAsOf?: DistrictAsOfRunner
): void {
  if (!isDistrictSimulationRequest(message)) {
    emit({
      type: "error",
      name: INVALID_DISTRICT_REQUEST_ERROR_NAME,
      message: "runDistrictSimulationJob: payload did not conform to DistrictSimulationRequest",
    });
    return;
  }

  const { events, draws, seed } = message;
  const start = performance.now();
  const entries: DistrictSimulationEventEntry[] = [];
  const totalEvents = events.length;

  for (let i = 0; i < totalEvents; i++) {
    const event = events[i]!;
    let entry: DistrictSimulationEventEntry;
    try {
      // A rewound stop uses its own as-of state.
      if (event.asOf === undefined) {
        entry = { status: "ok", eventKey: event.eventKey, result: simulateDistrictEvent(event.input, draws, seed) };
      } else if (runAsOf === undefined) {
        throw new AsOfRunnerMissingError(event.eventKey);
      } else {
        entry = runAsOf(event as DistrictAsOfEventRequest, draws, seed);
      }
    } catch (error) {
      entry = {
        status: "unavailable",
        eventKey: event.eventKey,
        name: error instanceof Error ? error.name : UNKNOWN_DISTRICT_ERROR_NAME,
        message: error instanceof Error ? error.message : String(error),
      };
    }
    entries.push(entry);
    emit({ type: "progress", completedEvents: i + 1, totalEvents, ...(event.asOf !== undefined ? { entry } : {}) });
  }

  emit({ type: "result", events: entries, draws, computeMs: performance.now() - start });
}

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isChanceTeam(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.teamKey !== "string" || candidate.teamKey.length === 0) return false;
  if (typeof candidate.denominator !== "number") return false;
  const counts = candidate.counts;
  if (typeof counts !== "object" || counts === null) return false;
  const length = (counts as { length?: unknown }).length;
  if (typeof length !== "number" || !Number.isInteger(length)) return false;
  if (length < 1 || length > MAX_DISTRICT_CHANCE_POINTS) return false;
  // Champ mode's optional DCMP part. Field and win chances are validated by the core.
  if (candidate.dcmp !== undefined) {
    const dcmp = candidate.dcmp;
    if (typeof dcmp !== "object" || dcmp === null) return false;
    const part = dcmp as Record<string, unknown>;
    if (typeof part.denominator !== "number") return false;
    if (typeof part.fieldChance !== "number" || typeof part.winChance !== "number") return false;
    const dcmpCounts = part.counts;
    if (typeof dcmpCounts !== "object" || dcmpCounts === null) return false;
    const dcmpLength = (dcmpCounts as { length?: unknown }).length;
    if (typeof dcmpLength !== "number" || !Number.isInteger(dcmpLength)) return false;
    if (dcmpLength < 1 || dcmpLength > MAX_DISTRICT_CHANCE_POINTS) return false;
  }
  // Unknown or repeated keys are the core's refusal.
  if (candidate.jointEventKeys !== undefined) {
    if (!isStringArray(candidate.jointEventKeys)) return false;
    if ((candidate.jointEventKeys as readonly string[]).length > MAX_DISTRICT_SIMULATION_EVENTS) return false;
  }
  return true;
}

/** One joint event's shape and cost: `totals` holds exactly runs x teams cells. */
function jointEventCells(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const event = value as Record<string, unknown>;
  if (typeof event.eventKey !== "string" || event.eventKey.length === 0) return undefined;
  if (!isStringArray(event.teamKeys)) return undefined;
  const teamCount = (event.teamKeys as readonly string[]).length;
  if (teamCount < 1 || teamCount > MAX_DISTRICT_SIMULATION_ROSTER) return undefined;
  const runs = event.runs;
  if (typeof runs !== "number" || !Number.isInteger(runs) || runs < 1 || runs > MAX_SIMULATION_DRAWS) return undefined;
  // Check the tag, not `instanceof`: a structured clone can come from another realm.
  const tag = Object.prototype.toString.call(event.totals);
  if (tag !== "[object Uint8Array]" && tag !== "[object Uint16Array]") return undefined;
  const length = (event.totals as Uint8Array | Uint16Array).length;
  if (length !== runs * teamCount) return undefined;
  return length;
}

/** Upper bound on a chance request's `awardDraws.length`: the DCMP draws three judged awards. */
export const MAX_DISTRICT_CHANCE_AWARD_DRAWS = 3;

/** Upper bound on one award draw's `countWeights.length`: no DCMP gives out sixteen of one judged award. */
export const MAX_DISTRICT_CHANCE_AWARD_COUNT_WEIGHTS = 17;

/** Upper bound on one award draw's `pendingEvents.length`: the largest district runs about a dozen district events a season. */
export const MAX_DISTRICT_CHANCE_PENDING_EVENTS = 64;

function isWeightedTeamList(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  if (value.length > MAX_DISTRICT_CHANCE_TEAMS) return false;
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return false;
    const weighted = entry as Record<string, unknown>;
    if (typeof weighted.teamKey !== "string" || weighted.teamKey.length === 0) return false;
    if (typeof weighted.weight !== "number") return false;
  }
  return true;
}

function isAwardDraw(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const draw = value as Record<string, unknown>;
  if (typeof draw.awardType !== "number") return false;
  if (!Array.isArray(draw.countWeights)) return false;
  if (draw.countWeights.length < 1 || draw.countWeights.length > MAX_DISTRICT_CHANCE_AWARD_COUNT_WEIGHTS) return false;
  if (!draw.countWeights.every((weight) => typeof weight === "number")) return false;
  if (!isWeightedTeamList(draw.candidates)) return false;
  if (!Array.isArray(draw.pendingEvents) || draw.pendingEvents.length > MAX_DISTRICT_CHANCE_PENDING_EVENTS) return false;
  for (const event of draw.pendingEvents) {
    if (typeof event !== "object" || event === null) return false;
    const pending = event as Record<string, unknown>;
    if (typeof pending.eventKey !== "string") return false;
    if (!isWeightedTeamList(pending.entrants)) return false;
  }
  return true;
}

/** Bounds cost and shape only. `advancementChances` throws a typed error for every bad number. */
export function isDistrictAdvancementChanceRequest(value: unknown): value is DistrictAdvancementChanceRequest {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "chance") return false;
  if (typeof candidate.draws !== "number" || !Number.isInteger(candidate.draws)) return false;
  if (candidate.draws < 1 || candidate.draws > MAX_SIMULATION_DRAWS) return false;
  if (typeof candidate.seed !== "number" || !Number.isFinite(candidate.seed)) return false;
  const inputs = candidate.inputs;
  if (typeof inputs !== "object" || inputs === null) return false;
  const chanceInputs = inputs as Record<string, unknown>;
  if (typeof chanceInputs.slots !== "number") return false;
  if (typeof chanceInputs.reservedSlots !== "number") return false;
  if (!isStringArray(chanceInputs.awardQualified)) return false;
  if (!isStringArray(chanceInputs.prequalified)) return false;
  if (!Array.isArray(chanceInputs.teams)) return false;
  if (chanceInputs.teams.length < 1 || chanceInputs.teams.length > MAX_DISTRICT_CHANCE_TEAMS) return false;
  for (const team of chanceInputs.teams) {
    if (!isChanceTeam(team)) return false;
  }
  if (chanceInputs.awardDraws !== undefined) {
    if (!Array.isArray(chanceInputs.awardDraws)) return false;
    if (chanceInputs.awardDraws.length > MAX_DISTRICT_CHANCE_AWARD_DRAWS) return false;
    for (const draw of chanceInputs.awardDraws) {
      if (!isAwardDraw(draw)) return false;
    }
  }
  // Bounded per event and in total.
  if (chanceInputs.jointEvents !== undefined) {
    if (!Array.isArray(chanceInputs.jointEvents)) return false;
    if (chanceInputs.jointEvents.length > MAX_DISTRICT_SIMULATION_EVENTS) return false;
    let cells = 0;
    for (const event of chanceInputs.jointEvents) {
      const eventCells = jointEventCells(event);
      if (eventCells === undefined) return false;
      cells += eventCells;
      if (cells > MAX_DISTRICT_CHANCE_JOINT_CELLS) return false;
    }
  }
  return true;
}

/**
 * Runs one chance job and emits exactly one terminal message. No progress: it is a single call, and
 * chunking it would repeat draws or change the result. A core refusal is a terminal error, since
 * there is only one answer and nothing to isolate.
 */
export function runDistrictAdvancementChanceJob(
  message: unknown,
  emit: (outbound: DistrictAdvancementChanceOutboundMessage) => void
): void {
  if (!isDistrictAdvancementChanceRequest(message)) {
    emit({
      type: "error",
      name: INVALID_DISTRICT_CHANCE_REQUEST_ERROR_NAME,
      message: "runDistrictAdvancementChanceJob: payload did not conform to DistrictAdvancementChanceRequest",
    });
    return;
  }

  const start = performance.now();
  try {
    const result = advancementChances(message.inputs, message.draws, message.seed);
    emit({
      type: "chance-result",
      chanceByTeam: result.chanceByTeam,
      draws: result.draws,
      lockSlots: result.lockSlots,
      pointsSlots: result.pointsSlots,
      ...(result.cutoffByRun === undefined ? {} : { cutoffByRun: result.cutoffByRun }),
      ...(result.awardSlotsByRun === undefined ? {} : { awardSlotsByRun: result.awardSlotsByRun }),
      ...(result.outsideAwardSlotsByRun === undefined ? {} : { outsideAwardSlotsByRun: result.outsideAwardSlotsByRun }),
      ...(result.runsWithoutLine === undefined ? {} : { runsWithoutLine: result.runsWithoutLine }),
      computeMs: performance.now() - start,
    });
  } catch (error) {
    emit({
      type: "error",
      name: error instanceof Error ? error.name : UNKNOWN_DISTRICT_ERROR_NAME,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The district Worker's entry point. It dispatches on `type` so a malformed chance request is
 * refused under its own error name, not the run's.
 */
export function runDistrictWorkerJob(
  message: unknown,
  emit: (outbound: DistrictWorkerOutboundMessage) => void,
  runAsOf?: DistrictAsOfRunner
): void {
  const type = typeof message === "object" && message !== null ? (message as { type?: unknown }).type : undefined;
  if (type === "chance") {
    runDistrictAdvancementChanceJob(message, emit);
    return;
  }
  runDistrictSimulationJob(message, emit, runAsOf);
}
