/**
 * Impact and Rookie All Star award types and points, and the fold that keeps two
 * awards from ever being a predicted outcome. `hypotheticalDcmp.ts` (in the
 * Worker) imports the point constants. Nothing here feeds `locks.ts`.
 */

import { AWARD_POINT_SUPPORT } from "./awardBaseRates.js";

/** TBA's award type for the Impact award (Chairman's Award before 2022). */
export const IMPACT_AWARD_TYPE = 0;

/** TBA's award type for the Rookie All Star award. */
export const ROOKIE_ALL_STAR_AWARD_TYPE = 10;

/** District points, matching `DISTRICT_POINT_AWARD_VALUES`. */
export const IMPACT_AWARD_POINTS = 10;
export const ROOKIE_ALL_STAR_AWARD_POINTS = 8;

/**
 * Stacked support values and the single award each folds onto. Rule: two awards
 * are never a predicted possibility. Stacks do happen, so folding lowers the
 * mean very slightly; that is accepted. 13 is Rookie All Star plus a judged
 * award; 15 and above is Impact plus more.
 */
const STACKED_AWARD_FOLD: readonly { readonly from: number; readonly to: number }[] = [
  { from: 13, to: ROOKIE_ALL_STAR_AWARD_POINTS },
  { from: 15, to: IMPACT_AWARD_POINTS },
];

/** The highest point value a single award is worth. Nothing this module folds ever lands above it. */
export const SINGLE_AWARD_POINT_CEILING = IMPACT_AWARD_POINTS;

/**
 * One award point value with any stack folded onto its highest single award.
 * Also works on a composed sum of awards.
 */
export function foldStackedAwardPoints(points: number): number {
  // Table first: 13 folds to 8, and a clamp first would turn it into Impact.
  const entry = STACKED_AWARD_FOLD.find((candidate) => candidate.from === points);
  if (entry !== undefined) return entry.to;
  return points >= IMPACT_AWARD_POINTS ? IMPACT_AWARD_POINTS : points;
}

/**
 * A pmf over `AWARD_POINT_SUPPORT` with stacked bins' mass moved onto their
 * single award. Same length, still sums to one, folded bins exactly zero.
 */
export function foldStackedAwardPmf(pmf: readonly number[]): readonly number[] {
  const folded = AWARD_POINT_SUPPORT.map((_, index) => pmf[index] ?? 0);
  for (let index = 0; index < AWARD_POINT_SUPPORT.length; index++) {
    const points = AWARD_POINT_SUPPORT[index]!;
    const target = foldStackedAwardPoints(points);
    if (target === points) continue;
    const targetIndex = AWARD_POINT_SUPPORT.indexOf(target);
    // Refuse rather than drop mass.
    if (targetIndex === -1) {
      throw new Error(
        `foldStackedAwardPmf: the fold target ${String(target)} for ${String(points)} points is absent from AWARD_POINT_SUPPORT — refusing to drop mass`
      );
    }
    folded[targetIndex] = folded[targetIndex]! + folded[index]!;
    folded[index] = 0;
  }
  return folded;
}
