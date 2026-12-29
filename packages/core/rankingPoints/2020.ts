/**
 * 2020 (Infinite Recharge) ranking point rules, matched against TBA's recorded
 * flag.
 *
 * Shield Operational is keyed on endgame points, not `stage2Activated`, which
 * barely relates to the RP. No District Championship or Championship was played,
 * so those tiers are a guess. Shield Energized is not modelled: it never fired,
 * so there is nothing to derive a rule from.
 */
import { z } from "zod";
import type { BonusPredicate, RpParsedResult, RpRuleModule, RpThresholdPrediction, RpThresholdVariable, RpTieredThreshold } from "./constants.js";
import { assertFiniteThresholdVariables, evaluateBonusPredicates, eventTierFor } from "./constants.js";

/** Only the fields read; zod strips the rest. */
const SideSchema = z.object({
  endgamePoints: z.number().finite(),
  shieldOperationalRankingPoint: z.boolean(),
});

const Rp2020Schema = z.object({
  red: SideSchema,
  blue: SideSchema,
});

/** Base tier is measured; higher tiers are a guess. */
const SHIELD_OPERATIONAL_THRESHOLD: RpTieredThreshold = { base: 65, districtChampionship: 65, championship: 65 };

// Lattice evidence: data/baselines/rp-bonus-arms-2026-09.json.
const THRESHOLD_VARIABLES: readonly RpThresholdVariable[] = [
  {
    name: "endgamePoints",
    unit: "points",
    marginalFamily: "lattice",
    // PARK 5, HANG 25 per robot, LEVEL 15 once.
    lattice: { step: 5, min: 0, max: 90 },
  },
];

/** Shield Energized is left out, so it has no `recordedBonusFlags` entry (reconciliation needs pairs). */
const BONUS_PREDICATES: readonly BonusPredicate[] = [
  {
    kind: "singleThreshold",
    name: "shieldOperational",
    variable: "endgamePoints",
    direction: "gte",
    threshold: SHIELD_OPERATIONAL_THRESHOLD,
  },
];

const BONUS_NAMES = BONUS_PREDICATES.map((p) => p.name);

export const rp2020: RpRuleModule = {
  season: 2020,
  thresholdVariables: THRESHOLD_VARIABLES,
  bonusNames: BONUS_NAMES,
  bonusPredicates: BONUS_PREDICATES,
  maxRp: 2 + BONUS_NAMES.length,
  winRp: 2,
  tieRp: 1,

  // Diagnostic only; none feeds the rule.
  diagnosticKeys: ["shieldEnergizedRankingPoint", "stage2Activated", "stage3Activated"],

  parse(rawBreakdownJson: unknown, side: "red" | "blue", eventType: number): RpParsedResult {
    const parsed = Rp2020Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const tier = eventTierFor(eventType);

    const thresholdVariables: Record<string, number> = Object.create(null) as Record<string, number>;
    thresholdVariables.endgamePoints = own.endgamePoints;
    assertFiniteThresholdVariables(thresholdVariables, `rp2020 ${side}`);

    const shieldOperational = own.endgamePoints >= SHIELD_OPERATIONAL_THRESHOLD[tier];

    const bonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    bonusFlags.shieldOperational = shieldOperational;

    const recordedBonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    recordedBonusFlags.shieldOperational = own.shieldOperationalRankingPoint;

    const totalRp = Number(shieldOperational);

    return {
      thresholdVariables,
      bonusFlags,
      recordedBonusFlags,
      winRp: 2,
      tieRp: 1,
      totalRp,
    };
  },

  /** Fully computable from the tracked variable. */
  predictThresholds(values: Readonly<Record<string, number>>, eventType: number): RpThresholdPrediction {
    return evaluateBonusPredicates(BONUS_PREDICATES, values, eventType);
  },
};
