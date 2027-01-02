/**
 * The How it works example: one real match, 2026casnv_qm57, as SPR 13.0 called it before it
 * was played. The page header links to the live match, so these numbers must be the published
 * ones. After an SPR version change run `npx tsx scripts/refreshHowItWorksExample.ts` and
 * paste what it prints.
 *
 * Copy: third person, short sentences, no hyphens or dashes.
 */
import { RANK_WEIGHTS } from "./sprContent.js";

export const HOW_PAGE_TITLE = "How SigmaScout works";

export const HOW_EXAMPLE = {
  matchKey: "2026casnv_qm57",
  season: 2026,
  matchName: "Qualification 57 at the Silicon Valley district event, March 2026",
  /** Strongest first, the order the weights are given out. */
  redRobots: [
    { number: 972, name: "Iron Claw", rating: 95.3, sigma: 29.61 },
    { number: 5499, name: "Bearium", rating: 35.11, sigma: 32.92 },
    { number: 2643, name: "Dark Matter", rating: 32.92, sigma: 13.69 },
  ],
  red: { predicted: 188.09, bandSd: 80.3, actual: 121 },
  blue: { predicted: 147.58, bandSd: 53.83, actual: 90 },
  redWinChance: 0.7607,
} as const;

export const HOW_RED_WEIGHTED = HOW_EXAMPLE.redRobots.map((robot, index) => ({
  ...robot,
  weight: RANK_WEIGHTS[index] ?? 1,
  counted: robot.rating * (RANK_WEIGHTS[index] ?? 1),
}));

export const HOW_RED_WEIGHTED_SUM = HOW_RED_WEIGHTED.reduce((sum, robot) => sum + robot.counted, 0);

/**
 * The step 2 table as whole numbers that add up. A rating is in the points of the day it was
 * last updated, and the prediction is in the points of this match, so the last row is the
 * difference between the two. It is computed from the rounded rows, never typed.
 */
export const HOW_RED_ROWS = HOW_RED_WEIGHTED.map((robot) => ({ ...robot, shown: Math.round(robot.counted) }));
export const HOW_RED_TOTAL = Math.round(HOW_EXAMPLE.red.predicted);
export const HOW_RED_SEASON_SHIFT = HOW_RED_TOTAL - HOW_RED_ROWS.reduce((sum, robot) => sum + robot.shown, 0);

const insideBar = (side: { predicted: number; bandSd: number; actual: number }): boolean => Math.abs(side.actual - side.predicted) <= side.bandSd;
/** Which rings landed inside their bars, said as it happened. */
export const HOW_RINGS_NOTE =
  insideBar(HOW_EXAMPLE.red) && insideBar(HOW_EXAMPLE.blue)
    ? "Both rings sit inside their bars."
    : insideBar(HOW_EXAMPLE.red)
      ? "Red's ring sits inside its bar. Blue's landed just outside. About 3 in 10 do."
      : insideBar(HOW_EXAMPLE.blue)
        ? "Blue's ring sits inside its bar. Red's landed just outside. About 3 in 10 do."
        : "Both rings landed outside their bars. That happens, but not often.";

export const HOW_LEAD = "One real match, start to finish.";

export const HOW_STEPS = {
  rating: {
    heading: "Every robot has a rating",
    body: "The rating is how many points a robot adds to its alliance in a match. The ± is how much that moves from match to match.",
    note: "Bearium and Dark Matter have nearly the same rating. Bearium's bar is much wider, so it is the less steady robot.",
  },
  score: {
    heading: "Three robots make one score",
    body: "Ratings do not simply add up. The strongest robot on an alliance counts for more.",
    shiftLabel: "Scores across the season had moved since these ratings were set",
    totalLabel: "Together, for Red",
    note: "That total is the prediction the site showed before the match.",
  },
  range: {
    heading: "A score is a range, not a point",
    body: "The three ± values combine into one bar per alliance. About 7 in 10 real scores land inside their bar.",
    note: "The bars overlap a lot. That is what a close match looks like.",
  },
  call: {
    heading: "Then the call is made, and checked",
    body: `Before the match SigmaScout gave Red a ${Math.round(HOW_EXAMPLE.redWinChance * 100)}% chance. Every call is made before the match is played and checked after.`,
    note: HOW_RINGS_NOTE,
  },
} as const;

export const HOW_ACCURACY_HEADING = "How often is it right?";
export const HOW_ACCURACY_LINK = "See accuracy season by season";
export const HOW_DEEPER_HEADING = "Go deeper";
