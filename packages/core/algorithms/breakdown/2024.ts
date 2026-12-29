/**
 * 2024 (Crescendo) component map. Alliance fields only: the match between `RobotN` fields and the
 * teams array is unverified.
 */
import { z } from "zod";
import type { ParsedComponents, SeasonComponentMap } from "./constants.js";
import { ADJUST_POINTS_SCHEMA } from "./constants.js";

/**
 * Only the fields this map reads. Zod strips the rest. Do not use `.passthrough()`: it would widen
 * `own[tbaKey]` from `number` to `unknown`.
 */
const SideBreakdownSchema = z.object({
  autoLeavePoints: z.number().finite(),
  autoAmpNotePoints: z.number().finite(),
  autoSpeakerNotePoints: z.number().finite(),
  teleopAmpNotePoints: z.number().finite(),
  teleopSpeakerNotePoints: z.number().finite(),
  teleopSpeakerNoteAmplifiedPoints: z.number().finite(),
  endGameOnStagePoints: z.number().finite(),
  endGameParkPoints: z.number().finite(),
  endGameHarmonyPoints: z.number().finite(),
  endGameNoteInTrapPoints: z.number().finite(),
  endGameSpotLightBonusPoints: z.number().finite(),
  adjustPoints: ADJUST_POINTS_SCHEMA,
  /** Points this alliance RECEIVED from the opponent's fouls, not points it committed. */
  foulPoints: z.number().finite(),
});

const Breakdown2024Schema = z.object({
  red: SideBreakdownSchema,
  blue: SideBreakdownSchema,
});

/**
 * Component name -> the TBA keys summed into it. 2024 is grouped by phase, unlike other seasons,
 * because this scored best in replay: too many noisy parts hurt the summed prediction. Measure
 * before doing the same elsewhere (`docs/models/epa-divergences.md` section 6).
 */
const OWN_FIELD_COMPONENT_MAP: Readonly<Record<string, readonly (keyof z.infer<typeof SideBreakdownSchema>)[]>> = {
  auto: ["autoLeavePoints", "autoAmpNotePoints", "autoSpeakerNotePoints"],
  teleop: ["teleopAmpNotePoints", "teleopSpeakerNotePoints", "teleopSpeakerNoteAmplifiedPoints"],
  endgame: [
    "endGameOnStagePoints",
    "endGameParkPoints",
    "endGameHarmonyPoints",
    "endGameNoteInTrapPoints",
    "endGameSpotLightBonusPoints",
  ],
  adjust: ["adjustPoints"],
};

const FOULS_COMMITTED_COMPONENT = "foulsCommitted";

export const breakdown2024: SeasonComponentMap = {
  components: [...Object.keys(OWN_FIELD_COMPONENT_MAP), FOULS_COMMITTED_COMPONENT],

  parse(rawBreakdownJson: unknown, side: "red" | "blue"): ParsedComponents {
    const parsed = Breakdown2024Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const opponent = side === "red" ? parsed.blue : parsed.red;

    // Fixed allowlist on a null prototype: a `__proto__` key in TBA JSON cannot reach Object.prototype.
    const result: ParsedComponents = Object.create(null) as ParsedComponents;
    for (const [canonical, tbaKeys] of Object.entries(OWN_FIELD_COMPONENT_MAP)) {
      let sum = 0;
      for (const tbaKey of tbaKeys) sum += own[tbaKey];
      result[canonical] = sum;
    }

    // Fouls committed by this alliance = points the opponent received.
    result[FOULS_COMMITTED_COMPONENT] = opponent.foulPoints;

    return result;
  },
};
