/**
 * Builds one event's pre-schedule sidecar: synthetic qualification schedules,
 * priced through the caller's `predict`, plus the baked rank distribution.
 *
 * Pure: no I/O and no clock. Seeds are hashes of fixed inputs, so republishing
 * the same corpus gives byte identical files.
 */
import {
  PAGE_ARTIFACT_SCHEMA_VERSION,
  PreScheduleArtifactSchema,
  type PreScheduleArtifact,
} from "./pageArtifacts.js";
import { DEFAULT_RESTARTS, generateSchedule, type ScheduleMatch } from "./generatedSchedules.js";
import { roundPmf } from "./rounding.js";
import {
  mulberry32,
  simulateRanks,
  type SimMatchInput,
  type SimMatchOutcomeInput,
  type SimTeamBaseline,
} from "../core/algorithms/simulation/rankSimulation.js";
import type { Prediction, UpcomingMatch } from "../core/algorithms/types.js";

/** A pmf missing partway through a schedule is corruption. One missing on the first match just means no RP model (`null`). */
export class PreSchedulePricingError extends Error {
  /** `missing` names what vanished. */
  constructor(syntheticMatchKey: string, missing: "redRpPmf/blueRpPmf" | "the RP decomposition" = "redRpPmf/blueRpPmf") {
    super(
      `buildPreScheduleArtifact: predict returned no ${missing} for synthetic match "${syntheticMatchKey}" after pricing earlier matches successfully — a pmf that goes missing partway through a schedule is corruption, not an RP-less algorithm`
    );
    this.name = "PreSchedulePricingError";
  }
}

/** The coupled draw input, or `undefined` unless all five RP decomposition fields exist. Outcome RPs are small integers, so only the pmfs are rounded. */
function buildOutcomeInput(prediction: Prediction): SimMatchOutcomeInput | undefined {
  if (
    prediction.matchOutcomePmf === undefined ||
    prediction.redOutcomeRp === undefined ||
    prediction.blueOutcomeRp === undefined ||
    prediction.redBonusRpPmf === undefined ||
    prediction.blueBonusRpPmf === undefined
  ) {
    return undefined;
  }
  return {
    outcomePmf: roundPmf(prediction.matchOutcomePmf),
    redOutcomeRp: prediction.redOutcomeRp,
    blueOutcomeRp: prediction.blueOutcomeRp,
    redBonusRpPmf: roundPmf(prediction.redBonusRpPmf),
    blueBonusRpPmf: roundPmf(prediction.blueBonusRpPmf),
  };
}

export interface PreScheduleBuildParams {
  readonly eventKey: string;
  readonly season: number;
  /** Required: the RP fold gates pmf production on `isRpEligibleEventType`. */
  readonly eventType: number;
  /**
   * TBA week, 0 indexed, or `null`. Never default to 0: that is a real week and
   * would put synthetic matches in the week 1 calibration population.
   */
  readonly week: number | null;
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  readonly roster: readonly string[];
  readonly matchesPerTeam: number;
  readonly pricedFrom: "pre-event-walk-forward" | "current-state";
  readonly scheduleCount: number;
  readonly drawsPerSchedule: number;
  readonly generation: string;
  readonly computedAt: string;
  /** Already bound to the right walk-forward state; pure. */
  readonly predict: (match: UpcomingMatch) => Prediction;
}

/** FNV-1a 32 bit. Every seed here comes through this. */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Cells of (roster size, matches per team) kept. An all seasons presim run
 * reaches 171 (74 MB); a cap of 128 evicted and regenerated, 512 holds all.
 */
export const SCHEDULE_STRUCTURE_CACHE_CELLS = 512;

/** The surrogate flag is the top bit of a slot's code unit. */
const NARROW_SURROGATE_BIT = 0x80;
const WIDE_SURROGATE_BIT = 0x8000;
/** Larger rosters need two bytes per slot. */
const NARROW_MAX_TEAMS = NARROW_SURROGATE_BIT;

type EncodedStructure = Uint8Array | Uint16Array;

/** Six code units per match, red then blue. */
function encodeStructure(structure: readonly ScheduleMatch[], numTeams: number): EncodedStructure {
  const wide = numTeams > NARROW_MAX_TEAMS;
  const flagBit = wide ? WIDE_SURROGATE_BIT : NARROW_SURROGATE_BIT;
  const encoded = wide ? new Uint16Array(structure.length * 6) : new Uint8Array(structure.length * 6);
  for (let m = 0; m < structure.length; m++) {
    const match = structure[m]!;
    for (let pos = 0; pos < 3; pos++) {
      encoded[m * 6 + pos] = match.red[pos]! | (match.redSurrogate[pos] === true ? flagBit : 0);
      encoded[m * 6 + 3 + pos] = match.blue[pos]! | (match.blueSurrogate[pos] === true ? flagBit : 0);
    }
  }
  return encoded;
}

function decodeStructure(encoded: EncodedStructure): ScheduleMatch[] {
  const flagBit = encoded instanceof Uint16Array ? WIDE_SURROGATE_BIT : NARROW_SURROGATE_BIT;
  const indexMask = flagBit - 1;
  const matches: ScheduleMatch[] = [];
  for (let offset = 0; offset < encoded.length; offset += 6) {
    const red: number[] = [];
    const blue: number[] = [];
    const redSurrogate: boolean[] = [];
    const blueSurrogate: boolean[] = [];
    for (let pos = 0; pos < 3; pos++) {
      const r = encoded[offset + pos]!;
      const b = encoded[offset + 3 + pos]!;
      red.push(r & indexMask);
      blue.push(b & indexMask);
      redSurrogate.push((r & flagBit) !== 0);
      blueSurrogate.push((b & flagBit) !== 0);
    }
    matches.push({ red, blue, redSurrogate, blueSurrogate });
  }
  return matches;
}

/**
 * Bounded LRU memo of pairing structures, shared across events of one shape.
 * Transparent: the result depends only on (numTeams, matchesPerTeam, k), so the
 * cache can never change a published byte. Reads return fresh arrays.
 */
export class ScheduleStructureCache {
  readonly maxCells: number;
  readonly #cells = new Map<string, Map<number, EncodedStructure>>();

  constructor(maxCells: number) {
    if (!Number.isInteger(maxCells) || maxCells < 1) {
      throw new Error(`ScheduleStructureCache: maxCells must be a positive integer, got ${String(maxCells)}`);
    }
    this.maxCells = maxCells;
  }

  /** Cells held, never above `maxCells`. */
  get cellCount(): number {
    return this.#cells.size;
  }

  /** Does not refresh recency. */
  hasCell(numTeams: number, matchesPerTeam: number): boolean {
    return this.#cells.has(`${numTeams}|${matchesPerTeam}`);
  }

  get(numTeams: number, matchesPerTeam: number, k: number): ScheduleMatch[] {
    if (!Number.isInteger(k) || k < 0) {
      throw new Error(`ScheduleStructureCache: schedule index must be a non-negative integer, got ${String(k)}`);
    }
    const cellKey = `${numTeams}|${matchesPerTeam}`;
    let cell = this.#cells.get(cellKey);
    if (cell !== undefined) {
      // Map insertion order is the LRU order.
      this.#cells.delete(cellKey);
      this.#cells.set(cellKey, cell);
      const encoded = cell.get(k);
      if (encoded !== undefined) return decodeStructure(encoded);
    }
    // Generate before touching any cell, so a refused roster changes nothing.
    const structure = generateSchedule(
      numTeams,
      matchesPerTeam,
      mulberry32(fnv1a32(`generate|${numTeams}|${matchesPerTeam}|${k}`)),
      DEFAULT_RESTARTS
    );
    if (cell === undefined) {
      while (this.#cells.size >= this.maxCells) {
        const oldest = this.#cells.keys().next().value as string;
        this.#cells.delete(oldest);
      }
      cell = new Map();
      this.#cells.set(cellKey, cell);
    }
    cell.set(k, encodeStructure(structure, numTeams));
    return structure;
  }
}

export const SHARED_STRUCTURE_CACHE = new ScheduleStructureCache(SCHEDULE_STRUCTURE_CACHE_CELLS);

/** `slots[structureSlot]` is the roster index in that slot. */
function seededShuffle(count: number, rng: () => number): number[] {
  const slots = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = slots[i]!;
    slots[i] = slots[j]!;
    slots[j] = tmp;
  }
  return slots;
}

/**
 * The only place surrogates are handled for `simulateRanks`: they play (so
 * `predict` prices the match) but get no ranking credit.
 */
export function toSimMatchInput(
  upcoming: UpcomingMatch,
  redRpPmf: readonly number[],
  blueRpPmf: readonly number[],
  outcome?: SimMatchOutcomeInput
): SimMatchInput {
  return {
    redTeamKeys: upcoming.redTeams.filter((teamKey) => !upcoming.redSurrogates.includes(teamKey)),
    blueTeamKeys: upcoming.blueTeams.filter((teamKey) => !upcoming.blueSurrogates.includes(teamKey)),
    redRpPmf,
    blueRpPmf,
    ...(outcome !== undefined ? { outcome } : {}),
  };
}

/** A synthetic match as `predict` sees it, plus its roster indices. */
interface SyntheticMatch {
  readonly upcoming: UpcomingMatch;
  readonly r: readonly number[];
  readonly b: readonly number[];
}

function buildScheduleMatches(
  params: PreScheduleBuildParams,
  sortedRoster: readonly string[],
  structure: readonly ScheduleMatch[],
  k: number,
  slots: readonly number[]
): SyntheticMatch[] {
  return structure.map((structureMatch, matchIndex) => {
    const n = matchIndex + 1; // one-based match number
    const r = structureMatch.red.map((slot) => slots[slot]!);
    const b = structureMatch.blue.map((slot) => slots[slot]!);
    const redTeams = r.map((rosterIndex) => sortedRoster[rosterIndex]!);
    const blueTeams = b.map((rosterIndex) => sortedRoster[rosterIndex]!);
    const upcoming: UpcomingMatch = {
      // `_presim` keys cannot collide with a real TBA match key.
      matchKey: `${params.eventKey}_presim${k}_qm${n}`,
      eventKey: params.eventKey,
      compLevel: "qm",
      setNumber: 1,
      matchNumber: n,
      redTeams,
      blueTeams,
      redSurrogates: redTeams.filter((_, position) => structureMatch.redSurrogate[position] === true),
      blueSurrogates: blueTeams.filter((_, position) => structureMatch.blueSurrogate[position] === true),
      eventType: params.eventType,
      week: params.week,
    };
    return { upcoming, r, b };
  });
}

export interface PricedSyntheticSchedules {
  /** Published roster and the index space for `r`/`b` and the histograms. */
  readonly sortedRoster: readonly string[];
  readonly schedules: PreScheduleArtifact["schedules"];
  /** Per schedule, with surrogates already filtered out. */
  readonly simInputsBySchedule: readonly (readonly SimMatchInput[])[];
}

/**
 * Builds and prices the schedules, or `null` for an algorithm without ranking
 * points. Shared with `districtBake.ts`: rebuilding from the published `r`/`b`
 * would put surrogates back and lose the RP decomposition.
 *
 * Throws `GeneratedScheduleError` for a roster outside the generator's range.
 */
export function buildPricedSyntheticSchedules(params: PreScheduleBuildParams): PricedSyntheticSchedules | null {
  // Sorted so the output does not depend on corpus row order.
  const sortedRoster = [...params.roster].sort();
  // Only schedule 0, so an algorithm without RP touches one structure.
  const firstStructure = SHARED_STRUCTURE_CACHE.get(sortedRoster.length, params.matchesPerTeam, 0);

  // No pmf on the first match means no RP model.
  const firstSeed = fnv1a32(`${params.eventKey}|${params.algorithmVersion}|shuffle|0`);
  const firstSlots = seededShuffle(sortedRoster.length, mulberry32(firstSeed));
  const firstScheduleMatches = buildScheduleMatches(params, sortedRoster, firstStructure, 0, firstSlots);
  const firstPrediction = params.predict(firstScheduleMatches[0]!.upcoming);
  if (firstPrediction.redRpPmf === undefined || firstPrediction.blueRpPmf === undefined) {
    return null;
  }
  // Decided once, from the first prediction.
  const firstHasDecomposition = buildOutcomeInput(firstPrediction) !== undefined;

  const schedules: PreScheduleArtifact["schedules"][number][] = [];
  const simInputsBySchedule: SimMatchInput[][] = [];

  for (let k = 0; k < params.scheduleCount; k++) {
    const seed = k === 0 ? firstSeed : fnv1a32(`${params.eventKey}|${params.algorithmVersion}|shuffle|${k}`);
    const syntheticMatches =
      k === 0
        ? firstScheduleMatches
        : buildScheduleMatches(
            params,
            sortedRoster,
            SHARED_STRUCTURE_CACHE.get(sortedRoster.length, params.matchesPerTeam, k),
            k,
            seededShuffle(sortedRoster.length, mulberry32(seed))
          );

    const publishedMatches: PreScheduleArtifact["schedules"][number]["matches"][number][] = [];
    const simInputs: SimMatchInput[] = [];
    for (let matchIndex = 0; matchIndex < syntheticMatches.length; matchIndex++) {
      const synthetic = syntheticMatches[matchIndex]!;
      // Schedule 0's first match was already priced by the probe.
      const prediction = k === 0 && matchIndex === 0 ? firstPrediction : params.predict(synthetic.upcoming);
      if (prediction.redRpPmf === undefined || prediction.blueRpPmf === undefined) {
        throw new PreSchedulePricingError(synthetic.upcoming.matchKey);
      }
      // Same rounding as `buildEventArtifact`'s real matches.
      const rp = roundPmf(prediction.redRpPmf);
      const bp = roundPmf(prediction.blueRpPmf);
      const outcome = buildOutcomeInput(prediction);
      if (firstHasDecomposition && outcome === undefined) {
        throw new PreSchedulePricingError(synthetic.upcoming.matchKey, "the RP decomposition");
      }
      publishedMatches.push({ r: [...synthetic.r], b: [...synthetic.b], rp, bp });
      simInputs.push(toSimMatchInput(synthetic.upcoming, rp, bp, outcome));
    }
    schedules.push({ seed, matches: publishedMatches });
    simInputsBySchedule.push(simInputs);
  }

  return { sortedRoster, schedules, simInputsBySchedule };
}

/**
 * One event's sidecar, or `null` for an algorithm without ranking points. The
 * result is checked with `parse`, so a builder bug cannot reach R2.
 */
export function buildPreScheduleArtifact(params: PreScheduleBuildParams): PreScheduleArtifact | null {
  const priced = buildPricedSyntheticSchedules(params);
  if (priced === null) return null;
  const { sortedRoster, schedules, simInputsBySchedule } = priced;

  // Baselines are zero: before the schedule is released nobody has played.
  const baselines: SimTeamBaseline[] = sortedRoster.map((teamKey) => ({ teamKey, earnedRpSum: 0, matchesPlayed: 0 }));
  const totals: number[][] = sortedRoster.map(() => new Array<number>(sortedRoster.length).fill(0));
  for (let k = 0; k < params.scheduleCount; k++) {
    // A distinct salt, so draws never alias the shuffle stream.
    const bakedSeed = fnv1a32(`${params.eventKey}|${params.algorithmVersion}|baked|${k}`);
    const result = simulateRanks(simInputsBySchedule[k]!, baselines, params.drawsPerSchedule, mulberry32(bakedSeed));
    for (let teamIndex = 0; teamIndex < sortedRoster.length; teamIndex++) {
      const histogram = result.rankHistograms.get(sortedRoster[teamIndex]!)!;
      const teamTotals = totals[teamIndex]!;
      for (let rank = 0; rank < histogram.length; rank++) {
        teamTotals[rank]! += histogram[rank]!;
      }
    }
  }

  const assembled = {
    schemaVersion: PAGE_ARTIFACT_SCHEMA_VERSION,
    generation: params.generation,
    computedAt: params.computedAt,
    algorithmId: params.algorithmId,
    algorithmVersion: params.algorithmVersion,
    eventKey: params.eventKey,
    season: params.season,
    pricedFrom: params.pricedFrom,
    matchesPerTeam: params.matchesPerTeam,
    roster: sortedRoster,
    schedules,
    baked: {
      draws: params.scheduleCount * params.drawsPerSchedule,
      histograms: totals,
    },
  };
  return PreScheduleArtifactSchema.parse(assembled);
}
