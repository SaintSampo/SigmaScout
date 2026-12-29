/**
 * 2017 (FIRST STEAMWORKS) component map. Bare field reads only.
 *
 * `kPaBonusPoints` and `rotorBonusPoints` are 0 in quals but real points in
 * playoffs, inside TBA's totals, so they must be components. The total then
 * matches exactly: a new mismatch is a map error, not a case for a tolerance.
 *
 * `diagnosticKeys` lists only fouls: every listed name is treated as a foul.
 */
import { z } from "zod";
import type { ParsedComponents, SeasonComponentMap } from "./constants.js";
import { ADJUST_COMPONENT, ADJUST_POINTS_SCHEMA, FOULS_COMMITTED_COMPONENT } from "./constants.js";

/** Only the fields this map reads. Zod strips the rest; never `.passthrough()`. */
const SideBreakdownSchema = z.object({
  autoMobilityPoints: z.number().finite(),
  autoFuelPoints: z.number().finite(),
  autoRotorPoints: z.number().finite(),
  teleopFuelPoints: z.number().finite(),
  teleopRotorPoints: z.number().finite(),
  teleopTakeoffPoints: z.number().finite(),
  /** 0 in quals, real points in playoffs. */
  kPaBonusPoints: z.number().finite(),
  rotorBonusPoints: z.number().finite(),
  adjustPoints: ADJUST_POINTS_SCHEMA,
  /** Points this alliance RECEIVED from the opponent's fouls, not points it committed. */
  foulPoints: z.number().finite(),
});

const Breakdown2017Schema = z.object({
  red: SideBreakdownSchema,
  blue: SideBreakdownSchema,
});

/** canonical component name -> TBA `score_breakdown` key, for this alliance's own fields. */
const OWN_FIELD_COMPONENT_MAP: Readonly<Record<string, keyof z.infer<typeof SideBreakdownSchema>>> = {
  autoMobility: "autoMobilityPoints",
  autoFuel: "autoFuelPoints",
  autoRotor: "autoRotorPoints",
  teleopFuel: "teleopFuelPoints",
  teleopRotor: "teleopRotorPoints",
  teleopTakeoff: "teleopTakeoffPoints",
  kPaBonus: "kPaBonusPoints",
  rotorBonus: "rotorBonusPoints",
  [ADJUST_COMPONENT]: "adjustPoints",
};

export const breakdown2017: SeasonComponentMap = {
  components: [...Object.keys(OWN_FIELD_COMPONENT_MAP), FOULS_COMMITTED_COMPONENT],

  diagnosticKeys: ["foulCount", "techFoulCount"],

  parse(rawBreakdownJson: unknown, side: "red" | "blue"): ParsedComponents {
    const parsed = Breakdown2017Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const opponent = side === "red" ? parsed.blue : parsed.red;

    // A fixed allowlist onto a null prototype: a `__proto__` key in TBA JSON cannot reach `Object.prototype`.
    const result: ParsedComponents = Object.create(null) as ParsedComponents;
    for (const [canonical, tbaKey] of Object.entries(OWN_FIELD_COMPONENT_MAP)) {
      result[canonical] = own[tbaKey];
    }

    // Our fouls committed are the opponent's foulPoints.
    result[FOULS_COMMITTED_COMPONENT] = opponent.foulPoints;

    return result;
  },
};
