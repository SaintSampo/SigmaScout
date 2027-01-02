/**
 * Text for `/methodology/reading`, "Reading the site": one card per thing a
 * reader sees on a page and may not understand.
 *
 * Voice: no dash characters, flat third person, one plain sentence per fact.
 *
 * Every claim is a fact of the code, named beside it. Change the code and the
 * sentence together. The card ids are URL hashes other pages link to
 * (`ExplainLink`), so never rename one.
 */
import { TIER_BANDS } from "@/lib/tiers";
import { BONUS_DOT_TOSSUP_MAX, BONUS_DOT_TOSSUP_MIN } from "@/lib/bonusRp";
import { MAX_PREDICTION_PERCENT } from "@/lib/predictionPercent";
import { SIMULATION_DRAWS } from "../../../../../packages/client/simulation/simulationInputs.js";
import { RANK_TABLE_CAPTION } from "../event/RankDistributionTable.js";
import { DISTRICT_LEDGER_CUTOFF_WARNING, DISTRICT_LEDGER_STATUS_LABELS } from "../districts/districtLedgerCopy.js";

export const READING_PAGE_TITLE = "Reading the site";

export const READING_LEAD = "What each number, colour and mark on a page means.";

export const READING_CARD_IDS = ["rating", "tiers", "match-row", "the-call", "bonus-points", "official-rating", "rank-simulation", "locks-status"] as const;
export type ReadingCardId = (typeof READING_CARD_IDS)[number];

export interface ReadingRow {
  readonly term: string;
  readonly meaning: string;
}

export interface ReadingCard {
  readonly id: ReadingCardId;
  readonly title: string;
  /** Term and meaning pairs, for marks that come in a set. */
  readonly rows?: readonly ReadingRow[];
  readonly sentences: readonly string[];
}

/** The rating the first card draws and talks about. */
export const READING_RATING_EXAMPLE = { rating: 64, sigma: 9 };

/** The match the match row card draws. Not a real match: it shows the marks. */
export const READING_MATCH_EXAMPLE = {
  axisMax: 200,
  red: { predicted: 112, sd: 34, actual: 131 },
  blue: { predicted: 96, sd: 28, actual: 88 },
  label: "A red bar and a blue bar that overlap, each with a line and a ring",
};

/** The call the fourth card prints, as a match row prints it. */
export const READING_CALL_EXAMPLE = { said: "We said", side: "Blue", percent: 71 };

/** The season whose bonus letters the circles card draws, and the chances behind its three shades. */
export const READING_BONUS_EXAMPLE = {
  season: 2026,
  afterLabel: "After the match",
  beforeLabel: "Before the match",
  earned: ["earned", "missed", "earned"] as const,
  chances: [0.8, 0.5, 0.1],
};

/** The rank bars the simulation card draws: runs at each rank for one team in a field of 12. */
export const READING_RANK_EXAMPLE = {
  teamCount: 12,
  histogram: [0, 40, 210, 380, 240, 90, 30, 10, 0, 0, 0, 0],
  p10: 2.9,
  p90: 5.6,
  median: 4.1,
  label: "Bars that peak at rank 4, a shaded part from about rank 3 to rank 6, and a line near rank 4",
};

export const READING_OFFICIAL_LABEL = "Rating after last official match";

function share(tier: string): number {
  const band = TIER_BANDS.find((entry) => entry.tier === tier);
  return band === undefined ? 0 : band.max - band.min;
}

function topShare(tier: string): number {
  const band = TIER_BANDS.find((entry) => entry.tier === tier);
  return band === undefined ? 0 : 100 - band.min;
}

/** Best first. `key` is the words the site's own colour key prints. */
export const READING_TIER_ROWS: readonly { readonly tier: "legendary" | "epic" | "rare" | "common"; readonly name: string; readonly key: string; readonly share: string }[] = [
  { tier: "legendary", name: "Legendary", key: `Top ${topShare("legendary")}%`, share: `The best ${share("legendary")}% of teams` },
  { tier: "epic", name: "Epic", key: `Top ${topShare("epic")}%`, share: `The next ${share("epic")}%` },
  { tier: "rare", name: "Rare", key: `Top ${topShare("rare")}%`, share: `The next ${share("rare")}%` },
  { tier: "common", name: "Common", key: "Plain outline", share: `The other ${share("common")}%` },
];

const STATUS = DISTRICT_LEDGER_STATUS_LABELS;

/** The four statuses in ledger order, with the ledger status each chip is drawn as. */
export const READING_LOCKS_ROWS: readonly (ReadingRow & { readonly chip: "locked" | "inRange" | "outOfRange" | "lockedOut" })[] = [
  { chip: "locked", term: STATUS.locked, meaning: "In, whatever happens." },
  { chip: "inRange", term: STATUS.inRange, meaning: "The predicted total is at or above the predicted cutoff." },
  { chip: "outOfRange", term: STATUS.outOfRange, meaning: "The predicted total is below the predicted cutoff." },
  { chip: "lockedOut", term: STATUS.lockedOut, meaning: "Out on points. The team can still get in if teams ahead of it decline." },
];

/** Each look a circle can have. `dot` is the `.bonus-dot` modifier that draws it. */
export const READING_BONUS_ROWS: readonly (ReadingRow & { readonly dot: string })[] = [
  { dot: "bonus-dot--earned", term: "Filled circle", meaning: "After a match: earned. Before a match: likely." },
  { dot: "bonus-dot--missed", term: "Small dot", meaning: "After a match: not earned." },
  { dot: "bonus-dot--predicted bonus-dot--tier-tossup", term: "Striped circle", meaning: "Before a match: could go either way." },
  { dot: "bonus-dot--predicted bonus-dot--tier-unlikely", term: "Empty circle", meaning: "Before a match: unlikely." },
  { dot: "bonus-dot--unknown", term: "Dashed grey circle", meaning: "No data published." },
];

/** The three marks beside a call, in the order the card draws them. */
export const READING_CALL_ROWS: readonly ReadingRow[] = [
  { term: "Tick", meaning: "The alliance that was picked won." },
  { term: "Cross", meaning: "It did not win. A tie counts as a cross." },
  { term: "Grey dash", meaning: "No robot in the match had played before, so the call is not scored." },
];

function oneIn(fraction: number): string {
  return `${Math.round(fraction * 3)} in 3`;
}

export const READING_CARDS: readonly ReadingCard[] = [
  {
    id: "rating",
    title: "A rating with a ±",
    sentences: [
      "The first number is the rating. It is how many points the team adds to its alliance in a match.",
      `The ± is how much that moves from match to match. A team shown as ${READING_RATING_EXAMPLE.rating} ± ${READING_RATING_EXAMPLE.sigma} lands within ${READING_RATING_EXAMPLE.sigma} points of its usual level in about two matches out of three.`,
      "Only SPR shows a ±. OPR and EPA show the rating alone.",
    ],
  },
  {
    id: "tiers",
    title: "The colours on a number",
    sentences: [
      "Colour shows where a number ranks among every team in the season.",
      "Each number is ranked on its own. A team can be amber on one number and plain on another.",
    ],
  },
  {
    id: "match-row",
    title: "The bars on a match row",
    rows: [
      { term: "Soft bar", meaning: "Where the score was expected to land. About 7 in 10 real scores land inside." },
      { term: "Line", meaning: "The predicted score." },
      { term: "Ring", meaning: "The real score." },
    ],
    sentences: [
      "Bars that overlap a lot mean a close match.",
      "The overlap is not the win chance. The win chance is worked out separately.",
      "The soft bar shows under SPR only.",
    ],
  },
  {
    id: "the-call",
    title: "We said Blue 71%",
    sentences: [
      "This is the call made before the match: the alliance picked to win, and its chance.",
      `A call never reads above ${MAX_PREDICTION_PERCENT}%. No chance on the site reads 100%.`,
      "A match still to play reads We say.",
    ],
  },
  {
    id: "bonus-points",
    title: "The bonus point circles",
    sentences: [
      "Each circle is one bonus ranking point. The letter is the first letter of its name.",
      `Likely is a chance over ${oneIn(BONUS_DOT_TOSSUP_MAX)}. Unlikely is a chance under ${oneIn(BONUS_DOT_TOSSUP_MIN)}.`,
      "Only qualification matches have bonus points. OPR shows no bonus chances.",
    ],
  },
  {
    id: "official-rating",
    title: "Rating after last official match",
    sentences: [
      "The big rating on a team page is the rating after the team's last match at an official event.",
      "Offseason and preseason events do not move it. The Teams list shows the same number.",
      "Matches at those events still get a prediction.",
    ],
  },
  {
    id: "rank-simulation",
    title: "The rank bars on the Simulation tab",
    sentences: [
      `The simulation plays the qualification matches from the chosen start ${SIMULATION_DRAWS.toLocaleString("en-US")} times and ranks the teams each time.`,
      RANK_TABLE_CAPTION,
      "Every row shares one rank scale, with rank 1 on the left.",
    ],
  },
  {
    id: "locks-status",
    title: "The Locks statuses",
    sentences: [
      DISTRICT_LEDGER_CUTOFF_WARNING,
      "The predicted cutoff is a range, not one total. 8 of 10 runs land in it.",
      "In range and Out of range are predictions. Both can change as events are played.",
    ],
  },
];
