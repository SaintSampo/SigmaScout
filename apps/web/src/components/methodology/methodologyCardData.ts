/**
 * The `/methodology` hub links, in three groups by reader. Not named
 * `methodologyCards.ts`: on Windows that collides with `MethodologyCards.tsx`,
 * which differs only by case.
 */
export type MethodologyGroupId = "reading" | "ratings" | "checks";

export interface MethodologyGroup {
  readonly id: MethodologyGroupId;
  readonly heading: string;
  /** One line saying who the group is for. */
  readonly blurb: string;
}

/** In display order. */
export const METHODOLOGY_GROUPS: readonly MethodologyGroup[] = [
  { id: "reading", heading: "Reading the site", blurb: "What the numbers, colours and marks on a page mean." },
  { id: "ratings", heading: "The ratings", blurb: "The three ratings the site publishes." },
  { id: "checks", heading: "How we check it", blurb: "For mentors: how each prediction scored against real results." },
];

export interface MethodologyCardDescriptor {
  readonly to:
    | "/methodology/reading"
    | "/methodology/spr"
    | "/methodology/opr"
    | "/methodology/epa"
    | "/methodology/compare"
    | "/methodology/epa-vs-statbotics"
    | "/methodology/awards"
    | "/methodology/district-points"
    | "/methodology/alliance-picks"
    | "/methodology/acknowledgments";
  /** Absent for the one quiet link under the groups. */
  readonly group?: MethodologyGroupId;
  readonly title: string;
  readonly blurb: string;
  readonly testId: string;
}

/** Display order within each group. A card with no group renders last, on its own. */
export const METHODOLOGY_CARDS: readonly MethodologyCardDescriptor[] = [
  {
    to: "/methodology/reading",
    group: "reading",
    title: "Reading the site",
    blurb: "The ±, the colours, the bars on a match row, the bonus circles and the Locks statuses.",
    testId: "methodology-card-reading",
  },
  {
    to: "/methodology/spr",
    group: "ratings",
    title: "What is SPR?",
    blurb: "The rating SigmaScout uses to rank teams, the ± next to it, and the bars on a match row.",
    testId: "methodology-card-spr",
  },
  {
    to: "/methodology/opr",
    group: "ratings",
    title: "What is OPR?",
    blurb: "The classic rating from The Blue Alliance, worked out one event at a time.",
    testId: "methodology-card-opr",
  },
  {
    to: "/methodology/epa",
    group: "ratings",
    title: "What is EPA?",
    blurb: "The rating from Statbotics, rebuilt here so it can be compared.",
    testId: "methodology-card-epa",
  },
  {
    to: "/methodology/compare",
    group: "checks",
    title: "Algorithm accuracy",
    blurb: "How SPR's predictions score against OPR and EPA, season by season.",
    testId: "methodology-card-compare",
  },
  {
    to: "/methodology/epa-vs-statbotics",
    group: "checks",
    title: "SigmaScout EPA vs Statbotics EPA",
    blurb: "Both sites publish a rating called EPA. See where the two numbers come apart, and by how much.",
    testId: "methodology-card-epa-vs-statbotics",
  },
  {
    to: "/methodology/awards",
    group: "checks",
    title: "Predicting awards",
    blurb: "Can awards be predicted before an event? What worked and what did not.",
    testId: "methodology-card-awards",
  },
  {
    to: "/methodology/district-points",
    group: "checks",
    title: "Predicting district points",
    blurb: "How the District Locks ledger scores each category, and how closely it matches the real draft.",
    testId: "methodology-card-district-points",
  },
  {
    to: "/methodology/alliance-picks",
    group: "checks",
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
];
