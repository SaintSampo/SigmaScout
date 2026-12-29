/**
 * The chance of qualifying on district points, from one set of district wide
 * runs. Each run draws every team's season total and ranks the points race; the
 * chance is the share of runs in which a team is inside the points slots. No
 * verdict is ever derived from these numbers. Browser safe: it runs in a Web
 * Worker.
 *
 * Points are conserved inside an event, so an event with per run totals
 * (`jointEvents`) is drawn once per run and all its teams read that same run.
 * Events draw independently of each other. An event with no per run data is
 * drawn per team inside `counts`, which is an approximation.
 *
 * Slot counts come from `locks.ts`'s `pointsRaceSlots`, and the chance is ranked
 * against its `lockSlots`, so it agrees with the verdict beside it:
 *
 *   - A ceiling locked team reads 1. Its floor already exceeds all but
 *     `lockSlots - 1` rivals' ceilings, and no rival draws above its ceiling.
 *   - An eliminated team reads 0. At least `pointsSlots >= lockSlots` rivals'
 *     floors sit strictly above its ceiling.
 *
 * Both hold under joint draws too: a joint value is a run the team itself took,
 * so it stays between that team's floor and ceiling.
 *
 * A POOLED lock has no such guarantee (it relies on remaining points being
 * conserved everywhere), so a pooled locked team can read below 1. The verdict
 * wins.
 *
 * Ties at the last slot count as out, as in `locks.ts`: a team is inside when
 * fewer than `lockSlots` OTHER pool teams draw at or above its total.
 */
import { mulberry32 } from "../algorithms/simulation/rankSimulation.js";
import { awardTakesSlot, pointsRaceSlots, type QualifierSets } from "./locks.js";
import { EmptyDistributionError, InvalidDenominatorError } from "./pointSummary.js";

/**
 * XORed into the caller's seed. A separate random stream, so these draws cannot
 * move any other seeded output. Changing it changes every chance.
 */
export const ADVANCEMENT_CHANCE_STREAM_SALT = 0x3f0d_51a7;

/**
 * One team's grand total: a dense array indexed by point value, plus the
 * denominator it sums to. A finished team is a point mass.
 */
export interface AdvancementChanceTeam {
  readonly teamKey: string;
  /**
   * The team's grand total. In champ mode, on a team with `dcmp`, this is the
   * district part alone. On a team with `jointEventKeys`, it is the points
   * OUTSIDE those events.
   */
  readonly counts: ArrayLike<number>;
  readonly denominator: number;
  /**
   * Champ mode only: the District Championship part, drawn in the same run as
   * the district part.
   *
   * - `counts`/`denominator`: the DCMP subtotal.
   * - `fieldChance`: the chance the team is in the DCMP field.
   * - `winChance`: the chance it is on the winning alliance. A run marks it a
   *   winner when its DCMP draw is in the top `winChance` share.
   */
  readonly dcmp?: AdvancementChanceDcmpPart;
  /**
   * Legacy mode only: the `jointEvents` this team reads points from, each named
   * once and each listing this team. Refused in champ mode.
   */
  readonly jointEventKeys?: readonly string[];
}

/**
 * One event's per run totals: `totals[run * teamKeys.length + j]` is team `j`'s
 * event total in run `run`. Read only.
 */
export interface AdvancementChanceJointEvent {
  readonly eventKey: string;
  readonly teamKeys: readonly string[];
  readonly runs: number;
  readonly totals: Uint8Array | Uint16Array;
}

/** One team's District Championship part (see `AdvancementChanceTeam.dcmp`). */
export interface AdvancementChanceDcmpPart {
  readonly counts: ArrayLike<number>;
  readonly denominator: number;
  readonly fieldChance: number;
  readonly winChance: number;
}

/** One weighted team inside an award draw spec. A weight of zero never picks. */
export interface AdvancementChanceWeightedTeam {
  readonly teamKey: string;
  readonly weight: number;
}

/**
 * Champ mode only: one judged DCMP award drawn per run.
 *
 * `countWeights` is indexed by how many of the award are handed out.
 * `candidates` are already eligible. Each of `pendingEvents` adds one entrant
 * per run, picked by weight, for a district award still to come.
 */
export interface AdvancementChanceAwardDraw {
  readonly awardType: number;
  readonly countWeights: readonly number[];
  readonly candidates: readonly AdvancementChanceWeightedTeam[];
  readonly pendingEvents: readonly {
    readonly eventKey: string;
    readonly entrants: readonly AdvancementChanceWeightedTeam[];
  }[];
}

/** One district at one position. */
export interface AdvancementChanceInputs {
  readonly teams: readonly AdvancementChanceTeam[];
  /** TBA's `dcmpSlots`. If unknown the caller refuses; never guess. */
  readonly slots: number;
  /** The consuming award qualifiers at this position, as the verdicts saw them. */
  readonly awardQualified: readonly string[];
  /** Empty at the district tier. */
  readonly prequalified: readonly string[];
  /** One slot held back per district event whose Impact award is still to come. */
  readonly reservedSlots: number;
  /** Champ mode only, drawn in this order. No `dcmp` part and no draws is legacy mode. */
  readonly awardDraws?: readonly AdvancementChanceAwardDraw[];
  /** Legacy mode only. An event no pool team names consumes no randomness. */
  readonly jointEvents?: readonly AdvancementChanceJointEvent[];
}

/**
 * One run as the optional observer sees it. A test seam: the arrays are reused
 * buffers, valid only during the callback. Observing consumes no randomness.
 * Legacy mode only.
 */
export interface AdvancementChanceObservation {
  readonly run: number;
  /** The points-competing pool, in input order. */
  readonly poolKeys: readonly string[];
  /** Each pool team's drawn season total this run. */
  readonly totals: Int32Array;
  /** The part of each total read from joint events. */
  readonly jointPoints: Int32Array;
  /** Per `jointEvents` entry: the run index drawn, or -1 if no pool team names it. */
  readonly eventIndices: Int32Array;
}

export interface AdvancementChanceResult {
  readonly draws: number;
  /** The reserved count the runs were ranked against. */
  readonly lockSlots: number;
  /** The unreserved count, used for the simulated line. */
  readonly pointsSlots: number;
  /** `teamKey -> chance in [0, 1]`, for the points pool only. Award qualifiers and prequalified teams are absent. */
  readonly chanceByTeam: ReadonlyMap<string, number>;
  /**
   * The simulated line per run: the `pointsSlots`th highest total. It uses
   * `pointsSlots`, not `lockSlots`, because the published cut line is taken on
   * the unreserved count. Absent (never empty or zero filled) when there are no
   * points slots or too few pool teams. In champ mode a run with no line is NaN,
   * and the array is absent only when no run has one.
   */
  readonly cutoffByRun?: Float64Array;
  /** Champ mode diagnostic: per run, how many ranked teams the drawn winners and awards took a slot from. */
  readonly awardSlotsByRun?: Int32Array;
  /**
   * Champ mode diagnostic: per run, how many of those ranked below the static
   * `pointsSlots`. These are the slots that move the line.
   */
  readonly outsideAwardSlotsByRun?: Int32Array;
  /** Champ mode: runs with no line, because the drawn winners and awards used up the slots. */
  readonly runsWithoutLine?: number;
}

/**
 * An input this module refuses to compute over. Refused rather than worked
 * around, because a bad input still yields a number that looks like a chance.
 */
export class AdvancementChanceInputError extends Error {
  constructor(message: string) {
    super(`advancementChances: ${message}`);
    this.name = "AdvancementChanceInputError";
  }
}

/** One team's cumulative distribution and the top index a draw may land on. */
interface DrawTable {
  readonly cumulative: Float64Array;
  readonly maxValue: number;
}

/**
 * Builds a team's inverse CDF. Normalized by the observed mass, not by
 * `denominator`, so a mismatch cannot pile leftover draws on the last index.
 */
function drawTableFor(team: Pick<AdvancementChanceTeam, "teamKey" | "counts" | "denominator">): DrawTable {
  if (!Number.isFinite(team.denominator) || team.denominator <= 0) {
    throw new InvalidDenominatorError("advancementChances", team.denominator);
  }
  const length = team.counts.length;
  const cumulative = new Float64Array(length);
  let mass = 0;
  for (let i = 0; i < length; i++) {
    const count = team.counts[i]!;
    if (!Number.isFinite(count) || count < 0) {
      throw new AdvancementChanceInputError(`team ${team.teamKey} carries a negative or non finite count at ${String(i)}`);
    }
    mass += count;
    cumulative[i] = mass;
  }
  if (!(mass > 0)) throw new EmptyDistributionError("advancementChances", team.denominator);
  for (let i = 0; i < length; i++) cumulative[i] = cumulative[i]! / mass;
  return { cumulative, maxValue: length - 1 };
}

/** The first index whose cumulative mass exceeds `u`. */
function drawValue(table: DrawTable, u: number): number {
  const { cumulative, maxValue } = table;
  let lo = 0;
  let hi = maxValue;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cumulative[mid]! > u) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * Every pool team's chance of qualifying on district points. Deterministic in
 * `seed`. Each run is O(teams + maxTotal): a counting histogram, no sort.
 */
export function advancementChances(
  inputs: AdvancementChanceInputs,
  draws: number,
  seed: number,
  observer?: (observation: AdvancementChanceObservation) => void
): AdvancementChanceResult {
  if (!Number.isInteger(draws) || draws < 1) {
    throw new AdvancementChanceInputError(`draws must be a positive integer, got ${String(draws)}`);
  }
  if (!Number.isFinite(seed)) throw new AdvancementChanceInputError(`seed must be finite, got ${String(seed)}`);
  if (!Number.isInteger(inputs.slots) || inputs.slots < 0) {
    throw new AdvancementChanceInputError(`slots must be a non negative integer, got ${String(inputs.slots)}`);
  }
  if (!Number.isInteger(inputs.reservedSlots)) {
    throw new AdvancementChanceInputError(`reservedSlots must be an integer, got ${String(inputs.reservedSlots)}`);
  }
  if (inputs.teams.length === 0) throw new AdvancementChanceInputError("no teams were supplied");

  const seen = new Set<string>();
  for (const team of inputs.teams) {
    if (seen.has(team.teamKey)) throw new AdvancementChanceInputError(`team ${team.teamKey} appears twice`);
    seen.add(team.teamKey);
  }

  const qualifiers: QualifierSets = {
    awardQualified: new Set(inputs.awardQualified),
    prequalified: new Set(inputs.prequalified),
  };
  const narrowed = pointsRaceSlots(
    inputs.teams.map((team) => team.teamKey),
    inputs.slots,
    qualifiers,
    inputs.reservedSlots
  );
  const poolKeys = new Set(narrowed.poolKeys);
  const pool = inputs.teams.filter((team) => poolKeys.has(team.teamKey));
  const lockSlots = narrowed.lockSlots;
  const pointsSlots = narrowed.pointsSlots;

  // Champ mode refuses joint events: a half applied joint draw is worse than none.
  if (isChampMode(inputs)) {
    if ((inputs.jointEvents?.length ?? 0) > 0 || inputs.teams.some((team) => team.jointEventKeys !== undefined)) {
      throw new AdvancementChanceInputError("joint events are legacy mode only; champ mode draws every team on its own");
    }
    return champAdvancementChances(inputs, draws, seed, narrowed, qualifiers);
  }

  const jointByKey = validateJointEvents(inputs);

  const chanceByTeam = new Map<string, number>();
  // An empty pool reports both slot counts and no `cutoffByRun`.
  if (pool.length === 0) return { draws, lockSlots, pointsSlots, chanceByTeam };

  const tables = pool.map(drawTableFor);
  const joint = prepareJointDraw(pool, inputs.jointEvents ?? [], jointByKey);
  let maxValue = 0;
  for (let i = 0; i < pool.length; i++) maxValue = Math.max(maxValue, tables[i]!.maxValue + joint.maxJointByTeam[i]!);

  const rng = mulberry32(seed ^ ADVANCEMENT_CHANCE_STREAM_SALT);
  const totals = new Int32Array(pool.length);
  const histogram = new Int32Array(maxValue + 1);
  const atOrAbove = new Int32Array(maxValue + 1);
  const insideRuns = new Int32Array(pool.length);
  const cutoffByRun = pointsSlots >= 1 && pool.length >= pointsSlots ? new Float64Array(draws) : undefined;
  const referenced = joint.referenced;
  const rowOffset = new Int32Array(referenced.length);
  const jointPoints = new Int32Array(pool.length);
  const eventIndices = new Int32Array((inputs.jointEvents ?? []).length).fill(-1);
  const observedKeys = observer === undefined ? [] : pool.map((team) => team.teamKey);

  // The order random numbers are drawn in is part of the contract. Per run:
  //   1. One uniform per referenced joint event, in `jointEvents` order, which
  //      picks its run index.
  //   2. One uniform per pool team, in input order, for its `counts`. Joint
  //      values are then read and consume nothing.
  for (let run = 0; run < draws; run++) {
    histogram.fill(0);
    for (let r = 0; r < referenced.length; r++) {
      const event = referenced[r]!;
      const index = Math.min(Math.floor(rng() * event.runs), event.runs - 1);
      rowOffset[r] = index * event.width;
      eventIndices[event.inputIndex] = index;
    }
    for (let i = 0; i < pool.length; i++) {
      let value = drawValue(tables[i]!, rng());
      let fromJoint = 0;
      for (let k = joint.start[i]!; k < joint.start[i + 1]!; k++) {
        const r = joint.ref[k]!;
        fromJoint += referenced[r]!.totals[rowOffset[r]! + joint.column[k]!]!;
      }
      value += fromJoint;
      jointPoints[i] = fromJoint;
      totals[i] = value;
      histogram[value] = histogram[value]! + 1;
    }
    let running = 0;
    let line = -1;
    for (let value = maxValue; value >= 0; value--) {
      running += histogram[value]!;
      atOrAbove[value] = running;
      // The simulated line: the largest value at which the running count reaches `pointsSlots`.
      if (line < 0 && running >= pointsSlots) line = value;
    }
    if (cutoffByRun !== undefined) cutoffByRun[run] = line;
    for (let i = 0; i < pool.length; i++) {
      // `atOrAbove` counts this team, so this is "fewer than `lockSlots` others".
      if (atOrAbove[totals[i]!]! <= lockSlots) insideRuns[i] = insideRuns[i]! + 1;
    }
    if (observer !== undefined) observer({ run, poolKeys: observedKeys, totals, jointPoints, eventIndices });
  }

  for (let i = 0; i < pool.length; i++) chanceByTeam.set(pool[i]!.teamKey, insideRuns[i]! / draws);
  return { draws, lockSlots, pointsSlots, chanceByTeam, ...(cutoffByRun === undefined ? {} : { cutoffByRun }) };
}

interface ValidatedJointEvent {
  readonly event: AdvancementChanceJointEvent;
  readonly inputIndex: number;
  readonly columnByTeam: ReadonlyMap<string, number>;
}

/** Every refusal of the joint inputs, before any draw. */
function validateJointEvents(inputs: AdvancementChanceInputs): ReadonlyMap<string, ValidatedJointEvent> {
  const byKey = new Map<string, ValidatedJointEvent>();
  (inputs.jointEvents ?? []).forEach((event, inputIndex) => {
    if (byKey.has(event.eventKey)) throw new AdvancementChanceInputError(`joint event ${event.eventKey} appears twice`);
    if (!Number.isInteger(event.runs) || event.runs < 1) {
      throw new AdvancementChanceInputError(`joint event ${event.eventKey} carries runs ${String(event.runs)}, not a positive integer`);
    }
    if (event.totals.length !== event.runs * event.teamKeys.length) {
      throw new AdvancementChanceInputError(
        `joint event ${event.eventKey} carries ${String(event.totals.length)} totals, not runs x teams = ${String(event.runs * event.teamKeys.length)}`
      );
    }
    const columnByTeam = new Map<string, number>();
    event.teamKeys.forEach((teamKey, column) => {
      if (columnByTeam.has(teamKey)) throw new AdvancementChanceInputError(`joint event ${event.eventKey} lists ${teamKey} twice`);
      columnByTeam.set(teamKey, column);
    });
    byKey.set(event.eventKey, { event, inputIndex, columnByTeam });
  });
  for (const team of inputs.teams) {
    const named = new Set<string>();
    for (const eventKey of team.jointEventKeys ?? []) {
      if (named.has(eventKey)) throw new AdvancementChanceInputError(`team ${team.teamKey} names joint event ${eventKey} twice`);
      named.add(eventKey);
      const found = byKey.get(eventKey);
      if (found === undefined) throw new AdvancementChanceInputError(`team ${team.teamKey} names unknown joint event ${eventKey}`);
      if (!found.columnByTeam.has(team.teamKey)) {
        throw new AdvancementChanceInputError(`team ${team.teamKey} names joint event ${eventKey}, which does not list it`);
      }
    }
  }
  return byKey;
}

interface ReferencedJointEvent {
  readonly inputIndex: number;
  readonly runs: number;
  readonly width: number;
  readonly totals: Uint8Array | Uint16Array;
}

interface PreparedJointDraw {
  /** The events some pool team names, in `jointEvents` input order. */
  readonly referenced: readonly ReferencedJointEvent[];
  /** Pool team `i`'s joint reads are `ref[k]`/`column[k]` for `k` in `start[i]` to `start[i + 1]`. */
  readonly start: Int32Array;
  readonly ref: Int32Array;
  readonly column: Int32Array;
  /** Per pool team: the sum of its joint columns' maxima, to size the histogram. */
  readonly maxJointByTeam: Int32Array;
}

function prepareJointDraw(
  pool: readonly AdvancementChanceTeam[],
  jointEvents: readonly AdvancementChanceJointEvent[],
  byKey: ReadonlyMap<string, ValidatedJointEvent>
): PreparedJointDraw {
  const referencedInputs = new Set<number>();
  for (const team of pool) for (const eventKey of team.jointEventKeys ?? []) referencedInputs.add(byKey.get(eventKey)!.inputIndex);
  const referenced: ReferencedJointEvent[] = [];
  const refOfInput = new Map<number, number>();
  jointEvents.forEach((event, inputIndex) => {
    if (!referencedInputs.has(inputIndex)) return;
    refOfInput.set(inputIndex, referenced.length);
    referenced.push({ inputIndex, runs: event.runs, width: event.teamKeys.length, totals: event.totals });
  });

  const start = new Int32Array(pool.length + 1);
  const ref: number[] = [];
  const column: number[] = [];
  const maxJointByTeam = new Int32Array(pool.length);
  pool.forEach((team, i) => {
    start[i] = ref.length;
    for (const eventKey of team.jointEventKeys ?? []) {
      const validated = byKey.get(eventKey)!;
      const r = refOfInput.get(validated.inputIndex)!;
      const c = validated.columnByTeam.get(team.teamKey)!;
      const event = referenced[r]!;
      let max = 0;
      for (let run = 0; run < event.runs; run++) max = Math.max(max, event.totals[run * event.width + c]!);
      maxJointByTeam[i] = maxJointByTeam[i]! + max;
      ref.push(r);
      column.push(c);
    }
  });
  start[pool.length] = ref.length;
  return { referenced, start, ref: Int32Array.from(ref), column: Int32Array.from(column), maxJointByTeam };
}

/** Legacy mode is no `dcmp` part and no award draw. */
function isChampMode(inputs: AdvancementChanceInputs): boolean {
  if ((inputs.awardDraws?.length ?? 0) > 0) return true;
  return inputs.teams.some((team) => team.dcmp !== undefined);
}

function isUnitInterval(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function assertWeight(where: string, teamKey: unknown, weight: unknown): void {
  if (typeof teamKey !== "string" || teamKey.length === 0) {
    throw new AdvancementChanceInputError(`${where} carries a team without a key`);
  }
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) {
    throw new AdvancementChanceInputError(`${where} carries a negative or non finite weight for ${teamKey}`);
  }
}

/** One award draw reduced to typed arrays over its candidate list. */
interface PreparedAwardDraw {
  /** Running sum of the count weights, normalized to 1. */
  readonly countCumulative: Float64Array;
  /** Pick uniforms consumed per run, whatever the drawn count. */
  readonly pickUniforms: number;
  /** Candidate slot to ranked team index, or -1 for a key not in `inputs.teams`. */
  readonly rankedIndex: Int32Array;
  /** Static candidates' weights; zero for a team only a pending event can add. */
  readonly baseWeights: Float64Array;
  readonly pending: readonly {
    readonly universeIndex: Int32Array;
    readonly weights: Float64Array;
    readonly cumulative: Float64Array;
    readonly total: number;
  }[];
}

function prepareAwardDraw(draw: AdvancementChanceAwardDraw, rankedIndexByKey: ReadonlyMap<string, number>, index: number): PreparedAwardDraw {
  const where = `award draw ${String(index)}`;
  if (!Array.isArray(draw.countWeights) || draw.countWeights.length === 0) {
    throw new AdvancementChanceInputError(`${where} carries no count weights`);
  }
  let countTotal = 0;
  for (const weight of draw.countWeights) {
    if (typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) {
      throw new AdvancementChanceInputError(`${where} carries a negative or non finite count weight`);
    }
    countTotal += weight;
  }
  if (!(countTotal > 0)) throw new AdvancementChanceInputError(`${where} count weights sum to zero`);
  const countCumulative = new Float64Array(draw.countWeights.length);
  let runningCount = 0;
  for (let i = 0; i < draw.countWeights.length; i++) {
    runningCount += draw.countWeights[i]!;
    countCumulative[i] = runningCount / countTotal;
  }

  const universe = new Map<string, number>();
  const keys: string[] = [];
  const slotFor = (teamKey: string): number => {
    let slot = universe.get(teamKey);
    if (slot === undefined) {
      slot = keys.length;
      universe.set(teamKey, slot);
      keys.push(teamKey);
    }
    return slot;
  };

  const baseByKey = new Map<string, number>();
  for (const candidate of draw.candidates) {
    assertWeight(`${where} candidate`, candidate.teamKey, candidate.weight);
    // Duplicates keep the larger weight.
    baseByKey.set(candidate.teamKey, Math.max(baseByKey.get(candidate.teamKey) ?? 0, candidate.weight));
    slotFor(candidate.teamKey);
  }
  const pendingSlots: { universeIndex: number[]; weights: number[] }[] = [];
  for (const event of draw.pendingEvents) {
    const universeIndex: number[] = [];
    const weights: number[] = [];
    for (const entrant of event.entrants) {
      assertWeight(`${where} pending event ${String(event.eventKey)} entrant`, entrant.teamKey, entrant.weight);
      universeIndex.push(slotFor(entrant.teamKey));
      weights.push(entrant.weight);
    }
    pendingSlots.push({ universeIndex, weights });
  }

  const rankedIndex = new Int32Array(keys.length);
  const baseWeights = new Float64Array(keys.length);
  keys.forEach((teamKey, slot) => {
    rankedIndex[slot] = rankedIndexByKey.get(teamKey) ?? -1;
    baseWeights[slot] = baseByKey.get(teamKey) ?? 0;
  });

  return {
    countCumulative,
    pickUniforms: draw.countWeights.length - 1,
    rankedIndex,
    baseWeights,
    pending: pendingSlots.map(({ universeIndex, weights }) => {
      const cumulative = new Float64Array(weights.length);
      let sum = 0;
      weights.forEach((weight, i) => {
        sum += weight;
        cumulative[i] = sum;
      });
      return { universeIndex: Int32Array.from(universeIndex), weights: Float64Array.from(weights), cumulative, total: sum };
    }),
  };
}

/** One weighted pick, or -1 when nothing has weight. */
function pickWeighted(weights: Float64Array, u: number): number {
  let total = 0;
  for (let i = 0; i < weights.length; i++) total += weights[i]!;
  if (!(total > 0)) return -1;
  const target = u * total;
  let running = 0;
  let last = -1;
  for (let i = 0; i < weights.length; i++) {
    const weight = weights[i]!;
    if (!(weight > 0)) continue;
    last = i;
    running += weight;
    if (running > target) return i;
  }
  // Floating point guard.
  return last;
}

/**
 * The champ run. Per run, the DCMP winning alliance and its Impact, Engineering
 * Inspiration and Rookie All Star winners are drawn first, removed from the pool
 * with the slots they take, and only then is the line read off the teams left.
 * Posted awards are facts in `awardQualified`. Drawn awards never reach a
 * verdict.
 *
 * `W` is the run's winners plus award winners as a set, so a team drawn twice
 * takes one slot. A team not in `inputs.teams`, or prequalified, takes none. A
 * team counts as inside when it is in `W`, or when fewer than the run's lock
 * slots of other pool teams drew at or above it.
 */
function champAdvancementChances(
  inputs: AdvancementChanceInputs,
  draws: number,
  seed: number,
  narrowed: ReturnType<typeof pointsRaceSlots>,
  qualifiers: QualifierSets
): AdvancementChanceResult {
  for (const team of inputs.teams) {
    if (team.dcmp === undefined) continue;
    if (!isUnitInterval(team.dcmp.fieldChance)) {
      throw new AdvancementChanceInputError(`team ${team.teamKey} carries a field chance outside [0, 1]`);
    }
    if (!isUnitInterval(team.dcmp.winChance)) {
      throw new AdvancementChanceInputError(`team ${team.teamKey} carries a win chance outside [0, 1]`);
    }
  }

  const rankedIndexByKey = new Map(inputs.teams.map((team, index) => [team.teamKey, index] as const));
  const awardDraws = (inputs.awardDraws ?? []).map((draw, index) => prepareAwardDraw(draw, rankedIndexByKey, index));

  const awardQualified = new Set(inputs.awardQualified);
  const poolKeys = new Set(narrowed.poolKeys);
  const pool = inputs.teams.filter((team) => poolKeys.has(team.teamKey));
  const staticPointsSlots = narrowed.pointsSlots;
  const lockSlots = narrowed.lockSlots;
  const reserved = Math.max(inputs.reservedSlots, 0);
  // `staticPointsSlots` already has posted award qualifiers taken off.

  const chanceByTeam = new Map<string, number>();
  if (pool.length === 0) return { draws, lockSlots, pointsSlots: staticPointsSlots, chanceByTeam };

  const districtTables = pool.map(drawTableFor);
  const dcmpTables = pool.map((team) =>
    team.dcmp === undefined ? undefined : drawTableFor({ teamKey: team.teamKey, counts: team.dcmp.counts, denominator: team.dcmp.denominator })
  );
  let maxValue = 0;
  for (let i = 0; i < pool.length; i++) maxValue = Math.max(maxValue, districtTables[i]!.maxValue + (dcmpTables[i]?.maxValue ?? 0));

  const poolRankedIndex = Int32Array.from(pool.map((team) => rankedIndexByKey.get(team.teamKey)!));
  const poolIndexOfRanked = new Int32Array(inputs.teams.length).fill(-1);
  poolRankedIndex.forEach((ranked, i) => {
    poolIndexOfRanked[ranked] = i;
  });
  // A drawn win takes a new slot only from a team that is not already a posted
  // award qualifier and not prequalified. Built before the loop so no draw moves.
  const rankedDrawnTakesNewSlot = Uint8Array.from(
    inputs.teams.map((team) => (!awardQualified.has(team.teamKey) && awardTakesSlot(team.teamKey, qualifiers) ? 1 : 0))
  );

  const rng = mulberry32(seed ^ ADVANCEMENT_CHANCE_STREAM_SALT);
  const totals = new Int32Array(pool.length);
  // One spare index so "strictly above the top value" reads 0.
  const histogram = new Int32Array(maxValue + 2);
  const atOrAbove = new Int32Array(maxValue + 2);
  const insideRuns = new Int32Array(pool.length);
  const inW = new Uint8Array(inputs.teams.length);
  const wList: number[] = [];
  const weights = awardDraws.map((draw) => new Float64Array(draw.baseWeights.length));
  const cutoffByRun = new Float64Array(draws);
  const awardSlotsByRun = new Int32Array(draws);
  const outsideAwardSlotsByRun = new Int32Array(draws);
  let runsWithALine = 0;

  const markW = (ranked: number): void => {
    if (ranked < 0 || inW[ranked] === 1) return;
    inW[ranked] = 1;
    wList.push(ranked);
  };

  // The order random numbers are drawn in is part of the contract. Per run:
  //   1. Per pool team, in input order: one uniform for its district value; with
  //      a `dcmp` part, always two more: `u1` for membership and `u2` for the
  //      DCMP value.
  //   2. Per award draw, in order: one uniform for the count `k` (always); one
  //      per pending event; then exactly `countWeights.length - 1` pick
  //      uniforms, of which the first `k` are used.
  for (let run = 0; run < draws; run++) {
    for (const ranked of wList) inW[ranked] = 0;
    wList.length = 0;

    for (let i = 0; i < pool.length; i++) {
      let value = drawValue(districtTables[i]!, rng());
      const dcmp = pool[i]!.dcmp;
      if (dcmp !== undefined) {
        const u1 = rng();
        const u2 = rng();
        if (u1 < dcmp.fieldChance) {
          value += drawValue(dcmpTables[i]!, u2);
          if (dcmp.winChance > 0 && u2 >= 1 - dcmp.winChance) markW(poolRankedIndex[i]!);
        }
      }
      totals[i] = value;
    }

    for (let d = 0; d < awardDraws.length; d++) {
      const draw = awardDraws[d]!;
      const drawWeights = weights[d]!;
      const uCount = rng();
      let k = 0;
      while (k < draw.countCumulative.length - 1 && !(draw.countCumulative[k]! > uCount)) k++;
      drawWeights.set(draw.baseWeights);
      for (const event of draw.pending) {
        const u = rng();
        if (!(event.total > 0)) continue;
        const target = u * event.total;
        let pick = -1;
        for (let e = 0; e < event.cumulative.length; e++) {
          if (!(event.weights[e]! > 0)) continue;
          pick = e;
          if (event.cumulative[e]! > target) break;
        }
        if (pick < 0) continue;
        const slot = event.universeIndex[pick]!;
        drawWeights[slot] = Math.max(drawWeights[slot]!, event.weights[pick]!);
      }
      for (let j = 0; j < draw.pickUniforms; j++) {
        const u = rng();
        if (j >= k) continue;
        const slot = pickWeighted(drawWeights, u);
        if (slot < 0) continue;
        drawWeights[slot] = 0;
        markW(draw.rankedIndex[slot]!);
      }
    }

    // Slots taken by `W`, off the static count.
    let drawnConsumed = 0;
    for (const ranked of wList) if (rankedDrawnTakesNewSlot[ranked] === 1) drawnConsumed += 1;
    awardSlotsByRun[run] = drawnConsumed;
    const pointsSlots = Math.max(staticPointsSlots - drawnConsumed, 0);
    const runLockSlots = Math.max(pointsSlots - reserved, 0);

    // Outside diagnostic, on the whole static pool before removal: a member of
    // `W` is outside when at least the static `pointsSlots` drew strictly above.
    histogram.fill(0);
    for (let i = 0; i < pool.length; i++) histogram[totals[i]!] = histogram[totals[i]!]! + 1;
    atOrAbove[maxValue + 1] = 0;
    for (let value = maxValue; value >= 0; value--) atOrAbove[value] = atOrAbove[value + 1]! + histogram[value]!;
    let outside = 0;
    let removed = 0;
    for (const ranked of wList) {
      const i = poolIndexOfRanked[ranked]!;
      if (i < 0) continue;
      if (atOrAbove[totals[i]! + 1]! >= staticPointsSlots) outside += 1;
      histogram[totals[i]!] = histogram[totals[i]!]! - 1;
      removed += 1;
    }
    outsideAwardSlotsByRun[run] = outside;

    // Remove `W`, then read the line off the pool left.
    let running = 0;
    let line = -1;
    for (let value = maxValue; value >= 0; value--) {
      running += histogram[value]!;
      atOrAbove[value] = running;
      if (line < 0 && pointsSlots >= 1 && running >= pointsSlots) line = value;
    }
    // A run with no points qualifier left has no line: NaN, not a number.
    if (pointsSlots < 1 || pool.length - removed < pointsSlots) {
      cutoffByRun[run] = Number.NaN;
    } else {
      cutoffByRun[run] = line;
      runsWithALine += 1;
    }

    for (let i = 0; i < pool.length; i++) {
      if (inW[poolRankedIndex[i]!] === 1) {
        insideRuns[i] = insideRuns[i]! + 1;
        continue;
      }
      if (atOrAbove[totals[i]!]! <= runLockSlots) insideRuns[i] = insideRuns[i]! + 1;
    }
  }

  for (let i = 0; i < pool.length; i++) chanceByTeam.set(pool[i]!.teamKey, insideRuns[i]! / draws);
  return {
    draws,
    lockSlots,
    pointsSlots: staticPointsSlots,
    chanceByTeam,
    // Runs without a line carry NaN, so the line is read given that one exists,
    // as TBA publishes one only where a team qualified on points.
    ...(runsWithALine > 0 ? { cutoffByRun } : {}),
    runsWithoutLine: draws - runsWithALine,
    awardSlotsByRun,
    outsideAwardSlotsByRun,
  };
}
