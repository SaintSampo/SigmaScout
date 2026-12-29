/**
 * 2026 component map. Alliance fields only: the match between `RobotN` fields and the teams array
 * is unverified. Most scoring is inside the nested `hubScore` object. Roll-ups are never read,
 * since they would double count: the top level `total*Points` and `hubScore.teleopPoints`.
 */
import { z } from "zod";
import type { ParsedComponents, SeasonComponentMap } from "./constants.js";
import { ADJUST_COMPONENT, ADJUST_POINTS_SCHEMA, FOULS_COMMITTED_COMPONENT } from "./constants.js";

/** Only the fields this map reads, including `hubScore`'s point fields. Zod strips the rest. */
const HubScoreSchema = z.object({
  transitionPoints: z.number().finite(),
  shift1Points: z.number().finite(),
  shift2Points: z.number().finite(),
  shift3Points: z.number().finite(),
  shift4Points: z.number().finite(),
  endgamePoints: z.number().finite(),
  autoPoints: z.number().finite(),
});

const SideBreakdownSchema = z.object({
  autoTowerPoints: z.number().finite(),
  endGameTowerPoints: z.number().finite(),
  hubScore: HubScoreSchema,
  adjustPoints: ADJUST_POINTS_SCHEMA,
  /** Points this alliance RECEIVED from the opponent's fouls, not points it committed. */
  foulPoints: z.number().finite(),
});

const Breakdown2026Schema = z.object({
  red: SideBreakdownSchema,
  blue: SideBreakdownSchema,
});

type Side2026 = z.infer<typeof SideBreakdownSchema>;

const OWN_FIELD_COMPONENT_MAP: Readonly<Record<string, (side: Side2026) => number>> = {
  autoTower: (side) => side.autoTowerPoints,
  endGameTower: (side) => side.endGameTowerPoints,
  hubAuto: (side) => side.hubScore.autoPoints,
  hubTransition: (side) => side.hubScore.transitionPoints,
  hubShift1: (side) => side.hubScore.shift1Points,
  hubShift2: (side) => side.hubScore.shift2Points,
  hubShift3: (side) => side.hubScore.shift3Points,
  hubShift4: (side) => side.hubScore.shift4Points,
  hubEndgame: (side) => side.hubScore.endgamePoints,
  [ADJUST_COMPONENT]: (side) => side.adjustPoints,
};

export const breakdown2026: SeasonComponentMap = {
  components: [...Object.keys(OWN_FIELD_COMPONENT_MAP), FOULS_COMMITTED_COMPONENT],

  // Raw counts, not points. 2026 has no `foulCount` or `techFoulCount` at all; do not add them.
  diagnosticKeys: ["majorFoulCount", "minorFoulCount"],

  parse(rawBreakdownJson: unknown, side: "red" | "blue"): ParsedComponents {
    const parsed = Breakdown2026Schema.parse(rawBreakdownJson);
    const own = parsed[side];
    const opponent = side === "red" ? parsed.blue : parsed.red;

    // Fixed allowlist on a null prototype: a `__proto__` key in TBA JSON cannot reach Object.prototype.
    const result: ParsedComponents = Object.create(null) as ParsedComponents;
    for (const [canonical, extract] of Object.entries(OWN_FIELD_COMPONENT_MAP)) {
      result[canonical] = extract(own);
    }

    // Fouls committed by this alliance = points the opponent received.
    result[FOULS_COMMITTED_COMPONENT] = opponent.foulPoints;

    return result;
  },
};
