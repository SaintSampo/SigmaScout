/**
 * 2016 (FIRST STRONGHOLD) component map. Bare field reads only.
 *
 * `breachPoints` and `capturePoints` are 0 in quals but real points in playoffs,
 * inside TBA's totals, so they must be components. A few playoff sides miss the
 * total by TBA's own arithmetic (see `KNOWN_BREAKDOWN_TOLERANCES`).
 *
 * Crossings and tower counts are read by `rankingPoints/2016.ts`, not here.
 * `diagnosticKeys` lists only fouls: every listed name is treated as a foul.
 */
import { z } from "zod";
import type { ParsedComponents, SeasonComponentMap } from "./constants.js";
import { ADJUST_COMPONENT, ADJUST_POINTS_SCHEMA, FOULS_COMMITTED_COMPONENT } from "./constants.js";

/** Only the fields this map reads. Zod strips the rest; never `.passthrough()`. */
const SideBreakdownSchema = z.object({
  autoReachPoints: z.number().finite(),
  autoCrossingPoints: z.number().finite(),
  autoBoulderPoints: z.number().finite(),
  teleopCrossingPoints: z.number().finite(),
  teleopBoulderPoints: z.number().finite(),
  teleopChallengePoints: z.number().finite(),
  teleopScalePoints: z.number().finite(),
  /** 0 in quals, real points in playoffs. */
  breachPoints: z.number().finite(),
  capturePoints: z.number().finite(),
  adjustPoints: ADJUST_POINTS_SCHEMA,
  /** Points this alliance RECEIVED from the opponent's fouls, not points it committed. */
  foulPoints: z.number().finite(),
});

const Breakdown2016Schema = z.object({
  red: SideBreakdownSchema,
  blue: SideBreakdownSchema,
});

/** canonical component name -> TBA `score_breakdown` key, for this alliance's own fields. */
const OWN_FIELD_COMPONENT_MAP: Readonly<Record<string, keyof z.infer<typeof SideBreakdownSchema>>> = {
  autoReach: "autoReachPoints",
  autoCrossing: "autoCrossingPoints",
  autoBoulder: "autoBoulderPoints",
  teleopCrossing: "teleopCrossingPoints",
  teleopBoulder: "teleopBoulderPoints",
  teleopChallenge: "teleopChallengePoints",
  teleopScale: "teleopScalePoints",
  breach: "breachPoints",
  capture: "capturePoints",
  [ADJUST_COMPONENT]: "adjustPoints",
};

export const breakdown2016: SeasonComponentMap = {
  components: [...Object.keys(OWN_FIELD_COMPONENT_MAP), FOULS_COMMITTED_COMPONENT],

  diagnosticKeys: ["foulCount", "techFoulCount"],

  parse(rawBreakdownJson: unknown, side: "red" | "blue"): ParsedComponents {
    const parsed = Breakdown2016Schema.parse(rawBreakdownJson);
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
