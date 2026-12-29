/**
 * Bonus ranking points drawn as dots. The table copies each season's
 * `BONUS_NAMES` from core, so the client does not bundle every rule module.
 * `bonusRp.test.ts` keeps them equal.
 */

import { predictionPercent } from "./predictionPercent.js";

export interface BonusRp {
    /** Core's `BONUS_NAMES` entry. */
  readonly key: string;
  readonly letter: string;
    /** For the accessible label and tooltip. */
  readonly label: string;
}

/** Keys and order must match core's `RP_RULE_MODULES`; update both together. */
export const BONUS_RP_BY_SEASON: Readonly<Record<number, readonly BonusRp[]>> = {
  2016: [
    { key: "breach", letter: "B", label: "Breach" },
    { key: "capture", letter: "C", label: "Capture" },
  ],
  2017: [
    { key: "kPa", letter: "K", label: "kPa" },
    { key: "rotor", letter: "R", label: "Rotor" },
  ],
  2018: [
    { key: "autoQuest", letter: "A", label: "Auto Quest" },
    { key: "faceTheBoss", letter: "B", label: "Face the Boss" },
  ],
  2019: [
    { key: "habDocking", letter: "H", label: "HAB Docking" },
    { key: "completeRocket", letter: "R", label: "Complete Rocket" },
  ],
  2020: [{ key: "shieldOperational", letter: "S", label: "Shield Operational" }],
  2022: [
    { key: "cargoBonus", letter: "C", label: "Cargo" },
    { key: "hangarBonus", letter: "H", label: "Hangar" },
  ],
  2023: [
    { key: "activationBonus", letter: "A", label: "Activation" },
    { key: "sustainabilityBonus", letter: "S", label: "Sustainability" },
  ],
  2024: [
    { key: "melodyBonus", letter: "M", label: "Melody" },
    { key: "ensembleBonus", letter: "E", label: "Ensemble" },
  ],
  2025: [
    { key: "autoBonus", letter: "A", label: "Auto" },
    { key: "coralBonus", letter: "C", label: "Coral" },
    { key: "bargeBonus", letter: "B", label: "Barge" },
  ],
  2026: [
    { key: "energized", letter: "E", label: "Energized" },
    { key: "supercharged", letter: "S", label: "Supercharged" },
    { key: "traversal", letter: "T", label: "Traversal" },
  ],
};

/** `[]` for a season with no RP rules, so no dots render. */
export function bonusRpForSeason(season: number): readonly BonusRp[] {
  return BONUS_RP_BY_SEASON[season] ?? [];
}

/** `unknown` is not `missed`: an RP total cannot say which bonus was earned. */
export type BonusRpState = "earned" | "missed" | "unknown";

/** `predicted` needs a finite probability, else `unknown`. */
export type BonusDotState = BonusRpState | "predicted";

/** Below a third is `unlikely`. */
export const BONUS_DOT_TOSSUP_MIN = 1 / 3;
/** Above two thirds is `likely`. */
export const BONUS_DOT_TOSSUP_MAX = 2 / 3;

/** See `theme.css`'s `.bonus-dot` rules for the look. */
export type BonusDotTier = "unlikely" | "tossup" | "likely";

/** Three tiers, not a partial fill, which reads alike at 40% and 60% on a small dot. Both ends of the toss up band count as toss up. */
export function bonusDotTier(probability: number | undefined): BonusDotTier | undefined {
  if (probability === undefined || !Number.isFinite(probability)) return undefined;
  if (probability < BONUS_DOT_TOSSUP_MIN) return "unlikely";
  if (probability > BONUS_DOT_TOSSUP_MAX) return "likely";
  return "tossup";
}

/** One state per bonus. Anything missing is `unknown`, never `missed`. */
export function bonusStatesFromFlags(flags: readonly boolean[] | null | undefined, count: number): BonusRpState[] {
  return Array.from({ length: count }, (_, index) => {
    if (flags === null || flags === undefined) return "unknown";
    const flag = flags[index];
    if (flag === undefined) return "unknown";
    return flag ? "earned" : "missed";
  });
}

/** One source for `title` and `aria-label`. */
export function bonusDotLabel(label: string, state: BonusDotState, kind: "predicted" | "actual", probability?: number): string {
  if (state === "unknown") {
    return `${label}: no data published`;
  }
  if (kind === "predicted" && probability !== undefined) {
    const percent = predictionPercent(probability);
    return `${label}: predicted ${percent}% likely`;
  }
  if (kind === "actual" && state === "earned") {
    return `${label}: earned`;
  }
  if (kind === "actual" && state === "missed") {
    return `${label}: not earned`;
  }
  return `${label}: predicted ${state}`;
}
