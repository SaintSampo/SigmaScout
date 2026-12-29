/**
 * The named outcomes of the Playoffs, Awards and Alliance selection cells, built
 * from the same runs as the cell's chance. A list rather than a histogram: each
 * category pays one of a few named values, and a captain and a first pick can
 * earn the same points, so only the route counts separate them. Pure module: no
 * strings or formatting.
 */
import { BRACKET_REGISTERED_SEASONS, playoffPoints } from "../../../../../packages/core/districts/bracket.js";
import { AWARD_POINT_SUPPORT } from "../../../../../packages/core/districts/awardBaseRates.js";
import {
  IMPACT_AWARD_POINTS,
  ROOKIE_ALL_STAR_AWARD_POINTS,
} from "../../../../../packages/core/districts/awardOrderingTables.js";
import { ENGINEERING_INSPIRATION_AWARD_POINTS } from "../../../../../packages/core/districts/hypotheticalDcmp.js";
import { districtTierWeight } from "../../../../../packages/core/districts/qualPoints.js";
import type { DistrictTier } from "../../../../../packages/core/districts/pointModel.js";
import type {
  DistrictLedgerCell,
  DistrictPlayoffMilestone,
  DistrictPointDistribution,
  DistrictSelectionRouteView,
} from "./districtLedgerRows.js";

/** Outcome ids. */
export type DistrictPlayoffOutcomeId = "winner" | "finalist" | "third" | "fourth" | "none" | "notPicked";
export type DistrictAwardOutcomeId = "impact" | "rookieAllStar" | "engineeringInspiration" | "judged" | "none";

/** One outcome row. `chance` is in `[0, 1]`; rows run in descending points. */
export interface DistrictOutcomeRow<Id extends string> {
  readonly id: Id;
  readonly points: number;
  readonly chance: number;
}

/** The mass at exactly `points` over the denominator. A value past the array is 0. */
function chanceAt(distribution: DistrictPointDistribution, points: number): number {
  const index = Math.round(points);
  if (index < 0 || index >= distribution.counts.length) return 0;
  return (distribution.counts[index] ?? 0) / distribution.denominator;
}

/** Each playoff outcome's placement, so points come from `playoffPoints`. */
const PLAYOFF_OUTCOME_PLACEMENTS: readonly { readonly id: DistrictPlayoffOutcomeId; readonly placement: number }[] = [
  { id: "winner", placement: 1 },
  { id: "finalist", placement: 2 },
  { id: "third", placement: 3 },
  { id: "fourth", placement: 4 },
  // Fifth to eighth all pay nothing; fifth stands for the group.
  { id: "none", placement: 5 },
];

/**
 * The Playoffs cell's outcome rows. A secured top four finish (`milestone`)
 * removes the zero rows; a place in the final removes third and fourth too.
 * Zero chance rows that are not ruled out stay.
 *
 * With `selection`, the zero mass splits into `none` (picked, out fifth to
 * eighth) and `notPicked`. The split is exact because only alliance members are
 * paid playoff points while the cell is open. The `min` clamp keeps the rows
 * summing to the distribution's mass.
 */
export function districtPlayoffOutcomes(
  season: number,
  tier: DistrictTier,
  distribution: DistrictPointDistribution,
  milestone: DistrictPlayoffMilestone | undefined,
  selection?: DistrictSelectionRouteView
): readonly DistrictOutcomeRow<DistrictPlayoffOutcomeId>[] {
  const placed: DistrictOutcomeRow<DistrictPlayoffOutcomeId>[] = PLAYOFF_OUTCOME_PLACEMENTS.map((entry) => {
    const points = playoffPoints(season, tier, entry.placement);
    return { id: entry.id, points, chance: chanceAt(distribution, points) };
  });
  let rows = placed;
  if (selection !== undefined) {
    assertRouteDenominator("districtPlayoffOutcomes", selection);
    rows = placed.flatMap((row): DistrictOutcomeRow<DistrictPlayoffOutcomeId>[] => {
      if (row.id !== "none") return [row];
      const notPicked = Math.min(Math.max(0, selection.routes.notSelectedDraws / selection.denominator), row.chance);
      return [
        { ...row, chance: row.chance - notPicked },
        { id: "notPicked", points: row.points, chance: notPicked },
      ];
    });
  }
  if (milestone === undefined) return rows;
  const ruledOut: ReadonlySet<DistrictPlayoffOutcomeId> =
    milestone.kind === "winner"
      ? new Set<DistrictPlayoffOutcomeId>(["none", "notPicked", "third", "fourth"])
      : new Set<DistrictPlayoffOutcomeId>(["none", "notPicked"]);
  return rows.filter((row) => !ruledOut.has(row.id));
}

/** Base points of one judged award, before the tier weight. */
const ONE_JUDGED_AWARD_POINTS = AWARD_POINT_SUPPORT[1]!;

/**
 * The Awards cell's outcome rows. The 8 point value is Rookie All Star for a
 * rookie and Engineering Inspiration for a veteran, never both, so the mass is
 * counted once. With no published award profile, pass `isRookie` false.
 */
export function districtAwardOutcomes(
  season: number,
  tier: DistrictTier,
  distribution: DistrictPointDistribution,
  isRookie: boolean
): readonly DistrictOutcomeRow<DistrictAwardOutcomeId>[] {
  const weight = districtTierWeight(season, tier);
  const rows: DistrictOutcomeRow<DistrictAwardOutcomeId>[] = [
    { id: "impact", points: IMPACT_AWARD_POINTS * weight, chance: 0 },
    { id: "rookieAllStar", points: ROOKIE_ALL_STAR_AWARD_POINTS * weight, chance: 0 },
    { id: "engineeringInspiration", points: ENGINEERING_INSPIRATION_AWARD_POINTS * weight, chance: 0 },
    { id: "judged", points: ONE_JUDGED_AWARD_POINTS * weight, chance: 0 },
    { id: "none", points: 0, chance: 0 },
  ];
  return rows
    .filter((row) => (row.id === "rookieAllStar" ? isRookie : row.id === "engineeringInspiration" ? !isRookie : true))
    .map((row) => ({ ...row, chance: chanceAt(distribution, row.points) }));
}

/**
 * The categories that list outcomes rather than draw a histogram. Alliance
 * selection lists only when the run reported routes, so it is not named here.
 * The Champ tab's District points row sums events and never asks.
 */
export function districtCellRendersOutcomeList(cell: string): cell is "elim" | "award" {
  return cell === "elim" || cell === "award";
}

/**
 * The share of mass no row covers. Zero in normal use; a test asserts it. Each
 * distinct point value counts once, since `none` and `notPicked` share 0.
 */
export function districtOutcomeUnaccountedMass<Id extends string>(
  distribution: DistrictPointDistribution,
  rows: readonly DistrictOutcomeRow<Id>[]
): number {
  let total = 0;
  for (let i = 0; i < distribution.counts.length; i++) total += distribution.counts[i] ?? 0;
  const accounted = [...new Set(rows.map((row) => Math.round(row.points)))].reduce((sum, point) => sum + (distribution.counts[point] ?? 0), 0);
  return (total - accounted) / distribution.denominator;
}

/**
 * Routes onto or off an alliance. `backup` is TBA's fourth pick slot; a
 * simulated draft never produces it, but it is carried so rows account for
 * every draw.
 */
export type DistrictSelectionOutcomeId = "captain" | "firstPick" | "secondPick" | "backup" | "notSelected";

/** TBA's pick slot for each route, in render and points order. */
const SELECTION_ROUTE_SLOTS: readonly { readonly id: DistrictSelectionOutcomeId; readonly slot: number }[] = [
  { id: "captain", slot: 0 },
  { id: "firstPick", slot: 1 },
  { id: "secondPick", slot: 2 },
  { id: "backup", slot: 3 },
];

/**
 * One route: its share of runs and the points it paid. Where no run took it,
 * min and max are what the route can pay.
 */
export interface DistrictSelectionOutcomeRow {
  readonly id: DistrictSelectionOutcomeId;
  readonly chance: number;
  readonly minPoints: number;
  readonly maxPoints: number;
}

/** Refuses a bad denominator instead of printing `Infinity%`. */
export class InvalidRouteDenominatorError extends Error {
  constructor(where: string, denominator: number) {
    super(`${where}: the route denominator must be a positive finite number, got ${String(denominator)}`);
    this.name = "InvalidRouteDenominatorError";
  }
}

function assertRouteDenominator(where: string, view: DistrictSelectionRouteView): void {
  if (!Number.isFinite(view.denominator) || view.denominator <= 0) throw new InvalidRouteDenominatorError(where, view.denominator);
}

/**
 * The route the bold line names: captain against picked (first plus second
 * pick), a tie reading as picked. When both round to 0% it reads picked, so the
 * cell never names a route beside a zero.
 */
export interface DistrictSelectionHeadline {
  readonly id: "captain" | "picked";
  readonly chance: number;
}

export function districtSelectionHeadline(view: DistrictSelectionRouteView): DistrictSelectionHeadline {
  assertRouteDenominator("districtSelectionHeadline", view);
  const bySlot = view.routes.bySlot;
  const captain = (bySlot[0]?.draws ?? 0) / view.denominator;
  const picked = ((bySlot[1]?.draws ?? 0) + (bySlot[2]?.draws ?? 0)) / view.denominator;
  if (printsAsZeroPercent(captain) && printsAsZeroPercent(picked)) return { id: "picked", chance: picked };
  return captain > picked ? { id: "captain", chance: captain } : { id: "picked", chance: picked };
}

/** Whether the cell's whole-percent rounding prints this chance as 0%. */
function printsAsZeroPercent(chance: number): boolean {
  return Math.round(chance * 100) === 0;
}

/**
 * The one route every run agreed on, only once the alliances are announced.
 * Before that picks are drawn, so agreement is just a chance. That includes
 * captains below alliance 1, since a pick can move later captains down. Never
 * `notSelected`, which has no alliance number.
 */
export interface DistrictSelectionSettledRoute {
  readonly id: DistrictSelectionOutcomeId;
  readonly allianceNumber: number;
}

export function districtSelectionSettledRoute(view: DistrictSelectionRouteView): DistrictSelectionSettledRoute | undefined {
  assertRouteDenominator("districtSelectionSettledRoute", view);
  // At a fixed ranking the rank 1 team captains alliance 1 in every draft.
  if (!view.draftFixed) return view.captainFact === "allianceOne" ? { id: "captain", allianceNumber: 1 } : undefined;
  for (const entry of SELECTION_ROUTE_SLOTS) {
    const observation = view.routes.bySlot[entry.slot];
    if (observation === undefined || observation.draws !== view.denominator) continue;
    if (observation.allianceNumber === undefined) return undefined;
    return { id: entry.id, allianceNumber: observation.allianceNumber };
  }
  return undefined;
}

/**
 * The Alliance selection drawer's rows, in descending points. Only announced
 * alliances rule a route out: with a fixed ranking the picks are still drawn,
 * so a zero row stays.
 */
export function districtSelectionOutcomes(view: DistrictSelectionRouteView): readonly DistrictSelectionOutcomeRow[] {
  assertRouteDenominator("districtSelectionOutcomes", view);
  const rows: DistrictSelectionOutcomeRow[] = [];
  // The ranking alone rules some routes out while picks are still drawn.
  const onlyCaptain = !view.draftFixed && view.captainFact === "allianceOne";
  for (const entry of SELECTION_ROUTE_SLOTS) {
    const observation = view.routes.bySlot[entry.slot];
    if (observation === undefined) continue;
    if (onlyCaptain && entry.id !== "captain") continue;
    if (!view.draftFixed && view.captainFact === "never" && entry.id === "captain") continue;
    // The simulated draft never fills a fourth slot, so list a backup only when one really occurred.
    if (entry.id === "backup" && observation.draws === 0) continue;
    if (view.draftFixed && observation.draws === 0) continue;
    rows.push({
      id: entry.id,
      chance: observation.draws / view.denominator,
      minPoints: observation.minPoints ?? observation.possibleMinPoints,
      maxPoints: observation.maxPoints ?? observation.possibleMaxPoints,
    });
  }
  if (!onlyCaptain && (!view.draftFixed || view.routes.notSelectedDraws > 0)) {
    rows.push({ id: "notSelected", chance: view.routes.notSelectedDraws / view.denominator, minPoints: 0, maxPoints: 0 });
  }
  return rows;
}

/**
 * What a cell's pay is priced at, the same values the drawer list uses. Absent
 * on the Champ tab's District points row, which sums several events.
 */
export interface DistrictCellPricing {
  readonly season: number;
  readonly tier: DistrictTier;
  readonly isRookie: boolean;
}

/** What the headline outcome pays: distinct values ascending, or a span. */
export type DistrictCellPay =
  | { readonly kind: "values"; readonly values: readonly number[] }
  | { readonly kind: "range"; readonly low: number; readonly high: number };

type OpenLedgerCell = Extract<DistrictLedgerCell, { kind: "open" }>;

/** The finishes a Playoffs cell can name. */
export type DistrictPlayoffFinishId = "first" | "second" | "thirdOrFourth" | "fifthToEighth" | "notPicked";

/** The finish a Playoffs cell names, its share of the runs (in 0 to 1) and the points that finish pays. */
export interface DistrictPlayoffBestGuess {
  readonly id: DistrictPlayoffFinishId;
  readonly chance: number;
  readonly pay: Extract<DistrictCellPay, { kind: "values" }>;
}

/** The finishes on an alliance, better first, with the outcome rows each groups. */
const PLAYOFF_BEST_GUESS_FINISHES: readonly { readonly id: DistrictPlayoffFinishId; readonly rows: ReadonlySet<DistrictPlayoffOutcomeId> }[] = [
  { id: "first", rows: new Set<DistrictPlayoffOutcomeId>(["winner"]) },
  { id: "second", rows: new Set<DistrictPlayoffOutcomeId>(["finalist"]) },
  { id: "thirdOrFourth", rows: new Set<DistrictPlayoffOutcomeId>(["third", "fourth"]) },
  { id: "fifthToEighth", rows: new Set<DistrictPlayoffOutcomeId>(["none"]) },
];

/** The cell names not picked only when that is over half of the runs. */
const NOT_PICKED_MAJORITY = 0.5;

/** Allows float noise only. */
const BEST_GUESS_UNACCOUNTED_MASS_TOLERANCE = 1e-9;

/**
 * The finish a Playoffs cell names: the one with the most runs, a tie going to
 * the better finish. It reads the drawer's own rows so the two agree. A secured
 * figure above zero rules out not picked.
 *
 * Returns `undefined`, and the caller prints the median form, when:
 *  - the cell is not a Playoffs cell, or the team is on no alliance;
 *  - there is no pricing (a sum over events has no single finish);
 *  - the season has no registered bracket (checked first: `playoffPoints` throws);
 *  - the cell is `shiftedByFinals`, whose mass can hit a named value by accident;
 *  - some mass sits at a value no placement covers.
 */
export function districtPlayoffBestGuess(cell: OpenLedgerCell, pricing: DistrictCellPricing | undefined): DistrictPlayoffBestGuess | undefined {
  if (cell.cell !== "elim" || cell.notPicked === true || cell.shiftedByFinals === true) return undefined;
  if (pricing === undefined || !BRACKET_REGISTERED_SEASONS.includes(pricing.season)) return undefined;
  const everyRow = districtPlayoffOutcomes(pricing.season, pricing.tier, cell.distribution, undefined);
  if (districtOutcomeUnaccountedMass(cell.distribution, everyRow) > BEST_GUESS_UNACCOUNTED_MASS_TOLERANCE) return undefined;
  const rows = districtPlayoffOutcomes(pricing.season, pricing.tier, cell.distribution, cell.playoffMilestone, cell.selection);
  const notPickedRow = rows.find((row) => row.id === "notPicked");
  const securedAbove = cell.securedAtLeast !== undefined && cell.securedAtLeast > 0;
  if (notPickedRow !== undefined && !securedAbove && notPickedRow.chance > NOT_PICKED_MAJORITY) {
    return { id: "notPicked", chance: notPickedRow.chance, pay: { kind: "values", values: [notPickedRow.points] } };
  }
  let best: DistrictPlayoffBestGuess | undefined;
  for (const finish of PLAYOFF_BEST_GUESS_FINISHES) {
    const members = rows.filter((row) => finish.rows.has(row.id));
    if (members.length === 0) continue;
    const chance = members.reduce((sum, row) => sum + row.chance, 0);
    if (best !== undefined && chance <= best.chance) continue;
    // The pay keeps zero: fifth to eighth is the single value 0.
    const values = [...new Set(members.map((row) => row.points))].sort((a, b) => a - b);
    best = { id: finish.id, chance, pay: { kind: "values", values } };
  }
  return best;
}
