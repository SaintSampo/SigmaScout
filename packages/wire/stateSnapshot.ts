/**
 * Algorithm state to flat `StateRow`s for D1, and back without loss
 * (`stateSnapshot.test.ts` proves it by continuing a replay).
 *
 * `scopeKind` exists because EPA and SPR keep state per team but OPR per event
 * (season pooled OPR per team would exceed a Worker's memory).
 *
 * Maps are written as key sorted arrays and object keys are sorted, so an
 * unchanged team gives byte identical `stateJson` and the Worker skips the write.
 *
 * The live Worker imports this module, so it must not pull in Node built ins or
 * `packages/ingest/db.ts` (`upcomingPricing.workerSafe.test.ts` checks). The SQL seed
 * emitter lives in `seedSql.ts`.
 */
import { z } from "zod";
import type { EpaState } from "../core/algorithms/epa.js";
import type { SprPhaseRecord, SprPhaseTeamState, SprState, SprTeamState } from "../core/algorithms/spr.js";
import { COMPONENT_GROUP_IDS, type ComponentGroupId } from "../core/algorithms/breakdown/index.js";
import { DEMO_PSEUDO_TEAM_KEY, isDemoTeamKey } from "../core/algorithms/demoTeams.js";
import type { OprObservation, OprState } from "../core/algorithms/opr.js";
import type { ExpandingStats } from "../core/scoring/expandingStats.js";
import type { SigmaBelief, SigmaPopulation } from "./sigmaScore.js";
import type {
  RpPopulationState,
  RpPopulationVariableState,
  RpTeamBeliefs,
  RpVariableBelief,
} from "../core/rankingPoints/empiricalMoments.js";
import type { RpMeanShiftState, RpMeanShiftVariableState } from "../core/rankingPoints/meanShift.js";

// The row shape

/** The granularities the shipped algorithms accumulate at. */
export const STATE_ROW_SCOPE_KINDS = ["team", "event", "league"] as const;
export type StateRowScopeKind = (typeof STATE_ROW_SCOPE_KINDS)[number];

export const StateRowSchema = z.object({
  algorithmId: z.string().min(1),
  algorithmVersion: z.string().min(1),
  scopeKind: z.enum(STATE_ROW_SCOPE_KINDS),
  scopeKey: z.string().min(1),
  stateJson: z.string(),
  /** Identifies the publish run that wrote this row. */
  generation: z.string().min(1),
  /** ISO timestamp of when this row was computed. */
  computedAt: z.string().min(1),
});

export type StateRow = z.infer<typeof StateRowSchema>;

/**
 * The team rows a read must cover for these rosters: every key, plus
 * `DEMO_PSEUDO_TEAM_KEY` for demo keys, because `spr.predict` remaps demo
 * robots to it. Sorted and de-duplicated.
 */
export function stateScopeKeys(teamKeys: Iterable<string>): string[] {
  const keys = new Set<string>();
  for (const teamKey of teamKeys) {
    keys.add(teamKey);
    if (isDemoTeamKey(teamKey)) keys.add(DEMO_PSEUDO_TEAM_KEY);
  }
  return [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The publish stamp. Passed explicitly, never defaulted. */
export interface StateStamp {
  readonly generation: string;
  readonly computedAt: string;
}

/** Without league aggregates every metric would silently cold start, so fail loudly. */
export class MissingLeagueRowError extends Error {
  constructor(algorithmId: string) {
    super(
      `deserializeState: no scopeKind:"league" row present for algorithm "${algorithmId}" — a partial load ` +
        `with no league aggregates would silently cold-start every metric instead of failing loudly`
    );
    this.name = "MissingLeagueRowError";
  }
}

/** An algorithm id with no serializer of its own. */
export class UnknownStateAlgorithmError extends Error {
  constructor(algorithmId: string) {
    super(`serializeState/deserializeState: unknown algorithm id "${algorithmId}" (known: opr, epa, spr)`);
    this.name = "UnknownStateAlgorithmError";
  }
}

/**
 * The shape version every league row declares, so stale rows are refused.
 *
 * Bump it whenever a league or team row's fields change, including a new
 * passenger key. This check is all that stops a stale D1 row reading a new
 * field as `undefined` and silently mispricing live matches. Every bump needs a
 * reseed from a fresh publish: seed first, deploy second. Removing a field
 * needs no bump, since extras are ignored.
 */
export const STATE_SNAPSHOT_SHAPE_VERSION = 19;

/** The league row's `snapshotShapeVersion` is missing or different. */
export class LeagueRowShapeVersionError extends Error {
  constructor(algorithmId: string, found: unknown) {
    super(
      `deserializeState: algorithm "${algorithmId}" league row does not declare snapshotShapeVersion ` +
        `${STATE_SNAPSHOT_SHAPE_VERSION} (found ${JSON.stringify(found)}) — this is either a retired-shape row ` +
        `(per-team data stored inside the league row) or a stale version, and reading it as the ` +
        `current shape would silently misinterpret or drop data rather than fail loudly. Re-seed this algorithm ` +
        `from a fresh publish run.`
    );
    this.name = "LeagueRowShapeVersionError";
  }
}

/**
 * A league row must never grow with team count. 16 KB is about 6x under D1's
 * 100,000 byte statement limit. Checked by tests, not by `serializeState`.
 */
export const MAX_LEAGUE_ROW_BYTES = 16384;

// Stable serialization helpers

/** Sorts object keys recursively, so equal values stringify identically. */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const result: Record<string, unknown> = {};
    for (const key of sortedKeys) result[key] = canonicalize(record[key]);
    return result;
  }
  return value;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** A map as a key sorted `[key, value]` array. */
function sortedEntries<V>(map: ReadonlyMap<string, V>): [string, V][] {
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function makeRow(
  algorithmId: string,
  algorithmVersion: string,
  scopeKind: StateRowScopeKind,
  scopeKey: string,
  payload: unknown,
  stamp: StateStamp
): StateRow {
  return {
    algorithmId,
    algorithmVersion,
    scopeKind,
    scopeKey,
    stateJson: stableStringify(payload),
    generation: stamp.generation,
    computedAt: stamp.computedAt,
  };
}

// EPA

interface SerializedEpaTeamState {
  components: Record<string, number>;
  matchCount: number;
}

interface SerializedEpaLeague {
  snapshotShapeVersion: number;
  season: number | null;
  allianceScoreStats: ExpandingStats;
  /** Season wide accumulators behind the live foul rate before week 1 seals. */
  allianceNoFoulStats: ExpandingStats;
  allianceFoulStats: ExpandingStats;
  /** Last season's alliance score mean. `null` stands for `NaN` (no boundary yet). */
  carrySeedMean: number | null;
  /** Week 1 calibration, nested so it cannot be partly present. */
  weekOne: SerializedEpaWeekOne;
  fallbackSkipped: number;
  breakdownParseFailureCount: number;
  /** Bonus RP league rates. `frozenRates` is `null` until week 1 seals. */
  rpLeague: SerializedEpaRpLeague;
}

/** Wire form of `EpaRpLeagueState`. One entry per bonus, flat in team count. */
interface SerializedEpaRpLeague {
  alliances: number;
  sums: Record<string, number>;
  weekOneAlliances: number;
  weekOneSums: Record<string, number>;
  frozenRates: Record<string, number> | null;
}

/** Wire form of `EpaWeekOneState`. */
interface SerializedEpaWeekOne {
  stats: ExpandingStats;
  frozen: { mean: number; sd: number } | null;
  /** Week 1 only accumulators the frozen rate is sealed from. */
  noFoulStats: ExpandingStats;
  foulStats: ExpandingStats;
  /** The frozen foul rate, or `null` when the rate was degenerate. */
  frozenFoul: { rate: number; noFoulMean: number } | null;
  sealed: boolean;
}

/** An EPA team row. Absent parts are omitted. */
interface SerializedEpaTeamRow {
  current?: SerializedEpaTeamState;
  priorSeasonLastSeason?: number;
  priorSeasonYearBefore?: number;
  /** Carried over the season boundary but not yet rescaled to new points. Omitted when false. */
  carryPending?: true;
  /** This season's bonus RP slot offsets by bonus name. Omitted when none. */
  rpSlotOffsets?: Record<string, number>;
}

function serializeEpaState(algorithmId: string, algorithmVersion: string, state: EpaState, stamp: StateStamp): StateRow[] {
  const leagueJson: SerializedEpaLeague = {
    snapshotShapeVersion: STATE_SNAPSHOT_SHAPE_VERSION,
    season: state.season,
    allianceScoreStats: state.allianceScoreStats,
    allianceNoFoulStats: state.allianceNoFoulStats,
    allianceFoulStats: state.allianceFoulStats,
    carrySeedMean: Number.isFinite(state.carrySeedMean) ? state.carrySeedMean : null,
    weekOne: {
      stats: state.weekOne.stats,
      frozen: state.weekOne.frozen === null ? null : { mean: state.weekOne.frozen.mean, sd: state.weekOne.frozen.sd },
      noFoulStats: state.weekOne.noFoulStats,
      foulStats: state.weekOne.foulStats,
      frozenFoul:
        state.weekOne.frozenFoul === null
          ? null
          : { rate: state.weekOne.frozenFoul.rate, noFoulMean: state.weekOne.frozenFoul.noFoulMean },
      sealed: state.weekOne.sealed,
    },
    fallbackSkipped: state.fallbackSkipped,
    breakdownParseFailureCount: state.breakdownParseFailureCount,
    rpLeague: {
      alliances: state.rpLeague.alliances,
      sums: { ...state.rpLeague.sums },
      weekOneAlliances: state.rpLeague.weekOneAlliances,
      weekOneSums: { ...state.rpLeague.weekOneSums },
      frozenRates: state.rpLeague.frozenRates === null ? null : { ...state.rpLeague.frozenRates },
    },
  };

  const rows: StateRow[] = [makeRow(algorithmId, algorithmVersion, "league", "league", leagueJson, stamp)];

  // The union of all keys, so a team in only one map still gets a row.
  const teamKeys = new Set<string>([
    ...state.teamComponents.keys(),
    ...state.teamMatchCounts.keys(),
    ...state.priorSeasonRatings.lastSeason.keys(),
    ...state.priorSeasonRatings.yearBefore.keys(),
    // Redundant today, but keeps the flag if pending teams ever lack components.
    ...state.carryPending,
    // Redundant for the same reason.
    ...state.rpSlotOffsets.keys(),
  ]);
  for (const teamKey of [...teamKeys].sort()) {
    const components = state.teamComponents.get(teamKey);
    const matchCount = state.teamMatchCounts.get(teamKey);
    const hasCurrent = components !== undefined || matchCount !== undefined;
    const priorSeasonLastSeason = state.priorSeasonRatings.lastSeason.get(teamKey);
    const priorSeasonYearBefore = state.priorSeasonRatings.yearBefore.get(teamKey);
    const rpSlotOffsets = state.rpSlotOffsets.get(teamKey);
    const teamJson: SerializedEpaTeamRow = {
      ...(hasCurrent ? { current: { components: components ?? {}, matchCount: matchCount ?? 0 } } : {}),
      ...(priorSeasonLastSeason !== undefined ? { priorSeasonLastSeason } : {}),
      ...(priorSeasonYearBefore !== undefined ? { priorSeasonYearBefore } : {}),
      ...(state.carryPending.has(teamKey) ? { carryPending: true as const } : {}),
      ...(rpSlotOffsets !== undefined && Object.keys(rpSlotOffsets).length > 0 ? { rpSlotOffsets: { ...rpSlotOffsets } } : {}),
    };
    rows.push(makeRow(algorithmId, algorithmVersion, "team", teamKey, teamJson, stamp));
  }
  return rows;
}

function deserializeEpaState(algorithmId: string, rows: readonly StateRow[]): EpaState {
  const leagueRow = rows.find((r) => r.scopeKind === "league");
  if (!leagueRow) throw new MissingLeagueRowError(algorithmId);
  const leagueJson = JSON.parse(leagueRow.stateJson) as SerializedEpaLeague;
  if (leagueJson.snapshotShapeVersion !== STATE_SNAPSHOT_SHAPE_VERSION) {
    throw new LeagueRowShapeVersionError(algorithmId, leagueJson.snapshotShapeVersion);
  }

  const teamComponents = new Map<string, Readonly<Record<string, number>>>();
  const teamMatchCounts = new Map<string, number>();
  const lastSeason = new Map<string, number>();
  const yearBefore = new Map<string, number>();
  const carryPending = new Set<string>();
  const rpSlotOffsets = new Map<string, Readonly<Record<string, number>>>();
  for (const row of rows) {
    if (row.scopeKind !== "team") continue;
    const teamJson = JSON.parse(row.stateJson) as SerializedEpaTeamRow;
    if (isPassengerOnlyTeamJson(teamJson as unknown as Record<string, unknown>)) continue;
    if (teamJson.carryPending === true) carryPending.add(row.scopeKey);
    if (teamJson.rpSlotOffsets !== undefined) rpSlotOffsets.set(row.scopeKey, teamJson.rpSlotOffsets);
    if (teamJson.current !== undefined) {
      teamComponents.set(row.scopeKey, teamJson.current.components);
      teamMatchCounts.set(row.scopeKey, teamJson.current.matchCount);
    }
    if (teamJson.priorSeasonLastSeason !== undefined) lastSeason.set(row.scopeKey, teamJson.priorSeasonLastSeason);
    if (teamJson.priorSeasonYearBefore !== undefined) yearBefore.set(row.scopeKey, teamJson.priorSeasonYearBefore);
  }

  return {
    season: leagueJson.season,
    teamComponents,
    teamMatchCounts,
    allianceScoreStats: leagueJson.allianceScoreStats,
    // No `??` default: it would silently pin the Worker at a zero foul rate.
    allianceNoFoulStats: leagueJson.allianceNoFoulStats,
    allianceFoulStats: leagueJson.allianceFoulStats,
    carrySeedMean: leagueJson.carrySeedMean === null ? Number.NaN : leagueJson.carrySeedMean,
    carryPending,
    // No `??` default: the Worker would use a live week 1 estimate while the
    // publisher uses the frozen one.
    weekOne: {
      stats: leagueJson.weekOne.stats,
      frozen: leagueJson.weekOne.frozen === null ? null : { mean: leagueJson.weekOne.frozen.mean, sd: leagueJson.weekOne.frozen.sd },
      noFoulStats: leagueJson.weekOne.noFoulStats,
      foulStats: leagueJson.weekOne.foulStats,
      frozenFoul:
        leagueJson.weekOne.frozenFoul === null
          ? null
          : { rate: leagueJson.weekOne.frozenFoul.rate, noFoulMean: leagueJson.weekOne.frozenFoul.noFoulMean },
      sealed: leagueJson.weekOne.sealed,
    },
    fallbackSkipped: leagueJson.fallbackSkipped,
    priorSeasonRatings: { lastSeason, yearBefore },
    rpSlotOffsets,
    // No `??` default: it would silently restart every bonus rate at 0.5.
    rpLeague: {
      alliances: leagueJson.rpLeague.alliances,
      sums: leagueJson.rpLeague.sums,
      weekOneAlliances: leagueJson.rpLeague.weekOneAlliances,
      weekOneSums: leagueJson.rpLeague.weekOneSums,
      frozenRates: leagueJson.rpLeague.frozenRates,
    },
    breakdownParseFailureCount: leagueJson.breakdownParseFailureCount,
  };
}

// OPR (rows keyed by event, never team)

interface SerializedOprEventState {
  observations: { teams: string[]; allianceScore: number }[];
  ratings: [string, number][];
}

interface SerializedOprLeague {
  snapshotShapeVersion: number;
  /** Season wide alliance score stats behind OPR's logistic scale. */
  allianceScoreStats: ExpandingStats;
}

/** `lastEventByTeam` lives in team rows: the league row must stay flat, and event rows are ambiguous when events interleave. */
interface SerializedOprTeamRow {
  lastEventKey: string;
}

function serializeOprState(algorithmId: string, algorithmVersion: string, state: OprState, stamp: StateStamp): StateRow[] {
  const leagueJson: SerializedOprLeague = {
    snapshotShapeVersion: STATE_SNAPSHOT_SHAPE_VERSION,
    allianceScoreStats: state.allianceScoreStats,
  };

  const rows: StateRow[] = [makeRow(algorithmId, algorithmVersion, "league", "league", leagueJson, stamp)];

  for (const [teamKey, lastEventKey] of sortedEntries(state.lastEventByTeam)) {
    const teamJson: SerializedOprTeamRow = { lastEventKey };
    rows.push(makeRow(algorithmId, algorithmVersion, "team", teamKey, teamJson, stamp));
  }

  for (const [eventKey, eventState] of sortedEntries(state.perEvent)) {
    const eventJson: SerializedOprEventState = {
      observations: eventState.observations.map((observation) => ({
        teams: [...observation.teams],
        allianceScore: observation.allianceScore,
      })),
      ratings: sortedEntries(eventState.ratings),
    };
    rows.push(makeRow(algorithmId, algorithmVersion, "event", eventKey, eventJson, stamp));
  }
  return rows;
}

function deserializeOprState(algorithmId: string, rows: readonly StateRow[]): OprState {
  const leagueRow = rows.find((r) => r.scopeKind === "league");
  if (!leagueRow) throw new MissingLeagueRowError(algorithmId);
  const leagueJson = JSON.parse(leagueRow.stateJson) as SerializedOprLeague;
  if (leagueJson.snapshotShapeVersion !== STATE_SNAPSHOT_SHAPE_VERSION) {
    throw new LeagueRowShapeVersionError(algorithmId, leagueJson.snapshotShapeVersion);
  }

  const perEvent = new Map<string, { observations: OprObservation[]; ratings: Map<string, number> }>();
  const lastEventByTeam = new Map<string, string>();
  for (const row of rows) {
    if (row.scopeKind === "event") {
      const eventJson = JSON.parse(row.stateJson) as SerializedOprEventState;
      perEvent.set(row.scopeKey, {
        observations: eventJson.observations,
        ratings: new Map(eventJson.ratings),
      });
    } else if (row.scopeKind === "team") {
      const teamJson = JSON.parse(row.stateJson) as SerializedOprTeamRow;
      if (isPassengerOnlyTeamJson(teamJson as unknown as Record<string, unknown>)) continue;
      lastEventByTeam.set(row.scopeKey, teamJson.lastEventKey);
    }
  }

  return { perEvent, lastEventByTeam, allianceScoreStats: leagueJson.allianceScoreStats };
}

// SPR

interface SerializedSprLeague {
  snapshotShapeVersion: number;
  season: number | null;
  logTau: number;
  scale: number;
  scaleCount: number;
  /** Own points statistics, in `SprSoloStats` field order. */
  solo?: [number, number, number, number, number, number, number, number];
  /** Events whose alliance picks were already read. */
  pickedEvents?: string[];
  /** Pick moves waiting for the team's next match. */
  pendingPicks?: [string, number][];
  /** Display only scales per phase. */
  phaseScale: Record<string, number>;
  phaseScaleCount: Record<string, number>;
}

/** One team's SPR state: talent (L) and form (S), each a mean and variance. */
interface SerializedSprTeamRow {
  muL: number;
  pL: number;
  muS: number;
  pS: number;
  /** Own points offset, covariances and season bookkeeping: [muE, pE, cEL, cES, soloOpen, soloMean, soloCount]. */
  solo?: [number, number, number, number, 0 | 1, number, number];
  /** Display only filters per phase. A missing entry restores fresh. */
  phases?: Record<string, SerializedSprPhase>;
}

interface SerializedSprPhase {
  muL: number;
  pL: number;
  muS: number;
  pS: number;
}

function serializeSprState(algorithmId: string, algorithmVersion: string, state: SprState, stamp: StateStamp): StateRow[] {
  const leagueJson: SerializedSprLeague = {
    snapshotShapeVersion: STATE_SNAPSHOT_SHAPE_VERSION,
    season: state.season,
    // logTau, scale and scaleCount are real state, not derived. Dropping any
    // silently resets a resumed model.
    logTau: state.logTau,
    scale: state.scale,
    scaleCount: state.scaleCount,
    solo: [state.solo.n, state.solo.sumA, state.solo.sumAA, state.solo.sumT, state.solo.sumTT, state.solo.sumTA, state.solo.noiseSum, state.solo.noiseN],
    pickedEvents: [...state.pickedEvents].sort(),
    pendingPicks: [...state.pendingPicks].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    phaseScale: { ...state.phaseScale },
    phaseScaleCount: { ...state.phaseScaleCount },
  };

  const rows: StateRow[] = [makeRow(algorithmId, algorithmVersion, "league", "league", leagueJson, stamp)];
  for (const teamKey of [...state.teams.keys()].sort()) {
    const team = state.teams.get(teamKey);
    if (team === undefined) continue;
    const phases: Record<string, SerializedSprPhase> = {};
    for (const phase of COMPONENT_GROUP_IDS) {
      const ps = state.phaseTeams[phase].get(teamKey);
      if (ps === undefined) continue;
      phases[phase] = { muL: ps.muL, pL: ps.pL, muS: ps.muS, pS: ps.pS };
    }
    const teamJson: SerializedSprTeamRow = {
      muL: team.muL,
      pL: team.pL,
      muS: team.muS,
      pS: team.pS,
      solo: [team.muE, team.pE, team.cEL, team.cES, team.soloOpen ? 1 : 0, team.soloMean, team.soloCount],
      phases,
    };
    rows.push(makeRow(algorithmId, algorithmVersion, "team", teamKey, teamJson, stamp));
  }
  return rows;
}

function deserializeSprState(algorithmId: string, rows: readonly StateRow[]): SprState {
  const leagueRow = rows.find((r) => r.scopeKind === "league");
  if (!leagueRow) throw new MissingLeagueRowError(algorithmId);
  const leagueJson = JSON.parse(leagueRow.stateJson) as SerializedSprLeague;
  if (leagueJson.snapshotShapeVersion !== STATE_SNAPSHOT_SHAPE_VERSION) {
    throw new LeagueRowShapeVersionError(algorithmId, leagueJson.snapshotShapeVersion);
  }

  const teams = new Map<string, SprTeamState>();
  const phaseTeams: Record<ComponentGroupId, Map<string, SprPhaseTeamState>> = {
    auto: new Map(),
    teleop: new Map(),
    endgame: new Map(),
  };
  for (const row of rows) {
    if (row.scopeKind !== "team") continue;
    const t = JSON.parse(row.stateJson) as SerializedSprTeamRow;
    if (isPassengerOnlyTeamJson(t as unknown as Record<string, unknown>)) continue;
    // A hand written row with only the rating has no own points history.
    const [muE, pE, cEL, cES, soloOpen, soloMean, soloCount] = t.solo ?? [0, 0, 0, 0, 0, 0, 0];
    teams.set(row.scopeKey, { muL: t.muL, pL: t.pL, muS: t.muS, pS: t.pS, muE, pE, cEL, cES, soloOpen: soloOpen === 1, soloMean, soloCount });
    for (const phase of COMPONENT_GROUP_IDS) {
      const ps = t.phases?.[phase];
      if (ps === undefined) continue;
      phaseTeams[phase].set(row.scopeKey, { muL: ps.muL, pL: ps.pL, muS: ps.muS, pS: ps.pS });
    }
  }

  const soloStats = leagueJson.solo ?? [0, 0, 0, 0, 0, 0, 0, 0];
  const phaseNumbers = (source: Record<string, number> | undefined): SprPhaseRecord<number> => ({
    auto: source?.auto ?? 0,
    teleop: source?.teleop ?? 0,
    endgame: source?.endgame ?? 0,
  });

  return {
    season: leagueJson.season,
    teams,
    logTau: leagueJson.logTau,
    scale: leagueJson.scale,
    scaleCount: leagueJson.scaleCount,
    solo: {
      n: soloStats[0],
      sumA: soloStats[1],
      sumAA: soloStats[2],
      sumT: soloStats[3],
      sumTT: soloStats[4],
      sumTA: soloStats[5],
      noiseSum: soloStats[6],
      noiseN: soloStats[7],
    },
    pickedEvents: new Set(leagueJson.pickedEvents ?? []),
    pendingPicks: new Map(leagueJson.pendingPicks ?? []),
    phaseTeams,
    phaseScale: phaseNumbers(leagueJson.phaseScale),
    phaseScaleCount: phaseNumbers(leagueJson.phaseScaleCount),
  };
}

// SigmaScout layer passengers: kept in `sigmascout*` keys of the same rows and
// ignored by every algorithm deserializer. Per team data goes in team rows only,
// because the league row must not scale with team count.

/** No level 1 serializer writes a key with this prefix. */
const PASSENGER_KEY_PREFIX = "sigmascout";

/**
 * A team row holding only passengers. SPR stores demo robots under one pseudo
 * team, but Sigma and RP keep a belief per raw demo key, which needs a row of
 * its own. Algorithm deserializers skip these rows.
 */
function isPassengerOnlyTeamJson(parsed: Record<string, unknown>): boolean {
  const keys = Object.keys(parsed);
  return keys.length > 0 && keys.every((key) => key.startsWith(PASSENGER_KEY_PREFIX));
}

/**
 * Adds one passenger per team to the team rows. A value with no team row gets a
 * passenger only row. Never drop it: that loses beliefs silently.
 */
function injectTeamPassenger<T>(rows: readonly StateRow[], passengerKey: string, values: ReadonlyMap<string, T>): StateRow[] {
  const seen = new Set<string>();
  const out = rows.map((row) => {
    if (row.scopeKind !== "team") return row;
    seen.add(row.scopeKey);
    const value = values.get(row.scopeKey);
    if (value === undefined) return row;
    const parsed = JSON.parse(row.stateJson) as Record<string, unknown>;
    return { ...row, stateJson: JSON.stringify({ ...parsed, [passengerKey]: value }) };
  });
  const template = rows[0];
  if (template === undefined) return out;
  const orphans = [...values.keys()].filter((teamKey) => !seen.has(teamKey)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const teamKey of orphans) {
    out.push({ ...template, scopeKind: "team", scopeKey: teamKey, stateJson: JSON.stringify({ [passengerKey]: values.get(teamKey) }) });
  }
  return out;
}

const SIGMA_BELIEF_KEY = "sigmascoutSigma";
const SIGMA_POPULATION_KEY = "sigmascoutSigmaPopulation";

/** Inverse of `withSigmaBeliefs`. A partial belief is skipped: a wrong band is harder to notice than none. */
export function readSigmaBeliefs(rows: readonly StateRow[]): Map<string, SigmaBelief> {
  const beliefs = new Map<string, SigmaBelief>();
  for (const row of rows) {
    if (row.scopeKind !== "team") continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(row.stateJson) as Record<string, unknown>;
    } catch {
      continue;
    }
    const raw = parsed[SIGMA_BELIEF_KEY] as Partial<SigmaBelief> | undefined;
    if (raw === undefined) continue;
    const { meanWeight, mean, varWeight, sumSquares, talent } = raw;
    if (![meanWeight, mean, varWeight, sumSquares, talent].every((v) => typeof v === "number" && Number.isFinite(v))) {
      continue;
    }
    beliefs.set(row.scopeKey, {
      meanWeight: meanWeight!,
      mean: mean!,
      varWeight: varWeight!,
      sumSquares: sumSquares!,
      talent: talent!,
    });
  }
  return beliefs;
}

/** Adds each team's Sigma belief to the team rows. */
export function withSigmaBeliefs(rows: readonly StateRow[], beliefs: ReadonlyMap<string, SigmaBelief>): StateRow[] {
  return injectTeamPassenger(rows, SIGMA_BELIEF_KEY, beliefs);
}

/** Sigma population statistics from the league row. `undefined` means use the flat prior. */
export function readSigmaPopulation(rows: readonly StateRow[]): SigmaPopulation | undefined {
  for (const row of rows) {
    if (row.scopeKind !== "league") continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(row.stateJson) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    const raw = parsed[SIGMA_POPULATION_KEY] as Partial<SigmaPopulation> | undefined;
    if (raw === undefined) return undefined;
    const { sumSquares, talentSquares, count } = raw;
    if (![sumSquares, talentSquares, count].every((v) => typeof v === "number" && Number.isFinite(v))) return undefined;
    return { sumSquares: sumSquares!, talentSquares: talentSquares!, count: count! };
  }
  return undefined;
}

/** Adds the Sigma population statistics to the league row. */
export function withSigmaPopulation(rows: readonly StateRow[], population: SigmaPopulation): StateRow[] {
  return rows.map((row) => {
    if (row.scopeKind !== "league") return row;
    const parsed = JSON.parse(row.stateJson) as Record<string, unknown>;
    return { ...row, stateJson: JSON.stringify({ ...parsed, [SIGMA_POPULATION_KEY]: population }) };
  });
}

const RP_BELIEF_KEY = "sigmascoutRp";

/**
 * Inverse of `withRpBeliefs`. All or nothing per team: a half filled record
 * would give a narrower, overconfident pmf.
 */
export function readRpBeliefs(rows: readonly StateRow[]): Map<string, RpTeamBeliefs> {
  const beliefs = new Map<string, RpTeamBeliefs>();
  for (const row of rows) {
    if (row.scopeKind !== "team") continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(row.stateJson) as Record<string, unknown>;
    } catch {
      continue;
    }
    const raw = parsed[RP_BELIEF_KEY] as Record<string, Partial<RpVariableBelief>> | undefined;
    if (raw === undefined || typeof raw !== "object" || raw === null) continue;
    const entries = Object.entries(raw);
    if (entries.length === 0) continue;
    const record: Record<string, RpVariableBelief> = {};
    let usable = true;
    for (const [name, belief] of entries) {
      if (belief === null || typeof belief !== "object") {
        usable = false;
        break;
      }
      const { weight, weightSquares, mean, m2 } = belief;
      if (![weight, weightSquares, mean, m2].every((v) => typeof v === "number" && Number.isFinite(v))) {
        usable = false;
        break;
      }
      record[name] = { weight: weight!, weightSquares: weightSquares!, mean: mean!, m2: m2! };
    }
    if (!usable) continue;
    beliefs.set(row.scopeKey, record);
  }
  return beliefs;
}

/** Adds each team's RP beliefs to the team rows. */
export function withRpBeliefs(rows: readonly StateRow[], beliefs: ReadonlyMap<string, RpTeamBeliefs>): StateRow[] {
  return injectTeamPassenger(rows, RP_BELIEF_KEY, beliefs);
}

const RP_MEAN_SHIFT_KEY = "sigmascoutRpMeanShift";

/** Inverse of `withRpMeanShift`. All or nothing: a half read shift would move only some variables. */
export function readRpMeanShift(rows: readonly StateRow[]): RpMeanShiftState | undefined {
  for (const row of rows) {
    if (row.scopeKind !== "league") continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(row.stateJson) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    const raw = parsed[RP_MEAN_SHIFT_KEY];
    if (raw === null || typeof raw !== "object") return undefined;
    const { season, variables } = raw as { season?: unknown; variables?: unknown };
    if (typeof season !== "number" || !Number.isInteger(season)) return undefined;
    if (variables === null || typeof variables !== "object" || Array.isArray(variables)) return undefined;
    const out: Record<string, RpMeanShiftVariableState> = {};
    for (const [name, entry] of Object.entries(variables as Record<string, unknown>)) {
      if (entry === null || typeof entry !== "object") return undefined;
      const { count, sum } = entry as { count?: unknown; sum?: unknown };
      if (typeof count !== "number" || !Number.isInteger(count) || count < 0) return undefined;
      if (typeof sum !== "number" || !Number.isFinite(sum)) return undefined;
      out[name] = { count, sum };
    }
    return { season, variables: out };
  }
  return undefined;
}

/** Adds the mean shift to the league row. */
export function withRpMeanShift(rows: readonly StateRow[], state: RpMeanShiftState): StateRow[] {
  return rows.map((row) => {
    if (row.scopeKind !== "league") return row;
    const parsed = JSON.parse(row.stateJson) as Record<string, unknown>;
    return { ...row, stateJson: JSON.stringify({ ...parsed, [RP_MEAN_SHIFT_KEY]: state }) };
  });
}

const RP_POPULATION_KEY = "sigmascoutRpPopulation";

/**
 * Inverse of `withRpPopulation`. All or nothing. `RpMomentsAccumulator.fromBeliefs`
 * checks the season tag.
 */
export function readRpPopulation(rows: readonly StateRow[]): RpPopulationState | undefined {
  for (const row of rows) {
    if (row.scopeKind !== "league") continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(row.stateJson) as Record<string, unknown>;
    } catch {
      return undefined;
    }
    const raw = parsed[RP_POPULATION_KEY];
    if (raw === null || typeof raw !== "object") return undefined;
    const { season, variables } = raw as { season?: unknown; variables?: unknown };
    if (typeof season !== "number" || !Number.isInteger(season)) return undefined;
    if (variables === null || typeof variables !== "object" || Array.isArray(variables)) return undefined;
    const out: Record<string, RpPopulationVariableState> = {};
    for (const [name, entry] of Object.entries(variables as Record<string, unknown>)) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return undefined;
      const { n, mean, m2 } = entry as { n?: unknown; mean?: unknown; m2?: unknown };
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return undefined;
      if (typeof mean !== "number" || !Number.isFinite(mean)) return undefined;
      if (typeof m2 !== "number" || !Number.isFinite(m2) || m2 < 0) return undefined;
      out[name] = { n, mean, m2 };
    }
    return { season, variables: out };
  }
  return undefined;
}

/** Adds the RP population summary to the league row. */
export function withRpPopulation(rows: readonly StateRow[], state: RpPopulationState): StateRow[] {
  return rows.map((row) => {
    if (row.scopeKind !== "league") return row;
    const parsed = JSON.parse(row.stateJson) as Record<string, unknown>;
    return { ...row, stateJson: JSON.stringify({ ...parsed, [RP_POPULATION_KEY]: state }) };
  });
}

// Public dispatch

/** One algorithm's state as D1 seed rows. An unknown id throws. */
export function serializeState(
  algorithmId: string,
  algorithmVersion: string,
  state: EpaState | OprState | SprState,
  stamp: StateStamp
): StateRow[] {
  if (algorithmId === "opr") return serializeOprState(algorithmId, algorithmVersion, state as OprState, stamp);
  if (algorithmId === "epa") return serializeEpaState(algorithmId, algorithmVersion, state as EpaState, stamp);
  if (algorithmId === "spr") return serializeSprState(algorithmId, algorithmVersion, state as SprState, stamp);
  throw new UnknownStateAlgorithmError(algorithmId);
}

/** Inverse of `serializeState`; rows may be partial but need a league row. */
export function deserializeState(algorithmId: string, rows: readonly StateRow[]): EpaState | OprState | SprState {
  if (algorithmId === "opr") return deserializeOprState(algorithmId, rows);
  if (algorithmId === "epa") return deserializeEpaState(algorithmId, rows);
  if (algorithmId === "spr") return deserializeSprState(algorithmId, rows);
  throw new UnknownStateAlgorithmError(algorithmId);
}
