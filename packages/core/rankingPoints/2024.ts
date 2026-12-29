/**
 * 2024 (Crescendo) ranking point rules (Game Manual 6.5.6, Table 6-2).
 *
 * The breakdown ships its own thresholds, but only on completed matches, so
 * they are diagnostic only and never used for `bonusFlags`. The coopertition
 * Melody table is not a uniform minus 3, so both tables are independent data.
 * Ensemble has a residual mismatch that is tolerated, not chased.
 */
import { z } from "zod";
import type { BonusPredicate, RpParsedResult, RpRuleModule, RpThresholdPrediction, RpThresholdVariable, RpTieredThreshold } from "./constants.js";
import { assertFiniteThresholdVariables, evaluateBonusPredicates, eventTierFor } from "./constants.js";

const ON_STAGE_STATES = new Set(["StageLeft", "StageRight", "CenterStage"]);

const SideSchema = z.object({
  autoAmpNoteCount: z.number().finite(),
  autoSpeakerNoteCount: z.number().finite(),
  teleopAmpNoteCount: z.number().finite(),
  teleopSpeakerNoteCount: z.number().finite(),
  teleopSpeakerNoteAmplifiedCount: z.number().finite(),
  endGameTotalStagePoints: z.number().finite(),
  endGameRobot1: z.string(),
  endGameRobot2: z.string(),
  endGameRobot3: z.string(),
  coopertitionBonusAchieved: z.boolean(),
  melodyBonusAchieved: z.boolean(),
  ensembleBonusAchieved: z.boolean(),
  // Diagnostic only; present only on completed matches.
  melodyBonusThresholdCoop: z.number().finite(),
  melodyBonusThresholdNonCoop: z.number().finite(),
  ensembleBonusStagePointsThreshold: z.number().finite(),
  ensembleBonusOnStageRobotsThreshold: z.number().finite(),
});

const Rp2024Schema = z.object({
  red: SideSchema,
  blue: SideSchema,
});

/** Melody notes without coopertition. */
const MELODY_BONUS_THRESHOLD_NON_COOP: RpTieredThreshold = { base: 18, districtChampionship: 21, championship: 25 };

/** Melody notes with coopertition. */
const MELODY_BONUS_THRESHOLD_COOP: RpTieredThreshold = { base: 15, districtChampionship: 18, championship: 21 };

/** Ensemble stage points. */
const ENSEMBLE_BONUS_STAGE_POINTS_THRESHOLD: RpTieredThreshold = { base: 10, districtChampionship: 10, championship: 10 };

/** Ensemble robots on stage. */
const ENSEMBLE_BONUS_ON_STAGE_ROBOTS_THRESHOLD: RpTieredThreshold = { base: 2, districtChampionship: 2, championship: 2 };

// Lattice evidence: data/baselines/rp-bonus-arms-2026-09.json.
const THRESHOLD_VARIABLES: readonly RpThresholdVariable[] = [
  {
    name: "noteCount",
    unit: "count",
    marginalFamily: "lattice",
    // No NOTE cap.
    lattice: { step: 1, min: 0 },
  },
  {
    name: "endGameTotalStagePoints",
    unit: "points",
    marginalFamily: "lattice",
    // ONSTAGE 3 (4 SPOTLIT), HARMONY 2 per extra robot, TRAP 5 x 3.
    lattice: { step: 1, min: 0, max: 31 },
  },
  {
    name: "onStageRobotCount",
    unit: "count",
    marginalFamily: "lattice",
    // 3 robots.
    lattice: { step: 1, min: 0, max: 3 },
  },
];

const BONUS_PREDICATES: readonly BonusPredicate[] = [
  {
    kind: "singleThreshold",
    name: "melodyBonus",
    variable: "noteCount",
    direction: "gte",
    threshold: MELODY_BONUS_THRESHOLD_NON_COOP,
    untrackedGate: {
      signal: "coopertitionBonusAchieved",
      branch: "conservative",
      errorDirection: "understates",
      note:
        "Evaluated at the stricter non-coop notes table because coopertitionBonusAchieved is not a tracked threshold variable. A pooled-season measurement recorded a meanRpUnderstatement of 0.123188 RP per alliance-match (understatedRate 12.3188%) — see docs/models/rp-verification.md's Conservative-Branch Understatement section.",
    },
  },
  {
    kind: "conjunctionDistinct",
    name: "ensembleBonus",
    clauses: [
      { terms: [{ variable: "endGameTotalStagePoints" }], direction: "gte", threshold: ENSEMBLE_BONUS_STAGE_POINTS_THRESHOLD },
      { terms: [{ variable: "onStageRobotCount" }], direction: "gte", threshold: ENSEMBLE_BONUS_ON_STAGE_ROBOTS_THRESHOLD },
    ],
  },
];

const BONUS_NAMES = BONUS_PREDICATES.map((p) => p.name);

export const rp2024: RpRuleModule = {
  season: 2024,
  thresholdVariables: THRESHOLD_VARIABLES,
  bonusNames: BONUS_NAMES,
  bonusPredicates: BONUS_PREDICATES,
  maxRp: 2 + BONUS_NAMES.length,
  winRp: 2,
  tieRp: 1,
  diagnosticKeys: [
    "melodyBonusThresholdCoop",
    "melodyBonusThresholdNonCoop",
    "ensembleBonusStagePointsThreshold",
    "ensembleBonusOnStageRobotsThreshold",
  ],

  parse(rawBreakdownJson: unknown, side: "red" | "blue", eventType: number): RpParsedResult {
    const parsed = Rp2024Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const tier = eventTierFor(eventType);

    const noteCount =
      own.autoAmpNoteCount + own.autoSpeakerNoteCount + own.teleopAmpNoteCount + own.teleopSpeakerNoteCount + own.teleopSpeakerNoteAmplifiedCount;
    const onStageRobotCount = [own.endGameRobot1, own.endGameRobot2, own.endGameRobot3].filter((v) => ON_STAGE_STATES.has(v)).length;

    const thresholdVariables: Record<string, number> = Object.create(null) as Record<string, number>;
    thresholdVariables.noteCount = noteCount;
    thresholdVariables.endGameTotalStagePoints = own.endGameTotalStagePoints;
    thresholdVariables.onStageRobotCount = onStageRobotCount;
    // Diagnostic only.
    thresholdVariables.melodyBonusThresholdCoop = own.melodyBonusThresholdCoop;
    thresholdVariables.melodyBonusThresholdNonCoop = own.melodyBonusThresholdNonCoop;
    thresholdVariables.ensembleBonusStagePointsThreshold = own.ensembleBonusStagePointsThreshold;
    thresholdVariables.ensembleBonusOnStageRobotsThreshold = own.ensembleBonusOnStageRobotsThreshold;
    assertFiniteThresholdVariables(thresholdVariables, `rp2024 ${side}`);

    const melodyThreshold = own.coopertitionBonusAchieved ? MELODY_BONUS_THRESHOLD_COOP[tier] : MELODY_BONUS_THRESHOLD_NON_COOP[tier];
    const melodyBonus = noteCount >= melodyThreshold;
    const ensembleBonus =
      own.endGameTotalStagePoints >= ENSEMBLE_BONUS_STAGE_POINTS_THRESHOLD[tier] &&
      onStageRobotCount >= ENSEMBLE_BONUS_ON_STAGE_ROBOTS_THRESHOLD[tier];

    const bonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    bonusFlags.melodyBonus = melodyBonus;
    bonusFlags.ensembleBonus = ensembleBonus;

    const recordedBonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    recordedBonusFlags.melodyBonus = own.melodyBonusAchieved;
    recordedBonusFlags.ensembleBonus = own.ensembleBonusAchieved;

    const totalRp = Number(melodyBonus) + Number(ensembleBonus);

    return {
      thresholdVariables,
      bonusFlags,
      recordedBonusFlags,
      winRp: 2,
      tieRp: 1,
      totalRp,
    };
  },

  /** Coopertition is not tracked, so melody uses the stricter non-coop table. */
  predictThresholds(values: Readonly<Record<string, number>>, eventType: number): RpThresholdPrediction {
    return evaluateBonusPredicates(BONUS_PREDICATES, values, eventType);
  },
};
