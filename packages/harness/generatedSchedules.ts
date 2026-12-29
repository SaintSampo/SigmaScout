/**
 * A seeded random qualification schedule generator, matches per team helpers and balance
 * measurement, for the pre schedule sidecar. See `docs/models/rung2-generated-schedules.md`.
 *
 * Rules:
 * 1. Every team gets exactly `matchesPerTeam` credited appearances. Leftover slots are
 *    surrogate appearances, one each on distinct teams.
 * 2. No team twice in a match.
 * 3. Minimise repeat partners (weighted 3, since partners' outcomes are tightly coupled),
 *    repeat opponents and back to back matches.
 * 4. Spread each team's appearances toward a gap of `matchCount / matchesPerTeam`.
 *
 * Greedy and randomised with restarts. Pure: the only entropy is the caller's `rng`.
 */

/** Six slots per match: two alliances of three. */
const SLOTS_PER_MATCH = 6;
const ALLIANCE_SIZE = 3;

/** One match: three zero based team indices per side, with surrogate flags by position. */
export interface ScheduleMatch {
  readonly red: readonly number[];
  readonly blue: readonly number[];
  readonly redSurrogate: readonly boolean[];
  readonly blueSurrogate: readonly boolean[];
}

/** The smallest roster `generateSchedule` serves: one full six-slot match. */
export const MIN_SCHEDULE_TEAMS = SLOTS_PER_MATCH;

/** The largest roster `generateSchedule` serves: `pairKey`'s index capacity. A larger roster would make two different pairs share a key silently. */
export const MAX_SCHEDULE_TEAMS = 1024;

/** The matches-per-team a real schedule implies: `trunc(qualMatchCount * 6 / numTeams)`, clamped to 1..14 so published `matchesPerTeam` values do not move. */
export function matchesPerTeamFor(numTeams: number, qualMatchCount: number): number {
  const truncated = Math.trunc((qualMatchCount * 6) / numTeams);
  return Math.min(14, Math.max(1, truncated));
}

/** Matches-per-team when the real schedule is unknown: 10 for TBA event type 3 (Championship Division), 12 otherwise (the Statbotics convention). */
export function defaultMatchesPerTeam(eventType: number): number {
  return eventType === 3 ? 10 : 12;
}

/** Candidate schedules built per call. Small on purpose: the gain past a handful is far below seed noise. */
export const DEFAULT_RESTARTS = 4;

/** Weights of the objective in the module header. */
export const PARTNER_WEIGHT = 3;
export const OPPONENT_WEIGHT = 1;
export const BACK_TO_BACK_WEIGHT = 1;

/** Greedy cost weights that steer one schedule's construction; the objective only picks between finished schedules. */
const GREEDY_REPEAT_PARTNER_WEIGHT = 6;
const GREEDY_RECENCY_WEIGHT = 2;
const GREEDY_URGENCY_WEIGHT = 12;
const GREEDY_JITTER = 0.35;

/** The fewest six-slot matches that give every team its appearances. */
export function scheduleMatchCount(numTeams: number, matchesPerTeam: number): number {
  return Math.ceil((numTeams * matchesPerTeam) / SLOTS_PER_MATCH);
}

/** The leftover slots that become surrogate appearances. Zero whenever `numTeams * matchesPerTeam` divides evenly by six. */
export function surrogateSlotCount(numTeams: number, matchesPerTeam: number): number {
  return scheduleMatchCount(numTeams, matchesPerTeam) * SLOTS_PER_MATCH - numTeams * matchesPerTeam;
}

export class GeneratedScheduleError extends Error {
  constructor(message: string) {
    super(`generatedSchedules: ${message}`);
    this.name = "GeneratedScheduleError";
  }
}

/** An unordered pair key over zero-based team indices. */
function pairKey(a: number, b: number): number {
  return a < b ? a * 1024 + b : b * 1024 + a;
}

interface Candidate {
  readonly matches: ScheduleMatch[];
  readonly objective: number;
}

/** Pair counts, as flat symmetric `numTeams x numTeams` tables. One set per `generateSchedule` call, zero-filled per candidate. */
interface PairTables {
  readonly partner: Int32Array;
  readonly opponent: Int32Array;
}

/** The ten distinct 3/3 splits of six slots: three bits set, bit 0 set (fixes slot 0 to red and removes the mirror duplicate), in the ascending order a 0..63 scan visits them. */
const SPLIT_MASKS: readonly number[] = (() => {
  const masks: number[] = [];
  for (let mask = 0; mask < 64; mask++) {
    let bits = 0;
    for (let b = 0; b < 6; b++) if ((mask & (1 << b)) !== 0) bits++;
    if (bits === ALLIANCE_SIZE && (mask & 1) !== 0) masks.push(mask);
  }
  return masks;
})();

/**
 * Builds one greedy random candidate. It cannot get stuck: a team needing as many appearances
 * as there are matches left is placed first, and at most six teams can be in that state.
 *
 * The `rng` call order, cost expression and tie breaks fix the output for a seed.
 * `generatedSchedules.test.ts` pins it with golden digests.
 */
function buildCandidate(numTeams: number, matchesPerTeam: number, rng: () => number, tables: PairTables): Candidate {
  const rows = scheduleMatchCount(numTeams, matchesPerTeam);
  const extra = surrogateSlotCount(numTeams, matchesPerTeam);
  const { partner, opponent } = tables;
  partner.fill(0);
  opponent.fill(0);

  // Rule 1: surrogate teams, chosen at random.
  const order = Array.from({ length: numTeams }, (_, i) => i);
  for (let i = numTeams - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = order[i]!;
    order[i] = order[j]!;
    order[j] = tmp;
  }
  const surrogateTeams = new Set(order.slice(0, extra));

  const remaining = new Int32Array(numTeams);
  for (let t = 0; t < numTeams; t++) remaining[t] = matchesPerTeam + (surrogateTeams.has(t) ? 1 : 0);
  const lastPlayed = new Int32Array(numTeams).fill(-1);
  const appearances: number[][] = Array.from({ length: numTeams }, () => []);
  /** Whether a team is already in the match being built. */
  const inMatch = new Uint8Array(numTeams);
  /** For each team, its summed partner and opponent counts against the teams already in the match. */
  const repeatSum = new Int32Array(numTeams);
  // The objective's repeat terms, kept as pairs reach a second meeting.
  let excessPartnerPairs = 0;
  let excessOpponentPairs = 0;

  // Rule 4: the natural spacing between a team's appearances.
  const targetGap = rows / matchesPerTeam;

  const matches: ScheduleMatch[] = [];
  for (let i = 0; i < rows; i++) {
    const matchesLeft = rows - i;
    const chosen: number[] = [];
    for (let t = 0; t < numTeams; t++) {
      if (remaining[t]! >= matchesLeft && remaining[t]! > 0) chosen.push(t);
    }
    if (chosen.length > SLOTS_PER_MATCH) {
      throw new GeneratedScheduleError(
        `match ${i} of ${rows} forces ${chosen.length} teams into ${SLOTS_PER_MATCH} slots for ${numTeams} teams at ${matchesPerTeam} matches/team`
      );
    }
    inMatch.fill(0);
    repeatSum.fill(0);
    const join = (c: number): void => {
      inMatch[c] = 1;
      const base = c * numTeams;
      for (let t = 0; t < numTeams; t++) repeatSum[t]! += partner[base + t]! + opponent[base + t]!;
    };
    for (const c of chosen) join(c);
    while (chosen.length < SLOTS_PER_MATCH) {
      let bestTeam = -1;
      let bestCost = Number.POSITIVE_INFINITY;
      for (let t = 0; t < numTeams; t++) {
        if (remaining[t]! <= 0) continue;
        if (inMatch[t] === 1) continue;
        const repeat = repeatSum[t]!;
        const gap = lastPlayed[t]! < 0 ? targetGap : i - lastPlayed[t]!;
        const recency = Math.max(0, targetGap - gap);
        const urgency = remaining[t]! / matchesLeft;
        const cost =
          GREEDY_REPEAT_PARTNER_WEIGHT * repeat +
          GREEDY_RECENCY_WEIGHT * recency -
          GREEDY_URGENCY_WEIGHT * urgency +
          GREEDY_JITTER * rng();
        if (cost < bestCost) {
          bestCost = cost;
          bestTeam = t;
        }
      }
      if (bestTeam < 0) {
        throw new GeneratedScheduleError(`match ${i} of ${rows} ran out of candidate teams (${numTeams} teams at ${matchesPerTeam} matches/team)`);
      }
      chosen.push(bestTeam);
      join(bestTeam);
    }

    // Of the ten 3/3 splits, take the one with the fewest existing partnerships.
    const split = bestSplit(chosen, partner, numTeams, rng);
    const red = split.red;
    const blue = split.blue;
    for (const trio of [red, blue]) {
      for (let a = 0; a < ALLIANCE_SIZE; a++) {
        for (let b = a + 1; b < ALLIANCE_SIZE; b++) {
          const x = trio[a]!;
          const y = trio[b]!;
          if (partner[x * numTeams + y]! >= 1) excessPartnerPairs++;
          partner[x * numTeams + y]! += 1;
          partner[y * numTeams + x]! += 1;
        }
      }
    }
    for (const r of red) {
      for (const b of blue) {
        if (opponent[r * numTeams + b]! >= 1) excessOpponentPairs++;
        opponent[r * numTeams + b]! += 1;
        opponent[b * numTeams + r]! += 1;
      }
    }
    for (const t of chosen) {
      remaining[t]! -= 1;
      lastPlayed[t] = i;
      appearances[t]!.push(i);
    }
    matches.push({ red, blue, redSurrogate: [false, false, false], blueSurrogate: [false, false, false] });
  }

  for (let t = 0; t < numTeams; t++) {
    if (remaining[t]! !== 0) {
      throw new GeneratedScheduleError(`team index ${t} finished with ${remaining[t]} appearances still owed`);
    }
  }

  // Flag each surrogate team's appearance nearest the end of two rounds. The rank simulation
  // ignores match order, so placement does not affect the sidecar.
  const surrogateTargetRow = Math.floor((2 * numTeams) / SLOTS_PER_MATCH);
  for (const t of surrogateTeams) {
    const mine = appearances[t]!;
    let bestRow = mine[0]!;
    for (const row of mine) {
      if (Math.abs(row - surrogateTargetRow) < Math.abs(bestRow - surrogateTargetRow)) bestRow = row;
    }
    const match = matches[bestRow]!;
    const redIndex = match.red.indexOf(t);
    if (redIndex >= 0) (match.redSurrogate as boolean[])[redIndex] = true;
    else (match.blueSurrogate as boolean[])[match.blue.indexOf(t)] = true;
  }

  // Same value as `objectiveOf`, from the running counts.
  let backToBackCount = 0;
  for (const list of appearances) {
    for (let x = 1; x < list.length; x++) if (list[x]! - list[x - 1]! === 1) backToBackCount++;
  }
  const objective = PARTNER_WEIGHT * excessPartnerPairs + OPPONENT_WEIGHT * excessOpponentPairs + BACK_TO_BACK_WEIGHT * backToBackCount;
  return { matches, objective };
}

/** Scores partnerships only: opponent counts follow from the split, and weighting both double counts. */
function bestSplit(six: readonly number[], partner: Int32Array, numTeams: number, rng: () => number): { red: number[]; blue: number[] } {
  let best: { red: number[]; blue: number[] } | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const mask of SPLIT_MASKS) {
    const red: number[] = [];
    const blue: number[] = [];
    for (let b = 0; b < 6; b++) ((mask & (1 << b)) !== 0 ? red : blue).push(six[b]!);
    let score = 0;
    for (const trio of [red, blue]) {
      for (let a = 0; a < ALLIANCE_SIZE; a++) {
        for (let b = a + 1; b < ALLIANCE_SIZE; b++) score += partner[trio[a]! * numTeams + trio[b]!]!;
      }
    }
    score += GREEDY_JITTER * rng();
    if (score < bestScore) {
      bestScore = score;
      best = { red, blue };
    }
  }
  return best!;
}

/** The module header's objective, computed on a finished schedule. */
export function objectiveOf(matches: readonly ScheduleMatch[], numTeams: number): number {
  const b = scheduleBalance(matches, numTeams, 0);
  return PARTNER_WEIGHT * b.excessPartnerPairs + OPPONENT_WEIGHT * b.excessOpponentPairs + BACK_TO_BACK_WEIGHT * b.backToBackCount;
}

/** Throws `GeneratedScheduleError` for a roster outside `MIN_SCHEDULE_TEAMS..MAX_SCHEDULE_TEAMS` or fewer than one match per team, before any construction. */
export function generateSchedule(
  numTeams: number,
  matchesPerTeam: number,
  rng: () => number,
  restarts: number = DEFAULT_RESTARTS
): ScheduleMatch[] {
  if (numTeams < MIN_SCHEDULE_TEAMS) {
    throw new GeneratedScheduleError(`${numTeams} teams cannot fill a ${SLOTS_PER_MATCH}-slot match`);
  }
  if (numTeams > MAX_SCHEDULE_TEAMS) {
    throw new GeneratedScheduleError(`${numTeams} teams exceeds the ${MAX_SCHEDULE_TEAMS}-team maximum the pair index can hold`);
  }
  if (matchesPerTeam < 1) throw new GeneratedScheduleError(`matchesPerTeam must be at least 1, got ${matchesPerTeam}`);
  const tables: PairTables = { partner: new Int32Array(numTeams * numTeams), opponent: new Int32Array(numTeams * numTeams) };
  let best: Candidate | undefined;
  for (let attempt = 0; attempt < restarts; attempt++) {
    const candidate = buildCandidate(numTeams, matchesPerTeam, rng, tables);
    if (best === undefined || candidate.objective < best.objective) best = candidate;
  }
  return best!.matches;
}

export interface ScheduleBalance {
  readonly matchCount: number;
  /** Non-surrogate appearances per team: identical min and max means rule 1 held. */
  readonly minCreditedAppearances: number;
  readonly maxCreditedAppearances: number;
  readonly surrogateAppearances: number;
  /** Unordered team pairs sharing an alliance more than once, counted with multiplicity beyond the first. */
  readonly excessPartnerPairs: number;
  readonly excessOpponentPairs: number;
  /** `excessPartnerPairs / partnerPairInstances` — the share of partnerships that are not a first meeting. */
  readonly repeatPartnerRate: number;
  readonly repeatOpponentRate: number;
  readonly backToBackCount: number;
  readonly backToBackRate: number;
  readonly meanGap: number;
  readonly minGap: number;
  readonly maxGap: number;
  /** The largest gap any single team endures — the "long idle" rule 4 exists to bound. */
  readonly maxIdleGap: number;
}

/** Measures a pairing structure's balance. Pure; `matchesPerTeam` is used only to report the credited-appearance range, so `0` is a legitimate "don't care". */
export function scheduleBalance(matches: readonly ScheduleMatch[], numTeams: number, matchesPerTeam: number): ScheduleBalance {
  void matchesPerTeam;
  const partnerCount = new Map<number, number>();
  const opponentCount = new Map<number, number>();
  const credited = new Array<number>(numTeams).fill(0);
  const appearances: number[][] = Array.from({ length: numTeams }, () => []);
  let surrogateAppearances = 0;

  for (const [i, match] of matches.entries()) {
    for (const [side, flags] of [
      [match.red, match.redSurrogate],
      [match.blue, match.blueSurrogate],
    ] as const) {
      for (const [pos, team] of side.entries()) {
        appearances[team]!.push(i);
        if (flags[pos] === true) surrogateAppearances++;
        else credited[team]! += 1;
      }
      for (let a = 0; a < side.length; a++) {
        for (let b = a + 1; b < side.length; b++) {
          const key = pairKey(side[a]!, side[b]!);
          partnerCount.set(key, (partnerCount.get(key) ?? 0) + 1);
        }
      }
    }
    for (const r of match.red) {
      for (const b of match.blue) {
        const key = pairKey(r, b);
        opponentCount.set(key, (opponentCount.get(key) ?? 0) + 1);
      }
    }
  }

  const excess = (counts: ReadonlyMap<number, number>): { excess: number; instances: number } => {
    let ex = 0;
    let instances = 0;
    for (const n of counts.values()) {
      instances += n;
      ex += n - 1;
    }
    return { excess: ex, instances };
  };
  const p = excess(partnerCount);
  const o = excess(opponentCount);

  const gaps: number[] = [];
  let backToBack = 0;
  for (const list of appearances) {
    const sorted = [...list].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) {
      const gap = sorted[i]! - sorted[i - 1]!;
      gaps.push(gap);
      if (gap === 1) backToBack++;
    }
  }

  return {
    matchCount: matches.length,
    minCreditedAppearances: Math.min(...credited),
    maxCreditedAppearances: Math.max(...credited),
    surrogateAppearances,
    excessPartnerPairs: p.excess,
    excessOpponentPairs: o.excess,
    repeatPartnerRate: p.instances === 0 ? 0 : p.excess / p.instances,
    repeatOpponentRate: o.instances === 0 ? 0 : o.excess / o.instances,
    backToBackCount: backToBack,
    backToBackRate: gaps.length === 0 ? 0 : backToBack / gaps.length,
    meanGap: gaps.length === 0 ? 0 : gaps.reduce((a, b) => a + b, 0) / gaps.length,
    minGap: gaps.length === 0 ? 0 : Math.min(...gaps),
    maxGap: gaps.length === 0 ? 0 : Math.max(...gaps),
    maxIdleGap: gaps.length === 0 ? 0 : Math.max(...gaps),
  };
}
