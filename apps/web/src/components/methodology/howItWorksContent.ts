/**
 * The How it works example: one real match, 2026casnv_qm57, as SPR 11.0 called
 * it before it was played. A fixed record, so it does not move with later
 * ratings. If the test fails after a model change, reread it from the published
 * files.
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
    { number: 972, name: "Iron Claw", rating: 90.11, sigma: 30.02 },
    { number: 5499, name: "Bearium", rating: 34.34, sigma: 32.86 },
    { number: 2643, name: "Dark Matter", rating: 33.14, sigma: 14.02 },
  ],
  red: { predicted: 176.94, bandSd: 80.84, actual: 121 },
  blue: { predicted: 144.51, bandSd: 63.26, actual: 90 },
  redWinChance: 0.713,
} as const;

export const HOW_RED_WEIGHTED = HOW_EXAMPLE.redRobots.map((robot, index) => ({
  ...robot,
  weight: RANK_WEIGHTS[index] ?? 1,
  counted: robot.rating * (RANK_WEIGHTS[index] ?? 1),
}));

export const HOW_RED_WEIGHTED_SUM = HOW_RED_WEIGHTED.reduce((sum, robot) => sum + robot.counted, 0);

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
    note: "The prediction on the site was 177. Each rating is from that team's last match, and the season's point scale had moved a little by this one.",
  },
  range: {
    heading: "A score is a range, not a point",
    body: "The three ± values combine into one bar per alliance. About 7 in 10 real scores land inside their bar.",
    note: "The bars overlap a lot. That is what a close match looks like.",
  },
  call: {
    heading: "Then the call is made, and checked",
    body: "Before the match SigmaScout gave Red a 71% chance. Every call is made before the match is played and checked after.",
    note: "Both rings sit inside their bars.",
  },
} as const;

export const HOW_ACCURACY_HEADING = "How often is it right?";
export const HOW_ACCURACY_LINK = "See accuracy season by season";
export const HOW_DEEPER_HEADING = "Go deeper";
