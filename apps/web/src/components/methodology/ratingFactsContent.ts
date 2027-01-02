/**
 * Text for `/methodology/opr` and `/methodology/epa`, the two short rating
 * pages. Each is a lead, a facts table and a way on to the accuracy numbers.
 *
 * Voice: no dash characters, flat third person, one plain sentence per fact.
 * No accuracy figure is typed here: the pages link to the accuracy page.
 *
 * Facts come from the headers of `packages/core/algorithms/opr.ts`, `epa.ts`
 * and `carryover.ts`, and from `RANKING_POINT_SOURCES` in
 * `packages/wire/sigmaScore.ts`.
 */

export interface RatingFact {
  readonly label: string;
  readonly fact: string;
}

export interface RatingPageLink {
  readonly to: "/methodology/compare" | "/methodology/epa-vs-statbotics" | "/methodology/spr";
  readonly label: string;
}

export interface RatingFactsContent {
  readonly lead: string;
  readonly facts: readonly RatingFact[];
  /** Where the rating sits next to SPR. */
  readonly role: string;
  readonly links: readonly RatingPageLink[];
}

const ACCURACY_LINK: RatingPageLink = { to: "/methodology/compare", label: "See accuracy season by season" };
const SPR_LINK: RatingPageLink = { to: "/methodology/spr", label: "What is SPR?" };

export const OPR_PAGE_TITLE = "What is OPR?";

export const OPR_CONTENT: RatingFactsContent = {
  lead: "OPR (Offensive Power Rating) is the classic FRC rating. SigmaScout works it out the way The Blue Alliance does.",
  facts: [
    { label: "What it measures", fact: "The points a team adds to its alliance's score in a match." },
    { label: "What data it uses", fact: "Alliance scores from the qualification matches of one event. Playoff matches are left out." },
    { label: "How it is worked out", fact: "Least squares. It finds the team ratings that best fit every alliance score at the event." },
    { label: "When it updates", fact: "After every qualification match. It starts again at each event, and a team that has not played there yet counts as 0." },
    { label: "What it does not do", fact: "It shows no ±. It gives no bonus point chances. It carries nothing from one event or season to the next." },
  ],
  role: "SPR is the site's main rating. OPR is published for comparison.",
  links: [ACCURACY_LINK, SPR_LINK],
};

export const EPA_PAGE_TITLE = "What is EPA?";

export const EPA_CONTENT: RatingFactsContent = {
  lead: "EPA (Expected Points Added) is the rating Statbotics publishes. SigmaScout rebuilds it from the Statbotics code so the two can be compared.",
  facts: [
    { label: "What it measures", fact: "The points a team adds to its alliance's score in a match, split into Auto, Teleop and Endgame." },
    { label: "What data it uses", fact: "Every match, with the score sheet's breakdown. A playoff match counts one third as much." },
    { label: "How it is worked out", fact: "After each match, the gap between the real and predicted score is shared among the alliance's robots." },
    { label: "When it updates", fact: "After every match. A new season starts from the team's last two seasons." },
    { label: "What it does not do", fact: "It shows no ± on this site. It does not match the Statbotics numbers exactly, because a few steps differ." },
  ],
  role: "SPR is the site's main rating. EPA is published for comparison.",
  links: [ACCURACY_LINK, { to: "/methodology/epa-vs-statbotics", label: "SigmaScout EPA vs Statbotics EPA" }],
};
