/**
 * The rewound Locks view's as-of plan: at a rewound stop, which instant the
 * model is rebuilt at, how each event with an open category is simulated, and
 * every team's state at that instant.
 *
 * A rewound stop predicts every match still ahead from the ratings and odds as
 * they stood at that stop. So nothing here reads a stored per row prediction,
 * `teams[].metrics` or a baked sidecar. An event whose as-of objects are not
 * published is unavailable, never shown with the old odds.
 *
 * The cut is a row of one event's INDEX, `(t, eventKey, i)` (`asOfState.ts`).
 * `asOfAtOrBefore` decides what is before it, never artifact row order or
 * timeline order. A stage step also takes later rows of its event at the same
 * instant. A position with no played row walks back to the nearest one that has
 * it. A played row missing from the INDEX, even after a fresh refetch, makes the
 * whole stop unavailable.
 *
 * Objects are cached one by one, so copies can be of different ages.
 * `resolveAsOf` reports a stale copy and the loader refetches it fresh once.
 *
 * Per event with an open category: REAL when it has a folded row at or before the
 * cut, or the stop is its own Schedule milestone. Otherwise GENERATED, even if it
 * has a baked sidecar: the Worker bakes it with the publisher's parameters.
 */
import {
  asOfAtOrBefore,
  AS_OF_SEASON_START_CUT,
  compareAsOfPositions,
  type AsOfCut,
  type AsOfIndex,
  type AsOfLeagueTuple,
  type AsOfLog,
  type AsOfSeason,
  type AsOfStart,
  type AsOfTeamTuple,
} from "../../../../../packages/harness/asOfState.js";
import { asOfCutAtMatch, AsOfResolveError, asOfResultIsStale, resolveAsOf, type AsOfResolveResult } from "../../../../../packages/harness/asOfLookup.js";
import type { UpcomingMatch } from "../../../../../packages/core/algorithms/types.js";
import type { SimTeamBaseline } from "../../../../../packages/core/algorithms/simulation/rankSimulation.js";
import type { DistrictTier } from "../../../../../packages/core/districts/pointModel.js";
import type { DistrictArtifact, EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { buildQualRows, simulatedTeams } from "../../lib/simulationInputs.js";
import { cutAtPosition, districtScheduleMilestoneId, type DistrictTimeline } from "./districtTimeline.js";
import { DISTRICT_CATEGORIES, tierEvents, type DistrictStageFinality } from "./districtLedgerRows.js";

// The stop's cut

export type AsOfStopCut =
  | { readonly status: "ok"; readonly cut: AsOfCut; readonly id: string }
  | { readonly status: "pending"; readonly missingIndexes: readonly string[] }
  /** `staleIndex`: the anchor's event, when its INDEX copy lacks the anchor's row (a copy older than the artifact, which a fresh fetch may cure). */
  | { readonly status: "unavailable"; readonly reason: string; readonly staleIndex?: string };

/** A cut's stable id, for the run signature: `start`, or `eventKey@t#i`. */
export function asOfCutId(cut: AsOfCut): string {
  return cut.t === Number.NEGATIVE_INFINITY ? "start" : `${cut.eventKey}@${String(cut.t)}#${String(cut.i)}`;
}

/**
/** The stop's as-of cut. `indexes` holds each INDEX fetched so far; `null` means unpublished. */
export function resolveStopCut(timeline: DistrictTimeline, positionIndex: number, indexes: ReadonlyMap<string, AsOfIndex | null>): AsOfStopCut {
  for (let p = positionIndex; p >= 0; p--) {
    const anchor = cutAtPosition(timeline, p);
    if (anchor === null) continue;
    if (anchor.kind === "seasonStart") return { status: "ok", cut: AS_OF_SEASON_START_CUT, id: asOfCutId(AS_OF_SEASON_START_CUT) };
    if (!anchor.played) continue;
    const index = indexes.get(anchor.eventKey);
    if (index === undefined) return { status: "pending", missingIndexes: [anchor.eventKey] };
    if (index === null) return { status: "unavailable", reason: `${anchor.eventKey} has no published INDEX` };
    const at = asOfCutAtMatch(index, anchor.matchKey);
    if (at === undefined) return { status: "unavailable", reason: `${anchor.matchKey} is not in ${anchor.eventKey}'s INDEX`, staleIndex: anchor.eventKey };
    let i = at.i;
    if (anchor.stage) while (index.m[i + 1] !== undefined && index.m[i + 1]![1] === at.t) i++;
    const cut: AsOfCut = { eventKey: at.eventKey, t: at.t, i };
    return { status: "ok", cut, id: asOfCutId(cut) };
  }
  return { status: "ok", cut: AS_OF_SEASON_START_CUT, id: asOfCutId(AS_OF_SEASON_START_CUT) };
}

/**
/**
 * The row a stop's cut is read from, known without any INDEX. A plan keyed on it
 * survives a live refetch that reorders the timeline.
 */
export function asOfStopAnchorId(timeline: DistrictTimeline, positionIndex: number): string {
  for (let p = positionIndex; p >= 0; p--) {
    const anchor = cutAtPosition(timeline, p);
    if (anchor === null) continue;
    if (anchor.kind === "seasonStart") return "start";
    if (!anchor.played) continue;
    return `${anchor.eventKey}|${anchor.matchKey}|${anchor.stage ? "stage" : "row"}`;
  }
  return "start";
}

/**
/**
 * The cut for the Now championship load: the latest season tail among
 * `teamKeys`, so each listed team gets its latest state. Used because the live
 * page holds no finished event, so `resolveStopCut` would walk back to the
 * season start between event weeks.
 */
export function asOfLatestTailCut(season: AsOfSeason, teamKeys: readonly string[]): { readonly cut: AsOfCut; readonly id: string } {
  let best: { readonly eventKey: string; readonly t: number; readonly i: number } | undefined;
  for (const teamKey of teamKeys) {
    const tail = season.tails[teamKey];
    if (tail === undefined) continue;
    const [eventKey, t, i] = tail;
    if (best === undefined || compareAsOfPositions(eventKey, [t, i], best.eventKey, [best.t, best.i]) > 0) best = { eventKey, t, i };
  }
  const cut: AsOfCut = best === undefined ? AS_OF_SEASON_START_CUT : { eventKey: best.eventKey, t: best.t, i: best.i };
  return { cut, id: asOfCutId(cut) };
}

// One event's plan

/** What `bakeDistrictEvent` needs beyond the event input and the pricer, mirroring `scripts/publishDistricts.ts`'s call. */
export interface AsOfBakeParams {
  readonly districtKey: string;
  readonly eventType: number;
  readonly week: number | null;
  readonly matchesPerTeam: number;
}

interface AsOfEventPlanBase {
  readonly eventKey: string;
  readonly tier: DistrictTier;
  /** Every roster team, in the order its baselines are built. */
  readonly roster: readonly string[];
}

export interface AsOfRealPlan extends AsOfEventPlanBase {
  readonly mode: "real";
  /** Rows strictly after the cut: folded rows by `i`, then unfolded rows in artifact order. */
  readonly rows: readonly UpcomingMatch[];
  readonly baselines: readonly SimTeamBaseline[];
  /** Played playoff match keys at or before the cut, in INDEX order. These are routed as real results. */
  readonly playedPlayoffMatchKeys: readonly string[];
}

export interface AsOfGeneratedPlan extends AsOfEventPlanBase {
  readonly mode: "generated";
  readonly bake: AsOfBakeParams;
}

export type AsOfEventPlan = AsOfRealPlan | AsOfGeneratedPlan;

/** A copy of `generatedSchedules.ts`'s `defaultMatchesPerTeam`, so the main bundle does not carry the generator. A test keeps them equal. */
export function asOfDefaultMatchesPerTeam(eventType: number): number {
  return eventType === 3 ? 10 : 12;
}

/** TBA `event_type` for an event whose artifact names none: a district event, or the District Championship. */
function fallbackEventType(tier: DistrictTier): number {
  return tier === "dcmp" ? 2 : 1;
}

/** The district artifact's registrations for one event at one tier, sorted. */
export function districtRegistrations(districtArtifact: DistrictArtifact, eventKey: string, tier: DistrictTier): string[] {
  const out: string[] = [];
  for (const team of districtArtifact.teams) {
    if (tierEvents(team, tier).some((entry) => entry.eventKey === eventKey)) out.push(team.teamKey);
  }
  return out.sort();
}

type RawQualRow = EventArtifact["matches"][number] | EventArtifact["upcoming"][number];

/**
 * TBA's final qualification ranking as baselines. A copy of the private
 * `finishedQualBaselines` in `districtLedgerRows.ts`; keep the two the same.
 */
function finalRankingBaselines(artifact: EventArtifact): SimTeamBaseline[] {
  return simulatedTeams(artifact).map((team) => {
    if (team.rp === undefined) return { teamKey: team.teamKey, earnedRpSum: 0, matchesPlayed: 0 };
    const denominator = team.record === undefined ? 0 : team.record.wins + team.record.losses + team.record.ties;
    if (denominator <= 0) return { teamKey: team.teamKey, earnedRpSum: 0, matchesPlayed: 0 };
    return { teamKey: team.teamKey, earnedRpSum: Math.round(team.rp * denominator), matchesPlayed: denominator };
  });
}

export interface AsOfQualSplit {
  readonly rows: UpcomingMatch[];
  readonly baselines: SimTeamBaseline[];
}

/**
 * One event's qualification rows split at the cut. Baselines are the summed
 * actual RP of the rows at or before it, as `buildSimulationInputs` sums it, or
 * TBA's final ranking when no row remains.
 */
export function asOfQualSplit(params: {
  readonly eventKey: string;
  readonly tier: DistrictTier;
  readonly eventArtifact: EventArtifact;
  readonly index: AsOfIndex | null;
  readonly cut: AsOfCut;
  readonly week: number | null;
}): AsOfQualSplit {
  const { eventKey, eventArtifact, index, cut } = params;
  const rows = buildQualRows(eventArtifact);
  const rowByKey = new Map<string, number>();
  index?.m.forEach(([matchKey], i) => rowByKey.set(matchKey, i));
  const raw = new Map<string, RawQualRow>();
  for (const match of eventArtifact.upcoming) if (match.compLevel === "qm") raw.set(match.matchKey, match);
  for (const match of eventArtifact.matches) if (match.compLevel === "qm") raw.set(match.matchKey, match);

  const before: typeof rows = [];
  const foldedAfter: { row: (typeof rows)[number]; i: number }[] = [];
  const notFolded: typeof rows = [];
  for (const row of rows) {
    const i = rowByKey.get(row.matchKey);
    if (i === undefined) notFolded.push(row);
    else if (asOfAtOrBefore(eventKey, [index!.m[i]![1], i], cut)) before.push(row);
    else foldedAfter.push({ row, i });
  }
  foldedAfter.sort((a, b) => a.i - b.i);
  const remaining = [...foldedAfter.map((entry) => entry.row), ...notFolded];

  const eventType = eventArtifact.eventType ?? fallbackEventType(params.tier);
  const upcoming: UpcomingMatch[] = remaining.map((row) => ({
    matchKey: row.matchKey,
    eventKey,
    compLevel: "qm",
    setNumber: row.setNumber,
    matchNumber: row.matchNumber,
    redTeams: [...row.redTeams],
    blueTeams: [...row.blueTeams],
    redSurrogates: [],
    blueSurrogates: [],
    eventType,
    week: params.week,
  }));

  if (upcoming.length === 0) return { rows: upcoming, baselines: finalRankingBaselines(eventArtifact) };

  const appearances = new Map<string, number>();
  const counted = new Map<string, number>();
  const sums = new Map<string, number>();
  const accumulate = (teamKeys: readonly string[], actualRp: number | null | undefined): void => {
    for (const teamKey of teamKeys) {
      appearances.set(teamKey, (appearances.get(teamKey) ?? 0) + 1);
      if (typeof actualRp === "number") {
        sums.set(teamKey, (sums.get(teamKey) ?? 0) + actualRp);
        counted.set(teamKey, (counted.get(teamKey) ?? 0) + 1);
      }
    }
  };
  for (const row of before) {
    const played = raw.get(row.matchKey);
    if (played === undefined || !("actualWinner" in played)) continue;
    accumulate(row.redTeams, played.actualRedRp);
    accumulate(row.blueTeams, played.actualBlueRp);
  }

  const teamKeys = new Set<string>(simulatedTeams(eventArtifact).map((team) => team.teamKey));
  for (const match of upcoming) for (const teamKey of [...match.redTeams, ...match.blueTeams]) teamKeys.add(teamKey);
  const baselines: SimTeamBaseline[] = [...teamKeys].map((teamKey) =>
    (appearances.get(teamKey) ?? 0) === 0
      ? { teamKey, earnedRpSum: 0, matchesPlayed: 0 }
      : { teamKey, earnedRpSum: sums.get(teamKey) ?? 0, matchesPlayed: counted.get(teamKey) ?? 0 }
  );
  return { rows: upcoming, baselines };
}

/**
 * The played playoff match keys at or before the cut. Compared by INDEX row, not
 * `sortTime`, which could admit a row the rebuilt state has not seen.
 */
export function asOfPlayedPlayoffMatchKeys(params: {
  readonly eventKey: string;
  readonly eventArtifact: EventArtifact;
  readonly index: AsOfIndex | null;
  readonly cut: AsOfCut;
}): string[] {
  const { eventKey, eventArtifact, index, cut } = params;
  if (index === null) return [];
  const playoffKeys = new Set<string>();
  for (const match of eventArtifact.matches) if (match.compLevel !== "qm") playoffKeys.add(match.matchKey);
  const out: string[] = [];
  index.m.forEach(([matchKey, t], i) => {
    if (playoffKeys.has(matchKey) && asOfAtOrBefore(eventKey, [t, i], cut)) out.push(matchKey);
  });
  return out;
}

export interface PlanAsOfEventParams {
  readonly eventKey: string;
  readonly tier: DistrictTier;
  readonly week: number | null;
  readonly districtArtifact: DistrictArtifact;
  /** The event artifact, when the event has started today and it was fetched. */
  readonly eventArtifact: EventArtifact | undefined;
  /** The event's INDEX: `null` when known unpublished (or never folded), `undefined` when not fetched (an event unstarted today). */
  readonly index: AsOfIndex | null | undefined;
  readonly cut: AsOfCut;
  /**
   * The event whose Schedule milestone the reader picked (`?at=<eventKey>:schedule`).
   * Read from the selection, not the neighbouring position, which can move when
   * another event's playoffs are played.
   */
  readonly scheduleStopEventKey: string | undefined;
  /**
   * A roster for a GENERATED plan. Champ Locks passes every district team so one
   * load resolves them all at the cut. A REAL plan ignores it.
   */
  readonly rosterOverride?: readonly string[];
}

export type AsOfEventPlanResult = { readonly ok: true; readonly plan: AsOfEventPlan } | { readonly ok: false; readonly reason: string };

/** One event's mode, roster and rows at the cut. */
export function planAsOfEvent(params: PlanAsOfEventParams): AsOfEventPlanResult {
  const { eventKey, tier, eventArtifact, index, cut } = params;
  // A started event must have its as-of objects, or nothing it played can be rebuilt.
  if (eventArtifact !== undefined && eventArtifact.matches.length > 0 && (index === null || index === undefined)) {
    return { ok: false, reason: `${eventKey} has played matches and no published INDEX` };
  }
  const foldedByCut = index !== null && index !== undefined && index.m.length > 0 && asOfAtOrBefore(eventKey, [index.m[0]![1], 0], cut);
  const atScheduleStop = params.scheduleStopEventKey === eventKey;

  if (eventArtifact !== undefined && (foldedByCut || atScheduleStop)) {
    const split = asOfQualSplit({ eventKey, tier, eventArtifact, index: index ?? null, cut, week: params.week });
    // Every real event, not only the stop's own: matches played by the stop are facts.
    const playedPlayoffMatchKeys = asOfPlayedPlayoffMatchKeys({ eventKey, eventArtifact, index: index ?? null, cut });
    return {
      ok: true,
      plan: {
        mode: "real",
        eventKey,
        tier,
        roster: split.baselines.map((baseline) => baseline.teamKey),
        rows: split.rows,
        baselines: split.baselines,
        playedPlayoffMatchKeys,
      },
    };
  }

  // GENERATED roster: `rosterOverride`, else the teams on the artifact's
  // qualification rows, else the district registrations.
  const fromArtifact = eventArtifact === undefined ? [] : simulatedTeams(eventArtifact).map((team) => team.teamKey);
  const roster =
    params.rosterOverride !== undefined
      ? [...new Set(params.rosterOverride)].sort()
      : fromArtifact.length > 0
        ? [...fromArtifact].sort()
        : districtRegistrations(params.districtArtifact, eventKey, tier);
  const eventType = eventArtifact?.eventType ?? fallbackEventType(tier);
  return {
    ok: true,
    plan: {
      mode: "generated",
      eventKey,
      tier,
      roster,
      bake: {
        districtKey: params.districtArtifact.districtKey,
        eventType,
        week: params.week,
        // The real schedule is not known at this stop.
        matchesPerTeam: asOfDefaultMatchesPerTeam(eventType),
      },
    },
  };
}

// The loader

/** One event's as-of state at the stop: the plan, plus every tuple and the league its pricer is built from. */
export interface AsOfEventState {
  readonly plan: AsOfEventPlan;
  readonly season: number;
  readonly vars: readonly string[];
  readonly league: AsOfLeagueTuple;
  /** Every roster team's tuple, plus the demo pseudo team when the roster holds a demo key. Sorted by key. */
  readonly teams: readonly (readonly [string, AsOfTeamTuple])[];
}

export type AsOfEventOutcome = { readonly status: "ready"; readonly state: AsOfEventState } | { readonly status: "unavailable"; readonly reason: string };

export type AsOfRewindResult =
  | { readonly status: "ready"; readonly cutId: string; readonly events: ReadonlyMap<string, AsOfEventOutcome> }
  /** No exact instant exists for the stop: every candidate event is unavailable. */
  | { readonly status: "unavailable"; readonly reason: string };

/** `fresh` skips every cache the fetcher controls, for a stale object. */
export interface AsOfFetchOptions {
  readonly fresh?: boolean;
}

export interface AsOfFetchers {
  index(eventKey: string, options?: AsOfFetchOptions): Promise<AsOfIndex | null>;
  log(eventKey: string, options?: AsOfFetchOptions): Promise<AsOfLog | null>;
  season(options?: AsOfFetchOptions): Promise<AsOfSeason | null>;
  start(): Promise<AsOfStart | null>;
}

/** One as-of object's identity in a stale report: `index:<eventKey>`, `log:<eventKey>`, or `season`. */
type AsOfObjectId = `index:${string}` | `log:${string}` | "season";

/** The objects a resolve reported out of step, as ids. */
export function asOfStaleObjectIds(result: Pick<AsOfResolveResult, "staleIndexes" | "staleLogs" | "staleSeason">): AsOfObjectId[] {
  return [...result.staleIndexes.map((key): AsOfObjectId => `index:${key}`), ...result.staleLogs.map((key): AsOfObjectId => `log:${key}`), ...(result.staleSeason ? (["season"] as const) : [])];
}

/**
 * The objects one load holds. A stale object is refetched fresh at most once per
 * load, so a still stale copy makes the caller give up instead of looping.
 */
export class AsOfObjectSet {
  readonly indexes = new Map<string, AsOfIndex | null>();
  readonly logs = new Map<string, AsOfLog | null>();
  start: AsOfStart | null | undefined;
  readonly #refreshed = new Set<AsOfObjectId>();

  constructor(
    public season: AsOfSeason,
    private readonly fetchers: AsOfFetchers
  ) {}

  /** The reported objects not refetched fresh yet in this load. Empty means every one already was: give up. */
  refreshable(ids: readonly AsOfObjectId[]): AsOfObjectId[] {
    return ids.filter((id) => !this.#refreshed.has(id));
  }

  /**
   * Fetches missing objects and refetches stale ones. Returns `false` when a
   * fresh season object is no longer published.
   */
  async load(params: { readonly missingIndexes: Iterable<string>; readonly missingLogs: Iterable<string>; readonly missingStart: boolean; readonly stale: Iterable<AsOfObjectId> }): Promise<boolean> {
    const indexKeys = [...new Set(params.missingIndexes)].filter((key) => !this.indexes.has(key));
    const logKeys = [...new Set(params.missingLogs)].filter((key) => !this.logs.has(key));
    const stale = [...new Set(params.stale)].filter((id) => !this.#refreshed.has(id));
    const freshIndexKeys = stale.filter((id) => id.startsWith("index:")).map((id) => id.slice("index:".length));
    const freshLogKeys = stale.filter((id) => id.startsWith("log:")).map((id) => id.slice("log:".length));
    const freshSeason = stale.includes("season");
    const [loadedIndexes, loadedLogs, loadedStart, freshIndexes, freshLogs, season] = await Promise.all([
      Promise.all(indexKeys.map((key) => this.fetchers.index(key))),
      Promise.all(logKeys.map((key) => this.fetchers.log(key))),
      params.missingStart && this.start === undefined ? this.fetchers.start() : Promise.resolve(this.start),
      Promise.all(freshIndexKeys.map((key) => this.fetchers.index(key, { fresh: true }))),
      Promise.all(freshLogKeys.map((key) => this.fetchers.log(key, { fresh: true }))),
      freshSeason ? this.fetchers.season({ fresh: true }) : Promise.resolve(this.season),
    ]);
    indexKeys.forEach((key, n) => this.indexes.set(key, loadedIndexes[n]!));
    logKeys.forEach((key, n) => this.logs.set(key, loadedLogs[n]!));
    this.start = loadedStart;
    freshIndexKeys.forEach((key, n) => this.indexes.set(key, freshIndexes[n]!));
    freshLogKeys.forEach((key, n) => this.logs.set(key, freshLogs[n]!));
    for (const id of stale) this.#refreshed.add(id);
    if (season === null) return false;
    this.season = season;
    return true;
  }
}

export interface AsOfRewindInput {
  readonly districtArtifact: DistrictArtifact;
  readonly timeline: DistrictTimeline;
  readonly positionIndex: number;
  /** Every fetched event artifact: the events started today. Each one's INDEX is fetched up front. */
  readonly eventArtifacts: ReadonlyMap<string, EventArtifact>;
  /** The stage at the stop, per event. */
  readonly stageByEvent: ReadonlyMap<string, DistrictStageFinality>;
  /** The events this tab may simulate, with their tier and week. Only those with an open category at the stop are planned. */
  readonly candidates: readonly {
    readonly eventKey: string;
    readonly tier: DistrictTier;
    readonly week: number | null;
    /** A GENERATED plan's roster, passed to `planAsOfEvent` as `rosterOverride`. */
    readonly roster?: readonly string[];
  }[];
  /** See `PlanAsOfEventParams.scheduleStopEventKey`; `asOfScheduleStopEventKey` reads it off `?at=`. */
  readonly scheduleStopEventKey: string | undefined;
  /**
  /**
   * Started events whose artifact failed to load. Each is unavailable: planning
   * it as unstarted would forecast an event that has played.
   */
  readonly unloadedEventKeys?: readonly string[];
  /**
  /** With this, the cut is `asOfLatestTailCut` over these teams, not read from `timeline` and `positionIndex`. */
  readonly cutAtLatestTailOf?: readonly string[];
}

/** The event a `?at=` value names as its Schedule milestone (`districtScheduleMilestoneId`), or `undefined`. */
export function asOfScheduleStopEventKey(at: string | undefined): string | undefined {
  // `districtScheduleMilestoneId("")` is the suffix itself.
  const suffix = districtScheduleMilestoneId("");
  if (at === undefined || !at.endsWith(suffix) || at.length === suffix.length) return undefined;
  return at.slice(0, -suffix.length);
}

/**
/**
 * The seasons with a registered RP rule module; `buildAsOfPricer` throws for any
 * other. A copy of `RP_REGISTERED_SEASONS`, so the main bundle skips the rule
 * modules. A test keeps them equal.
 */
export const AS_OF_PRICEABLE_SEASONS: readonly number[] = [2016, 2017, 2018, 2019, 2020, 2022, 2023, 2024, 2025, 2026];

export function asOfSeasonIsPriceable(season: number): boolean {
  return AS_OF_PRICEABLE_SEASONS.includes(season);
}

/**
/** Whether the Champ Locks Now championship load applies: a championship is named, none has started, and the season can be priced. */
export function asOfNowChampionshipApplies(params: { readonly season: number; readonly dcmpEventKeys: readonly string[]; readonly startedDcmpEventKeys: ReadonlySet<string> }): boolean {
  return params.dcmpEventKeys.length > 0 && params.startedDcmpEventKeys.size === 0 && asOfSeasonIsPriceable(params.season);
}

/** An upper bound on fetch rounds. */
const MAX_RESOLVE_ROUNDS = 32;

/** The events with at least one open category at the stop, in key order. */
export function asOfCandidateEvents(input: Pick<AsOfRewindInput, "candidates" | "stageByEvent">): AsOfRewindInput["candidates"] {
  return input.candidates
    .filter((candidate) => {
      const stage = input.stageByEvent.get(candidate.eventKey);
      return stage !== undefined && DISTRICT_CATEGORIES.some((category) => !stage[category]);
    })
    .slice()
    .sort((a, b) => (a.eventKey < b.eventKey ? -1 : a.eventKey > b.eventKey ? 1 : 0));
}

/**
 * Fetches what the stop needs and resolves every planned event's roster,
 * fetching whatever `resolveAsOf` names until nothing is missing. One event's
 * failure does not stop the others.
 */
export async function loadAsOfRewind(input: AsOfRewindInput, fetchers: AsOfFetchers): Promise<AsOfRewindResult> {
  if (!asOfSeasonIsPriceable(input.districtArtifact.year)) return { status: "unavailable", reason: `season ${String(input.districtArtifact.year)} has no registered RP rule module` };
  const fetchSet = [...input.eventArtifacts.keys()].sort();
  const [season, fetched] = await Promise.all([fetchers.season(), Promise.all(fetchSet.map((eventKey) => fetchers.index(eventKey)))]);
  if (season === null) return { status: "unavailable", reason: "the season object is not published" };
  const objects = new AsOfObjectSet(season, fetchers);
  const { indexes } = objects;
  fetchSet.forEach((eventKey, n) => indexes.set(eventKey, fetched[n]!));

  let stop: AsOfStopCut =
    input.cutAtLatestTailOf !== undefined
      ? { status: "ok", ...asOfLatestTailCut(objects.season, input.cutAtLatestTailOf) }
      : resolveStopCut(input.timeline, input.positionIndex, indexes);
  for (let round = 0; input.cutAtLatestTailOf === undefined && round < MAX_RESOLVE_ROUNDS; round++) {
    if (stop.status === "pending") {
      const missing = stop.missingIndexes;
      const loaded = await Promise.all(missing.map((eventKey) => fetchers.index(eventKey)));
      missing.forEach((eventKey, n) => indexes.set(eventKey, loaded[n]!));
    } else if (stop.status === "unavailable" && stop.staleIndex !== undefined && objects.refreshable([`index:${stop.staleIndex}`]).length > 0) {
      // The INDEX copy is older than the event artifact. Refetch it once.
      if (!(await objects.load({ missingIndexes: [], missingLogs: [], missingStart: false, stale: [`index:${stop.staleIndex}`] }))) {
        return { status: "unavailable", reason: "the season object is not published" };
      }
    } else {
      break;
    }
    stop = resolveStopCut(input.timeline, input.positionIndex, indexes);
  }
  if (stop.status !== "ok") return { status: "unavailable", reason: stop.status === "pending" ? "the stop's INDEX did not load" : stop.reason };
  const cut = stop.cut;

  const outcomes = new Map<string, AsOfEventOutcome>();
  const pending = new Map<string, AsOfEventPlan>();
  const unloaded = new Set(input.unloadedEventKeys ?? []);
  for (const candidate of asOfCandidateEvents(input)) {
    if (unloaded.has(candidate.eventKey) && !input.eventArtifacts.has(candidate.eventKey)) {
      outcomes.set(candidate.eventKey, { status: "unavailable", reason: `${candidate.eventKey} has started and its artifact did not load` });
      continue;
    }
    const planned = planAsOfEvent({
      eventKey: candidate.eventKey,
      tier: candidate.tier,
      week: input.eventArtifacts.get(candidate.eventKey)?.week ?? candidate.week,
      districtArtifact: input.districtArtifact,
      eventArtifact: input.eventArtifacts.get(candidate.eventKey),
      index: indexes.get(candidate.eventKey),
      cut,
      scheduleStopEventKey: input.scheduleStopEventKey,
      ...(candidate.roster !== undefined ? { rosterOverride: candidate.roster } : {}),
    });
    if (!planned.ok) outcomes.set(candidate.eventKey, { status: "unavailable", reason: planned.reason });
    else pending.set(candidate.eventKey, planned.plan);
  }

  for (let round = 0; pending.size > 0 && round < MAX_RESOLVE_ROUNDS; round++) {
    const missingIndexes = new Set<string>();
    const missingLogs = new Set<string>();
    const stale = new Set<AsOfObjectId>();
    let missingStart = false;
    for (const [eventKey, plan] of pending) {
      try {
        const result = resolveAsOf({
          cut,
          teams: plan.roster.map((teamKey) => ({ teamKey, knownEventKeys: fetchSet })),
          season: objects.season,
          indexes,
          logs: objects.logs,
          start: objects.start,
        });
        if (asOfResultIsStale(result)) {
          // Refetch stale copies once; still stale means unavailable.
          const refreshable = objects.refreshable(asOfStaleObjectIds(result));
          if (refreshable.length === 0) {
            outcomes.set(eventKey, { status: "unavailable", reason: `its as-of objects are out of step (${asOfStaleObjectIds(result).join(", ")})` });
            pending.delete(eventKey);
            continue;
          }
          for (const id of refreshable) stale.add(id);
          for (const key of result.missingIndexes) missingIndexes.add(key);
          for (const key of result.missingLogs) missingLogs.add(key);
          if (result.missingStart) missingStart = true;
          continue;
        }
        if (result.missingIndexes.length > 0 || result.missingLogs.length > 0 || result.missingStart || result.league === undefined) {
          for (const key of result.missingIndexes) missingIndexes.add(key);
          for (const key of result.missingLogs) missingLogs.add(key);
          if (result.missingStart) missingStart = true;
          if (result.missingIndexes.length === 0 && result.missingLogs.length === 0 && !result.missingStart) {
            // A Worker created season object has no `L0`, so the season start cannot be priced.
            outcomes.set(eventKey, { status: "unavailable", reason: "no league row at the cut" });
            pending.delete(eventKey);
          }
          continue;
        }
        const teams = [...result.states].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        outcomes.set(eventKey, { status: "ready", state: { plan, season: objects.season.season, vars: objects.season.vars, league: result.league, teams } });
        pending.delete(eventKey);
      } catch (error) {
        if (!(error instanceof AsOfResolveError)) throw error;
        outcomes.set(eventKey, { status: "unavailable", reason: error.message });
        pending.delete(eventKey);
      }
    }
    if (pending.size === 0) break;
    if (!(await objects.load({ missingIndexes, missingLogs, missingStart, stale }))) {
      for (const eventKey of pending.keys()) outcomes.set(eventKey, { status: "unavailable", reason: "the season object is not published" });
      pending.clear();
    }
  }
  for (const eventKey of pending.keys()) outcomes.set(eventKey, { status: "unavailable", reason: "the as-of walk did not finish" });

  return { status: "ready", cutId: stop.id, events: outcomes };
}
