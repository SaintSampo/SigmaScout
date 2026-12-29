/**
 * What TBA pays a robot for its alliance's playoffs, and the least it can still
 * be paid at a position. Pure. Verdicts read no credit from here.
 *
 * The pay rule (TBA's `district_helper.py`, matched against every paid value of
 * 2023 to 2026 by `scripts/securedPlayoffCorpus.test.ts`):
 *   1. Only decisive rows count: a played semifinal or Finals row with a winner.
 *   2. Each is credited to the winning alliance and its three robots on field.
 *   3. Winning a semifinal set adds that set's table points to the alliance.
 *   4. Since 2024 a robot gets the alliance's points times its share of the
 *      alliance's semifinal wins, rounded up, plus 5 per Finals win it played
 *      if the alliance took the title. Then times the tier weight (rounding
 *      comes before the weight).
 *   5. In 2023 the title added 10 to the alliance's points, and the share was
 *      over all wins, Finals included.
 * A robot that played only losses, or never played, is paid nothing. It is not
 * "placement points times share of matches played": that overpays some robots.
 *
 * Secured minimum: walk every path the alliance can still take, with the robot
 * on field for no further win, and take the least pay. Every real future is one
 * of these or has more wins for the robot, so it is a lower bound. It never
 * falls as rows are played, since the set of futures only shrinks.
 *
 * Anything this module cannot read whole credits nothing: a season with no
 * declared rule, an unknown alliance count or set, a missing upstream row (a
 * short win count would overstate a share), a winner not in the set, more wins
 * than a set holds, or a robot winning for two alliances.
 *
 * Residual risk: if TBA corrects a decisive result after posting it, a secured
 * minimum can fall and a shown Locked could be withdrawn. The pay rule is also
 * TBA's, not ours, and can change.
 */
import { BRACKET_REGISTERED_SEASONS, BRACKET_SETS, type BracketFeed } from "./bracket.js";
import { FINALS_SETS } from "./finalsBracket.js";
import type { DistrictTier } from "./pointModel.js";
import { districtTierWeight } from "./qualPoints.js";

/** How a season's playoff points are shared among an alliance's robots (points 4 and 5 above). */
export type PlayoffPayRule = "allWins" | "semifinalWins";

/**
 * The pay rule of each season this module credits. A test fails until a season
 * in `BRACKET_REGISTERED_SEASONS` is added here. Before adding one, read the
 * game manual's district playoff points rule and TBA's `district_helper.py`;
 * do not copy the last line. It is unverified until
 * `scripts/securedPlayoffCorpus.test.ts` passes on that season's events.
 */
export const PLAYOFF_PAY_RULE_BY_SEASON: Readonly<Record<number, PlayoffPayRule>> = {
  2023: "allWins",
  2024: "semifinalWins",
  2025: "semifinalWins",
  2026: "semifinalWins",
};

/** The declared pay rule of a season, or `undefined`. */
export function playoffPayRule(season: number): PlayoffPayRule | undefined {
  if (!BRACKET_REGISTERED_SEASONS.includes(season)) return undefined;
  return PLAYOFF_PAY_RULE_BY_SEASON[season];
}

/** Points added by winning each semifinal set of the eight alliance bracket (base, unweighted). */
export const SEMIFINAL_WIN_POINTS: Readonly<Record<string, number>> = {
  sf1: 0,
  sf2: 0,
  sf3: 0,
  sf4: 0,
  sf5: 0,
  sf6: 0,
  sf7: 13,
  sf8: 13,
  sf9: 7,
  sf10: 7,
  sf11: 7,
  sf12: 6,
  sf13: 7,
};

/** The same for the four alliance finals of a divisioned District Championship. */
export const FINALS_SEMIFINAL_WIN_POINTS: Readonly<Record<string, number>> = { sf1: 0, sf2: 0, sf3: 10, sf4: 0, sf5: 10 };

/** What one Finals win pays a robot that played it (base, unweighted). */
export const FINALS_WIN_POINTS = 5;

/** The alliance counts this module carries a bracket for. */
export type PlayoffPayAllianceCount = 8 | 4 | 2;

/** One decisive playoff row. Ties, losing sides and unplayed rows are not passed in. */
export interface PlayoffWinRow {
  readonly compLevel: string;
  readonly setNumber: number;
  readonly matchNumber: number;
  readonly winningAllianceNumber: number;
  readonly winningTeams: readonly string[];
}

/** `points` times `teamWins` over `allianceWins`, rounded up in integers. Matches TBA's float `ceil` over every reachable input. */
export function proratedPlayoffPoints(points: number, teamWins: number, allianceWins: number): number {
  if (allianceWins <= 0 || teamWins <= 0 || points <= 0) return 0;
  return Math.floor((points * teamWins + allianceWins - 1) / allianceWins);
}

interface PaySet {
  readonly id: string;
  readonly feedA: BracketFeed;
  readonly feedB: BracketFeed;
  readonly winsNeeded: number;
  /** What one win adds to the winner's table points. 0 for the final, which is paid apart. */
  readonly winPoints: number;
}

const FINAL_SET_ID = "f";

function paySetsFor(allianceCount: number): readonly PaySet[] | undefined {
  if (allianceCount === 8) {
    return BRACKET_SETS.map((set) => ({
      id: set.id,
      feedA: set.feedA,
      feedB: set.feedB,
      winsNeeded: Math.floor(set.bestOf / 2) + 1,
      winPoints: SEMIFINAL_WIN_POINTS[set.id] ?? 0,
    }));
  }
  if (allianceCount === 4 || allianceCount === 2) {
    return FINALS_SETS[allianceCount].map((set) => ({
      id: set.id,
      feedA: set.feedA,
      feedB: set.feedB,
      winsNeeded: set.winsNeeded,
      winPoints: FINALS_SEMIFINAL_WIN_POINTS[set.id] ?? 0,
    }));
  }
  return undefined;
}

function setIdOfRow(row: PlayoffWinRow, known: ReadonlySet<string>): string | undefined {
  if (row.compLevel === "f") return row.setNumber === 1 && known.has(FINAL_SET_ID) ? FINAL_SET_ID : undefined;
  if (row.compLevel !== "sf") return undefined;
  const id = `sf${String(row.setNumber)}`;
  return known.has(id) ? id : undefined;
}

interface AllianceTally {
  points: number;
  semifinalWins: number;
  finalsWins: number;
}

interface TeamTally {
  allianceNumber: number;
  semifinalWins: number;
  finalsWins: number;
}

/** One way an alliance's playoffs can end. */
interface AllianceFuture {
  readonly points: number;
  readonly semifinalWins: number;
  readonly finalsWins: number;
}

interface PayState {
  readonly rule: PlayoffPayRule;
  readonly weight: number;
  readonly finalWinsNeeded: number;
  readonly alliances: ReadonlyMap<number, AllianceTally>;
  readonly teams: ReadonlyMap<string, TeamTally>;
  /** Every way an alliance's playoffs can still end. */
  readonly futuresOf: (allianceNumber: number) => readonly AllianceFuture[];
}

/** Tallies the decisive rows and places each alliance in the bracket, or `undefined` to refuse. */
function payState(season: number, tier: DistrictTier, allianceCount: number, rows: readonly PlayoffWinRow[]): PayState | undefined {
  const rule = playoffPayRule(season);
  if (rule === undefined) return undefined;
  const sets = paySetsFor(allianceCount);
  if (sets === undefined) return undefined;
  const setById = new Map(sets.map((set) => [set.id, set] as const));
  const knownIds: ReadonlySet<string> = new Set(setById.keys());

  // Decisive rows of each set.
  const rowsBySet = new Map<string, PlayoffWinRow[]>();
  for (const row of rows) {
    const setId = setIdOfRow(row, knownIds);
    if (setId === undefined) return undefined;
    const list = rowsBySet.get(setId) ?? [];
    list.push(row);
    rowsBySet.set(setId, list);
  }
  for (const list of rowsBySet.values()) list.sort((a, b) => a.matchNumber - b.matchNumber);

  const winnerBySet = new Map<string, number>();
  const loserBySet = new Map<string, number>();
  const slotsBySet = new Map<string, readonly [number | undefined, number | undefined]>();
  const resolveFeed = (feed: BracketFeed): number | undefined => {
    if (feed.kind === "seed") return feed.seed;
    return (feed.kind === "winner" ? winnerBySet : loserBySet).get(feed.setId);
  };

  const alliances = new Map<number, AllianceTally>();
  const teams = new Map<string, TeamTally>();
  const allianceTally = (allianceNumber: number): AllianceTally => {
    let tally = alliances.get(allianceNumber);
    if (tally === undefined) {
      tally = { points: 0, semifinalWins: 0, finalsWins: 0 };
      alliances.set(allianceNumber, tally);
    }
    return tally;
  };

  for (const set of sets) {
    const allianceA = resolveFeed(set.feedA);
    const allianceB = resolveFeed(set.feedB);
    slotsBySet.set(set.id, [allianceA, allianceB]);
    const played = rowsBySet.get(set.id) ?? [];
    if (played.length === 0) continue;
    // A participant the earlier rows do not decide: a row is missing upstream.
    if (allianceA === undefined || allianceB === undefined) return undefined;
    let winsA = 0;
    let winsB = 0;
    for (const row of played) {
      const winner = row.winningAllianceNumber;
      if (winner !== allianceA && winner !== allianceB) return undefined;
      if (winner === allianceA) winsA += 1;
      else winsB += 1;
      const tally = allianceTally(winner);
      const isFinal = set.id === FINAL_SET_ID;
      if (isFinal) tally.finalsWins += 1;
      else {
        tally.semifinalWins += 1;
        tally.points += set.winPoints;
      }
      for (const teamKey of row.winningTeams) {
        const team = teams.get(teamKey);
        if (team === undefined) {
          teams.set(teamKey, { allianceNumber: winner, semifinalWins: isFinal ? 0 : 1, finalsWins: isFinal ? 1 : 0 });
          continue;
        }
        // A robot winning for two alliances.
        if (team.allianceNumber !== winner) return undefined;
        if (isFinal) team.finalsWins += 1;
        else team.semifinalWins += 1;
      }
    }
    // Count every decisive row whatever its match number: TBA numbers a replayed
    // Finals tie after later matches (2024necmp). Refuse more wins than a set holds.
    if (winsA > set.winsNeeded || winsB > set.winsNeeded) return undefined;
    if (winsA >= set.winsNeeded && winsB >= set.winsNeeded) return undefined;
    if (winsA >= set.winsNeeded || winsB >= set.winsNeeded) {
      const setWinner = winsA >= set.winsNeeded ? allianceA : allianceB;
      winnerBySet.set(set.id, setWinner);
      loserBySet.set(set.id, setWinner === allianceA ? allianceB : allianceA);
    }
  }

  const finalWinsNeeded = setById.get(FINAL_SET_ID)?.winsNeeded ?? 2;
  const targetOf = (kind: "winner" | "loser", setId: string): string | undefined =>
    sets.find((set) => (set.feedA.kind === kind && set.feedA.setId === setId) || (set.feedB.kind === kind && set.feedB.setId === setId))?.id;

  const futuresOf = (allianceNumber: number): readonly AllianceFuture[] => {
    const tally = alliances.get(allianceNumber) ?? { points: 0, semifinalWins: 0, finalsWins: 0 };
    // The one undecided set this alliance is in.
    let pending: string | undefined;
    for (const set of sets) {
      if (winnerBySet.has(set.id)) continue;
      const slots = slotsBySet.get(set.id);
      if (slots !== undefined && (slots[0] === allianceNumber || slots[1] === allianceNumber)) {
        pending = set.id;
        break;
      }
    }
    const out: AllianceFuture[] = [];
    const walk = (setId: string | undefined, points: number, semifinalWins: number, finalsWins: number): void => {
      if (setId === undefined) {
        out.push({ points, semifinalWins, finalsWins });
        return;
      }
      if (setId === FINAL_SET_ID) {
        // Lost with any number of wins short of the title, or won.
        for (let wins = finalsWins; wins < finalWinsNeeded; wins++) out.push({ points, semifinalWins, finalsWins: wins });
        out.push({ points, semifinalWins, finalsWins: finalWinsNeeded });
        return;
      }
      const set = setById.get(setId)!;
      walk(targetOf("loser", setId), points, semifinalWins, finalsWins);
      walk(targetOf("winner", setId), points + set.winPoints, semifinalWins + 1, finalsWins);
    };
    walk(pending, tally.points, tally.semifinalWins, tally.finalsWins);
    return out;
  };

  return { rule, weight: districtTierWeight(season, tier), finalWinsNeeded, alliances, teams, futuresOf };
}

/** Pay for one robot in one future (base, unweighted). */
function payAt(rule: PlayoffPayRule, finalWinsNeeded: number, future: AllianceFuture, team: TeamTally): number {
  const champion = future.finalsWins >= finalWinsNeeded;
  if (rule === "allWins") {
    const points = future.points + (champion ? 2 * FINALS_WIN_POINTS : 0);
    return proratedPlayoffPoints(points, team.semifinalWins + team.finalsWins, future.semifinalWins + future.finalsWins);
  }
  return proratedPlayoffPoints(future.points, team.semifinalWins, future.semifinalWins) + (champion ? FINALS_WIN_POINTS * team.finalsWins : 0);
}

/** What the rule pays for exactly these rows, weighted. A robot with no win is absent. `undefined` on refusal. */
export function playoffPointsPaid(season: number, tier: DistrictTier, allianceCount: number, rows: readonly PlayoffWinRow[]): ReadonlyMap<string, number> | undefined {
  const state = payState(season, tier, allianceCount, rows);
  if (state === undefined) return undefined;
  const out = new Map<string, number>();
  for (const [teamKey, team] of state.teams) {
    const tally = state.alliances.get(team.allianceNumber)!;
    out.set(teamKey, payAt(state.rule, state.finalWinsNeeded, tally, team) * state.weight);
  }
  return out;
}

/** The secured minimum of every robot with a win, weighted. A robot with no win is absent. Empty on refusal. */
export function securedPlayoffPoints(season: number, tier: DistrictTier, allianceCount: number, rows: readonly PlayoffWinRow[]): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  const state = payState(season, tier, allianceCount, rows);
  if (state === undefined) return out;
  const futuresByAlliance = new Map<number, readonly AllianceFuture[]>();
  for (const [teamKey, team] of state.teams) {
    let futures = futuresByAlliance.get(team.allianceNumber);
    if (futures === undefined) {
      futures = state.futuresOf(team.allianceNumber);
      futuresByAlliance.set(team.allianceNumber, futures);
    }
    let least = Infinity;
    for (const future of futures) least = Math.min(least, payAt(state.rule, state.finalWinsNeeded, future, team));
    out.set(teamKey, (least === Infinity ? 0 : least) * state.weight);
  }
  return out;
}
