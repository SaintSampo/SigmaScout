/**
 * 2018 (FIRST POWER UP) ranking point rules.
 *
 * Auto Quest's exact rule needs the `autoSwitchAtZero` boolean, which
 * prediction cannot see, so `predictThresholds` uses
 * `autoSwitchOwnershipSec >= 1`. It slightly overstates on purpose:
 * understating a common bonus would be a much bigger error.
 */
import { z } from "zod";
import type { BonusPredicate, RpParsedResult, RpRuleModule, RpThresholdPrediction, RpThresholdVariable, RpTieredThreshold } from "./constants.js";
import { assertFiniteThresholdVariables, evaluateBonusPredicates, eventTierFor } from "./constants.js";

/** Only the fields read; zod strips the rest. */
const SideSchema = z.object({
  autoRunPoints: z.number().finite(),
  autoSwitchOwnershipSec: z.number().finite(),
  endgamePoints: z.number().finite(),
  autoSwitchAtZero: z.boolean(),
  autoQuestRankingPoint: z.boolean(),
  faceTheBossRankingPoint: z.boolean(),
});

const Rp2018Schema = z.object({
  red: SideSchema,
  blue: SideSchema,
});

/** Auto Quest's auto run half. */
const AUTO_RUN_THRESHOLD: RpTieredThreshold = { base: 15, districtChampionship: 15, championship: 15 };

/** Face The Boss, on `endgamePoints`. */
const FACE_THE_BOSS_THRESHOLD: RpTieredThreshold = { base: 90, districtChampionship: 90, championship: 90 };

/** `predictThresholds` only; `parse` reads `autoSwitchAtZero`. */
const AUTO_SWITCH_SECONDS_FALLBACK_FLOOR: RpTieredThreshold = { base: 1, districtChampionship: 1, championship: 1 };

// Lattice evidence: data/baselines/rp-bonus-arms-2026-09.json.
const THRESHOLD_VARIABLES: readonly RpThresholdVariable[] = [
  {
    name: "autoRunPoints",
    unit: "points",
    marginalFamily: "lattice",
    // AUTO-RUN 5 per robot, 3 robots.
    lattice: { step: 5, min: 0, max: 15 },
  },
  // Seconds are a raw quantity, so `count`.
  {
    name: "autoSwitchOwnershipSec",
    unit: "count",
    marginalFamily: "lattice",
    // AUTO lasts 15 s, in whole seconds.
    lattice: { step: 1, min: 0, max: 15 },
  },
  {
    name: "endgamePoints",
    unit: "points",
    marginalFamily: "lattice",
    // PARK 5, CLIMB 30 per robot (LEVITATE credits one climb), 3 robots.
    lattice: { step: 5, min: 0, max: 90 },
  },
];

/** `autoQuest` uses the fallback clauses with an "overstates" gate. */
const BONUS_PREDICATES: readonly BonusPredicate[] = [
  {
    kind: "conjunctionDistinct",
    name: "autoQuest",
    clauses: [
      { terms: [{ variable: "autoRunPoints" }], direction: "gte", threshold: AUTO_RUN_THRESHOLD },
      { terms: [{ variable: "autoSwitchOwnershipSec" }], direction: "gte", threshold: AUTO_SWITCH_SECONDS_FALLBACK_FLOOR },
    ],
    untrackedGate: {
      signal: "autoSwitchAtZero",
      branch: "numeric-proxy",
      errorDirection: "overstates",
      note:
        "The numeric fallback (autoRunPoints >= 15 && autoSwitchOwnershipSec >= 1) over-fires relative to the exact autoSwitchAtZero boolean parse() reads: 99.813%/99.648%/99.594% agreement at base/districtChampionship/championship, 0 false negatives at every tier, 43/9/11 false positives — the one deliberate departure in this codebase from the usual conservative-branch convention (see file header). A pooled-season measurement recorded this as an overstatedRate of 0.2225%, the only nonzero overstatedRate anywhere in the RP layer.",
    },
  },
  {
    kind: "singleThreshold",
    name: "faceTheBoss",
    variable: "endgamePoints",
    direction: "gte",
    threshold: FACE_THE_BOSS_THRESHOLD,
  },
];

const BONUS_NAMES = BONUS_PREDICATES.map((p) => p.name);

export const rp2018: RpRuleModule = {
  season: 2018,
  thresholdVariables: THRESHOLD_VARIABLES,
  bonusNames: BONUS_NAMES,
  bonusPredicates: BONUS_PREDICATES,
  maxRp: 2 + BONUS_NAMES.length,
  winRp: 2,
  tieRp: 1,

  parse(rawBreakdownJson: unknown, side: "red" | "blue", eventType: number): RpParsedResult {
    const parsed = Rp2018Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const tier = eventTierFor(eventType);

    const thresholdVariables: Record<string, number> = Object.create(null) as Record<string, number>;
    thresholdVariables.autoRunPoints = own.autoRunPoints;
    thresholdVariables.autoSwitchOwnershipSec = own.autoSwitchOwnershipSec;
    thresholdVariables.endgamePoints = own.endgamePoints;
    assertFiniteThresholdVariables(thresholdVariables, `rp2018 ${side}`);

    // Exact rule. `predictThresholds` cannot see this boolean.
    const autoQuest = own.autoRunPoints >= AUTO_RUN_THRESHOLD[tier] && own.autoSwitchAtZero;
    const faceTheBoss = own.endgamePoints >= FACE_THE_BOSS_THRESHOLD[tier];

    const bonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    bonusFlags.autoQuest = autoQuest;
    bonusFlags.faceTheBoss = faceTheBoss;

    const recordedBonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    recordedBonusFlags.autoQuest = own.autoQuestRankingPoint;
    recordedBonusFlags.faceTheBoss = own.faceTheBossRankingPoint;

    const totalRp = Number(autoQuest) + Number(faceTheBoss);

    return {
      thresholdVariables,
      bonusFlags,
      recordedBonusFlags,
      winRp: 2,
      tieRp: 1,
      totalRp,
    };
  },

  /** `autoQuest` uses the numeric fallback. */
  predictThresholds(values: Readonly<Record<string, number>>, eventType: number): RpThresholdPrediction {
    return evaluateBonusPredicates(BONUS_PREDICATES, values, eventType);
  },
};
