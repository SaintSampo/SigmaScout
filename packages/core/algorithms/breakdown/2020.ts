/**
 * 2020 (Infinite Recharge) component map. The season was cancelled before any
 * championship, so the corpus has `base` tier only. Per robot fields and the
 * `autoPoints` and `teleopPoints` roll ups are never read.
 */
import { z } from "zod";
import type { ParsedComponents, SeasonComponentMap } from "./constants.js";
import { ADJUST_COMPONENT, ADJUST_POINTS_SCHEMA, FOULS_COMMITTED_COMPONENT } from "./constants.js";

/** Only the fields this map reads. Zod strips the rest; never `.passthrough()`. */
const SideBreakdownSchema = z.object({
  autoInitLinePoints: z.number().finite(),
  autoCellPoints: z.number().finite(),
  teleopCellPoints: z.number().finite(),
  controlPanelPoints: z.number().finite(),
  endgamePoints: z.number().finite(),
  adjustPoints: ADJUST_POINTS_SCHEMA,
  /** Points this alliance RECEIVED from the opponent's fouls, not points it committed. */
  foulPoints: z.number().finite(),
});

const Breakdown2020Schema = z.object({
  red: SideBreakdownSchema,
  blue: SideBreakdownSchema,
});

/** canonical component name -> TBA `score_breakdown` key, for this alliance's own fields. */
const OWN_FIELD_COMPONENT_MAP: Readonly<Record<string, keyof z.infer<typeof SideBreakdownSchema>>> = {
  autoInitLine: "autoInitLinePoints",
  autoCell: "autoCellPoints",
  teleopCell: "teleopCellPoints",
  controlPanel: "controlPanelPoints",
  endgame: "endgamePoints",
  [ADJUST_COMPONENT]: "adjustPoints",
};

export const breakdown2020: SeasonComponentMap = {
  components: [...Object.keys(OWN_FIELD_COMPONENT_MAP), FOULS_COMMITTED_COMPONENT],

  // Raw counts are not points and are never components.
  diagnosticKeys: ["foulCount", "techFoulCount"],

  parse(rawBreakdownJson: unknown, side: "red" | "blue"): ParsedComponents {
    const parsed = Breakdown2020Schema.parse(rawBreakdownJson);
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
