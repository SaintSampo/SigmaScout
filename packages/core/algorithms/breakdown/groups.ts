import { ADJUST_COMPONENT, FOULS_COMMITTED_COMPONENT } from "./constants.js";

/**
 * Auto, Teleop and Endgame groups of each season's components. Lives in core because a group's
 * spread needs the covariances between components, which are not published.
 *
 * Declared per season, not guessed from name prefixes: many names carry no phase. `groups.test.ts`
 * requires every component to be grouped once or excluded.
 */
export type ComponentGroupId = "auto" | "teleop" | "endgame";

export const COMPONENT_GROUP_IDS: readonly ComponentGroupId[] = ["auto", "teleop", "endgame"];

/**
 * Components in no phase: `adjust` is a scorekeeper correction and `foulsCommitted` is points given
 * to the opponent. Whether they count in `total` is up to the algorithm (EPA leaves out fouls).
 */
export const UNGROUPED_COMPONENTS: readonly string[] = [ADJUST_COMPONENT, FOULS_COMMITTED_COMPONENT];

/** Metric key per group. Prefixed because some seasons have a component named exactly `endgame`. */
export const COMPONENT_GROUP_METRIC_KEYS: Readonly<Record<ComponentGroupId, string>> = {
  auto: "phaseAuto",
  teleop: "phaseTeleop",
  endgame: "phaseEndgame",
};

export type SeasonComponentGroups = Readonly<Record<ComponentGroupId, readonly string[]>>;

/**
 * Grouped by when the action happens, which can differ from the TBA name or roll-up:
 *  - 2016 and 2017 playoff-only bonuses are teleop, where TBA counts them.
 *  - 2016 `teleopChallenge` and `teleopScale`, 2017 `teleopTakeoff` and 2019 `habClimb` are endgame.
 */
const GROUPS_BY_SEASON: Readonly<Record<number, SeasonComponentGroups>> = {
  2016: {
    auto: ["autoReach", "autoCrossing", "autoBoulder"],
    teleop: ["teleopCrossing", "teleopBoulder", "breach", "capture"],
    endgame: ["teleopChallenge", "teleopScale"],
  },
  2017: {
    auto: ["autoMobility", "autoFuel", "autoRotor"],
    teleop: ["teleopFuel", "teleopRotor", "kPaBonus", "rotorBonus"],
    endgame: ["teleopTakeoff"],
  },
  2018: {
    auto: ["autoRun", "autoSwitchOwnership", "autoScaleOwnership"],
    teleop: ["teleopSwitchOwnership", "teleopScaleOwnership", "vault"],
    endgame: ["endgame"],
  },
  2019: {
    auto: ["sandstormBonus"],
    teleop: ["hatchPanel", "cargo"],
    endgame: ["habClimb"],
  },
  2020: {
    auto: ["autoInitLine", "autoCell"],
    teleop: ["teleopCell", "controlPanel"],
    endgame: ["endgame"],
  },
  2022: {
    auto: ["autoTaxi", "autoCargo"],
    teleop: ["teleopCargo"],
    endgame: ["endgame"],
  },
  2023: {
    auto: ["autoMobility", "autoGamePiece", "autoChargeStation"],
    teleop: ["teleopGamePiece", "link"],
    endgame: ["endGameChargeStation", "endGamePark"],
  },
  2024: {
    auto: ["auto"],
    teleop: ["teleop"],
    endgame: ["endgame"],
  },
  2025: {
    auto: ["autoMobility", "autoCoral"],
    teleop: ["teleopCoral", "algae"],
    endgame: ["endGameBarge"],
  },
  2026: {
    auto: ["autoTower", "hubAuto"],
    teleop: ["hubTransition", "hubShift1", "hubShift2", "hubShift3", "hubShift4"],
    endgame: ["endGameTower", "hubEndgame"],
  },
};

/** `undefined` for an unregistered season, so no group metrics get published. */
export function componentGroupsForSeason(season: number): SeasonComponentGroups | undefined {
  return GROUPS_BY_SEASON[season];
}

/** Empty for an unregistered season. */
export function componentsInGroup(season: number, group: ComponentGroupId): readonly string[] {
  return GROUPS_BY_SEASON[season]?.[group] ?? [];
}
