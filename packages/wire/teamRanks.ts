/**
 * Which team keys are real, and how teams are ranked into world, country,
 * district and state pools. The publisher and the browser both import this, so
 * a team page rank and the Teams table cannot disagree. Keep it browser safe
 * (`browserSafeSchemas.test.ts` scans the imports).
 */
import { isOfficialEventType, OFFSEASON_EVENT_TYPE, PRESEASON_EVENT_TYPE } from "../core/algorithms/eventTypes.js";
import { TOTAL_METRIC_KEY } from "../core/algorithms/types.js";
import { roundTo, ROUNDING_RULE } from "./rounding.js";

export { OFFSEASON_EVENT_TYPE, PRESEASON_EVENT_TYPE };

const TEAM_KEY_PATTERN = /^frc(\d+)$/;

/**
 * Whether a team key is a real competing team. Excluded from every ranking:
 * letter suffixed keys (`frc5199B`, a second robot at offseason events, which
 * carry the parent's number) and `frc0`.
 */
export function isRealPublishedTeamKey(teamKey: string): boolean {
  const match = TEAM_KEY_PATTERN.exec(teamKey);
  if (match === null) return false;
  return Number.parseInt(match[1]!, 10) > 0;
}

/** Loose on purpose, so both publisher rows and the web `TeamRow` fit without a cast. */
export interface RankableTeam {
  teamNumber: number;
  metrics: Readonly<Record<string, { value: number } | undefined>>;
}

/**
 * The World ranking order: higher `total` first, missing `total` last, ties by
 * team number. A strict total order, so it does not depend on sort stability.
 */
export function compareTeamsByTotal(a: RankableTeam, b: RankableTeam): number {
  const totalA = a.metrics[TOTAL_METRIC_KEY]?.value;
  const totalB = b.metrics[TOTAL_METRIC_KEY]?.value;
  if (totalA === undefined && totalB === undefined) return a.teamNumber - b.teamNumber;
  if (totalA === undefined) return 1;
  if (totalB === undefined) return -1;
  if (totalA !== totalB) return totalB - totalA;
  return a.teamNumber - b.teamNumber;
}

/** Event geo data used to derive a team's home region. */
export interface SeasonEventGeoRow {
  eventKey: string;
  eventType: number;
  /** ISO `YYYY-MM-DD`. */
  startDate: string;
  country: string | null;
  stateProv: string | null;
  districtKey: string | null;
}

export interface DeriveTeamRegionsParams {
  /** Each team's attended event keys for the season. */
  teamEventKeys: ReadonlyMap<string, ReadonlySet<string>>;
  /** The season's event rows. */
  events: readonly SeasonEventGeoRow[];
}

/** A team's inferred home region. An absent field means not derivable. */
export interface TeamRegion {
  country?: string;
  stateProv?: string;
  districtKey?: string;
}

// Worlds and Festival of Champions say nothing about where a team is from, so
// TBA event types 3, 4 and 6 do not vote on region.
const CHAMPIONSHIP_DIVISION_EVENT_TYPE = 3;
const CHAMPIONSHIP_FINALS_EVENT_TYPE = 4;
const FESTIVAL_OF_CHAMPIONS_EVENT_TYPE = 6;
const NEUTRAL_SITE_EVENT_TYPES: ReadonlySet<number> = new Set([
  CHAMPIONSHIP_DIVISION_EVENT_TYPE,
  CHAMPIONSHIP_FINALS_EVENT_TYPE,
  FESTIVAL_OF_CHAMPIONS_EVENT_TYPE,
]);

/** Official play, excluding the neutral site championship types. */
function isRegionEligibleEvent(event: SeasonEventGeoRow): boolean {
  return isOfficialEventType(event.eventType) && !NEUTRAL_SITE_EVENT_TYPES.has(event.eventType);
}

/** Frequency ties go to the earliest `startDate`, then the lowest `eventKey`. */
function isEarlier(startDateA: string, eventKeyA: string, startDateB: string, eventKeyB: string): boolean {
  if (startDateA !== startDateB) return startDateA < startDateB;
  return eventKeyA < eventKeyB;
}

interface ValueStats {
  count: number;
  earliestStartDate: string;
  earliestEventKey: string;
}

/** The most frequent non null value, ties broken by `isEarlier`. */
function pickMostFrequentValue(events: readonly SeasonEventGeoRow[], selector: (event: SeasonEventGeoRow) => string | null): string | undefined {
  const stats = new Map<string, ValueStats>();
  for (const event of events) {
    const value = selector(event);
    if (value === null) continue;
    const existing = stats.get(value);
    if (existing === undefined) {
      stats.set(value, { count: 1, earliestStartDate: event.startDate, earliestEventKey: event.eventKey });
    } else {
      existing.count += 1;
      if (isEarlier(event.startDate, event.eventKey, existing.earliestStartDate, existing.earliestEventKey)) {
        existing.earliestStartDate = event.startDate;
        existing.earliestEventKey = event.eventKey;
      }
    }
  }

  let winnerValue: string | undefined;
  let winnerStats: ValueStats | undefined;
  for (const [value, candidateStats] of stats) {
    const isFirstCandidate = winnerStats === undefined;
    const isMoreFrequent = winnerStats !== undefined && candidateStats.count > winnerStats.count;
    const isTiedButEarlier =
      winnerStats !== undefined &&
      candidateStats.count === winnerStats.count &&
      isEarlier(candidateStats.earliestStartDate, candidateStats.earliestEventKey, winnerStats.earliestStartDate, winnerStats.earliestEventKey);
    if (isFirstCandidate || isMoreFrequent || isTiedButEarlier) {
      winnerValue = value;
      winnerStats = candidateStats;
    }
  }
  return winnerValue;
}

/**
 * Infers each team's home region from where it competed, since the corpus has
 * no team address. Each field is the most frequent value on its own.
 */
export function deriveTeamRegions(params: DeriveTeamRegionsParams): Map<string, TeamRegion> {
  const eligibleEvents = params.events.filter(isRegionEligibleEvent);

  const regions = new Map<string, TeamRegion>();
  for (const [teamKey, attendedKeys] of params.teamEventKeys) {
    const teamEligibleEvents = eligibleEvents.filter((event) => attendedKeys.has(event.eventKey));

    const region: TeamRegion = {};
    const country = pickMostFrequentValue(teamEligibleEvents, (event) => event.country);
    if (country !== undefined) region.country = country;
    const stateProv = pickMostFrequentValue(teamEligibleEvents, (event) => event.stateProv);
    if (stateProv !== undefined) region.stateProv = stateProv;
    const districtKey = pickMostFrequentValue(teamEligibleEvents, (event) => event.districtKey);
    if (districtKey !== undefined) region.districtKey = districtKey;

    regions.set(teamKey, region);
  }
  return regions;
}

/** The country string TBA publishes for US events. */
export const USA_COUNTRY_VALUE = "USA";

export type RankScope = "world" | "country" | "district" | "state";

/** One rank card. `value` is the raw scope value, omitted for `world`; labels are the client's job. */
export interface TeamRankScope {
  scope: RankScope;
  value?: string;
  /** 1 based. */
  rank: number;
  /** Pool size. */
  total: number;
}

/** A rankable team plus its derived region. */
export interface RankableTeamRow extends RankableTeam {
  teamKey: string;
  country?: string;
  stateProv?: string;
  districtKey?: string;
}

export interface BuildTeamRankScopesParams {
  /** Every row for one algorithm and year. Non real keys are filtered out here. */
  rows: readonly RankableTeamRow[];
  /** The team to compute scopes for. */
  teamKey: string;
}

/**
 * Percentile behind a rank card's tier colour: `((total - rank) + 0.5) / total
 * * 100`. This is `percentileRanks`' mid rank formula for a strict order,
 * rounded the same way, so a rank card and a metric tile agree. Tied totals get
 * adjacent ranks here (broken by team number). Used for country, district and
 * state; the World card uses the published Total percentile.
 */
export function percentileForRank(rank: number, total: number): number {
  return roundTo(((total - rank + 0.5) / total) * 100, ROUNDING_RULE.percentile);
}

/**
 * Rank scopes (world, country, district, state) for every row. State is only
 * for US teams. A scope whose field is missing is omitted. A non real team or
 * one with no `total` gets an empty array. Each pool is sorted once; a repeated
 * key uses its first occurrence.
 */
export function buildTeamRankScopesByTeam(rows: readonly RankableTeamRow[]): Map<string, TeamRankScope[]> {
  const realRows = rows.filter((row) => isRealPublishedTeamKey(row.teamKey));

  const countryGroups = new Map<string, RankableTeamRow[]>();
  const districtGroups = new Map<string, RankableTeamRow[]>();
  const stateGroups = new Map<string, RankableTeamRow[]>();
  const pushTo = (groups: Map<string, RankableTeamRow[]>, value: string, row: RankableTeamRow): void => {
    const group = groups.get(value);
    if (group === undefined) groups.set(value, [row]);
    else group.push(row);
  };
  for (const row of realRows) {
    if (row.country !== undefined) pushTo(countryGroups, row.country, row);
    if (row.districtKey !== undefined) pushTo(districtGroups, row.districtKey, row);
    if (row.country === USA_COUNTRY_VALUE && row.stateProv !== undefined) pushTo(stateGroups, row.stateProv, row);
  }

  /** teamKey to 1 based rank (first occurrence wins), plus pool size. */
  const rankIndex = (pool: readonly RankableTeamRow[]): { ranks: Map<string, number>; total: number } => {
    const sorted = [...pool].sort(compareTeamsByTotal);
    const ranks = new Map<string, number>();
    sorted.forEach((row, index) => {
      if (!ranks.has(row.teamKey)) ranks.set(row.teamKey, index + 1);
    });
    return { ranks, total: sorted.length };
  };
  const indexGroups = (groups: Map<string, RankableTeamRow[]>) => new Map(Array.from(groups, ([value, pool]) => [value, rankIndex(pool)]));

  const world = rankIndex(realRows);
  const countryIndex = indexGroups(countryGroups);
  const districtIndex = indexGroups(districtGroups);
  const stateIndex = indexGroups(stateGroups);

  const result = new Map<string, TeamRankScope[]>();
  for (const row of rows) {
    if (result.has(row.teamKey)) continue;
    // A non real key never has a target.
    const target = isRealPublishedTeamKey(row.teamKey) ? row : undefined;
    if (target === undefined || target.metrics[TOTAL_METRIC_KEY]?.value === undefined) {
      result.set(row.teamKey, []);
      continue;
    }

    const scopes: TeamRankScope[] = [];
    scopes.push({ scope: "world", rank: world.ranks.get(target.teamKey)!, total: world.total });
    if (target.country !== undefined) {
      const pool = countryIndex.get(target.country)!;
      scopes.push({ scope: "country", value: target.country, rank: pool.ranks.get(target.teamKey)!, total: pool.total });
    }
    if (target.districtKey !== undefined) {
      const pool = districtIndex.get(target.districtKey)!;
      scopes.push({ scope: "district", value: target.districtKey, rank: pool.ranks.get(target.teamKey)!, total: pool.total });
    }
    if (target.country === USA_COUNTRY_VALUE && target.stateProv !== undefined) {
      const pool = stateIndex.get(target.stateProv)!;
      scopes.push({ scope: "state", value: target.stateProv, rank: pool.ranks.get(target.teamKey)!, total: pool.total });
    }
    result.set(row.teamKey, scopes);
  }
  return result;
}

/** `buildTeamRankScopesByTeam` for one team. */
export function buildTeamRankScopes(params: BuildTeamRankScopesParams): TeamRankScope[] {
  return buildTeamRankScopesByTeam(params.rows).get(params.teamKey) ?? [];
}
