/**
 * Text for `/methodology/spr`, "What is SPR?".
 *
 * Voice: no dash characters, flat short sentences.
 *
 * Rank weights are computed from `SPR_PARAMS` as `spr.ts` does, never typed.
 * "7 in 10" is the measured walk forward coverage of the alliance band, 2024 to
 * 2026. Never show the internal algorithm id.
 */
import { SPR_PARAMS } from "../../../../../packages/core/algorithms/spr.js";
import type { Bar } from "./methodologyGraphics.js";

const RANK_WEIGHT_BASE = [1, SPR_PARAMS.w2, SPR_PARAMS.w3];
const RANK_WEIGHT_SUM = RANK_WEIGHT_BASE.reduce((sum, weight) => sum + weight, 0);
const RANK_WEIGHT_NORM = RANK_WEIGHT_SUM > 0 ? 3 / RANK_WEIGHT_SUM : 1;
/** Weights for the strongest, middle and last robot. */
export const RANK_WEIGHTS = RANK_WEIGHT_BASE.map((weight) => weight * RANK_WEIGHT_NORM) as [number, number, number];

export const SPR_PAGE_TITLE = "What is SPR?";

export const SPR_LEAD =
  "SPR (Sigma Power Rating) is the rating SigmaScout uses to rank teams and predict matches. It estimates how many points a team adds to its alliance's score in a match.";

/** The weights as bars, strongest first. */
export const SPR_WEIGHT_CHART: { readonly caption: string; readonly max: number; readonly bars: readonly Bar[] } = {
  caption: "How many times each robot's SPR counts",
  max: 1.5,
  bars: ["Strongest robot", "Middle robot", "Last robot"].map((label, index) => ({
    label,
    value: RANK_WEIGHTS[index] ?? 0,
    display: (RANK_WEIGHTS[index] ?? 0).toFixed(2),
    lead: index === 0,
  })),
};

/** The one team the ± section talks about and draws. */
export const SPR_RANGE_EXAMPLE = { rating: 60, sigma: 8 };
export const SPR_RANGE_LABEL = `A band from ${SPR_RANGE_EXAMPLE.rating - SPR_RANGE_EXAMPLE.sigma} to ${SPR_RANGE_EXAMPLE.rating + SPR_RANGE_EXAMPLE.sigma} points with a line at ${SPR_RANGE_EXAMPLE.rating}`;

/** The match row drawing carries no numbers: it shows overlap, not a real match. */
export const SPR_MATCH_BANDS = {
  red: "Red",
  blue: "Blue",
  label: "A red band and a blue band that overlap for most of their length",
  caption: "Heavy overlap, a close match",
};

export const SPR_SECTION_IDS = [
  "what-the-number-is",
  "the-strongest-robot-counts-most",
  "the-plus-or-minus",
  "the-bars-on-a-match-row",
] as const;
export type SprSectionId = (typeof SPR_SECTION_IDS)[number];

export interface SprSection {
  readonly id: SprSectionId;
  readonly heading: string;
  readonly paragraphs: readonly string[];
}

export const SPR_SECTIONS: readonly SprSection[] = [
  {
    id: "what-the-number-is",
    heading: "What the number is",
    paragraphs: [
      "SPR is points per match. It is worked out from alliance results with foul points removed. Where the score sheet names one robot, such as a climb or leaving the start line, those points count for that robot alone.",
      "The order teams are picked in at alliance selection also counts. A team picked early moves up and a team picked late moves down before the playoffs start.",
    ],
  },
  {
    id: "the-strongest-robot-counts-most",
    heading: "The strongest robot counts most",
    paragraphs: [
      "Three SPRs do not add up to the alliance's predicted score the way three OPRs do. Each robot counts by its place within the alliance.",
    ],
  },
  {
    id: "the-plus-or-minus",
    heading: "The ± next to it",
    paragraphs: [
      `The second number is called Sigma. It is how much a team's contribution moves from match to match. A team shown as ${SPR_RANGE_EXAMPLE.rating} ± ${SPR_RANGE_EXAMPLE.sigma} lands within ${SPR_RANGE_EXAMPLE.sigma} points of its usual level in about two matches out of three.`,
    ],
  },
  {
    id: "the-bars-on-a-match-row",
    heading: "The bars on a match row",
    paragraphs: [
      "Each alliance's three Sigmas combine into one band around its predicted score. Across 2024 to 2026 the band held ~7 in 10 results. Heavy overlap between red and blue means a close match. The win probability is worked out separately.",
    ],
  },
];
