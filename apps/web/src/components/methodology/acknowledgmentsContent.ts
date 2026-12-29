/**
 * Text for `/methodology/acknowledgments`.
 *
 * Voice: third person, flat, one sentence per fact, no hyphens or dashes in the
 * copy. Every claim must be checkable. No claim that SigmaScout beats a project
 * it credits, no accuracy figures, and nothing about third party licences or
 * terms.
 */
export interface AcknowledgmentEntry {
  readonly id: string;
  readonly name: string;
  readonly href: string;
  readonly paragraphs: readonly string[];
}

export const ACKNOWLEDGMENTS_LEAD = "SigmaScout builds on the work of several FRC community projects.";

export const ACKNOWLEDGMENTS_ENTRIES: readonly AcknowledgmentEntry[] = [
  {
    id: "the-blue-alliance",
    name: "The Blue Alliance",
    href: "https://www.thebluealliance.com/",
    paragraphs: [
      "All match, event, team, ranking, award and district points data comes from The Blue Alliance API.",
    ],
  },
  {
    id: "statbotics",
    name: "Statbotics",
    href: "https://www.statbotics.io/",
    paragraphs: [
      "Statbotics set the standard for FRC match prediction. SigmaScout is heavily influenced by it.",
      "EPA is available in the algorithm picker. The SigmaScout version is an independent reimplementation on TBA data, so any difference from Statbotics is an error on this side. Statbotics' published accuracy is shown as a reference in the accuracy comparison.",
    ],
  },
  {
    id: "frc-locks",
    name: "FRC Locks",
    href: "https://frclocks.com/",
    paragraphs: [
      "The Districts page borrows the lock concept from FRC Locks. All numbers are computed independently. Calculations are based on TBA district points and the FIRST district points model.",
      "One of the two lock tests follows the argument set out in District Points Analysis: Mathematical Locks for Advancement, by Liatys and Papa. A team is locked when the points a district still has to hand out cannot lift enough rivals past it.",
    ],
  },
  {
    id: "first",
    name: "FIRST",
    href: "https://www.firstinspires.org/",
    paragraphs: [
      "FIRST runs the FIRST Robotics Competition and publishes the game manuals that define the ranking point and district point rules used here. SigmaScout is not affiliated with or endorsed by FIRST.",
    ],
  },
] as const;

/** The accuracy page link renders after this entry's paragraphs. */
export const ACKNOWLEDGMENTS_ACCURACY_LINK_ENTRY_ID = "statbotics";

export const ACKNOWLEDGMENTS_PACKAGES: readonly { readonly package: string; readonly label: string }[] = [
  { package: "react", label: "React" },
  { package: "vite", label: "Vite" },
  { package: "tailwindcss", label: "Tailwind CSS" },
  { package: "@tanstack/react-router", label: "TanStack Router" },
  { package: "@tanstack/react-query", label: "TanStack Query" },
  { package: "recharts", label: "Recharts" },
  { package: "zod", label: "Zod" },
] as const;

export const ACKNOWLEDGMENTS_BUILT_WITH_TITLE = "Built with";

export const ACKNOWLEDGMENTS_BUILT_WITH_HOSTING = "Hosted on Cloudflare.";
