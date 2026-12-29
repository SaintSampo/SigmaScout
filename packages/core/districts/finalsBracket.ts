/**
 * The finals of a divisioned District Championship, and the shape of a
 * district's championships. Pure.
 *
 * FIM plays four divisions and NE, ON and TX two, each an eight alliance event.
 * The division winners then play the finals, keyed by the championship stem,
 * with no qualification matches: at four divisions (TBA playoff type 11) a
 * small double elimination bracket, at two (type 9) a best of three final. A
 * finals alliance number does not follow the division number, so the caller
 * maps by roster.
 *
 * Routing counts every played decision of a set and does not stop at a gap,
 * because TBA replays a tied finals match under a new match number.
 *
 * A lone division key is not a single championship: TBA can post one
 * division's rows first, so `championshipShape` calls it unsupported.
 *
 * THE FINALS KEY NOT YET POSTED. TBA writes a finals row only when it pays a
 * team there, so during live division playoffs no row has the finals key.
 * `finalsMayBeAbsent` lets 2 or 4 division keys with no parent read as
 * divisioned, the finals wholly open. ONLY a live caller whose field is proven
 * complete BY CAPACITY may pass it: otherwise two of four divisions would read
 * as a whole two division championship. It only makes the joint proof run
 * earlier; if the field were later read unproven, what the proof alone held
 * would be lost, which the field proof's monotone count prevents.
 */
import {
  bracketDecisionKey,
  InvalidBracketDecisionError,
  UnsupportedAllianceCountError,
  type BracketFeed,
  type PlayedBracketMatch,
} from "./bracket.js";
import { championshipStemOf } from "./champReservedSlots.js";

/** One set of the finals: its two feeds and how many wins decide it. */
export interface FinalsSet {
  readonly id: string;
  readonly feedA: BracketFeed;
  readonly feedB: BracketFeed;
  readonly winsNeeded: number;
}

const seed = (n: number): BracketFeed => ({ kind: "seed", seed: n });
const winnerOf = (setId: string): BracketFeed => ({ kind: "winner", setId });
const loserOf = (setId: string): BracketFeed => ({ kind: "loser", setId });

/** The finals topology by alliance count, in dependency order. */
export const FINALS_SETS: Readonly<Record<2 | 4, readonly FinalsSet[]>> = {
  2: [{ id: "f", feedA: seed(1), feedB: seed(2), winsNeeded: 2 }],
  4: [
    { id: "sf1", feedA: seed(1), feedB: seed(4), winsNeeded: 1 },
    { id: "sf2", feedA: seed(2), feedB: seed(3), winsNeeded: 1 },
    { id: "sf3", feedA: winnerOf("sf1"), feedB: winnerOf("sf2"), winsNeeded: 1 },
    { id: "sf4", feedA: loserOf("sf1"), feedB: loserOf("sf2"), winsNeeded: 1 },
    { id: "sf5", feedA: loserOf("sf3"), feedB: winnerOf("sf4"), winsNeeded: 1 },
    { id: "f", feedA: winnerOf("sf3"), feedB: winnerOf("sf5"), winsNeeded: 2 },
  ],
};

/** The sets whose LOSER takes a fixed placement below second, by alliance count: index 0 is third. */
const PLACEMENT_FROM_LOSER_OF: Readonly<Record<2 | 4, readonly string[]>> = {
  2: [],
  4: ["sf5", "sf4"],
};

function assertFinalsAllianceCount(allianceCount: number): asserts allianceCount is 2 | 4 {
  if (allianceCount !== 2 && allianceCount !== 4) {
    throw new UnsupportedAllianceCountError(`a divisioned District Championship's finals has 2 or 4 alliances, got ${String(allianceCount)}`);
  }
}

/**
 * TBA's `(comp_level, set_number)` onto the finals topology's set id: `sf` 1 to
 * 5 and `f` 1 at four alliances, `f` 1 alone at two, anything else `undefined`.
 */
export function finalsSetIdFor(compLevel: string, setNumber: number, allianceCount: number): string | undefined {
  if (allianceCount !== 2 && allianceCount !== 4) return undefined;
  if (compLevel === "f") return setNumber === 1 ? "f" : undefined;
  if (compLevel === "sf" && allianceCount === 4 && Number.isInteger(setNumber) && setNumber >= 1 && setNumber <= 5) return `sf${String(setNumber)}`;
  return undefined;
}

/** The played finals rows as decisions keyed by `bracketDecisionKey`. A row this topology does not carry is dropped. */
export function finalsDecisionsFromPlayedMatches(matches: readonly PlayedBracketMatch[], allianceCount: number): ReadonlyMap<string, number> {
  const decisions = new Map<string, number>();
  for (const match of matches) {
    const setId = finalsSetIdFor(match.compLevel, match.setNumber, allianceCount);
    if (setId === undefined) continue;
    decisions.set(bracketDecisionKey(setId, match.matchNumber), match.winningAllianceNumber);
  }
  return decisions;
}

/** What the played finals rows decide, and nothing beyond it. */
export interface FinalsRouting {
  readonly winnerBySet: ReadonlyMap<string, number>;
  readonly loserBySet: ReadonlyMap<string, number>;
  /** Set id -> its two alliances, for every set whose feeds are both resolved. */
  readonly participantsBySet: ReadonlyMap<string, readonly [number, number]>;
  /** Alliance number -> final finals placement, for the alliances the played rows place. Never padded. */
  readonly placementByAlliance: ReadonlyMap<number, number>;
  /** The placement 1 alliance, once the final is decided. */
  readonly champion: number | undefined;
}

/**
 * Routes as much of the finals as the played decisions determine. Every
 * played decision of a set counts (this module's header); a decision naming an
 * alliance that is not one of the set's two participants, or a set where both
 * reach the needed wins, throws `InvalidBracketDecisionError`.
 */
export function routeFinals(decisions: ReadonlyMap<string, number>, allianceCount: number): FinalsRouting {
  assertFinalsAllianceCount(allianceCount);
  const winnerBySet = new Map<string, number>();
  const loserBySet = new Map<string, number>();
  const participantsBySet = new Map<string, readonly [number, number]>();
  const winnersBySetId = new Map<string, number[]>();
  for (const [key, winner] of decisions) {
    const setId = key.slice(0, key.lastIndexOf(":"));
    const list = winnersBySetId.get(setId) ?? [];
    list.push(winner);
    winnersBySetId.set(setId, list);
  }
  const resolveFeed = (feed: BracketFeed): number | undefined => {
    if (feed.kind === "seed") return feed.seed;
    return (feed.kind === "winner" ? winnerBySet : loserBySet).get(feed.setId);
  };

  for (const set of FINALS_SETS[allianceCount]) {
    const allianceA = resolveFeed(set.feedA);
    const allianceB = resolveFeed(set.feedB);
    const played = winnersBySetId.get(set.id) ?? [];
    if (allianceA === undefined || allianceB === undefined) {
      if (played.length > 0) {
        throw new InvalidBracketDecisionError(`finals set ${set.id} has a played decision while its participants are not both decided — refusing to route a mis-mapped series`);
      }
      continue;
    }
    participantsBySet.set(set.id, [allianceA, allianceB]);
    let winsA = 0;
    let winsB = 0;
    for (const winner of played) {
      if (winner === allianceA) winsA++;
      else if (winner === allianceB) winsB++;
      else {
        throw new InvalidBracketDecisionError(
          `finals set ${set.id} names alliance ${String(winner)} as a winner, which is neither ${String(allianceA)} nor ${String(allianceB)} — refusing to route a mis-mapped match`
        );
      }
    }
    if (winsA >= set.winsNeeded && winsB >= set.winsNeeded) {
      throw new InvalidBracketDecisionError(`finals set ${set.id} has both alliances at ${String(set.winsNeeded)} wins — refusing to route a mis-mapped series`);
    }
    if (winsA < set.winsNeeded && winsB < set.winsNeeded) continue;
    const setWinner = winsA >= set.winsNeeded ? allianceA : allianceB;
    winnerBySet.set(set.id, setWinner);
    loserBySet.set(set.id, setWinner === allianceA ? allianceB : allianceA);
  }

  const placementByAlliance = new Map<number, number>();
  const champion = winnerBySet.get("f");
  if (champion !== undefined) {
    placementByAlliance.set(champion, 1);
    placementByAlliance.set(loserBySet.get("f")!, 2);
  }
  PLACEMENT_FROM_LOSER_OF[allianceCount].forEach((setId, index) => {
    const loser = loserBySet.get(setId);
    if (loser !== undefined) placementByAlliance.set(loser, index + 3);
  });
  return { winnerBySet, loserBySet, participantsBySet, placementByAlliance, champion };
}

/** A district's championships, read from its dcmp tier event keys. */
export type ChampionshipShape =
  | { readonly kind: "none" }
  | { readonly kind: "single"; readonly key: string }
  | { readonly kind: "divisioned"; readonly stem: string; readonly finalsKey: string; readonly divisionKeys: readonly string[] }
  | { readonly kind: "multiple"; readonly keys: readonly string[] }
  | { readonly kind: "unsupported"; readonly detail: string };

/**
 * Groups the dcmp keys by `championshipStemOf`. One stem with one key is
 * single; a parent plus 2 or 4 division keys is divisioned; several stems of one
 * key each is multiple; no key is `none`; anything else is unsupported,
 * including a lone division key. `finalsMayBeAbsent`: see the module header.
 */
export function championshipShape(dcmpEventKeys: readonly string[], finalsMayBeAbsent = false): ChampionshipShape {
  const keys = [...new Set(dcmpEventKeys)].sort();
  if (keys.length === 0) return { kind: "none" };
  const byStem = new Map<string, string[]>();
  for (const key of keys) {
    const stem = championshipStemOf(key);
    const list = byStem.get(stem) ?? [];
    list.push(key);
    byStem.set(stem, list);
  }
  if (byStem.size === 1) {
    const [stem, members] = [...byStem][0]!;
    if (members.length === 1) {
      if (members[0] !== stem) return { kind: "unsupported", detail: `a division without its siblings or its finals event (${members[0]!})` };
      return { kind: "single", key: members[0]! };
    }
    const divisionKeys = members.filter((key) => key !== stem).sort();
    const finalsNotYetOnTheWire = finalsMayBeAbsent && (divisionKeys.length === 2 || divisionKeys.length === 4);
    if (!members.includes(stem) && !finalsNotYetOnTheWire) return { kind: "unsupported", detail: `divisions without their finals event (${members.join(", ")})` };
    if (divisionKeys.length !== 2 && divisionKeys.length !== 4) {
      return { kind: "unsupported", detail: `${String(divisionKeys.length)} divisions (${members.join(", ")})` };
    }
    return { kind: "divisioned", stem, finalsKey: stem, divisionKeys };
  }
  if ([...byStem.values()].every((members) => members.length === 1)) return { kind: "multiple", keys };
  return { kind: "unsupported", detail: `several championships, one of them divisioned (${keys.join(", ")})` };
}
