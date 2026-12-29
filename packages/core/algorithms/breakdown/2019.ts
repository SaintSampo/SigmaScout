/**
 * 2019 (Destination: Deep Space) component map. Per robot fields are never read:
 * their order against the teams array is unverified.
 *
 * Never read the roll ups. `autoPoints` equals `sandStormBonusPoints`, so it
 * would still reconcile; only the source scan in `reconciliation.test.ts`
 * catches it. `teleopPoints` would double count its parts.
 *
 * A few elimination sides miss TBA's total because TBA clamps at zero on a
 * large negative `adjustPoints`.
 */
import { z } from "zod";
import type { ParsedComponents, SeasonComponentMap } from "./constants.js";
import { ADJUST_COMPONENT, ADJUST_POINTS_SCHEMA, FOULS_COMMITTED_COMPONENT } from "./constants.js";

/** Only the fields this map reads. Zod strips the rest; never `.passthrough()`. */
const SideBreakdownSchema = z.object({
  sandStormBonusPoints: z.number().finite(),
  hatchPanelPoints: z.number().finite(),
  cargoPoints: z.number().finite(),
  habClimbPoints: z.number().finite(),
  adjustPoints: ADJUST_POINTS_SCHEMA,
  /** Points this alliance RECEIVED from the opponent's fouls, not points it committed. */
  foulPoints: z.number().finite(),
});

const Breakdown2019Schema = z.object({
  red: SideBreakdownSchema,
  blue: SideBreakdownSchema,
});

/** canonical component name -> TBA `score_breakdown` key, for this alliance's own fields. */
const OWN_FIELD_COMPONENT_MAP: Readonly<Record<string, keyof z.infer<typeof SideBreakdownSchema>>> = {
  sandstormBonus: "sandStormBonusPoints",
  hatchPanel: "hatchPanelPoints",
  cargo: "cargoPoints",
  habClimb: "habClimbPoints",
  [ADJUST_COMPONENT]: "adjustPoints",
};

export const breakdown2019: SeasonComponentMap = {
  components: [...Object.keys(OWN_FIELD_COMPONENT_MAP), FOULS_COMMITTED_COMPONENT],

  // Raw counts are not points and are never components.
  diagnosticKeys: ["foulCount", "techFoulCount"],

  parse(rawBreakdownJson: unknown, side: "red" | "blue"): ParsedComponents {
    const parsed = Breakdown2019Schema.parse(rawBreakdownJson);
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
