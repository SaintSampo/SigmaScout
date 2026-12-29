/**
 * 2016 (FIRST STRONGHOLD) ranking point rules.
 *
 * Breach is four of the five defense positions crossed at least twice each, not
 * all five. `position2`..`position5` are defense name strings; the numbers read
 * here are `positionNcrossings`.
 *
 * Capture: the tower this alliance attacked (the opponent's
 * `towerEndStrength`) is at or below zero, and all three robots are on it
 * (challenge points / 5 + scale points / 15 >= 3). Reading the own side's tower
 * is wrong. Missing values never give a capture, since the robot count fails.
 */
import { z } from "zod";
import type { BonusPredicate, RpParsedResult, RpRuleModule, RpThresholdPrediction, RpThresholdVariable, RpTieredThreshold } from "./constants.js";
import { assertFiniteThresholdVariables, evaluateBonusPredicates, eventTierFor } from "./constants.js";

/** Only the fields read; zod strips the rest. */
const SideSchema = z.object({
  position1crossings: z.number().finite(),
  position2crossings: z.number().finite(),
  position3crossings: z.number().finite(),
  position4crossings: z.number().finite(),
  position5crossings: z.number().finite(),
  teleopChallengePoints: z.number().finite(),
  teleopScalePoints: z.number().finite(),
  /** This side's own tower, which the opponent attacked. */
  towerEndStrength: z.number().finite(),
  teleopDefensesBreached: z.boolean(),
  teleopTowerCaptured: z.boolean(),
});

const Rp2016Schema = z.object({
  red: SideSchema,
  blue: SideSchema,
});

/** Position 1 is the fixed low bar. */
const DEFENSE_POSITIONS = [1, 2, 3, 4, 5] as const;

/** Part of the definition of "damaged", not the bonus threshold. */
const CROSSINGS_FOR_DAMAGED_DEFENSE = 2;

/** Four of five, not all five. */
const BREACH_DAMAGED_DEFENSE_THRESHOLD: RpTieredThreshold = { base: 4, districtChampionship: 4, championship: 4 };

/** Tower strength counts down, so this is compared with `<=`. */
const CAPTURED_TOWER_END_STRENGTH_THRESHOLD: RpTieredThreshold = { base: 0, districtChampionship: 0, championship: 0 };

/** All three robots on the tower. */
const CAPTURE_ROBOT_COUNT_THRESHOLD: RpTieredThreshold = { base: 3, districtChampionship: 3, championship: 3 };

/** Unit conversions from tower points to robot counts. */
const CHALLENGE_POINTS_PER_ROBOT = 5;
const SCALE_POINTS_PER_ROBOT = 15;

/** Defenses crossed at least twice. */
function damagedDefenseCount(crossings: readonly number[]): number {
  return crossings.filter((c) => c >= CROSSINGS_FOR_DAMAGED_DEFENSE).length;
}

/** This alliance's robots on the attacked tower. */
function towerRobotCount(teleopChallengePoints: number, teleopScalePoints: number): number {
  return teleopChallengePoints / CHALLENGE_POINTS_PER_ROBOT + teleopScalePoints / SCALE_POINTS_PER_ROBOT;
}

// Lattice evidence: data/baselines/rp-bonus-arms-2026-09.json.
const THRESHOLD_VARIABLES: readonly RpThresholdVariable[] = [
  // Crossing counts, not points.
  {
    name: "position1crossings",
    unit: "count",
    marginalFamily: "lattice",
    // A defense is damaged at 2 crossings; more do not count.
    lattice: { step: 1, min: 0, max: 2 },
  },
  {
    name: "position2crossings",
    unit: "count",
    marginalFamily: "lattice",
    // A defense is damaged at 2 crossings; more do not count.
    lattice: { step: 1, min: 0, max: 2 },
  },
  {
    name: "position3crossings",
    unit: "count",
    marginalFamily: "lattice",
    // A defense is damaged at 2 crossings; more do not count.
    lattice: { step: 1, min: 0, max: 2 },
  },
  {
    name: "position4crossings",
    unit: "count",
    marginalFamily: "lattice",
    // A defense is damaged at 2 crossings; more do not count.
    lattice: { step: 1, min: 0, max: 2 },
  },
  {
    name: "position5crossings",
    unit: "count",
    marginalFamily: "lattice",
    // A defense is damaged at 2 crossings; more do not count.
    lattice: { step: 1, min: 0, max: 2 },
  },
  // The opponent's `towerEndStrength`, as an own-alliance variable.
  {
    name: "attackedTowerEndStrength",
    unit: "count",
    marginalFamily: "lattice",
    // Counts down with no floor and a tier dependent start, so no bounds.
    lattice: { step: 1 },
  },
  // TBA has no robot count, so points are divided down.
  {
    name: "teleopChallengePoints",
    unit: "points",
    marginalFamily: "lattice",
    // CHALLENGE 5 per robot, 3 robots.
    lattice: { step: 5, min: 0, max: 15 },
  },
  {
    name: "teleopScalePoints",
    unit: "points",
    marginalFamily: "lattice",
    // SCALE 15 per robot, 3 robots.
    lattice: { step: 15, min: 0, max: 45 },
  },
];

/** The robot terms sum in the same order as `towerRobotCount`: float addition is not associative. */
const BONUS_PREDICATES: readonly BonusPredicate[] = [
  {
    kind: "countOfIndicators",
    name: "breach",
    indicators: DEFENSE_POSITIONS.map((i) => ({
      terms: [{ variable: `position${i}crossings` }],
      direction: "gte" as const,
      threshold: CROSSINGS_FOR_DAMAGED_DEFENSE,
    })),
    required: BREACH_DAMAGED_DEFENSE_THRESHOLD,
  },
  {
    kind: "conjunctionDistinct",
    name: "capture",
    clauses: [
      { terms: [{ variable: "attackedTowerEndStrength" }], direction: "lte", threshold: CAPTURED_TOWER_END_STRENGTH_THRESHOLD },
      {
        terms: [
          { variable: "teleopChallengePoints", divisor: CHALLENGE_POINTS_PER_ROBOT },
          { variable: "teleopScalePoints", divisor: SCALE_POINTS_PER_ROBOT },
        ],
        direction: "gte",
        threshold: CAPTURE_ROBOT_COUNT_THRESHOLD,
      },
    ],
  },
];

const BONUS_NAMES = BONUS_PREDICATES.map((p) => p.name);

export const rp2016: RpRuleModule = {
  season: 2016,
  thresholdVariables: THRESHOLD_VARIABLES,
  bonusNames: BONUS_NAMES,
  bonusPredicates: BONUS_PREDICATES,
  maxRp: 2 + BONUS_NAMES.length,
  winRp: 2,
  tieRp: 1,

  parse(rawBreakdownJson: unknown, side: "red" | "blue", eventType: number): RpParsedResult {
    const parsed = Rp2016Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const opponent = side === "red" ? parsed.blue : parsed.red;
    const tier = eventTierFor(eventType);

    const thresholdVariables: Record<string, number> = Object.create(null) as Record<string, number>;
    thresholdVariables.position1crossings = own.position1crossings;
    thresholdVariables.position2crossings = own.position2crossings;
    thresholdVariables.position3crossings = own.position3crossings;
    thresholdVariables.position4crossings = own.position4crossings;
    thresholdVariables.position5crossings = own.position5crossings;
    // The tower this alliance attacked is the opponent's.
    thresholdVariables.attackedTowerEndStrength = opponent.towerEndStrength;
    thresholdVariables.teleopChallengePoints = own.teleopChallengePoints;
    thresholdVariables.teleopScalePoints = own.teleopScalePoints;
    assertFiniteThresholdVariables(thresholdVariables, `rp2016 ${side}`);

    const crossings = DEFENSE_POSITIONS.map((i) => thresholdVariables[`position${i}crossings`]!);
    const breach = damagedDefenseCount(crossings) >= BREACH_DAMAGED_DEFENSE_THRESHOLD[tier];
    const capture =
      opponent.towerEndStrength <= CAPTURED_TOWER_END_STRENGTH_THRESHOLD[tier] &&
      towerRobotCount(own.teleopChallengePoints, own.teleopScalePoints) >= CAPTURE_ROBOT_COUNT_THRESHOLD[tier];

    const bonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    bonusFlags.breach = breach;
    bonusFlags.capture = capture;

    const recordedBonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    recordedBonusFlags.breach = own.teleopDefensesBreached;
    recordedBonusFlags.capture = own.teleopTowerCaptured;

    const totalRp = Number(breach) + Number(capture);

    return {
      thresholdVariables,
      bonusFlags,
      recordedBonusFlags,
      winRp: 2,
      tieRp: 1,
      totalRp,
    };
  },

  /** Both bonuses come fully from the tracked variables. */
  predictThresholds(values: Readonly<Record<string, number>>, eventType: number): RpThresholdPrediction {
    return evaluateBonusPredicates(BONUS_PREDICATES, values, eventType);
  },
};
