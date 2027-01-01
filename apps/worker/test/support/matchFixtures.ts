/**
 * One played qualification match, projected into TBA's wire shape for the tick and
 * into a `MatchResult` for an offline arm. Both come from the same object, so the
 * two arms of a parity test cannot drift.
 */
import { opr } from "../../../../packages/core/algorithms/opr.js";
import { epa } from "../../../../packages/core/algorithms/epa.js";
import { spr } from "../../../../packages/core/algorithms/spr.js";
import { TOTAL_METRIC_KEY } from "../../../../packages/core/algorithms/types.js";
import type { AlgorithmModule, MatchResult } from "../../../../packages/core/algorithms/types.js";
import { tbaMatch } from "./tickFixtures.js";

export interface MatchFixture {
  readonly eventKey: string;
  readonly matchNumber: number;
  readonly redTeams: readonly string[];
  readonly blueTeams: readonly string[];
  readonly redScore: number;
  readonly blueScore: number;
  /** A DQ goes to both arms; without one a test cannot prove they agree on it. */
  readonly redDqs?: readonly string[];
  readonly blueDqs?: readonly string[];
  /** The 2026 threshold inputs. Leave all four out for a match with no score breakdown, which prices no ranking points. */
  readonly redHub?: number;
  readonly blueHub?: number;
  readonly redTower?: number;
  readonly blueTower?: number;
}

export function matchKeyOf(f: MatchFixture): string {
  return `${f.eventKey}_qm${f.matchNumber}`;
}

export function winnerOf(f: MatchFixture): "red" | "blue" {
  return f.redScore > f.blueScore ? "red" : "blue";
}

/** The 2026 score breakdown `rp2026.parse` reads, or null when the fixture gives no threshold inputs. */
export function breakdownOf(f: MatchFixture): unknown {
  if (f.redHub === undefined || f.blueHub === undefined || f.redTower === undefined || f.blueTower === undefined) return null;
  const side = (hub: number, tower: number) => ({
    autoTowerPoints: Math.round(tower / 2),
    endGameTowerPoints: tower - Math.round(tower / 2),
    hubScore: { totalCount: hub },
    energizedAchieved: hub >= 100,
    superchargedAchieved: hub >= 360,
    traversalAchieved: tower >= 40,
  });
  return { red: side(f.redHub, f.redTower), blue: side(f.blueHub, f.blueTower) };
}

export function toTbaMatch(f: MatchFixture, actualTimeSec: number): unknown {
  return tbaMatch({
    key: matchKeyOf(f),
    eventKey: f.eventKey,
    matchNumber: f.matchNumber,
    redTeams: f.redTeams,
    blueTeams: f.blueTeams,
    redScore: f.redScore,
    blueScore: f.blueScore,
    redDqs: f.redDqs,
    blueDqs: f.blueDqs,
    actualTimeSec,
    winningAlliance: winnerOf(f),
    scoreBreakdown: breakdownOf(f),
  });
}

/** The fields the tick's own `toMatchResult` produces for the same match. */
export function toMatchResult(f: MatchFixture, eventType = 0): MatchResult {
  const breakdown = breakdownOf(f);
  return {
    matchKey: matchKeyOf(f),
    eventKey: f.eventKey,
    compLevel: "qm",
    setNumber: 1,
    matchNumber: f.matchNumber,
    redTeams: f.redTeams,
    blueTeams: f.blueTeams,
    redSurrogates: [],
    blueSurrogates: [],
    redDqs: f.redDqs ?? [],
    blueDqs: f.blueDqs ?? [],
    eventType,
    week: null,
    winner: winnerOf(f),
    redScore: f.redScore,
    blueScore: f.blueScore,
    redRpEarned: null,
    blueRpEarned: null,
    hasScoreBreakdown: breakdown !== null,
    scoreBreakdownRaw: breakdown === null ? null : JSON.stringify(breakdown),
  };
}

/** The offline arm's own id to module table. Not the Worker's `buildAlgorithmModules`, so a divergence between the two can show. */
export function buildOfflineModule(id: string): AlgorithmModule<any> {
  if (id === "opr") return opr;
  if (id === "epa") return epa;
  if (id === "spr") return spr;
  // No default branch: an unknown id must not be compared as another model.
  throw new Error(`buildOfflineModule: no module for algorithm id "${id}"`);
}

/** Each roster team's total rating after a fold: the talent `SigmaScoutLayer.foldPlayed` takes, read as `publish.ts` reads it. */
export function talentOf(module: AlgorithmModule<any>, state: unknown, roster: readonly string[]): Map<string, number> {
  const metrics = module.teamMetrics(state, [...roster]);
  const talent = new Map<string, number>();
  for (const teamKey of roster) {
    const total = metrics[teamKey]?.[TOTAL_METRIC_KEY]?.value;
    if (total !== undefined) talent.set(teamKey, total);
  }
  return talent;
}
