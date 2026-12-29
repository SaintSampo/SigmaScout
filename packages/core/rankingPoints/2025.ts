/**
 * 2025 (Reefscape) ranking point rules (Game Manual 6.5.4, Table 6-2).
 *
 * Coral is counted per level. A single summed coral threshold is wrong. TBA's
 * autoLine "No" cannot tell "did not leave" from "never enabled". The small
 * reconciliation residuals are not chased by widening thresholds.
 */
import { z } from "zod";
import type { BonusPredicate, RpParsedResult, RpRuleModule, RpThresholdPrediction, RpThresholdVariable, RpTieredThreshold } from "./constants.js";
import { assertFiniteThresholdVariables, evaluateBonusPredicates, eventTierFor } from "./constants.js";

const ReefSchema = z.object({
  trough: z.number().finite(),
  tba_botRowCount: z.number().finite(),
  tba_midRowCount: z.number().finite(),
  tba_topRowCount: z.number().finite(),
});

const SideSchema = z.object({
  autoLineRobot1: z.string(),
  autoLineRobot2: z.string(),
  autoLineRobot3: z.string(),
  autoCoralCount: z.number().finite(),
  autoReef: ReefSchema,
  teleopReef: ReefSchema,
  endGameBargePoints: z.number().finite(),
  coopertitionCriteriaMet: z.boolean(),
  autoBonusAchieved: z.boolean(),
  coralBonusAchieved: z.boolean(),
  bargeBonusAchieved: z.boolean(),
});

const Rp2025Schema = z.object({
  red: SideSchema,
  blue: SideSchema,
});

/** Per level coral without coopertition. District Championship does not bump. */
const CORAL_LEVEL_THRESHOLD_STRICT: RpTieredThreshold = { base: 5, districtChampionship: 5, championship: 7 };

/** Coopertition lowers the number of levels needed (3 of 4), not the per level count. */
const CORAL_LEVEL_THRESHOLD_COOP: RpTieredThreshold = CORAL_LEVEL_THRESHOLD_STRICT;

/** Levels needed with coopertition. */
const CORAL_BONUS_COOP_LEVELS_REQUIRED = 3;

/** Barge points. Only Championship bumps. */
const BARGE_BONUS_THRESHOLD: RpTieredThreshold = { base: 14, districtChampionship: 14, championship: 16 };

/** Robots that must leave the line for the Auto Bonus. */
const AUTO_LINE_ROBOTS_REQUIRED = 3;

/** Minimum auto coral for the Auto Bonus. */
const AUTO_CORAL_REQUIRED = 1;

// Lattice evidence: data/baselines/rp-bonus-arms-2026-09.json.
const THRESHOLD_VARIABLES: readonly RpThresholdVariable[] = [
  {
    name: "trough",
    unit: "count",
    marginalFamily: "lattice",
    // No L1 limit.
    lattice: { step: 1, min: 0 },
  },
  {
    name: "botRow",
    unit: "count",
    marginalFamily: "lattice",
    // 12 branches per level.
    lattice: { step: 1, min: 0, max: 12 },
  },
  {
    name: "midRow",
    unit: "count",
    marginalFamily: "lattice",
    // 12 branches per level.
    lattice: { step: 1, min: 0, max: 12 },
  },
  {
    name: "topRow",
    unit: "count",
    marginalFamily: "lattice",
    // 12 branches per level.
    lattice: { step: 1, min: 0, max: 12 },
  },
  {
    name: "endGameBargePoints",
    unit: "points",
    marginalFamily: "lattice",
    // PARK 2 / SHALLOW 6 / DEEP 12 per robot.
    lattice: { step: 2, min: 0, max: 36 },
  },
  // Tracked so `autoBonus` can be predicted.
  {
    name: "autoLineCount",
    unit: "count",
    marginalFamily: "lattice",
    // 3 robots.
    lattice: { step: 1, min: 0, max: 3 },
  },
  {
    name: "autoCoralCount",
    unit: "count",
    marginalFamily: "lattice",
    // No AUTO coral limit.
    lattice: { step: 1, min: 0 },
  },
];

const BONUS_PREDICATES: readonly BonusPredicate[] = [
  {
    kind: "conjunctionDistinct",
    name: "autoBonus",
    clauses: [
      { terms: [{ variable: "autoLineCount" }], direction: "gte", threshold: AUTO_LINE_ROBOTS_REQUIRED },
      { terms: [{ variable: "autoCoralCount" }], direction: "gte", threshold: AUTO_CORAL_REQUIRED },
    ],
  },
  {
    kind: "countOfIndicators",
    name: "coralBonus",
    indicators: (["trough", "botRow", "midRow", "topRow"] as const).map((variable) => ({
      terms: [{ variable }],
      direction: "gte" as const,
      threshold: CORAL_LEVEL_THRESHOLD_STRICT,
    })),
    required: 4,
    untrackedGate: {
      signal: "coopertitionCriteriaMet (both alliances)",
      branch: "conservative",
      errorDirection: "understates",
      note:
        "Evaluated at the strict all-4-levels count because coopertitionCriteriaMet is not a tracked threshold variable; the coop branch would require only CORAL_BONUS_COOP_LEVELS_REQUIRED (3) of the four. A pooled-season measurement recorded a meanRpUnderstatement of 0.095405 RP per alliance-match (understatedRate 9.5405%) — see docs/models/rp-verification.md's Conservative-Branch Understatement section.",
    },
  },
  {
    kind: "singleThreshold",
    name: "bargeBonus",
    variable: "endGameBargePoints",
    direction: "gte",
    threshold: BARGE_BONUS_THRESHOLD,
  },
];

const BONUS_NAMES = BONUS_PREDICATES.map((p) => p.name);

export const rp2025: RpRuleModule = {
  season: 2025,
  thresholdVariables: THRESHOLD_VARIABLES,
  bonusNames: BONUS_NAMES,
  bonusPredicates: BONUS_PREDICATES,
  maxRp: 3 + BONUS_NAMES.length,
  winRp: 3,
  tieRp: 1,

  parse(rawBreakdownJson: unknown, side: "red" | "blue", eventType: number): RpParsedResult {
    const parsed = Rp2025Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const opponent = side === "red" ? parsed.blue : parsed.red;
    const tier = eventTierFor(eventType);

    const trough = own.autoReef.trough + own.teleopReef.trough;
    const botRow = own.autoReef.tba_botRowCount + own.teleopReef.tba_botRowCount;
    const midRow = own.autoReef.tba_midRowCount + own.teleopReef.tba_midRowCount;
    const topRow = own.autoReef.tba_topRowCount + own.teleopReef.tba_topRowCount;

    const thresholdVariables: Record<string, number> = Object.create(null) as Record<string, number>;
    thresholdVariables.trough = trough;
    thresholdVariables.botRow = botRow;
    thresholdVariables.midRow = midRow;
    thresholdVariables.topRow = topRow;
    thresholdVariables.endGameBargePoints = own.endGameBargePoints;
    // Counts, so prediction reads them like reef levels.
    const autoLineCount = [own.autoLineRobot1, own.autoLineRobot2, own.autoLineRobot3].filter((v) => v !== "No").length;
    thresholdVariables.autoLineCount = autoLineCount;
    thresholdVariables.autoCoralCount = own.autoCoralCount;
    assertFiniteThresholdVariables(thresholdVariables, `rp2025 ${side}`);

    // Same counts as prediction reads, so the two cannot drift.
    const autoBonus = autoLineCount >= AUTO_LINE_ROBOTS_REQUIRED && own.autoCoralCount >= AUTO_CORAL_REQUIRED;

    // With coopertition only 3 of 4 levels must clear. It needs BOTH alliances (AND, never OR).
    const levels = [trough, botRow, midRow, topRow];
    const strictCount = levels.filter((v) => v >= CORAL_LEVEL_THRESHOLD_STRICT[tier]).length;
    const coopCount = levels.filter((v) => v >= CORAL_LEVEL_THRESHOLD_COOP[tier]).length;
    const bothCoopMet = own.coopertitionCriteriaMet && opponent.coopertitionCriteriaMet;
    const coralBonus = bothCoopMet ? coopCount >= CORAL_BONUS_COOP_LEVELS_REQUIRED : strictCount === levels.length;

    const bargeBonus = own.endGameBargePoints >= BARGE_BONUS_THRESHOLD[tier];

    const bonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    bonusFlags.autoBonus = autoBonus;
    bonusFlags.coralBonus = coralBonus;
    bonusFlags.bargeBonus = bargeBonus;

    const recordedBonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
    recordedBonusFlags.autoBonus = own.autoBonusAchieved;
    recordedBonusFlags.coralBonus = own.coralBonusAchieved;
    recordedBonusFlags.bargeBonus = own.bargeBonusAchieved;

    const totalRp = Number(autoBonus) + Number(coralBonus) + Number(bargeBonus);

    return {
      thresholdVariables,
      bonusFlags,
      recordedBonusFlags,
      winRp: 3,
      tieRp: 1,
      totalRp,
    };
  },

  /** Coopertition is not tracked, so coral uses the strict four level path. */
  predictThresholds(values: Readonly<Record<string, number>>, eventType: number): RpThresholdPrediction {
    return evaluateBonusPredicates(BONUS_PREDICATES, values, eventType);
  },
};
