/**
 * Bakes one unstarted district event's per team point distributions, pooled across synthetic
 * qualification schedules. Pure (no I/O, clock or env), so a republish is byte identical.
 *
 * The weighted pick draft pmf is set here, so the publisher, the as of runner and the Champ
 * Locks DCMP bake cannot diverge. Only event level values are produced: a season grand total
 * can exceed the 256 entries `DistrictPointPmfSchema` allows.
 */
import {
  allocateEventTotalByRun,
  simulateDistrictEvent,
  encodeDistrictPointPmf,
  insufficientRosterReason,
  type DistrictAwardProfile,
  type DistrictEventTotalByRun,
  type DistrictLedgerEventInput,
  type DistrictLedgerResult,
  ZERO_AWARD_PROFILE,
} from "../core/districts/ledgerSimulation.js";
import { maxEventPoints, type DistrictTier } from "../core/districts/pointModel.js";
import { pickPositionPmfForSeason } from "../core/districts/pickDraft.js";
import type { AwardBaseRateSource } from "../core/districts/awardBaseRates.js";
import { districtEligibilityForField, type AwardSlateInput } from "../core/districts/awardSlate.js";
import type { AllianceMemberRating } from "../core/algorithms/simulation/allianceWinProbability.js";
import type { SimTeamBaseline } from "../core/algorithms/simulation/rankSimulation.js";
import type { Prediction, UpcomingMatch } from "../core/algorithms/types.js";
import { MAX_SCHEDULE_TEAMS, MIN_SCHEDULE_TEAMS } from "./generatedSchedules.js";
import { buildPricedSyntheticSchedules } from "./preSchedule.js";
import { DistrictPointPmfSchema, type DistrictPointPmf } from "./pageArtifacts.js";
import { roundPmf } from "./rounding.js";

/**
 * Synthetic schedules per event and joint draws per schedule. A district bake has few support
 * points per team, so 4,000 pooled draws are enough. `districtBake.test.ts` prints the seed
 * to seed spread and asserts only schema validity, to avoid flaky bars.
 */
export const DISTRICT_BAKE_SCHEDULE_COUNT = 40;
/** See `DISTRICT_BAKE_SCHEDULE_COUNT`. */
export const DISTRICT_BAKE_DRAWS_PER_SCHEDULE = 100;

/**
 * XORed into each schedule's shuffle seed, so the point draws never share a random stream
 * with the shuffle. Changing it changes every baked number.
 */
export const DISTRICT_BAKE_DRAW_SALT = 0x44_15_7c_a7;

/** Every reason a district event is refused a bake, each carrying its own offenders. */
export type DistrictBakeSkipReason =
  | "unrated-teams"
  | "roster-out-of-generator-range"
  | "roster-too-small-for-alliances"
  | "rp-less-algorithm";

/** One roster team's five baked category distributions for one event. */
export interface DistrictBakeRow {
  /** Zero-based position in the outcome's own `roster`. */
  readonly t: number;
  readonly teamKey: string;
  readonly qual: DistrictPointPmf;
  readonly alliance: DistrictPointPmf;
  readonly elim: DistrictPointPmf;
  readonly award: DistrictPointPmf;
  readonly total: DistrictPointPmf;
}

/** A baked event. `roster` indexes every row. */
export interface DistrictBakeBaked {
  readonly status: "baked";
  readonly eventKey: string;
  /** Ascending, no duplicates: the index space for every row's `t`. */
  readonly roster: readonly string[];
  /** `scheduleCount * drawsPerSchedule`, the pooled total. */
  readonly draws: number;
  readonly rows: readonly DistrictBakeRow[];
  /** Team key to the `awardBaseRate` fallback rung behind that team's award cell. */
  readonly awardSources: ReadonlyMap<string, AwardBaseRateSource>;
  /** Roster teams that carried no award profile and were priced with `ZERO_AWARD_PROFILE`, ascending. Empty for a fully profiled roster. */
  readonly zeroProfileTeams: readonly string[];
  /** Only with `recordEventTotalByRun`: all runs pooled in schedule order, columns in `roster` order. Never published. */
  readonly eventTotalByRun?: DistrictEventTotalByRun;
}

/** A refused event: the reason and EVERY offender, never the first. */
export interface DistrictBakeSkipped {
  readonly status: "skipped";
  readonly eventKey: string;
  readonly reason: DistrictBakeSkipReason;
  /** A one-line, log-ready explanation naming the offenders. */
  readonly detail: string;
  /** The offending team keys, or `[]` for a reason that has none. */
  readonly offenders: readonly string[];
}

export type DistrictBakeOutcome = DistrictBakeBaked | DistrictBakeSkipped;

/** Raised for an input this module refuses to interpret rather than half-bake. */
export class DistrictBakeError extends Error {
  constructor(message: string) {
    super(`bakeDistrictEvent: ${message}`);
    this.name = "DistrictBakeError";
  }
}

export interface DistrictBakeParams {
  readonly districtKey: string;
  readonly eventKey: string;
  readonly season: number;
  readonly tier: DistrictTier;
  /** TBA `event_type`. The RP fold gates pmf production on it. */
  readonly eventType: number;
  /** TBA week, 0 indexed, or `null`. Never default to 0, which is a real week. */
  readonly week: number | null;
  /** The event's registered roster. Sorted internally; row order in is irrelevant. */
  readonly roster: readonly string[];
  readonly allianceCount: number;
  /** The field size the point formula divides by; the caller decides. */
  readonly fieldSize: number;
  /** Team key to published SPR pair. */
  readonly ratings: ReadonlyMap<string, AllianceMemberRating>;
  /** Team key to award lookup keys. */
  readonly awardProfiles: ReadonlyMap<string, DistrictAwardProfile>;
  readonly algorithmId: string;
  readonly algorithmVersion: string;
  readonly matchesPerTeam: number;
  /** Defaults to `DISTRICT_BAKE_SCHEDULE_COUNT`. */
  readonly scheduleCount?: number;
  /** Defaults to `DISTRICT_BAKE_DRAWS_PER_SCHEDULE`. */
  readonly drawsPerSchedule?: number;
  /** Already bound to the right walk-forward state by the caller; pure, so calling it is side-effect-free. */
  readonly predict: (match: UpcomingMatch) => Prediction;
  /**
   * The event's award slate. The simulation requires one at either tier and refuses a role that
   * does not match the tier. A district slate is fitted to the roster.
   */
  readonly awardSlate?: AwardSlateInput;
  /** Pool every schedule's per run totals, for the browser's joint advancement draw. */
  readonly recordEventTotalByRun?: true;
}

/**
 * Encode, round, then trim, in that order. `roundPmf` renormalises, so trimming exact zeros
 * after it cannot disturb the sum, while trimming first could leave a leading zero.
 */
function encodeAndRound(histogram: ArrayLike<number>, draws: number): DistrictPointPmf {
  const encoded = encodeDistrictPointPmf(histogram, draws);
  const rounded = roundPmf(encoded.p);

  let first = 0;
  while (first < rounded.length - 1 && rounded[first] === 0) first++;
  let last = rounded.length - 1;
  while (last > first && rounded[last] === 0) last--;

  return DistrictPointPmfSchema.parse({ o: encoded.offset + first, p: rounded.slice(first, last + 1) });
}

/** Adds `source` into `into`. */
function accumulate(into: Float64Array, source: ArrayLike<number>, eventKey: string, label: string): void {
  if (source.length !== into.length) {
    throw new DistrictBakeError(
      `event ${eventKey}: the ${label} histogram came back ${source.length} entries long but the declared ceiling allocates ${into.length} — refusing to pool two different supports`
    );
  }
  for (let i = 0; i < into.length; i++) into[i]! += source[i]!;
}

/**
 * Bakes one event, or returns a typed skip naming every offender.
 *
 * The roster decision is made once for the whole event: deciding per match would let a later
 * unpriceable match abort the publish, and a partial result would look valid but be wrong.
 *
 * Errors from `simulateDistrictEvent` propagate. Never downgrade them to a skip, or a publish
 * could silently lose a district's predictions.
 */
export function bakeDistrictEvent(params: DistrictBakeParams): DistrictBakeOutcome {
  const { eventKey, season, tier, allianceCount } = params;
  const scheduleCount = params.scheduleCount ?? DISTRICT_BAKE_SCHEDULE_COUNT;
  const drawsPerSchedule = params.drawsPerSchedule ?? DISTRICT_BAKE_DRAWS_PER_SCHEDULE;
  if (!Number.isInteger(scheduleCount) || scheduleCount < 1) {
    throw new DistrictBakeError(`event ${eventKey}: scheduleCount must be a positive integer, got ${String(scheduleCount)}`);
  }
  if (!Number.isInteger(drawsPerSchedule) || drawsPerSchedule < 1) {
    throw new DistrictBakeError(`event ${eventKey}: drawsPerSchedule must be a positive integer, got ${String(drawsPerSchedule)}`);
  }

  const sortedRoster = [...new Set(params.roster)].sort();

  // All or nothing roster check, cheapest first.
  if (sortedRoster.length < MIN_SCHEDULE_TEAMS || sortedRoster.length > MAX_SCHEDULE_TEAMS) {
    return {
      status: "skipped",
      eventKey,
      reason: "roster-out-of-generator-range",
      detail: `roster has ${sortedRoster.length} team(s), outside the generator's ${MIN_SCHEDULE_TEAMS}..${MAX_SCHEDULE_TEAMS}-team range`,
      offenders: [],
    };
  }
  const rosterRefusal = insufficientRosterReason(sortedRoster.length, allianceCount);
  if (rosterRefusal !== null) {
    return {
      status: "skipped",
      eventKey,
      reason: "roster-too-small-for-alliances",
      detail: rosterRefusal,
      offenders: [],
    };
  }

  const unrated: string[] = [];
  const unprofiled: string[] = [];
  for (const teamKey of sortedRoster) {
    const rating = params.ratings.get(teamKey);
    const total = rating?.total;
    const sigma = rating?.sigma;
    // A zero spread is missing information, not certainty, so it counts as unrated.
    if (
      typeof total !== "number" ||
      !Number.isFinite(total) ||
      typeof sigma !== "number" ||
      !Number.isFinite(sigma) ||
      sigma <= 0
    ) {
      unrated.push(teamKey);
    }
    if (!params.awardProfiles.has(teamKey)) unprofiled.push(teamKey);
  }
  if (unrated.length > 0) {
    return {
      status: "skipped",
      eventKey,
      reason: "unrated-teams",
      detail: `${unrated.length} of ${sortedRoster.length} roster team(s) carry an absent, non-finite or non-positive published SPR pair: ${unrated.join(", ")}`,
      offenders: unrated,
    };
  }
  // A team with no award profile counts as having no decorations (`ZERO_AWARD_PROFILE`,
  // as the browser does).
  let awardProfiles: ReadonlyMap<string, DistrictAwardProfile> = params.awardProfiles;
  if (unprofiled.length > 0) {
    const filled = new Map(params.awardProfiles);
    for (const teamKey of unprofiled) filled.set(teamKey, ZERO_AWARD_PROFILE);
    awardProfiles = filled;
  }

  // The schedule builder shared with the presim rank sidecar. `null` means this algorithm
  // models no ranking points.
  const priced = buildPricedSyntheticSchedules({
    eventKey,
    season,
    eventType: params.eventType,
    week: params.week,
    algorithmId: params.algorithmId,
    algorithmVersion: params.algorithmVersion,
    roster: sortedRoster,
    matchesPerTeam: params.matchesPerTeam,
    // Only unplayed events are baked, so pricing uses the current state.
    pricedFrom: "current-state",
    scheduleCount,
    drawsPerSchedule,
    // Unused by the builder; the params type is shared.
    generation: "",
    computedAt: "",
    predict: params.predict,
  });
  if (priced === null) {
    return {
      status: "skipped",
      eventKey,
      reason: "rp-less-algorithm",
      detail: `algorithm ${params.algorithmId}@${params.algorithmVersion} returned no ranking-point pmf for the first synthetic match`,
      offenders: [],
    };
  }

  // Pooling across schedules.
  const ceilings = maxEventPoints(season, tier);
  const totalCeiling = ceilings.qual + ceilings.alliance + ceilings.elim + ceilings.award;
  const alloc = (length: number): Float64Array[] => sortedRoster.map(() => new Float64Array(length));
  const pooled = {
    qual: alloc(ceilings.qual + 1),
    alliance: alloc(ceilings.alliance + 1),
    elim: alloc(ceilings.elim + 1),
    award: alloc(ceilings.award + 1),
    total: alloc(totalCeiling + 1),
  };

  const baselines: SimTeamBaseline[] = sortedRoster.map((teamKey) => ({ teamKey, earnedRpSum: 0, matchesPlayed: 0 }));
  let awardSources: ReadonlyMap<string, AwardBaseRateSource> = new Map();

  const pickPositionPmf = pickPositionPmfForSeason(season);

  const record = params.recordEventTotalByRun === true;
  const pooledByRun = record ? allocateEventTotalByRun(scheduleCount * drawsPerSchedule, sortedRoster.length, totalCeiling) : undefined;

  // Fit the slate to the roster once.
  const awardSlate: AwardSlateInput | undefined =
    params.awardSlate === undefined
      ? undefined
      : params.awardSlate.role === "district"
        ? { ...params.awardSlate, eligibility: districtEligibilityForField(params.awardSlate.eligibility, sortedRoster.map((teamKey) => ({ teamKey }))) }
        : params.awardSlate;

  for (let k = 0; k < scheduleCount; k++) {
    const input: DistrictLedgerEventInput = {
      eventKey,
      season,
      tier,
      fieldSize: params.fieldSize,
      allianceCount,
      remainingMatches: priced.simInputsBySchedule[k]!,
      baselines,
      ratings: params.ratings,
      awardProfiles,
      ...(awardSlate === undefined ? {} : { awardSlate }),
      ...(pickPositionPmf === undefined ? {} : { pickPositionPmf }),
      ...(record ? { recordEventTotalByRun: true as const } : {}),
    };
    // Salted so the draw stream never aliases the shuffle or presim rank streams.
    const seed = (priced.schedules[k]!.seed ^ DISTRICT_BAKE_DRAW_SALT) >>> 0;
    const result: DistrictLedgerResult = simulateDistrictEvent(input, drawsPerSchedule, seed);
    if (k === 0) awardSources = result.awardSources;
    if (pooledByRun !== undefined) {
      const byRun = result.eventTotalByRun;
      if (byRun === undefined || byRun.teamKeys.length !== sortedRoster.length || byRun.teamKeys.some((key, j) => key !== sortedRoster[j])) {
        throw new DistrictBakeError(`event ${eventKey}: schedule ${String(k)}'s per run record does not follow the sorted roster`);
      }
      pooledByRun.set(byRun.totals, k * drawsPerSchedule * sortedRoster.length);
    }
    for (let t = 0; t < sortedRoster.length; t++) {
      const teamKey = sortedRoster[t]!;
      accumulate(pooled.qual[t]!, result.qualPoints.get(teamKey)!, eventKey, "qual");
      accumulate(pooled.alliance[t]!, result.selectionPoints.get(teamKey)!, eventKey, "alliance");
      accumulate(pooled.elim[t]!, result.elimPoints.get(teamKey)!, eventKey, "elim");
      accumulate(pooled.award[t]!, result.awardPoints.get(teamKey)!, eventKey, "award");
      accumulate(pooled.total[t]!, result.eventTotal.get(teamKey)!, eventKey, "event total");
    }
  }

  const draws = scheduleCount * drawsPerSchedule;
  const rows: DistrictBakeRow[] = sortedRoster.map((teamKey, t) => ({
    t,
    teamKey,
    qual: encodeAndRound(pooled.qual[t]!, draws),
    alliance: encodeAndRound(pooled.alliance[t]!, draws),
    elim: encodeAndRound(pooled.elim[t]!, draws),
    award: encodeAndRound(pooled.award[t]!, draws),
    total: encodeAndRound(pooled.total[t]!, draws),
  }));

  return {
    status: "baked",
    eventKey,
    roster: sortedRoster,
    draws,
    rows,
    awardSources,
    zeroProfileTeams: unprofiled,
    ...(pooledByRun === undefined ? {} : { eventTotalByRun: { teamKeys: sortedRoster, runs: draws, totals: pooledByRun } }),
  };
}
