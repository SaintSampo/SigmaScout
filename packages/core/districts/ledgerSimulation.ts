/**
 * The joint district ledger simulation: one Monte Carlo run over one district
 * event giving each team a correlated (qualification, selection, playoff, award)
 * set per draw, plus the event total. It composes other modules and owns no
 * formula. The browser Web Worker and the offline publisher both run it, so a
 * baked pmf and a live run are the same quantity.
 *
 * One joint draw: the categories depend on one finishing order, so convolving
 * separate marginals overstates the spread and allows impossible mixes.
 *
 * DRAFT. Captains follow the progressive rule (alliance n's captain is the
 * highest ranked team not yet allied), not the top eight: a seed picked first
 * leaves the captain pool. Declines are not modelled. Round two is serpentine
 * (N down to 1). Picks are greedy by published SPR mean, or drawn by position
 * when `pickPositionPmf` is supplied, which every shipped caller does.
 *
 * SHORT ROSTERS. Under 24 teams an eight alliance event seats whole real
 * alliances at the top seeds (`draftedAllianceCount`) and filler alliances
 * below, which forfeit without consuming randomness. Filler appears in no
 * output. A mixed real and demo alliance is priced from its real members.
 *
 * KNOWN STAGES are optional inputs, not guesses: alliances announced, playoffs
 * done, awards posted. A finished qualification stage is just zero remaining
 * matches. A known stage's work is SKIPPED, never run and discarded, since that
 * would consume the ledger stream and change every later draw. A slider rewind
 * is the caller handing played rows back as remaining.
 *
 * NON EIGHT ALLIANCE events (the divisioned DCMP finals) draw elim points from
 * `divisionedDcmpPlayoffPmf`, a different table, and never route a bracket.
 * The module is scoped to 2023 and later (`assertBracketSeason`).
 *
 * TIES. `simulateRanks` breaks ties by team key (TBA tiebreakers are not
 * ingested), so derived qualification points of a finished event can differ
 * from earned ones. This output is for open cells only.
 *
 * Browser safe leaf, checked by `browserSafeSchemas.test.ts`. Never imports
 * `locks.ts`: no simulated number may reach a Locked verdict.
 */
import {
  allianceWinProbability,
  type AllianceMemberRating,
} from "../algorithms/simulation/allianceWinProbability.js";
import {
  drawCategorical,
  mulberry32,
  simulateRanks,
  type SimMatchInput,
  type SimTeamBaseline,
} from "../algorithms/simulation/rankSimulation.js";
import {
  AWARD_POINT_SUPPORT,
  type AwardBaseRateSource,
  type DecorationBucket,
  type RookieState,
} from "./awardBaseRates.js";
import { IMPACT_AWARD_POINTS, ROOKIE_ALL_STAR_AWARD_POINTS } from "./awardOrderingTables.js";
import {
  allianceBracketMilestones,
  assertBracketSeason,
  bracketDecisionKey,
  bracketDecisionsFromPlayedMatches,
  divisionedDcmpPlayoffPmf,
  playoffPoints,
  routeBracket,
  routePlayedBracket,
  type AllianceBracketMilestone,
  type PlayedBracketMatch,
} from "./bracket.js";
import { isDemoTeamKey } from "../algorithms/demoTeams.js";
import {
  slateAssignments as computeSlateAssignments,
  slateAwardOutcomeOdds,
  type AwardSlateInput,
  type SlateAssignment,
} from "./awardSlate.js";
import { maxEventPoints, type DistrictTier } from "./pointModel.js";
import { districtQualPoints, districtTierWeight } from "./qualPoints.js";
import { districtSelectionPoints } from "./selectionPoints.js";

// The two random streams

/**
 * XORed into the seed for the LEDGER stream, separate from the rank simulation's
 * stream so the `onDraw` hook does not change rank histograms: the
 * qualification marginal matches the Simulation tab for the same seed. Never
 * interleave them. Changing this salt changes every seeded output.
 */
export const LEDGER_STREAM_SALT = 0x5d15_7c17;

/**
 * XORed into the seed for the PICK stream, built only when `pickPositionPmf` is
 * present, one value per pick turn. A third stream so an absent option changes
 * nothing, and both drafts share ledger random numbers where alliances agree.
 */
export const PICK_STREAM_SALT = 0x2c6b_a9e3;

// Input and output shapes. Both cross `postMessage`, so every field must be
// structured cloneable: no functions or class instances.

/**
 * One team's award profile: the class keys the award slate prices by. The two
 * counts are optional, and absent does not mean zero: a field where any profile
 * lacks one is priced with every team at lift 1.
 */
export interface DistrictAwardProfile {
  readonly bucket: DecorationBucket;
  readonly rookieState: RookieState;
  /** Wins of point paying team awards before this season. Absent means this field cannot be classed. */
  readonly priorJudgedAwards?: number;
  /** Impact wins before this season, distinct on `(year, event)`. Absent means this field cannot be classed. */
  readonly priorImpactWins?: number;
}

/**
 * The profile for a roster team with none: a veteran with no decorations, so
 * never eligible for Rookie All Star. Shared by the browser and the bake so both
 * price it the same. Both counts are zero so it never unclasses its field.
 */
export const ZERO_AWARD_PROFILE: DistrictAwardProfile = Object.freeze({
  bucket: "none",
  rookieState: "veteran",
  priorJudgedAwards: 0,
  priorImpactWins: 0,
});

/**
 * Which award pricing one run used: `posted` (known, nothing drawn) or the
 * slate for the event's tier.
 */
export type AwardOrderingDisposition = "posted" | "district-slate" | "dcmp-slate";

/** What one event's award resolution needs, a subset of `DistrictLedgerEventInput`. */
export interface EventAwardPricingInput {
  readonly eventKey: string;
  readonly season: number;
  readonly tier: DistrictTier;
  readonly awardField: readonly { readonly teamKey: string }[];
  readonly awardProfiles: ReadonlyMap<string, DistrictAwardProfile>;
  /** A `district` role slate at the district tier, a DCMP role slate at dcmp. Absent or mismatched is refused. */
  readonly awardSlate?: AwardSlateInput;
}

/** One event's resolved award pricing, before any draw, in award field order. */
export interface EventAwardPricing {
  readonly awardOrdering: Exclude<AwardOrderingDisposition, "posted">;
  /** Team key -> the judged slot's lift rung, in award field order. */
  readonly awardSources: ReadonlyMap<string, AwardBaseRateSource>;
  readonly slateAssignments: readonly SlateAssignment[];
}

/** Thrown when a DCMP role award slate is handed to a district tier event. */
export class DcmpAwardSlateOnDistrictTierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DcmpAwardSlateOnDistrictTierError";
  }
}

/** Thrown when a district role award slate is handed to a DCMP tier event. */
export class DistrictAwardSlateOnDcmpTierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DistrictAwardSlateOnDcmpTierError";
  }
}

/** Refuses a slate whose role does not match the tier, before any draw. */
function resolveSlate(eventKey: string, tier: DistrictTier, slate: AwardSlateInput | undefined): AwardSlateInput | undefined {
  if (slate === undefined) return undefined;
  if (tier === "dcmp" && slate.role === "district") {
    throw new DistrictAwardSlateOnDcmpTierError(`event ${eventKey}: a district role award slate was supplied for a dcmp tier event`);
  }
  if (tier !== "dcmp" && slate.role !== "district") {
    throw new DcmpAwardSlateOnDistrictTierError(`event ${eventKey}: a ${slate.role} role (DCMP) award slate was supplied for a ${tier} tier event`);
  }
  return slate;
}

/** Thrown when awards must be priced and no slate was supplied. There is no fallback. */
export class MissingAwardSlateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingAwardSlateError";
  }
}

/**
 * The one award pricing resolution, shared by `simulateDistrictEvent` and
 * `eventAwardOutcomeOdds` so the draw and the scored odds are one model.
 * Consumes no randomness.
 */
export function resolveEventAwardPricing(input: EventAwardPricingInput): EventAwardPricing {
  const { eventKey, season, awardField, awardProfiles } = input;
  const slate = resolveSlate(eventKey, input.tier, input.awardSlate);
  if (slate === undefined) {
    throw new MissingAwardSlateError(
      `event ${eventKey}: a ${input.tier} tier event's awards are not posted and no award slate was supplied; every event is priced by the one award slate`
    );
  }
  // An absent profile is refused, never priced from nothing.
  const missing = awardField.filter((member) => !awardProfiles.has(member.teamKey)).map((member) => member.teamKey);
  if (missing.length > 0) {
    throw new MissingAwardProfileError(
      `event ${eventKey}: ${missing.length} roster team(s) have no award profile and no known award points were supplied: ${missing.join(", ")}`
    );
  }
  const slateAssignments = computeSlateAssignments(season, awardField, awardProfiles, slate);
  const sources = new Map<string, AwardBaseRateSource>();
  // The reported rung is each team's JUDGED lift rung.
  for (const assignment of slateAssignments) sources.set(assignment.teamKey, assignment.judgedSource);
  return {
    awardOrdering: slate.role === "district" ? "district-slate" : "dcmp-slate",
    awardSources: sources,
    slateAssignments,
  };
}

/**
 * One team's exact award odds before the tier weight, by its single highest
 * award: Impact (10), the 8 point award (Rookie All Star for a rookie, else
 * Engineering Inspiration), a judged award (5) or none. They sum to 1.
 */
export interface AwardOutcomeOdds {
  readonly p10: number;
  readonly p8: number;
  readonly p5: number;
  readonly p0: number;
  /** The chance Impact itself is drawn. Equals `p10` on the slate. */
  readonly impact: number;
}

/** The exact law of each team's award draw, from the same resolution the simulation draws from. */
export function eventAwardOutcomeOdds(input: EventAwardPricingInput): ReadonlyMap<string, AwardOutcomeOdds> {
  const pricing = resolveEventAwardPricing(input);
  const out = new Map<string, AwardOutcomeOdds>();
  input.awardField.forEach((member, i) => out.set(member.teamKey, slateAwardOutcomeOdds(pricing.slateAssignments[i]!)));
  return out;
}

/**
/**
 * One announced alliance. `picks` is TBA's array: captain, first pick, second
 * pick, then a backup robot. The bracket is priced from the first three; the
 * backup still gets the placement points and zero selection points.
 */
export interface SuppliedAlliance {
  readonly allianceNumber: number;
  readonly picks: readonly string[];
}

/**
 * The pick draft's two position pmfs. Index `i` weighs position `i + 1` among
 * still available teams in greedy pick order (SPR `total` descending, then team
 * key). Each turn truncates to the list and renormalises.
 */
export interface PickPositionPmf {
  /** Round one (alliance 1 through k). */
  readonly firstPick: readonly number[];
  /** Round two (alliance k back down to 1). */
  readonly secondPick: readonly number[];
}

/** The per-event input to one joint district ledger run. */
export interface DistrictLedgerEventInput {
  readonly eventKey: string;
  readonly season: number;
  readonly tier: DistrictTier;
  /**
   * The official field size the qualification formula divides by, which can
   * differ from the roster (a registered team that never played). The caller
   * resolves that; this module only rejects one smaller than the roster.
   */
  readonly fieldSize: number;
  readonly allianceCount: number;
  readonly remainingMatches: readonly SimMatchInput[];
  readonly baselines: readonly SimTeamBaseline[];
  /** Team key -> the published SPR pair the bracket is priced from. */
  readonly ratings: ReadonlyMap<string, AllianceMemberRating>;
  /** Team key -> the award base-rate lookup's two keys. Not required when `knownAwardPoints` is supplied. */
  readonly awardProfiles: ReadonlyMap<string, DistrictAwardProfile>;
  /**
  /** Announced alliances: the draft is not simulated. Validated, never trusted. */
  readonly knownAlliances?: readonly SuppliedAlliance[];
  /** Playoffs done: the bracket is not routed. A team absent from the map scores 0. */
  readonly knownElimPoints?: ReadonlyMap<string, number>;
  /** Awards posted: nothing is drawn and no profile is needed. A team absent from the map scores 0. */
  readonly knownAwardPoints?: ReadonlyMap<string, number>;
  /**
   * Elimination matches already played while playoffs run. Decided sets take the
   * real result and consume no randomness, so a seeded output changes when a
   * match is played. Differs from `knownElimPoints`, which skips routing. Used
   * only for an eight alliance bracket with `knownElimPoints` absent.
   */
  readonly playedElimMatches?: readonly PlayedBracketMatch[];
  /**
   * Registered teams not on the qualification schedule. They earn no field points
   * but share the event's award slate, drawn after the roster teams. Absent or
   * empty changes nothing.
   */
  readonly awardOnlyTeams?: readonly string[];
  /** How this event prices awards. Required unless `knownAwardPoints` is supplied; a role not matching the tier is refused either way. */
  readonly awardSlate?: AwardSlateInput;
  /**
   * The weighted pick draft; `pickPositionPmfForSeason(season)` in shipped
   * callers. Absent means the greedy draft, byte for byte. Ignored with
   * `knownAlliances`. Validated before any draw.
   */
  readonly pickPositionPmf?: PickPositionPmf;
  /**
   * Record every team's event total per run, for the District Locks advancement
   * run, which needs one event's points conserved within a run. Draws nothing.
   * Never published.
   */
  readonly recordEventTotalByRun?: true;
}

/**
 * Every award field team's event total in every run, never published. Run major:
 * `totals[run * teamKeys.length + j]`, `teamKeys` in award field order.
 */
export interface DistrictEventTotalByRun {
  readonly teamKeys: readonly string[];
  readonly runs: number;
  readonly totals: Uint8Array | Uint16Array;
}

/** One byte per cell while the event total ceiling fits, else two. Shared with the bake. */
export function allocateEventTotalByRun(runs: number, teamCount: number, totalCeiling: number): Uint8Array | Uint16Array {
  const cells = runs * teamCount;
  return totalCeiling <= 255 ? new Uint8Array(cells) : new Uint16Array(cells);
}

/**
 * The output of one joint run.
 *
 * INDEXING: in every histogram, index `i` holds the DRAW COUNT for exactly `i`
 * points. This differs by one from the rank convention of `continuousQuantile`;
 * `pointSummary.ts` handles that. Lengths are the `maxEventPoints` ceiling plus
 * one. Everything is structured cloneable.
 */
export interface DistrictLedgerResult {
  readonly eventKey: string;
  readonly draws: number;
  readonly qualPoints: ReadonlyMap<string, Int32Array>;
  readonly selectionPoints: ReadonlyMap<string, Int32Array>;
  readonly elimPoints: ReadonlyMap<string, Int32Array>;
  readonly awardPoints: ReadonlyMap<string, Int32Array>;
  readonly eventTotal: ReadonlyMap<string, Int32Array>;
  /** Team key -> the judged slot lift rung its class landed on. Empty when awards were known. */
  readonly awardSources: ReadonlyMap<string, AwardBaseRateSource>;
  /** Which award pricing this run used. */
  readonly awardOrdering: AwardOrderingDisposition;
  /**
   * Team key -> how far its alliance has got in the bracket. Empty unless the
   * alliances are known and played matches were routed. Derived once from the
   * played matches, with no Monte Carlo error.
   */
  readonly playoffMilestones: ReadonlyMap<string, AllianceBracketMilestone>;
  /**
   * Team key -> which pick slot the team took across the runs. Needed because a
   * captain and a first pick earn the same points at one alliance, so the
   * histogram cannot tell them apart. Recording consumes no randomness.
   */
  readonly selectionRoutes: ReadonlyMap<string, DistrictSelectionRoutes>;
  /**
   * True when no matches remained, so the ranking was the same in every draw.
   * The draft is fixed only if `randomDraft` is also absent; only then is a
   * route no run took impossible.
   */
  readonly rankingFixed: boolean;
  /** True only when the draft was simulated with a pmf that reaches past position 1, so picks were drawn. */
  readonly randomDraft?: true;
  /**
   * Present only at a fixed ranking with drawn picks. Under the progressive rule
   * alliance n's captain ranks at most 2n-1, so rank 1 always captains alliance
   * 1 and rank 2k or lower never captains (k = `draftedAllianceCount`). Read
   * from the order, since zero captain draws is not proof.
   */
  readonly captainFacts?: DistrictCaptainFacts;
  /** The input's `awardOnlyTeams`, when non empty. They appear only in `awardPoints`, `eventTotal` and `awardSources`. */
  readonly awardOnlyTeams?: readonly string[];
  /** Only with `recordEventTotalByRun`. Never published. */
  readonly eventTotalByRun?: DistrictEventTotalByRun;
}

/** See `DistrictLedgerResult.captainFacts`. */
export interface DistrictCaptainFacts {
  readonly allianceOneCaptain: string;
  readonly neverCaptain: readonly string[];
}

/**
 * One team's routes onto a playoff alliance over one run. `bySlot` is indexed by
 * TBA's pick slot (0 captain, 1 first, 2 second, 3 backup). Slot draws plus
 * `notSelectedDraws` equal the run's draw count.
 */
export interface DistrictSelectionRoutes {
  /** One entry per pick slot, length `MAX_PICK_SLOTS`, indexed by TBA's own slot. */
  readonly bySlot: readonly DistrictSelectionRouteObservation[];
  /** Draws in which no alliance took this team at all. Its selection points are zero in those draws. */
  readonly notSelectedDraws: number;
}

/** What one pick slot did for one team across the draws. */
export interface DistrictSelectionRouteObservation {
  readonly draws: number;
  /** Lowest and highest points this slot produced; `undefined` (not zero) when no draw took it. */
  readonly minPoints: number | undefined;
  readonly maxPoints: number | undefined;
  /** The alliance number every draw on this route agreed on, else `undefined`. */
  readonly allianceNumber: number | undefined;
  /** What this slot CAN pay, reported even when no draw took it. A simulated draft spans drafted alliances only. */
  readonly possibleMinPoints: number;
  readonly possibleMaxPoints: number;
}

/**
 * One draw's state for the optional observer, a test seam: it changes nothing
 * and never crosses a Worker. Arrays are reused buffers, so copy to keep one.
 * Per team arrays are indexed by `baselines` (no award only teams).
 * `alliances[n - 1]` is alliance n in slot order; filler alliances are empty.
 */
export interface DistrictDrawObservation {
  readonly draw: number;
  readonly order: readonly number[];
  readonly alliances: readonly (readonly string[])[];
  readonly qual: readonly number[];
  readonly selection: readonly number[];
  readonly elim: readonly number[];
  readonly award: readonly number[];
  readonly total: readonly number[];
  /** The bracket set identifiers the decider was asked about, in request order. Empty when no bracket was routed. */
  readonly bracketSetIds: readonly string[];
  /** How many values this draw consumed from the LEDGER stream. */
  readonly ledgerDraws: number;
  /** Values read from the PICK stream; present only with `pickPositionPmf`. */
  readonly pickDraws?: number;
}

/** A test seam (see `DistrictDrawObservation`), never a Worker crossing value. */
export type DistrictDrawObserver = (observation: DistrictDrawObservation) => void;

// Typed errors. Every one names every offender.

/**
 * A roster member's SPR pair cannot price an alliance: no finite `total`, or no
 * positive `sigma` (no spread is no information, not certainty). The caller
 * shows the event as unavailable; pricing only some teams would give a
 * plausible but wrong distribution.
 */
export class UnratedTeamError extends Error {
  constructor(message: string) {
    super(`simulateDistrictEvent: ${message}`);
    this.name = "UnratedTeamError";
  }
}

/** `awardOnlyTeams` holds an empty key, a duplicate, or a roster team. */
export class InvalidAwardOnlyTeamsError extends Error {
  constructor(message: string) {
    super(`simulateDistrictEvent: ${message}`);
    this.name = "InvalidAwardOnlyTeamsError";
  }
}

/** Raised before any draw when a roster member (or an award only team) has no award profile and no known award points were supplied. */
export class MissingAwardProfileError extends Error {
  constructor(message: string) {
    super(`simulateDistrictEvent: ${message}`);
    this.name = "MissingAwardProfileError";
  }
}

/** `fieldSize` is not an integer at least as large as the roster. */
export class InvalidFieldSizeError extends Error {
  constructor(message: string) {
    super(`simulateDistrictEvent: ${message}`);
    this.name = "InvalidFieldSizeError";
  }
}

/** Fewer teams than alliances, or a non eight alliance count that cannot fill three team alliances. */
export class InsufficientRosterError extends Error {
  constructor(message: string) {
    super(`simulateDistrictEvent: ${message}`);
    this.name = "InsufficientRosterError";
  }
}

/**
 * A supplied alliance set is malformed. A demo key off the roster is not an
 * error: it is filler. Validated because a bad set gives a plausible but wrong
 * distribution.
 */
export class InvalidAllianceSetError extends Error {
  constructor(message: string) {
    super(`simulateDistrictEvent: ${message}`);
    this.name = "InvalidAllianceSetError";
  }
}

/** `allianceWinProbability` declined a pair. Thrown, never coerced to a coin flip. */
export class AlliancePricingError extends Error {
  constructor(message: string) {
    super(`simulateDistrictEvent: ${message}`);
    this.name = "AlliancePricingError";
  }
}

/**
 * A known point value is not an integer within its category ceiling. Fatal, not
 * clamped: an out of range typed array write is a silent no-op that empties the
 * histogram, which then reads as a 100% chance of points. The values come from
 * TBA, which this module does not control.
 */
export class InvalidKnownPointsError extends Error {
  constructor(message: string) {
    super(`simulateDistrictEvent: ${message}`);
    this.name = "InvalidKnownPointsError";
  }
}

/** A `pickPositionPmf` that cannot be drawn from. */
export class InvalidPickPositionPmfError extends Error {
  constructor(message: string) {
    super(`simulateDistrictEvent: ${message}`);
    this.name = "InvalidPickPositionPmfError";
  }
}

/** Every problem with a supplied pick position pmf, named by round and position. An absent pmf has none. */
function pickPositionPmfProblems(pmf: PickPositionPmf | undefined): string[] {
  if (pmf === undefined) return [];
  const problems: string[] = [];
  for (const round of ["firstPick", "secondPick"] as const) {
    const weights = pmf[round];
    if (weights.length === 0) {
      problems.push(`${round} (empty)`);
      continue;
    }
    let positive = false;
    weights.forEach((weight, index) => {
      if (typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) {
        problems.push(`${round} position ${String(index + 1)}=${String(weight)}`);
      } else if (weight > 0) {
        positive = true;
      }
    });
    if (!positive) problems.push(`${round} (no positive weight)`);
  }
  return problems;
}

/** Raised by the grand-total convolution for a non-integer addend, a non-positive denominator, or a combined shift below zero. */
export class NegativeDistrictShiftError extends Error {
  constructor(message: string) {
    super(`convolveDistrictGrandTotal: ${message}`);
    this.name = "NegativeDistrictShiftError";
  }
}

/** Raised by the publish-boundary encoder for an all-zero histogram or a non-positive draw count. */
export class EmptyHistogramError extends Error {
  constructor(message: string) {
    super(`encodeDistrictPointPmf: ${message}`);
    this.name = "EmptyHistogramError";
  }
}

// The bracket decider's pricing step

/**
 * Prices one bracket match and picks the winner with one `rng()` draw.
 * `allianceA` is red. Exported so a test can reach the refusal.
 */
export function decideBracketMatch(
  allianceA: number,
  allianceB: number,
  rosterA: readonly AllianceMemberRating[],
  rosterB: readonly AllianceMemberRating[],
  setId: string,
  rng: () => number
): number {
  const pWinsA = allianceWinProbability(rosterA, rosterB);
  if (pWinsA === undefined) {
    throw new AlliancePricingError(
      `set ${setId}: allianceWinProbability declined to price alliance ${allianceA} against alliance ${allianceB} — refusing to coerce an unpriceable pair into a coin flip`
    );
  }
  return rng() < pWinsA ? allianceA : allianceB;
}

// ---------------------------------------------------------------------------
// The joint run
// ---------------------------------------------------------------------------

/** A route accumulator entry no draw has written. Negative, so it cannot collide with a real value. */
const ROUTE_UNSET = -1;
/** A route accumulator's alliance-number entry two draws disagreed on. See `DistrictSelectionRouteObservation.allianceNumber`. */
const ROUTE_MIXED = -2;

/** The robots a simulated alliance drafts: a captain, a first pick and a second pick. */
const DRAFTED_ALLIANCE_SIZE = 3;
/** TBA's `picks` array never holds more than four entries; index 3 is a backup robot. */
const MAX_PICK_SLOTS = 4;
/** The playoff field this module routes a bracket for. */
const BRACKET_ALLIANCE_COUNT = 8;

/**
 * How many alliances a simulated draft seats with real teams: every one at three
 * teams each or more, else `floor((teamCount - 1) / 3)`, the rest being filler.
 * This matches every 2023 and later district event under 24 teams. At exactly 24
 * events differ, and the full draft is kept.
 */
export function draftedAllianceCount(teamCount: number, allianceCount: number): number {
  if (teamCount >= allianceCount * DRAFTED_ALLIANCE_SIZE) return allianceCount;
  return Math.floor((teamCount - 1) / DRAFTED_ALLIANCE_SIZE);
}

/**
 * Why a roster cannot be simulated, or `null`. The one refusal predicate, shared
 * with `districtBake.ts` so the two cannot disagree.
 */
export function insufficientRosterReason(teamCount: number, allianceCount: number): string | null {
  if (teamCount < allianceCount) {
    return `a ${teamCount}-team roster is smaller than its ${allianceCount} alliances`;
  }
  if (allianceCount !== BRACKET_ALLIANCE_COUNT && teamCount < allianceCount * DRAFTED_ALLIANCE_SIZE) {
    return `a ${teamCount}-team roster cannot fill ${allianceCount} ${DRAFTED_ALLIANCE_SIZE}-team alliances`;
  }
  return null;
}

/**
 * Refuses known values outside the category ceiling, naming every offender
 * (see `InvalidKnownPointsError`).
 */
function assertKnownPointsInRange(
  eventKey: string,
  category: "elim" | "award",
  known: ReadonlyMap<string, number> | undefined,
  ceiling: number
): void {
  if (known === undefined) return;
  const offenders: string[] = [];
  for (const [teamKey, value] of known) {
    if (!Number.isInteger(value) || value < 0 || value > ceiling) offenders.push(`${teamKey}=${String(value)}`);
  }
  if (offenders.length > 0) {
    throw new InvalidKnownPointsError(
      `event ${eventKey}: ${String(offenders.length)} known ${category} value(s) are not whole point counts within 0 through ${String(ceiling)}, ` +
        `which is this event's own ${category} ceiling from maxEventPoints — refusing to index a histogram with them: ${offenders.join(", ")}`
    );
  }
}

/**
 * Runs `draws` joint simulations of one event. Every histogram is a marginal of
 * the same runs, and one `seed` gives byte identical results.
 */
export function simulateDistrictEvent(
  input: DistrictLedgerEventInput,
  draws: number,
  seed: number,
  observer?: DistrictDrawObserver
): DistrictLedgerResult {
  const { eventKey, season, tier, fieldSize, allianceCount, baselines, ratings, awardProfiles } = input;

  // Validate everything before the loop.

  // An unregistered season throws `UnknownDistrictSeasonError` here.
  const ceilings = maxEventPoints(season, tier);
  const weight = districtTierWeight(season, tier);
  assertBracketSeason(season);

  const teamCount = baselines.length;

  if (!Number.isInteger(fieldSize) || fieldSize < teamCount) {
    throw new InvalidFieldSizeError(
      `event ${eventKey}: fieldSize must be an integer at least as large as the ${teamCount}-team roster, got ${fieldSize}`
    );
  }
  if (!Number.isInteger(allianceCount) || allianceCount < 1) {
    throw new InsufficientRosterError(`event ${eventKey}: allianceCount must be a positive integer, got ${allianceCount}`);
  }
  const usesEightAllianceBracket = allianceCount === BRACKET_ALLIANCE_COUNT;
  const elimIsKnown = input.knownElimPoints !== undefined;
  if (!usesEightAllianceBracket && !elimIsKnown) {
    // An alliance count with no fallback data throws here, before any draw.
    for (let allianceNumber = 1; allianceNumber <= allianceCount; allianceNumber++) {
      divisionedDcmpPlayoffPmf(allianceCount, allianceNumber);
    }
  }
  const rosterRefusal = insufficientRosterReason(teamCount, allianceCount);
  if (rosterRefusal !== null) {
    throw new InsufficientRosterError(`event ${eventKey}: ${rosterRefusal}`);
  }

  // Known values are histogram indices, so validate them (see `InvalidKnownPointsError`).
  assertKnownPointsInRange(eventKey, "elim", input.knownElimPoints, ceilings.elim);
  assertKnownPointsInRange(eventKey, "award", input.knownAwardPoints, ceilings.award);
  // A slate role that does not match the tier is refused, posted awards or not.
  resolveSlate(eventKey, tier, input.awardSlate);
  const pickPmf = input.pickPositionPmf;
  const pickPmfProblems = pickPositionPmfProblems(pickPmf);
  if (pickPmfProblems.length > 0) {
    throw new InvalidPickPositionPmfError(
      `event ${eventKey}: the pick position pmf cannot be drawn from: ${pickPmfProblems.join(", ")}`
    );
  }

  const unrated: string[] = [];
  const roster: AllianceMemberRating[] = [];
  for (const baseline of baselines) {
    const rating = ratings.get(baseline.teamKey);
    const total = rating?.total;
    const sigma = rating?.sigma;
    if (
      typeof total !== "number" ||
      !Number.isFinite(total) ||
      typeof sigma !== "number" ||
      !Number.isFinite(sigma) ||
      sigma <= 0
    ) {
      unrated.push(baseline.teamKey);
      roster.push({ teamKey: baseline.teamKey, total: undefined, sigma: undefined });
      continue;
    }
    roster.push({ teamKey: baseline.teamKey, total, sigma });
  }
  if (unrated.length > 0) {
    throw new UnratedTeamError(
      `event ${eventKey}: ${unrated.length} roster team(s) carry an absent, non-finite or non-positive published SPR pair and cannot be priced: ${unrated.join(", ")}`
    );
  }

  // Award only teams.
  const awardOnlyKeys: readonly string[] = input.awardOnlyTeams ?? [];
  if (awardOnlyKeys.length > 0) {
    const rosterKeySet = new Set(baselines.map((baseline) => baseline.teamKey));
    const seen = new Set<string>();
    const offenders: string[] = [];
    for (const key of awardOnlyKeys) {
      if (key.length === 0) offenders.push(`${JSON.stringify(key)} (empty)`);
      else if (seen.has(key)) offenders.push(`${key} (duplicate)`);
      else if (rosterKeySet.has(key)) offenders.push(`${key} (also on the roster)`);
      seen.add(key);
    }
    if (offenders.length > 0) {
      throw new InvalidAwardOnlyTeamsError(
        `event ${eventKey}: ${String(offenders.length)} award only key(s) are empty, duplicated or also in baselines: ${offenders.join(", ")}`
      );
    }
  }
  // The award field: the roster in `baselines` order, then the award only teams,
  // so index `i < teamCount` is roster team `i`.
  const awardField: readonly { readonly teamKey: string }[] =
    awardOnlyKeys.length === 0 ? baselines : [...baselines, ...awardOnlyKeys.map((teamKey) => ({ teamKey }))];
  const awardFieldCount = awardField.length;

  const awardIsKnown = input.knownAwardPoints !== undefined;
  const awardSources = new Map<string, AwardBaseRateSource>();
  let slateAssignments: readonly SlateAssignment[] | undefined;
  let awardOrdering: AwardOrderingDisposition = "posted";
  if (!awardIsKnown) {
    // A posted award needs no slate or profile, so skip the resolution.
    const pricing = resolveEventAwardPricing({
      eventKey,
      season,
      tier,
      awardField,
      awardProfiles,
      ...(input.awardSlate === undefined ? {} : { awardSlate: input.awardSlate }),
    });
    for (const [teamKey, source] of pricing.awardSources) awardSources.set(teamKey, source);
    slateAssignments = pricing.slateAssignments;
    awardOrdering = pricing.awardOrdering;
  }

  const teamIndex = new Map<string, number>(baselines.map((baseline, i) => [baseline.teamKey, i]));
  const suppliedAlliances = validateSuppliedAlliances(input, teamIndex, allianceCount);
  // Picks are drawn only when the draft runs and the pmf reaches past position 1.
  const randomDraft =
    suppliedAlliances === undefined &&
    pickPmf !== undefined &&
    (pickPmf.firstPick.slice(1).some((weight) => weight > 0) ||
      pickPmf.secondPick.slice(1).some((weight) => weight > 0));

  // Routed once before any draw, so a mis-mapped match throws here.
  const playedDecisions =
    input.playedElimMatches === undefined || !usesEightAllianceBracket || elimIsKnown
      ? undefined
      : bracketDecisionsFromPlayedMatches(input.playedElimMatches);
  const playoffMilestones = new Map<string, AllianceBracketMilestone>();
  if (playedDecisions !== undefined && suppliedAlliances !== undefined) {
    const milestoneByAlliance = allianceBracketMilestones(routePlayedBracket(playedDecisions));
    for (const alliance of suppliedAlliances) {
      const milestone = milestoneByAlliance.get(alliance.allianceNumber);
      if (milestone === undefined) continue;
      for (const teamI of alliance.memberIndices) playoffMilestones.set(baselines[teamI]!.teamKey, milestone);
    }
  } else if (playedDecisions !== undefined) {
    // With a simulated draft a team's alliance changes per draw: no milestone.
    routePlayedBracket(playedDecisions);
  }

  // Accumulators and constants are allocated once, outside the draw loop.
  const qualLength = ceilings.qual + 1;
  const allianceLength = ceilings.alliance + 1;
  const elimLength = ceilings.elim + 1;
  const awardLength = ceilings.award + 1;
  const totalLength = ceilings.qual + ceilings.alliance + ceilings.elim + ceilings.award + 1;

  const qualHistograms = new Map<string, Int32Array>();
  const selectionHistograms = new Map<string, Int32Array>();
  const elimHistograms = new Map<string, Int32Array>();
  const awardHistograms = new Map<string, Int32Array>();
  const totalHistograms = new Map<string, Int32Array>();
  for (const baseline of baselines) {
    qualHistograms.set(baseline.teamKey, new Int32Array(qualLength));
    selectionHistograms.set(baseline.teamKey, new Int32Array(allianceLength));
    elimHistograms.set(baseline.teamKey, new Int32Array(elimLength));
    awardHistograms.set(baseline.teamKey, new Int32Array(awardLength));
    totalHistograms.set(baseline.teamKey, new Int32Array(totalLength));
  }
  // Histograms in baseline order, so the draw body does not hash team keys.
  const qualByIndex = baselines.map((b) => qualHistograms.get(b.teamKey)!);
  const selectionByIndex = baselines.map((b) => selectionHistograms.get(b.teamKey)!);
  const elimByIndex = baselines.map((b) => elimHistograms.get(b.teamKey)!);
  const awardByIndex = baselines.map((b) => awardHistograms.get(b.teamKey)!);
  const totalByIndex = baselines.map((b) => totalHistograms.get(b.teamKey)!);
  // Award only teams get award and total histograms, inserted after the roster.
  const awardOnlyAwardByIndex: Int32Array[] = [];
  const awardOnlyTotalByIndex: Int32Array[] = [];
  for (const teamKey of awardOnlyKeys) {
    const awardHistogram = new Int32Array(awardLength);
    const totalHistogram = new Int32Array(totalLength);
    awardHistograms.set(teamKey, awardHistogram);
    totalHistograms.set(teamKey, totalHistogram);
    awardOnlyAwardByIndex.push(awardHistogram);
    awardOnlyTotalByIndex.push(totalHistogram);
  }
  // Per run totals, only with the option.
  const eventTotalByRun =
    input.recordEventTotalByRun === true ? allocateEventTotalByRun(draws, awardFieldCount, totalLength - 1) : undefined;

  // Qualification points depend only on rank.
  const qualPointsByRank = new Array<number>(teamCount);
  for (let rank = 1; rank <= teamCount; rank++) {
    qualPointsByRank[rank - 1] = districtQualPoints(season, tier, rank, fieldSize);
  }

  // Selection points are a pure function of (pick slot, alliance number).
  const selectionPointsBySlotAndAlliance: number[][] = [];
  for (let slot = 0; slot < MAX_PICK_SLOTS; slot++) {
    const row = new Array<number>(allianceCount + 1).fill(0);
    for (let allianceNumber = 1; allianceNumber <= allianceCount; allianceNumber++) {
      row[allianceNumber] = districtSelectionPoints(season, tier, slot, allianceNumber);
    }
    selectionPointsBySlotAndAlliance.push(row);
  }

  // Teams seated by a simulated draft. Supplied alliances are read as published.
  const draftedCount = draftedAllianceCount(teamCount, allianceCount);

  // What each slot CAN pay. A simulated draft spans drafted alliances only.
  const possibleAllianceCount = suppliedAlliances === undefined ? draftedCount : allianceCount;
  const possiblePointsBySlot = selectionPointsBySlotAndAlliance.map((row) => {
    let low = row[1]!;
    let high = row[1]!;
    for (let allianceNumber = 1; allianceNumber <= possibleAllianceCount; allianceNumber++) {
      const value = row[allianceNumber]!;
      if (value < low) low = value;
      if (value > high) high = value;
    }
    return { low, high };
  });

  // Route accumulators: one row of `MAX_PICK_SLOTS` per team.
  const routeDraws = new Int32Array(teamCount * MAX_PICK_SLOTS);
  const routeMinPoints = new Int32Array(teamCount * MAX_PICK_SLOTS).fill(ROUTE_UNSET);
  const routeMaxPoints = new Int32Array(teamCount * MAX_PICK_SLOTS).fill(ROUTE_UNSET);
  const routeAlliance = new Int32Array(teamCount * MAX_PICK_SLOTS).fill(ROUTE_UNSET);
  const routeNotSelected = new Int32Array(teamCount);

  // Greedy pick order by published SPR mean, ties by team key, fixed across draws.
  // The weighted draft draws its positions from this list.
  const pickOrder = baselines.map((_, i) => i);
  pickOrder.sort((a, b) => {
    const totalA = roster[a]!.total!;
    const totalB = roster[b]!.total!;
    if (totalA !== totalB) return totalB - totalA;
    const keyA = baselines[a]!.teamKey;
    const keyB = baselines[b]!.teamKey;
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });

  // The non eight fallback, resolved once per alliance.
  const fallbackProbabilities: number[][] = [];
  const fallbackPointValues: number[][] = [];
  if (!usesEightAllianceBracket && !elimIsKnown) {
    for (let allianceNumber = 1; allianceNumber <= allianceCount; allianceNumber++) {
      const pmf = divisionedDcmpPlayoffPmf(allianceCount, allianceNumber);
      fallbackProbabilities.push(pmf.map((entry) => entry.probability));
      // The table stores base points; the tier weight is applied here.
      fallbackPointValues.push(pmf.map((entry) => entry.points * weight));
    }
  }

  const allied = new Uint8Array(teamCount);
  const allianceMemberIndices: number[][] = [];
  // Each member's pick slot, kept because a skipped filler pick shifts array positions.
  const allianceMemberSlots: number[][] = [];
  const allianceRosters: AllianceMemberRating[][] = [];
  const allianceTeamKeys: string[][] = [];
  for (let n = 0; n < allianceCount; n++) {
    allianceMemberIndices.push([]);
    allianceMemberSlots.push([]);
    allianceRosters.push([]);
    allianceTeamKeys.push([]);
  }

  const qual = new Array<number>(teamCount).fill(0);
  const selection = new Array<number>(teamCount).fill(0);
  // Each team's pick slot (`ROUTE_UNSET` if untaken) and alliance this draw,
  // written only where `selection` is.
  const selectionSlot = new Int32Array(teamCount);
  const selectionAlliance = new Int32Array(teamCount);
  const elim = new Array<number>(teamCount).fill(0);
  const award = new Array<number>(teamCount).fill(0);
  const total = new Array<number>(teamCount).fill(0);
  const bracketSetIds: string[] = [];

  // Draft cursors and claim helpers, outside the loop so no closure per draw.
  let captainCursor = 0;
  let pickCursor = 0;
  let orderBuffer: readonly number[] = [];
  const claimNextByRank = (): number => {
    while (allied[orderBuffer[captainCursor]!] === 1) captainCursor++;
    const teamI = orderBuffer[captainCursor]!;
    allied[teamI] = 1;
    return teamI;
  };
  const claimNextByTotal = (): number => {
    while (allied[pickOrder[pickCursor]!] === 1) pickCursor++;
    const teamI = pickOrder[pickCursor]!;
    allied[teamI] = 1;
    return teamI;
  };

  // Two streams from one seed (see `LEDGER_STREAM_SALT`).
  const rankRng = mulberry32(seed);
  const rawLedgerRng = mulberry32(seed ^ LEDGER_STREAM_SALT);
  let ledgerDrawCount = 0;
  const ledgerRng = (): number => {
    ledgerDrawCount++;
    return rawLedgerRng();
  };

  // The pick stream, built only with the option. `simulatedAllied` counts teams claimed this draw.
  const pickRng = pickPmf === undefined ? undefined : mulberry32(seed ^ PICK_STREAM_SALT);
  let pickDrawCount = 0;
  let simulatedAllied = 0;
  /**
   * Claims one pick by position among available teams. Always reads exactly one
   * value. A pmf with no mass inside the list takes the best available. Every
   * `pickOrder` entry before `pickCursor` stays allied.
   */
  const claimByPosition = (weights: readonly number[]): number => {
    const u = pickRng!();
    pickDrawCount++;
    const available = teamCount - simulatedAllied;
    const limit = weights.length < available ? weights.length : available;
    let mass = 0;
    for (let k = 0; k < limit; k++) mass += weights[k]!;
    let position = 0;
    if (mass > 0) {
      const target = u * mass;
      let running = 0;
      position = limit - 1;
      for (let k = 0; k < limit; k++) {
        running += weights[k]!;
        if (running > target) {
          position = k;
          break;
        }
      }
    }
    while (allied[pickOrder[pickCursor]!] === 1) pickCursor++;
    let at = pickCursor;
    let skipped = 0;
    for (;;) {
      if (allied[pickOrder[at]!] === 0) {
        if (skipped === position) break;
        skipped++;
      }
      at++;
    }
    const teamI = pickOrder[at]!;
    allied[teamI] = 1;
    simulatedAllied++;
    return teamI;
  };

  /**
   * One award field member's award points for one draw, roster or award only.
   */
  const knownAwardPoints = input.knownAwardPoints;
  const slate = slateAssignments;
  const drawAwardPoints = (i: number): number => {
    if (knownAwardPoints !== undefined) {
      // Posted: no randomness consumed. Absent scores 0.
      return knownAwardPoints.get(awardField[i]!.teamKey) ?? 0;
    }
    // Pinned order: Impact, the 8 point award, then a judged award. No randomness
    // for a zero chance. The highest single award is kept, never a stack.
    const chances = slate![i]!;
    const impactWon = chances.impact > 0 ? ledgerRng() < chances.impact : false;
    const eightWon = chances.eight > 0 ? ledgerRng() < chances.eight : false;
    const judgedWon = chances.judged > 0 ? ledgerRng() < chances.judged : false;
    const base = impactWon
      ? IMPACT_AWARD_POINTS
      : eightWon
        ? ROOKIE_ALL_STAR_AWARD_POINTS
        : judgedWon
          ? AWARD_POINT_SUPPORT[1]!
          : 0;
    const composed = base * weight;
    // A backstop: an out of range typed array write would silently drop the draw.
    return composed > ceilings.award ? ceilings.award : composed;
  };

  let drawIndex = 0;

  // Captured from the first draw for `captainFacts`; every draw ranks the same then.
  const wantsCaptainFacts = randomDraft && input.remainingMatches.length === 0;
  let fixedOrder: number[] | undefined;
  simulateRanks(input.remainingMatches, baselines, draws, rankRng, (order) => {
    if (wantsCaptainFacts && fixedOrder === undefined) fixedOrder = Array.from({ length: teamCount }, (_, rank) => order[rank]!);
    // The order (draft, bracket, awards) DEFINES the ledger stream. Changing it
    // changes every seeded output.
    const ledgerDrawsBefore = ledgerDrawCount;
    const pickDrawsBefore = pickDrawCount;
    bracketSetIds.length = 0;

    // 1. The finishing order, read in place from `simulateRanks`'s reused buffer.
    for (let rank = 0; rank < teamCount; rank++) {
      qual[order[rank]!] = qualPointsByRank[rank]!;
    }

    // 2. The draft. No randomness without `pickPositionPmf`; with it, one pick
    //    stream value per turn. The ledger stream is untouched either way.
    for (let n = 0; n < allianceCount; n++) {
      allianceMemberIndices[n]!.length = 0;
      allianceMemberSlots[n]!.length = 0;
      allianceRosters[n]!.length = 0;
      allianceTeamKeys[n]!.length = 0;
    }
    for (let i = 0; i < teamCount; i++) {
      allied[i] = 0;
      selection[i] = 0;
      selectionSlot[i] = ROUTE_UNSET;
      selectionAlliance[i] = 0;
    }

    if (suppliedAlliances !== undefined) {
      // Announced alliances: real slots and rosters, no draft.
      for (const alliance of suppliedAlliances) {
        const n = alliance.allianceNumber - 1;
        alliance.memberIndices.forEach((teamI, member) => {
          // TBA's own slot, not the position in the filtered list.
          const slot = alliance.memberSlots[member]!;
          allied[teamI] = 1;
          allianceMemberIndices[n]!.push(teamI);
          allianceMemberSlots[n]!.push(slot);
          selection[teamI] = selectionPointsBySlotAndAlliance[slot]![alliance.allianceNumber]!;
          selectionSlot[teamI] = slot;
          selectionAlliance[teamI] = alliance.allianceNumber;
        });
      }
    } else {
      // Progressive captain rule: the cursor never rewinds, since a team before
      // it is always allied.
      orderBuffer = order;
      captainCursor = 0;
      pickCursor = 0;
      simulatedAllied = 0;

      // Both rounds run over the drafted alliances only. Round one: captain then first pick.
      for (let allianceNumber = 1; allianceNumber <= draftedCount; allianceNumber++) {
        const n = allianceNumber - 1;
        const captain = claimNextByRank();
        simulatedAllied++;
        allianceMemberIndices[n]!.push(captain);
        allianceMemberSlots[n]!.push(0);
        selection[captain] = selectionPointsBySlotAndAlliance[0]![allianceNumber]!;
        selectionSlot[captain] = 0;
        selectionAlliance[captain] = allianceNumber;
        const firstPick = pickPmf === undefined ? claimNextByTotal() : claimByPosition(pickPmf.firstPick);
        allianceMemberIndices[n]!.push(firstPick);
        allianceMemberSlots[n]!.push(1);
        selection[firstPick] = selectionPointsBySlotAndAlliance[1]![allianceNumber]!;
        selectionSlot[firstPick] = 1;
        selectionAlliance[firstPick] = allianceNumber;
      }
      // Round two runs k down to 1.
      for (let allianceNumber = draftedCount; allianceNumber >= 1; allianceNumber--) {
        const n = allianceNumber - 1;
        const secondPick = pickPmf === undefined ? claimNextByTotal() : claimByPosition(pickPmf.secondPick);
        allianceMemberIndices[n]!.push(secondPick);
        allianceMemberSlots[n]!.push(2);
        selection[secondPick] = selectionPointsBySlotAndAlliance[2]![allianceNumber]!;
        selectionSlot[secondPick] = 2;
        selectionAlliance[secondPick] = allianceNumber;
      }
    }

    for (let n = 0; n < allianceCount; n++) {
      const members = allianceMemberIndices[n]!;
      const slotsN = allianceMemberSlots[n]!;
      const rosterN = allianceRosters[n]!;
      const keysN = allianceTeamKeys[n]!;
      members.forEach((teamI, member) => {
        // A backup robot replaces a robot, so only the first three slots are
        // priced. Test the pick SLOT, not the array position.
        if (slotsN[member]! < DRAFTED_ALLIANCE_SIZE) rosterN.push(roster[teamI]!);
        keysN.push(baselines[teamI]!.teamKey);
      });
    }

    // 3. The playoffs.
    for (let i = 0; i < teamCount; i++) elim[i] = 0;
    if (input.knownElimPoints !== undefined) {
      // Playoffs done: do not route, or the ledger stream shifts.
      const known = input.knownElimPoints;
      for (let i = 0; i < teamCount; i++) elim[i] = known.get(baselines[i]!.teamKey) ?? 0;
    } else if (usesEightAllianceBracket) {
      const routed = routeBracket((allianceA, allianceB, setId, matchNumber) => {
        bracketSetIds.push(setId);
        // A played match returns its real winner and consumes no randomness.
        const played = playedDecisions?.get(bracketDecisionKey(setId, matchNumber));
        if (played !== undefined) return played;
        // A filler alliance forfeits, and filler against filler goes to the lower
        // number. No randomness, no rating.
        const fillerA = allianceRosters[allianceA - 1]!.length === 0;
        const fillerB = allianceRosters[allianceB - 1]!.length === 0;
        if (fillerA && fillerB) return allianceA < allianceB ? allianceA : allianceB;
        if (fillerA) return allianceB;
        if (fillerB) return allianceA;
        // The final's matches are independent draws: no series momentum.
        return decideBracketMatch(
          allianceA,
          allianceB,
          allianceRosters[allianceA - 1]!,
          allianceRosters[allianceB - 1]!,
          setId,
          ledgerRng
        );
      });
      for (let allianceNumber = 1; allianceNumber <= allianceCount; allianceNumber++) {
        const placement = routed.placementByAlliance.get(allianceNumber)!;
        const points = playoffPoints(season, tier, placement);
        for (const teamI of allianceMemberIndices[allianceNumber - 1]!) elim[teamI] = points;
      }
    } else {
      // The non eight fallback, never a fabricated bracket.
      for (let allianceNumber = 1; allianceNumber <= allianceCount; allianceNumber++) {
        const n = allianceNumber - 1;
        const index = drawCategorical(fallbackProbabilities[n]!, ledgerRng);
        const points = fallbackPointValues[n]![index]!;
        for (const teamI of allianceMemberIndices[n]!) elim[teamI] = points;
      }
    }

    // 4. Awards, drawn in `baselines` order, independent of the field outcome
    //    (a stated limitation).
    for (let i = 0; i < teamCount; i++) award[i] = drawAwardPoints(i);

    // 4b. Award only teams, after the roster so its stream use is unchanged.
    //     Their event total is their award.
    for (let j = teamCount; j < awardFieldCount; j++) {
      const points = drawAwardPoints(j);
      awardOnlyAwardByIndex[j - teamCount]![points]! += 1;
      awardOnlyTotalByIndex[j - teamCount]![points]! += 1;
      if (eventTotalByRun !== undefined) eventTotalByRun[drawIndex * awardFieldCount + j] = points;
    }

    // 5. Accumulate.
    for (let i = 0; i < teamCount; i++) {
      const sum = qual[i]! + selection[i]! + elim[i]! + award[i]!;
      total[i] = sum;
      qualByIndex[i]![qual[i]!]! += 1;
      selectionByIndex[i]![selection[i]!]! += 1;
      elimByIndex[i]![elim[i]!]! += 1;
      awardByIndex[i]![award[i]!]! += 1;
      totalByIndex[i]![sum]! += 1;
      if (eventTotalByRun !== undefined) eventTotalByRun[drawIndex * awardFieldCount + i] = sum;

      // The route, from the same draw's buffers.
      const slot = selectionSlot[i]!;
      if (slot === ROUTE_UNSET) {
        routeNotSelected[i]! += 1;
      } else {
        const at = i * MAX_PICK_SLOTS + slot;
        routeDraws[at]! += 1;
        const points = selection[i]!;
        if (routeMinPoints[at]! === ROUTE_UNSET || points < routeMinPoints[at]!) routeMinPoints[at] = points;
        if (routeMaxPoints[at]! === ROUTE_UNSET || points > routeMaxPoints[at]!) routeMaxPoints[at] = points;
        const allianceNumber = selectionAlliance[i]!;
        if (routeAlliance[at]! === ROUTE_UNSET) routeAlliance[at] = allianceNumber;
        else if (routeAlliance[at]! !== allianceNumber) routeAlliance[at] = ROUTE_MIXED;
      }
    }

    if (observer !== undefined) {
      observer({
        draw: drawIndex,
        order,
        alliances: allianceTeamKeys,
        qual,
        selection,
        elim,
        award,
        total,
        bracketSetIds,
        ledgerDraws: ledgerDrawCount - ledgerDrawsBefore,
        // Present only with the option.
        ...(pickPmf === undefined ? {} : { pickDraws: pickDrawCount - pickDrawsBefore }),
      });
    }
    drawIndex++;
  });

  // Build the route observations once, after the last draw.
  const selectionRoutes = new Map<string, DistrictSelectionRoutes>();
  for (let i = 0; i < teamCount; i++) {
    const bySlot: DistrictSelectionRouteObservation[] = [];
    for (let slot = 0; slot < MAX_PICK_SLOTS; slot++) {
      const at = i * MAX_PICK_SLOTS + slot;
      const possible = possiblePointsBySlot[slot]!;
      const alliance = routeAlliance[at]!;
      bySlot.push({
        draws: routeDraws[at]!,
        minPoints: routeMinPoints[at]! === ROUTE_UNSET ? undefined : routeMinPoints[at]!,
        maxPoints: routeMaxPoints[at]! === ROUTE_UNSET ? undefined : routeMaxPoints[at]!,
        allianceNumber: alliance === ROUTE_UNSET || alliance === ROUTE_MIXED ? undefined : alliance,
        possibleMinPoints: possible.low,
        possibleMaxPoints: possible.high,
      });
    }
    selectionRoutes.set(baselines[i]!.teamKey, { bySlot, notSelectedDraws: routeNotSelected[i]! });
  }

  return {
    eventKey,
    draws,
    qualPoints: qualHistograms,
    selectionPoints: selectionHistograms,
    elimPoints: elimHistograms,
    awardPoints: awardHistograms,
    eventTotal: totalHistograms,
    awardSources,
    awardOrdering,
    playoffMilestones,
    selectionRoutes,
    // Optional fields below are present only when they apply, so other results stay deep equal.
    rankingFixed: input.remainingMatches.length === 0,
    ...(randomDraft ? { randomDraft: true as const } : {}),
    ...(fixedOrder !== undefined && fixedOrder.length > 0 && draftedCount > 0
      ? {
          captainFacts: {
            allianceOneCaptain: baselines[fixedOrder[0]!]!.teamKey,
            neverCaptain: fixedOrder.slice(2 * draftedCount - 1).map((index) => baselines[index]!.teamKey),
          },
        }
      : {}),
    ...(awardOnlyKeys.length > 0 ? { awardOnlyTeams: [...awardOnlyKeys] } : {}),
    ...(eventTotalByRun === undefined
      ? {}
      : { eventTotalByRun: { teamKeys: awardField.map((team) => team.teamKey), runs: draws, totals: eventTotalByRun } }),
  };
}

interface ResolvedSuppliedAlliance {
  readonly allianceNumber: number;
  /** The real members' roster indices in pick order; a filler pick is skipped. */
  readonly memberIndices: readonly number[];
  /** Parallel to `memberIndices`: each member's TBA pick slot, so a skipped filler shifts nobody. */
  readonly memberSlots: readonly number[];
}

/** Validates a supplied alliance set, collecting every problem before throwing. */
function validateSuppliedAlliances(
  input: DistrictLedgerEventInput,
  teamIndex: ReadonlyMap<string, number>,
  allianceCount: number
): readonly ResolvedSuppliedAlliance[] | undefined {
  const supplied = input.knownAlliances;
  if (supplied === undefined) return undefined;

  const problems: string[] = [];
  const seenNumbers = new Set<number>();
  const allianceOfTeam = new Map<string, number>();
  const resolved: ResolvedSuppliedAlliance[] = [];

  for (const alliance of supplied) {
    const n = alliance.allianceNumber;
    if (!Number.isInteger(n) || n < 1 || n > allianceCount) {
      problems.push(`alliance number ${n} is outside 1 through ${allianceCount}`);
      continue;
    }
    if (seenNumbers.has(n)) {
      problems.push(`alliance number ${n} appears more than once`);
      continue;
    }
    seenNumbers.add(n);
    if (alliance.picks.length === 0) {
      problems.push(`alliance ${n} carries an empty pick list`);
      continue;
    }
    if (alliance.picks.length > MAX_PICK_SLOTS) {
      problems.push(`alliance ${n} carries ${alliance.picks.length} picks, above TBA's own maximum of ${MAX_PICK_SLOTS}`);
      continue;
    }
    const memberIndices: number[] = [];
    const memberSlots: number[] = [];
    for (let slot = 0; slot < alliance.picks.length; slot++) {
      const key = alliance.picks[slot]!;
      const index = teamIndex.get(key);
      if (index === undefined) {
        // A demo robot off the roster is filler. Any other absent key is a problem.
        if (isDemoTeamKey(key)) continue;
        problems.push(`alliance ${n} names team ${key}, which is absent from the roster`);
        continue;
      }
      const priorAlliance = allianceOfTeam.get(key);
      if (priorAlliance !== undefined) {
        problems.push(`team ${key} appears on alliance ${priorAlliance} and alliance ${n}`);
        continue;
      }
      allianceOfTeam.set(key, n);
      memberIndices.push(index);
      memberSlots.push(slot);
    }
    resolved.push({ allianceNumber: n, memberIndices, memberSlots });
  }

  for (let n = 1; n <= allianceCount; n++) {
    if (!seenNumbers.has(n)) problems.push(`alliance number ${n} is missing from the supplied set`);
  }

  if (problems.length > 0) {
    throw new InvalidAllianceSetError(
      `event ${input.eventKey}: the supplied alliance set is malformed — ${problems.join("; ")}`
    );
  }
  return resolved;
}

// ---------------------------------------------------------------------------
// The grand total, and the publish-boundary encoder
// ---------------------------------------------------------------------------

/** One event's total-point distribution as an input to the grand-total convolution. */
export interface DistrictEventTotalInput {
  /** Index `i` is the count, or probability, of exactly `i` points, as in `DistrictLedgerResult`. */
  readonly counts: ArrayLike<number>;
  /** What `counts` sums to: the draw count for a live histogram, or 1 for a baked pmf. */
  readonly denominator: number;
}

/**
 * The exact convolution of a team's event totals plus rookie bonus and
 * adjustments, indexed by point value. Exact because events share no matches,
 * but conditional on a fixed SPR rating: it does not carry the correlation from
 * rating uncertainty. Zero events is a real state (a point mass at the shift).
 *
 * No publish encoder for this value: it can exceed the 256 entry pmf schema cap,
 * and it is only computed in the browser.
 */
export function convolveDistrictGrandTotal(
  eventTotals: readonly DistrictEventTotalInput[],
  rookieBonus: number,
  adjustments: number
): Float64Array {
  if (!Number.isInteger(rookieBonus)) {
    throw new NegativeDistrictShiftError(`rookieBonus must be an integer, got ${rookieBonus}`);
  }
  if (!Number.isInteger(adjustments)) {
    throw new NegativeDistrictShiftError(`adjustments must be an integer, got ${adjustments}`);
  }
  const shift = rookieBonus + adjustments;
  if (shift < 0) {
    // Never observed. Clamping would fabricate a value, so throw.
    throw new NegativeDistrictShiftError(
      `rookieBonus ${rookieBonus} plus adjustments ${adjustments} gives a combined shift of ${shift}, below zero — refusing to clamp a never-observed negative shift into a fabricated value`
    );
  }

  let current = new Float64Array(1);
  current[0] = 1;
  for (const eventTotal of eventTotals) {
    const { counts, denominator } = eventTotal;
    if (!Number.isFinite(denominator) || denominator <= 0) {
      throw new NegativeDistrictShiftError(`an event total carries a non-positive or non-finite denominator (${denominator})`);
    }
    if (counts.length === 0) {
      throw new NegativeDistrictShiftError("an event total carries an empty distribution");
    }
    const next = new Float64Array(current.length + counts.length - 1);
    for (let i = 0; i < current.length; i++) {
      const left = current[i]!;
      if (left === 0) continue;
      for (let j = 0; j < counts.length; j++) {
        const right = counts[j]!;
        if (right === 0) continue;
        next[i + j]! += left * (right / denominator);
      }
    }
    current = next;
  }

  if (shift === 0) return current;
  const shifted = new Float64Array(current.length + shift);
  shifted.set(current, shift);
  return shifted;
}

/** Offset encoding: `p[i]` is the probability of exactly `offset + i` points. */
export interface DistrictPointPmfEncoding {
  readonly offset: number;
  readonly p: readonly number[];
}

/**
 * Encodes one EVENT level histogram, trimming leading zeros into `offset` and
 * trailing zeros off. The producer must pass `p` through `roundPmf` at the
 * publish boundary; this core module does not import harness code.
 */
export function encodeDistrictPointPmf(histogram: ArrayLike<number>, draws: number): DistrictPointPmfEncoding {
  if (!Number.isFinite(draws) || draws <= 0) {
    throw new EmptyHistogramError(`draws must be a positive finite number, got ${draws}`);
  }
  let first = -1;
  let last = -1;
  for (let i = 0; i < histogram.length; i++) {
    const value = histogram[i]!;
    if (value === 0) continue;
    if (first === -1) first = i;
    last = i;
  }
  if (first === -1) {
    throw new EmptyHistogramError("the histogram carries no mass at all — refusing to encode an empty distribution");
  }
  const p: number[] = [];
  for (let i = first; i <= last; i++) p.push(histogram[i]! / draws);
  return { offset: first, p };
}
