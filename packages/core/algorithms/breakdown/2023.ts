/**
 * 2023 (Charged Up) component map. Alliance fields only: the match between `RobotN` fields and the
 * teams array is unverified. `totalChargeStationPoints` is a roll-up of the two charge station
 * fields, so reading it too would double count.
 */
import { z } from "zod";
import type { ParsedComponents, SeasonComponentMap } from "./constants.js";
import { ADJUST_COMPONENT, ADJUST_POINTS_SCHEMA, FOULS_COMMITTED_COMPONENT } from "./constants.js";

/** Only the fields this map reads. Zod strips the rest. */
const SideBreakdownSchema = z.object({
  autoMobilityPoints: z.number().finite(),
  autoGamePiecePoints: z.number().finite(),
  autoChargeStationPoints: z.number().finite(),
  teleopGamePiecePoints: z.number().finite(),
  linkPoints: z.number().finite(),
  endGameChargeStationPoints: z.number().finite(),
  endGameParkPoints: z.number().finite(),
  adjustPoints: ADJUST_POINTS_SCHEMA,
  /** Points this alliance RECEIVED from the opponent's fouls, not points it committed. */
  foulPoints: z.number().finite(),
});

const Breakdown2023Schema = z.object({
  red: SideBreakdownSchema,
  blue: SideBreakdownSchema,
});

const OWN_FIELD_COMPONENT_MAP: Readonly<Record<string, keyof z.infer<typeof SideBreakdownSchema>>> = {
  autoMobility: "autoMobilityPoints",
  autoGamePiece: "autoGamePiecePoints",
  autoChargeStation: "autoChargeStationPoints",
  teleopGamePiece: "teleopGamePiecePoints",
  link: "linkPoints",
  endGameChargeStation: "endGameChargeStationPoints",
  endGamePark: "endGameParkPoints",
  [ADJUST_COMPONENT]: "adjustPoints",
};

export const breakdown2023: SeasonComponentMap = {
  components: [...Object.keys(OWN_FIELD_COMPONENT_MAP), FOULS_COMMITTED_COMPONENT],

  // Raw counts, not points.
  diagnosticKeys: ["foulCount", "techFoulCount"],

  parse(rawBreakdownJson: unknown, side: "red" | "blue"): ParsedComponents {
    const parsed = Breakdown2023Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const opponent = side === "red" ? parsed.blue : parsed.red;

    // Fixed allowlist on a null prototype: a `__proto__` key in TBA JSON cannot reach Object.prototype.
    const result: ParsedComponents = Object.create(null) as ParsedComponents;
    for (const [canonical, tbaKey] of Object.entries(OWN_FIELD_COMPONENT_MAP)) {
      result[canonical] = own[tbaKey];
    }

    // Fouls committed by this alliance = points the opponent received.
    result[FOULS_COMMITTED_COMPONENT] = opponent.foulPoints;

    return result;
  },
};
