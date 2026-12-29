/**
 * 2026 (REBUILT) ranking point rules (Game Manual 6.5.3, Tables 6-4 and 6-5).
 *
 * The thresholds gate on the raw fuel count `hubScore.totalCount`, never
 * `.totalPoints`.
 */
import { z } from "zod";
import type { BonusPredicate, RpParsedResult, RpRuleModule, RpThresholdPrediction, RpThresholdVariable, RpTieredThreshold } from "./constants.js";
import { assertFiniteThresholdVariables, evaluateBonusPredicates, eventTierFor } from "./constants.js";

const HubScoreSchema = z.object({
  totalCount: z.number().finite(),
});

const SideSchema = z.object({
  autoTowerPoints: z.number().finite(),
  endGameTowerPoints: z.number().finite(),
  hubScore: HubScoreSchema,
  energizedAchieved: z.boolean(),
  superchargedAchieved: z.boolean(),
  traversalAchieved: z.boolean(),
});

const Rp2026Schema = z.object({
  red: SideSchema,
  blue: SideSchema,
});

/** Energized, on the raw fuel count. */
const ENERGIZED_THRESHOLD: RpTieredThreshold = { base: 100, districtChampionship: 240, championship: 360 };

/** Supercharged. District Championship does not bump. */
const SUPERCHARGED_THRESHOLD: RpTieredThreshold = { base: 360, districtChampionship: 360, championship: 500 };

/** Traversal, on auto plus endgame tower points. */
const TRAVERSAL_THRESHOLD: RpTieredThreshold = { base: 50, districtChampionship: 50, championship: 50 };

// Lattice evidence: data/baselines/rp-bonus-arms-2026-09.json.
const THRESHOLD_VARIABLES: readonly RpThresholdVariable[] = [
  {
    name: "hubTotalCount",
    unit: "count",
    marginalFamily: "lattice",
    // No fuel cap.
    lattice: { step: 1, min: 0 },
  },
  {
    name: "totalTowerPoints",
    unit: "points",
    marginalFamily: "lattice",
    // AUTO LEVEL 1 15 (2 robots max); TELEOP levels 10/20/30 per robot.
    lattice: { step: 5, min: 0, max: 120 },
  },
];

/**
 * Supercharged implies Energized at every tier (same variable, higher bar), so
 * P(both) = P(supercharged), never a product of independents.
 */
const BONUS_PREDICATES: readonly BonusPredicate[] = [
  {
    kind: "nestedSameVariable",
    name: "energized",
    variable: "hubTotalCount",
    direction: "gte",
    threshold: ENERGIZED_THRESHOLD,
    nestedWith: ["supercharged"],
  },
  {
    kind: "nestedSameVariable",
    name: "supercharged",
    variable: "hubTotalCount",
    direction: "gte",
    threshold: SUPERCHARGED_THRESHOLD,
    nestedWith: ["energized"],
  },
  {
    kind: "singleThreshold",
    name: "traversal",
    variable: "totalTowerPoints",
    direction: "gte",
    threshold: TRAVERSAL_THRESHOLD,
  },
];

const BONUS_NAMES = BONUS_PREDICATES.map((p) => p.name);

export const rp2026: RpRuleModule = {
  season: 2026,
  thresholdVariables: THRESHOLD_VARIABLES,
  bonusNames: BONUS_NAMES,
  bonusPredicates: BONUS_PREDICATES,
  maxRp: 3 + BONUS_NAMES.length,
  winRp: 3,
  tieRp: 1,

  parse(rawBreakdownJson: unknown, side: "red" | "blue", eventType: number): RpParsedResult {
    const parsed = Rp2026Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const tier = eventTierFor(eventType);

    const totalTowerPoints = own.autoTowerPoints + own.endGameTowerPoints;

    const thresholdVariables: Record<string, number> = Object.create(null) as Record<string, number>;
    thresholdVariables.hubTotalCount = own.hubScore.totalCount;
    thresholdVariables.totalTowerPoints = totalTowerPoints;
    assertFiniteThresholdVariables(thresholdVariables, `rp2026 ${side}`);

    const energized = own.hubScore.totalCount >= ENERGIZED_THRESHOLD[tier];
    const supercharged = own.hubScore.totalCount >= SUPERCHARGED_THRESHOLD[tier];
    const traversal = totalTowerPoints >= TRAVERSAL_THRESHOLD[tier];

    const bonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    bonusFlags.energized = energized;
    bonusFlags.supercharged = supercharged;
    bonusFlags.traversal = traversal;

    const recordedBonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    recordedBonusFlags.energized = own.energizedAchieved;
    recordedBonusFlags.supercharged = own.superchargedAchieved;
    recordedBonusFlags.traversal = own.traversalAchieved;

    const totalRp = Number(energized) + Number(supercharged) + Number(traversal);

    return {
      thresholdVariables,
      bonusFlags,
      recordedBonusFlags,
      winRp: 3,
      tieRp: 1,
      totalRp,
    };
  },

  /** Fully computable from tracked variables. */
  predictThresholds(values: Readonly<Record<string, number>>, eventType: number): RpThresholdPrediction {
    return evaluateBonusPredicates(BONUS_PREDICATES, values, eventType);
  },
};
