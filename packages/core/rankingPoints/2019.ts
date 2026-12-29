/**
 * 2019 (Destination: Deep Space) ranking point rules, matched against TBA's
 * recorded flags.
 *
 * Complete Rocket depends on booleans that `predictThresholds` cannot see, so
 * it is always false there. A joint hatch and cargo threshold scored worse.
 */
import { z } from "zod";
import type { BonusPredicate, RpParsedResult, RpRuleModule, RpThresholdPrediction, RpThresholdVariable, RpTieredThreshold } from "./constants.js";
import { assertFiniteThresholdVariables, evaluateBonusPredicates, eventTierFor } from "./constants.js";

/** Only the fields read; zod strips the rest. */
const SideSchema = z.object({
  habClimbPoints: z.number().finite(),
  completedRocketNear: z.boolean(),
  completedRocketFar: z.boolean(),
  habDockingRankingPoint: z.boolean(),
  completeRocketRankingPoint: z.boolean(),
});

const Rp2019Schema = z.object({
  red: SideSchema,
  blue: SideSchema,
});

/** HAB Docking, on `habClimbPoints`. */
const HAB_DOCKING_THRESHOLD: RpTieredThreshold = { base: 15, districtChampionship: 15, championship: 15 };

// Lattice evidence: data/baselines/rp-bonus-arms-2026-09.json.
const THRESHOLD_VARIABLES: readonly RpThresholdVariable[] = [
  {
    name: "habClimbPoints",
    unit: "points",
    marginalFamily: "lattice",
    // HAB climb 3/6/12 per robot, 3 robots.
    lattice: { step: 3, min: 0, max: 36 },
  },
];

/** `completeRocket` is constant false in prediction but still counts toward `maxRp`. */
const BONUS_PREDICATES: readonly BonusPredicate[] = [
  {
    kind: "singleThreshold",
    name: "habDocking",
    variable: "habClimbPoints",
    direction: "gte",
    threshold: HAB_DOCKING_THRESHOLD,
  },
  {
    kind: "constant",
    name: "completeRocket",
    value: false,
    reason:
      "No threshold-variable-only fallback exists for completedRocketNear || completedRocketFar (both booleans, unreachable from predictThresholds). Predicted 0.0000 against an observed ~5.15% (a pooled-season measurement recorded an understatedRate of 4.7324%). Left constant on purpose.",
  },
];

const BONUS_NAMES = BONUS_PREDICATES.map((p) => p.name);

export const rp2019: RpRuleModule = {
  season: 2019,
  thresholdVariables: THRESHOLD_VARIABLES,
  bonusNames: BONUS_NAMES,
  bonusPredicates: BONUS_PREDICATES,
  maxRp: 2 + BONUS_NAMES.length,
  winRp: 2,
  tieRp: 1,

  parse(rawBreakdownJson: unknown, side: "red" | "blue", eventType: number): RpParsedResult {
    const parsed = Rp2019Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const tier = eventTierFor(eventType);

    const thresholdVariables: Record<string, number> = Object.create(null) as Record<string, number>;
    thresholdVariables.habClimbPoints = own.habClimbPoints;
    assertFiniteThresholdVariables(thresholdVariables, `rp2019 ${side}`);

    const habDocking = own.habClimbPoints >= HAB_DOCKING_THRESHOLD[tier];
    // `predictThresholds` cannot see these booleans.
    const completeRocket = own.completedRocketNear || own.completedRocketFar;

    const bonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    bonusFlags.habDocking = habDocking;
    bonusFlags.completeRocket = completeRocket;

    const recordedBonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    recordedBonusFlags.habDocking = own.habDockingRankingPoint;
    recordedBonusFlags.completeRocket = own.completeRocketRankingPoint;

    const totalRp = Number(habDocking) + Number(completeRocket);

    return {
      thresholdVariables,
      bonusFlags,
      recordedBonusFlags,
      winRp: 2,
      tieRp: 1,
      totalRp,
    };
  },

  /** `completeRocket` is always false here. */
  predictThresholds(values: Readonly<Record<string, number>>, eventType: number): RpThresholdPrediction {
    return evaluateBonusPredicates(BONUS_PREDICATES, values, eventType);
  },
};
