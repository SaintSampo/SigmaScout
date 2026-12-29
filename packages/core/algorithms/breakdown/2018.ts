/**
 * 2018 (FIRST POWER UP) component map.
 *
 * Scale and Switch are separate components: the Scale is one shared element
 * (zero sum between alliances), each Switch is the alliance's own. Auto
 * ownership is 2 points a second, teleop 1, and a Boost second adds 1.
 *
 * Never read the Force second fields: they are already inside the ownership
 * seconds. Never read TBA's two fused ownership fields: they would still
 * reconcile, so only the source scan in `reconciliation.test.ts` catches it.
 *
 * A few sides miss TBA's total by TBA's own arithmetic (named tolerance in
 * `reconciliation.test.ts`).
 */
import { z } from "zod";
import type { ParsedComponents, SeasonComponentMap } from "./constants.js";
import { ADJUST_COMPONENT, ADJUST_POINTS_SCHEMA, FOULS_COMMITTED_COMPONENT } from "./constants.js";

/** Only the fields this map reads. Zod strips the rest; never `.passthrough()`. */
const SideBreakdownSchema = z.object({
  autoRunPoints: z.number().finite(),
  autoSwitchOwnershipSec: z.number().finite(),
  autoScaleOwnershipSec: z.number().finite(),
  teleopSwitchOwnershipSec: z.number().finite(),
  teleopScaleOwnershipSec: z.number().finite(),
  teleopSwitchBoostSec: z.number().finite(),
  teleopScaleBoostSec: z.number().finite(),
  vaultPoints: z.number().finite(),
  endgamePoints: z.number().finite(),
  adjustPoints: ADJUST_POINTS_SCHEMA,
  /** Points this alliance RECEIVED from the opponent's fouls, not points it committed. */
  foulPoints: z.number().finite(),
});

const Breakdown2018Schema = z.object({
  red: SideBreakdownSchema,
  blue: SideBreakdownSchema,
});

type Side2018 = z.infer<typeof SideBreakdownSchema>;

/** Functions, not key names, because the Scale and Switch split needs arithmetic. */
const OWN_FIELD_COMPONENT_MAP: Readonly<Record<string, (side: Side2018) => number>> = {
  autoRun: (side) => side.autoRunPoints,
  autoSwitchOwnership: (side) => 2 * side.autoSwitchOwnershipSec,
  autoScaleOwnership: (side) => 2 * side.autoScaleOwnershipSec,
  teleopSwitchOwnership: (side) => side.teleopSwitchOwnershipSec + side.teleopSwitchBoostSec,
  teleopScaleOwnership: (side) => side.teleopScaleOwnershipSec + side.teleopScaleBoostSec,
  vault: (side) => side.vaultPoints,
  endgame: (side) => side.endgamePoints,
  [ADJUST_COMPONENT]: (side) => side.adjustPoints,
};

export const breakdown2018: SeasonComponentMap = {
  components: [...Object.keys(OWN_FIELD_COMPONENT_MAP), FOULS_COMMITTED_COMPONENT],

  // Raw counts are not points and are never components.
  diagnosticKeys: ["foulCount", "techFoulCount"],

  parse(rawBreakdownJson: unknown, side: "red" | "blue"): ParsedComponents {
    const parsed = Breakdown2018Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const opponent = side === "red" ? parsed.blue : parsed.red;

    // A fixed allowlist onto a null prototype: a `__proto__` key in TBA JSON cannot reach `Object.prototype`.
    const result: ParsedComponents = Object.create(null) as ParsedComponents;
    for (const [canonical, extract] of Object.entries(OWN_FIELD_COMPONENT_MAP)) {
      result[canonical] = extract(own);
    }

    // Our fouls committed are the opponent's foulPoints.
    result[FOULS_COMMITTED_COMPONENT] = opponent.foulPoints;

    return result;
  },
};
