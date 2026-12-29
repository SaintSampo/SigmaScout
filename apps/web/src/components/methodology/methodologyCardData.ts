/**
 * The `/methodology` hub cards. Not named `methodologyCards.ts`: on Windows that
 * collides with `MethodologyCards.tsx`, which differs only by case.
 */
export interface MethodologyCardDescriptor {
  readonly to:
    | "/methodology/spr"
    | "/methodology/epa-vs-statbotics"
    | "/methodology/compare"
    | "/methodology/awards"
    | "/methodology/district-points"
    | "/methodology/alliance-picks"
    | "/methodology/acknowledgments";
  readonly title: string;
  readonly blurb: string;
  readonly testId: string;
}

/**
 * Order matters: `MethodologyCards.tsx` destructures this array by position, so
 * change both together.
 */
export const METHODOLOGY_CARDS: readonly MethodologyCardDescriptor[] = [
  {
    to: "/methodology/spr",
    title: "What is SPR?",
    blurb: "The rating SigmaScout uses to rank teams, the ± next to it, and the bars on a match row.",
    testId: "methodology-card-spr",
  },
  {
    to: "/methodology/epa-vs-statbotics",
    title: "SigmaScout EPA vs Statbotics EPA",
    blurb: "Both sites publish a rating called EPA. See where the two numbers come apart, and by how much.",
    testId: "methodology-card-epa-vs-statbotics",
  },
  {
    to: "/methodology/compare",
    title: "Algorithm accuracy",
    blurb: "How SPR's predictions score against OPR and EPA, season by season.",
    testId: "methodology-card-compare",
  },
  {
    to: "/methodology/awards",
    title: "Predicting awards",
    blurb: "Can awards be predicted before an event? What worked and what did not.",
    testId: "methodology-card-awards",
  },
  {
    to: "/methodology/district-points",
    title: "Predicting district points",
    blurb: "How the District Locks ledger scores each category, and how closely it matches the real draft.",
    testId: "methodology-card-district-points",
  },
  {
    to: "/methodology/alliance-picks",
    title: "Predicting alliance picks",
    blurb: "How the Locks simulation makes each alliance pick, and how that scores against real drafts.",
    testId: "methodology-card-alliance-picks",
  },
  {
    to: "/methodology/acknowledgments",
    title: "Acknowledgments",
    blurb: "The projects and data SigmaScout is built on: The Blue Alliance, Statbotics, and more.",
    testId: "methodology-card-acknowledgments",
  },
] as const;
