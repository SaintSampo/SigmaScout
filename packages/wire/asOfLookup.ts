/**
 * As-of lookup: each requested team's tuple and the league tuple at a cut,
 * rebuilt from the objects in `asOfState.ts`. Pure, no I/O. The caller supplies
 * what it holds and refetches what the result lists as missing or stale. `null`
 * means "known not published".
 *
 * Per team: a segment straddling the cut answers from its LOG. Otherwise start
 * at the earliest known segment after the cut (or the season tail) and walk back
 * through `p`. `p` names the team's true previous match, so the walk can never
 * skip one, even at events the caller does not know.
 *
 * Objects can have different cache ages. Nothing is answered from a copy that is
 * behind the one that named a row in it: it is reported stale instead.
 *
 * A team with no segment and no tail reads its season start tuple, which is what
 * its first segment's `s` will carry, so its price does not move once it plays.
 *
 * A demo key has no SPR part, so the demo pseudo team is resolved alongside it.
 * Browser safe.
 */
import { DEMO_PSEUDO_TEAM_KEY, isDemoTeamKey } from "../core/algorithms/demoTeams.js";
import {
  asOfAtOrBefore,
  compareAsOfPositions,
  isAsOfSeasonStart,
  UNSEEN_AS_OF_TUPLE,
  type AsOfCut,
  type AsOfIndex,
  type AsOfLeagueTuple,
  type AsOfLog,
  type AsOfSeason,
  type AsOfSegment,
  type AsOfStart,
  type AsOfTeamTuple,
} from "./asOfState.js";

export interface AsOfResolveTeam {
  readonly teamKey: string;
  /** The team's roster events, where the walk looks for a starting segment. */
  readonly knownEventKeys: readonly string[];
}

export interface AsOfResolveInput {
  readonly cut: AsOfCut;
  readonly teams: readonly AsOfResolveTeam[];
  readonly season: AsOfSeason;
  /** By event key; `null` is "known not published". */
  readonly indexes: ReadonlyMap<string, AsOfIndex | null>;
  /** By event key; `null` is "known not published". */
  readonly logs: ReadonlyMap<string, AsOfLog | null>;
  /** `undefined` while not fetched; `null` when not published (a walk needing it throws). */
  readonly start: AsOfStart | null | undefined;
}

export interface AsOfResolveResult {
  /** Includes the demo pseudo team when a demo key was asked for. */
  readonly states: Map<string, AsOfTeamTuple>;
  /** `undefined` while its object is missing or the season has no `L0`. */
  readonly league: AsOfLeagueTuple | undefined;
  /** Sorted. */
  readonly missingIndexes: string[];
  /** Sorted. */
  readonly missingLogs: string[];
  /** Some team needs the season start object, which was not supplied. */
  readonly missingStart: boolean;
  /**
   * INDEX copies behind or out of step with another object, sorted. Teams that
   * met one are unresolved; refetch these fresh and call again.
   */
  readonly staleIndexes: string[];
  /** LOG copies shorter than or out of step with their INDEX. Sorted. */
  readonly staleLogs: string[];
  /** The season object is out of step and needs refetching. */
  readonly staleSeason: boolean;
}

export class AsOfResolveError extends Error {
  constructor(message: string) {
    super(`resolveAsOf: ${message}`);
    this.name = "AsOfResolveError";
  }
}

interface Located {
  readonly eventKey: string;
  readonly segment: AsOfSegment;
}

/** A step needs an object not supplied yet. */
const PENDING = Symbol("pending");
/** An object in hand is out of step with another. */
const STALE = Symbol("stale");

class Resolver {
  readonly missingIndexes = new Set<string>();
  readonly missingLogs = new Set<string>();
  missingStart = false;
  readonly staleIndexes = new Set<string>();
  readonly staleLogs = new Set<string>();
  staleSeason = false;

  constructor(private readonly input: AsOfResolveInput) {
    const { start, season } = input;
    if (start !== null && start !== undefined && start.season !== season.season) {
      throw new AsOfResolveError(`the season start object is season ${start.season}, the season object is ${season.season}`);
    }
  }

  /** The season start tuple, unseen when absent. */
  startTuple(teamKey: string): AsOfTeamTuple | typeof PENDING {
    const start = this.input.start;
    if (start === undefined) {
      this.missingStart = true;
      return PENDING;
    }
    if (start === null) throw new AsOfResolveError(`${teamKey} has played no match by the cut and the season start object is not published`);
    return start.teams[teamKey] ?? UNSEEN_AS_OF_TUPLE;
  }

  /** `null` when known unpublished. */
  index(eventKey: string): AsOfIndex | null | typeof PENDING {
    const index = this.input.indexes.get(eventKey);
    if (index === undefined) {
      this.missingIndexes.add(eventKey);
      return PENDING;
    }
    return index;
  }

  log(eventKey: string): AsOfLog | typeof PENDING {
    const log = this.input.logs.get(eventKey);
    if (log === undefined) {
      this.missingLogs.add(eventKey);
      return PENDING;
    }
    if (log === null) throw new AsOfResolveError(`the walk needs ${eventKey}'s LOG, which is not published`);
    return log;
  }

  /**
   * The segment at `eventKey` holding row `i`. A segment running past `i` means
   * this INDEX is newer than whatever named the row, and the INDEX wins. No
   * segment holding `i` means the copy is stale.
   */
  segmentHolding(teamKey: string, eventKey: string, i: number, fromTail: boolean): Located | typeof PENDING | typeof STALE {
    const index = this.index(eventKey);
    if (index === PENDING) return PENDING;
    if (index === null) throw new AsOfResolveError(`${teamKey}'s walk needs ${eventKey}'s INDEX, which is not published`);
    const segment = index.teams[teamKey]?.find((candidate) => candidate.f[1] <= i && i <= candidate.l[1]);
    if (segment !== undefined) return { eventKey, segment };
    this.staleIndexes.add(eventKey);
    // The INDEX holds the row, for other teams: the season object is the one out of step.
    if (fromTail && i < index.m.length) this.staleSeason = true;
    return STALE;
  }

  /**
   * The team's last LOG row at or before the cut inside a segment that straddles
   * it. Every row is checked against the INDEX.
   */
  fromLog(teamKey: string, eventKey: string, segment: AsOfSegment): AsOfTeamTuple | typeof PENDING | typeof STALE {
    const { cut } = this.input;
    const index = this.input.indexes.get(eventKey);
    if (index === undefined || index === null) throw new AsOfResolveError(`${teamKey}'s segment at ${eventKey} was read from an INDEX that is no longer in hand`);
    const log = this.log(eventKey);
    if (log === PENDING) return PENDING;
    for (let i = segment.l[1]; i >= segment.f[1]; i--) {
      const m = index.m[i];
      if (m === undefined) {
        // Malformed INDEX: refetch it.
        this.staleIndexes.add(eventKey);
        return STALE;
      }
      if (!asOfAtOrBefore(eventKey, [m[1], i], cut)) continue;
      const row = log.rows[i];
      if (row === undefined || row.k !== m[0]) {
        this.staleLogs.add(eventKey);
        return STALE;
      }
      for (const [key, tuple] of row.tm) if (key === teamKey) return tuple;
    }
    // Row `f` always carries the team, so this LOG is out of step.
    this.staleLogs.add(eventKey);
    return STALE;
  }

  /**
   * The team's latest segment in any INDEX in hand. The season object is written
   * after the INDEX (`applyAsOfFold`), so it can be behind.
   */
  latestSegment(teamKey: string): Located | undefined {
    let latest: Located | undefined;
    for (const [eventKey, index] of this.input.indexes) {
      const segments = index?.teams[teamKey];
      const last = segments?.[segments.length - 1];
      if (last === undefined) continue;
      if (latest === undefined || compareAsOfPositions(eventKey, last.l, latest.eventKey, latest.segment.l) > 0) latest = { eventKey, segment: last };
    }
    return latest;
  }

  team(teamKey: string, knownEventKeys: readonly string[]): AsOfTeamTuple | typeof PENDING | typeof STALE {
    const { cut, season } = this.input;

    // A segment is a run of consecutive matches, so one straddling the cut holds the answer.
    for (const eventKey of knownEventKeys) {
      const index = this.input.indexes.get(eventKey);
      if (index === undefined || index === null) continue;
      for (const segment of index.teams[teamKey] ?? []) {
        if (asOfAtOrBefore(eventKey, segment.f, cut) && !asOfAtOrBefore(eventKey, segment.l, cut)) return this.fromLog(teamKey, eventKey, segment);
      }
    }

    let start: Located | undefined;
    let pending = false;
    for (const eventKey of knownEventKeys) {
      const index = this.index(eventKey);
      if (index === PENDING) {
        pending = true;
        continue;
      }
      for (const segment of index?.teams[teamKey] ?? []) {
        if (asOfAtOrBefore(eventKey, segment.f, cut)) continue;
        if (start === undefined || compareAsOfPositions(eventKey, segment.f, start.eventKey, start.segment.f) < 0) start = { eventKey, segment };
      }
    }
    // The start depends on every known event, so wait for all of them.
    if (pending) return PENDING;

    let current: Located | typeof PENDING | typeof STALE;
    if (start !== undefined) {
      current = start;
    } else {
      // Use the tail unless an INDEX holds a later segment (the season object can be behind).
      const tail = season.tails[teamKey];
      const latest = this.latestSegment(teamKey);
      if (latest !== undefined && (tail === undefined || compareAsOfPositions(latest.eventKey, latest.segment.l, tail[0], [tail[1], tail[2]]) >= 0)) current = latest;
      else if (tail === undefined) return this.startTuple(teamKey);
      else current = this.segmentHolding(teamKey, tail[0], tail[2], true);
    }

    // Each segment is visited at most once, so this guard is never reached normally.
    for (let guard = 0; guard < 10_000; guard++) {
      if (current === PENDING || current === STALE) return current;
      const { eventKey, segment } = current;
      if (asOfAtOrBefore(eventKey, segment.f, cut)) {
        if (asOfAtOrBefore(eventKey, segment.l, cut)) return segment.x;
        return this.fromLog(teamKey, eventKey, segment);
      }
      const p = segment.p;
      if (p === null) return segment.s;
      if (asOfAtOrBefore(p[0], [p[1], p[2]], cut)) {
        // A tail behind its INDEX (a lost live write) can give a `p` that sits inside
        // a segment, and then `s` may include matches after the cut. The INDEX wins.
        const held = this.input.indexes.get(p[0])?.teams[teamKey]?.find((candidate) => candidate.f[1] <= p[2] && p[2] <= candidate.l[1]);
        if (held === undefined || held.l[1] === p[2]) return segment.s;
        current = { eventKey: p[0], segment: held };
        continue;
      }
      current = this.segmentHolding(teamKey, p[0], p[2], false);
    }
    throw new AsOfResolveError(`${teamKey} did not resolve within 10,000 steps`);
  }

  league(): AsOfLeagueTuple | undefined {
    const { cut, season } = this.input;
    if (isAsOfSeasonStart(cut)) return season.L0 ?? undefined;
    const index = this.index(cut.eventKey);
    if (index === PENDING) return undefined;
    if (index === null) throw new AsOfResolveError(`the cut's event ${cut.eventKey} has no published INDEX`);
    if (cut.i === -1) {
      if (index.lb === undefined) throw new AsOfResolveError(`the cut is before ${cut.eventKey}'s first row and its INDEX carries no lb`);
      return index.lb;
    }
    const m = index.m[cut.i];
    if (m === undefined || m[1] !== cut.t) {
      // The cut came from a newer copy of this INDEX.
      this.staleIndexes.add(cut.eventKey);
      return undefined;
    }
    for (const keyed of [index.lq, index.le]) {
      if (keyed !== null && keyed.k[1] === cut.i && keyed.k[0] === cut.t) return keyed.L;
    }
    const log = this.log(cut.eventKey);
    if (log === PENDING) return undefined;
    const row = log.rows[cut.i];
    if (row === undefined || row.k !== m[0] || row.t !== cut.t) {
      this.staleLogs.add(cut.eventKey);
      return undefined;
    }
    return row.L;
  }
}

/** Resolves every team (plus the demo pseudo team when needed) and the league at `input.cut`. */
export function resolveAsOf(input: AsOfResolveInput): AsOfResolveResult {
  const requests = new Map<string, Set<string>>();
  for (const team of input.teams) {
    const known = requests.get(team.teamKey) ?? new Set<string>();
    for (const eventKey of team.knownEventKeys) known.add(eventKey);
    requests.set(team.teamKey, known);
  }
  const demoEvents = new Set<string>();
  for (const [teamKey, known] of requests) if (isDemoTeamKey(teamKey)) for (const eventKey of known) demoEvents.add(eventKey);
  if ([...requests.keys()].some((teamKey) => isDemoTeamKey(teamKey))) {
    const known = requests.get(DEMO_PSEUDO_TEAM_KEY) ?? new Set<string>();
    for (const eventKey of demoEvents) known.add(eventKey);
    requests.set(DEMO_PSEUDO_TEAM_KEY, known);
  }

  const resolver = new Resolver(input);
  const states = new Map<string, AsOfTeamTuple>();
  for (const [teamKey, known] of requests) {
    const tuple = resolver.team(teamKey, [...known]);
    if (tuple !== PENDING && tuple !== STALE) states.set(teamKey, tuple);
  }
  const league = resolver.league();
  return {
    states,
    league,
    missingIndexes: [...resolver.missingIndexes].sort(),
    missingLogs: [...resolver.missingLogs].sort(),
    missingStart: resolver.missingStart,
    staleIndexes: [...resolver.staleIndexes].sort(),
    staleLogs: [...resolver.staleLogs].sort(),
    staleSeason: resolver.staleSeason,
  };
}

/** True when anything is out of step: refetch before trusting the answer. */
export function asOfResultIsStale(result: Pick<AsOfResolveResult, "staleIndexes" | "staleLogs" | "staleSeason">): boolean {
  return result.staleIndexes.length > 0 || result.staleLogs.length > 0 || result.staleSeason;
}

/** The cut at a played match, or `undefined` when the INDEX does not hold it. */
export function asOfCutAtMatch(index: AsOfIndex, matchKey: string): AsOfCut | undefined {
  const i = index.m.findIndex(([key]) => key === matchKey);
  if (i < 0) return undefined;
  return { eventKey: index.eventKey, t: index.m[i]![1], i };
}

/**
 * The cut just before a folded match: the previous row, or `i` of -1 for the
 * event's first row (league from the INDEX's `lb`). Note that row `i - 1` leaves
 * out other events' matches between it and this one; published objects cannot
 * rebuild that instant.
 */
export function asOfCutBeforeMatch(index: AsOfIndex, matchKey: string): AsOfCut | undefined {
  const at = asOfCutAtMatch(index, matchKey);
  if (at === undefined) return undefined;
  if (at.i === 0) return { eventKey: at.eventKey, t: at.t, i: -1 };
  return { eventKey: at.eventKey, t: index.m[at.i - 1]![1], i: at.i - 1 };
}
