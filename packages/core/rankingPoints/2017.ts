/**
 * 2017 (FIRST STEAMWORKS) ranking point rules.
 *
 * The rotor rule is not "auto plus teleop rotor points >= 160": auto and teleop
 * rotors are worth different points, so each half is divided by its own per
 * rotor value first.
 */
import { z } from "zod";
import type { BonusPredicate, RpParsedResult, RpRuleModule, RpThresholdPrediction, RpThresholdVariable, RpTieredThreshold } from "./constants.js";
import { assertFiniteThresholdVariables, evaluateBonusPredicates, eventTierFor } from "./constants.js";

/** Only the fields read; zod strips the rest. */
const SideSchema = z.object({
  autoFuelPoints: z.number().finite(),
  teleopFuelPoints: z.number().finite(),
  autoRotorPoints: z.number().finite(),
  teleopRotorPoints: z.number().finite(),
  kPaRankingPointAchieved: z.boolean(),
  rotorRankingPointAchieved: z.boolean(),
});

const Rp2017Schema = z.object({
  red: SideSchema,
  blue: SideSchema,
});

/** Auto plus teleop fuel points. */
const KPA_FUEL_POINTS_THRESHOLD: RpTieredThreshold = { base: 40, districtChampionship: 40, championship: 40 };

/** Four rotors. */
const ROTOR_COUNT_THRESHOLD: RpTieredThreshold = { base: 4, districtChampionship: 4, championship: 4 };

/** Points per rotor, to turn each point field back into a count. */
const AUTO_ROTOR_POINTS_PER_ROTOR = 60;
const TELEOP_ROTOR_POINTS_PER_ROTOR = 40;

/** Rotor count (0..4). */
function rotorCount(autoRotorPoints: number, teleopRotorPoints: number): number {
  return autoRotorPoints / AUTO_ROTOR_POINTS_PER_ROTOR + teleopRotorPoints / TELEOP_ROTOR_POINTS_PER_ROTOR;
}

// Lattice evidence: data/baselines/rp-bonus-arms-2026-09.json.
const THRESHOLD_VARIABLES: readonly RpThresholdVariable[] = [
  {
    name: "autoFuelPoints",
    unit: "points",
    marginalFamily: "lattice",
    // No fuel cap.
    lattice: { step: 1, min: 0 },
  },
  {
    name: "teleopFuelPoints",
    unit: "points",
    marginalFamily: "lattice",
    // No fuel cap.
    lattice: { step: 1, min: 0 },
  },
  // TBA has no rotor count, so points are divided down.
  {
    name: "autoRotorPoints",
    unit: "points",
    marginalFamily: "lattice",
    // 60 per rotor in AUTO; AUTO gears finish rotors 1 and 2 only.
    lattice: { step: 60, min: 0, max: 120 },
  },
  {
    name: "teleopRotorPoints",
    unit: "points",
    marginalFamily: "lattice",
    // 40 per rotor, 4 rotors, counted apart from AUTO rotors.
    lattice: { step: 40, min: 0, max: 160 },
  },
];

const BONUS_PREDICATES: readonly BonusPredicate[] = [
  {
    kind: "linearCombination",
    name: "kPa",
    terms: [{ variable: "autoFuelPoints" }, { variable: "teleopFuelPoints" }],
    direction: "gte",
    threshold: KPA_FUEL_POINTS_THRESHOLD,
  },
  {
    kind: "linearCombination",
    name: "rotor",
    terms: [
      { variable: "autoRotorPoints", divisor: AUTO_ROTOR_POINTS_PER_ROTOR },
      { variable: "teleopRotorPoints", divisor: TELEOP_ROTOR_POINTS_PER_ROTOR },
    ],
    direction: "gte",
    threshold: ROTOR_COUNT_THRESHOLD,
  },
];

const BONUS_NAMES = BONUS_PREDICATES.map((p) => p.name);

export const rp2017: RpRuleModule = {
  season: 2017,
  thresholdVariables: THRESHOLD_VARIABLES,
  bonusNames: BONUS_NAMES,
  bonusPredicates: BONUS_PREDICATES,
  maxRp: 2 + BONUS_NAMES.length,
  winRp: 2,
  tieRp: 1,

  parse(rawBreakdownJson: unknown, side: "red" | "blue", eventType: number): RpParsedResult {
    const parsed = Rp2017Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const tier = eventTierFor(eventType);

    const thresholdVariables: Record<string, number> = Object.create(null) as Record<string, number>;
    thresholdVariables.autoFuelPoints = own.autoFuelPoints;
    thresholdVariables.teleopFuelPoints = own.teleopFuelPoints;
    thresholdVariables.autoRotorPoints = own.autoRotorPoints;
    thresholdVariables.teleopRotorPoints = own.teleopRotorPoints;
    assertFiniteThresholdVariables(thresholdVariables, `rp2017 ${side}`);

    const kPa = own.autoFuelPoints + own.teleopFuelPoints >= KPA_FUEL_POINTS_THRESHOLD[tier];
    const rotor = rotorCount(own.autoRotorPoints, own.teleopRotorPoints) >= ROTOR_COUNT_THRESHOLD[tier];

    const bonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    bonusFlags.kPa = kPa;
    bonusFlags.rotor = rotor;

    const recordedBonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    recordedBonusFlags.kPa = own.kPaRankingPointAchieved;
    recordedBonusFlags.rotor = own.rotorRankingPointAchieved;

    const totalRp = Number(kPa) + Number(rotor);

    return {
      thresholdVariables,
      bonusFlags,
      recordedBonusFlags,
      winRp: 2,
      tieRp: 1,
      totalRp,
    };
  },

  /** Same rule as `parse`. */
  predictThresholds(values: Readonly<Record<string, number>>, eventType: number): RpThresholdPrediction {
    return evaluateBonusPredicates(BONUS_PREDICATES, values, eventType);
  },
};
