/**
 * The District Locks row model: stages, baked pmf decode, simulation input,
 * cells, totals and projection. Pure: gathers inputs, discloses every gap and
 * calls no simulator (the Worker does).
 *
 * One distribution shape everywhere: index is the point value, plus an explicit
 * denominator (draw count, or 1 for a baked probability array).
 *
 * The secured playoff minimum: per team, the least playoff points TBA's pay rule
 * can still pay it over every way the bracket can go
 * (`packages/core/districts/securedPlayoffPoints.ts`). It is read from played
 * rows, which arrive before the points do, and only when a caller supplies them
 * (`securedElimByTeamFor`). Any row the reader cannot place credits the whole
 * event nothing, since a partial reading would overstate shares.
 *
 * `openPlayoffBounds` is the one rule of an open Playoffs category: the minimum
 * is the floor and the rest of the most it can pay is the ceiling, so the sum
 * never changes. Where TBA's own number is in hand the floor is the larger of
 * the two. `scripts/securedPlayoffCorpus.test.ts` checks no minimum exceeds what
 * TBA paid.
 *
 * The risk: the pay rule is TBA's, and a result corrected after posting could
 * lower a minimum and withdraw a Locked.
 */
import {
  convolveDistrictGrandTotal,
  type DistrictAwardProfile,
  type DistrictCaptainFacts,
  type DistrictEventTotalByRun,
  type DistrictLedgerEventInput,
  type DistrictLedgerResult,
  type DistrictSelectionRoutes,
  type SuppliedAlliance,
  ZERO_AWARD_PROFILE,
} from "../../../../../packages/core/districts/ledgerSimulation.js";
import {
  pointCellSummary,
  pointPercentiles,
  pointQuantile,
  type PointCellSummary,
  type PointPercentiles,
} from "../../../../../packages/core/districts/pointSummary.js";
import {
  allianceBracketMilestones,
  bracketDecisionsFromPlayedMatches,
  BRACKET_REGISTERED_SEASONS,
  InvalidBracketDecisionError,
  maxPlayoffPointsByPlacement,
  playoffPoints,
  routePlayedBracket,
  type AllianceBracketMilestone,
  type PlayedBracketMatch,
} from "../../../../../packages/core/districts/bracket.js";
import { maxEventPoints, type DistrictTier } from "../../../../../packages/core/districts/pointModel.js";
import { pickPositionPmfForSeason } from "../../../../../packages/core/districts/pickDraft.js";
import { districtEligibilityForField, type AwardSlateInput } from "../../../../../packages/core/districts/awardSlate.js";
import { securedPlayoffPoints, type PlayoffWinRow } from "../../../../../packages/core/districts/securedPlayoffPoints.js";
import { allianceRatingsFromMetrics, type AllianceMemberRating } from "../../../../../packages/core/algorithms/simulation/allianceWinProbability.js";
import type { SimTeamBaseline } from "../../../../../packages/core/algorithms/simulation/rankSimulation.js";
import type {
  DistrictArtifact,
  DistrictEventState,
  DistrictPointPmf,
  DistrictPreSimArtifact,
  EventArtifact,
} from "../../../../../packages/harness/pageArtifacts.js";
import { districtEventStateFinished, districtEventStateStarted } from "../../lib/liveEvent.js";
import { ALL_CATEGORIES_OPEN, districtEventCategoryFinality } from "../../../../../packages/core/districts/reservedSlots.js";
import { MAX_WINNING_ALLIANCE_SIZE } from "../../../../../packages/core/districts/champReservedSlots.js";
import {
  NO_POINTS_PRESENT,
  categoryPointsPresenceByEvent,
  corroboratedCategoryFinality,
  type CategoryPointsPresence,
} from "../../../../../packages/core/districts/categoryCorroboration.js";
import { buildQualRows, buildSimulationInputs, simulatedTeams } from "../../lib/simulationInputs.js";
import { teamNumberFromKey } from "../../lib/teamKey.js";

type DistrictTeam = DistrictArtifact["teams"][number];
type DistrictEventPoints = DistrictTeam["eventPoints"][number];

/** The four point categories, in column order. */
export const DISTRICT_CATEGORIES = ["qual", "alliance", "elim", "award"] as const;

export type DistrictCategory = (typeof DISTRICT_CATEGORIES)[number];

/** Every cell on a row. The value is also the drawer's URL cell id suffix. */
export type DistrictCellKind = DistrictCategory | "eventTotal" | "grandTotal";

/** These cells print the median form; the lumpy categories print the chance form. */
const MEDIAN_FORM_CELLS: ReadonlySet<DistrictCellKind> = new Set<DistrictCellKind>(["qual", "eventTotal", "grandTotal"]);

/** Index is the point value; `denominator` is what the array sums to. */
export interface DistrictPointDistribution {
  readonly counts: ArrayLike<number>;
  readonly denominator: number;
}

/** Which categories are decided at a position: `true` is final (grey), `false` open (blue). */
export type DistrictStageFinality = Readonly<Record<DistrictCategory, boolean>>;

/** One (team, event) stage at a position, plus what the fetch and simulation gates read. */
export interface DistrictEventStage {
  readonly final: DistrictStageFinality;
  /** False with no `state` block; every category then reads open. */
  readonly stateKnown: boolean;
  readonly started: boolean;
  readonly finished: boolean;
}

const ALL_OPEN: DistrictStageFinality = ALL_CATEGORIES_OPEN;

/**
 * What has happened on the field, from the `state` block only. It drives the
 * run, the bracket, the timeline and the not picked note. It does not say a
 * category's number is final (see `deriveLiveStage`): points can lag matches.
 *
 * Finality cascades from later stages, so a curtailed event still closes. A null
 * `qualMatchesTotal` with no later fact leaves qualification open.
 */
export function deriveStageFromState(state: DistrictEventState | undefined): DistrictEventStage {
  if (state === undefined) {
    return { final: ALL_OPEN, stateKnown: false, started: false, finished: false };
  }
  // The rule lives in `reservedSlots.ts`.
  const final: DistrictStageFinality = districtEventCategoryFinality(state);
  // Shared with the poll gate in `liveEvent.ts` so they cannot drift.
  return { final, stateKnown: true, started: districtEventStateStarted(state), finished: districtEventStateFinished(state) };
}

/**
 * Which categories' numbers are final at the live position: the stage is over
 * and the points that prove it are in the district rows
 * (`categoryCorroboration.ts`, also read by the published verdicts). An absent
 * `presence` proves nothing.
 */
export function deriveLiveStage(state: DistrictEventState | undefined, presence: CategoryPointsPresence | undefined): DistrictEventStage {
  if (state === undefined) {
    return { final: ALL_OPEN, stateKnown: false, started: false, finished: false };
  }
  const final: DistrictStageFinality = corroboratedCategoryFinality(state, presence ?? NO_POINTS_PRESENT);
  return { final, stateKnown: true, started: districtEventStateStarted(state), finished: final.qual && final.alliance && final.elim && final.award };
}

/** Decodes the `{o, p}` offset encoding, once, at the artifact boundary. */
export function decodeDistrictPointPmf(pmf: DistrictPointPmf): DistrictPointDistribution {
  const counts = new Float64Array(pmf.o + pmf.p.length);
  for (let i = 0; i < pmf.p.length; i++) counts[pmf.o + i] = pmf.p[i]!;
  return { counts, denominator: 1 };
}

/** A point mass: what a final category adds to a total. */
export function pointMassDistribution(points: number): DistrictPointDistribution {
  const value = Math.max(0, Math.round(points));
  const counts = new Float64Array(value + 1);
  counts[value] = 1;
  return { counts, denominator: 1 };
}

// The row model.

/**
 * The routes onto an alliance the runs took, shared by the cell headline and the
 * drawer list. The histogram cannot separate captain from pick, since both earn
 * the same points. Absent on a baked event, which is disclosed in
 * `gaps.eventsWithUnknownSelectionRoutes`.
 */
export interface DistrictSelectionRouteView {
  /** The joint draw's own per-route counts for this team. */
  readonly routes: DistrictSelectionRoutes;
  /** The same denominator as the cell's distribution. */
  readonly denominator: number;
  /**
   * The alliances were supplied, so a route no run took is impossible. A fixed
   * ranking alone is not enough: the picks are still drawn.
   */
  readonly draftFixed: boolean;
  /** At a fixed ranking: rank 1 always captains alliance 1; a low enough rank never captains. */
  readonly captainFact?: "allianceOne" | "never";
}

/** The Playoffs cell carries the same view, to tell not picked from fifth to eighth. */
export function selectionRouteViewFor(
  eventDistributions: DistrictEventDistributions | undefined,
  teamKey: string,
  denominator: number
): DistrictSelectionRouteView | undefined {
  const routes = eventDistributions?.selectionRoutesByTeam?.get(teamKey);
  if (routes === undefined || eventDistributions?.draftFixed === undefined) return undefined;
  const facts = eventDistributions.captainFacts;
  const captainFact =
    facts === undefined ? undefined : facts.allianceOneCaptain === teamKey ? "allianceOne" : facts.neverCaptain.includes(teamKey) ? "never" : undefined;
  return { routes, denominator, draftFixed: eventDistributions.draftFixed, ...(captainFact !== undefined ? { captainFact } : {}) };
}

/**
 * What the bracket has ruled out for a team still alive: `finalist` means top
 * four is secured, `winner` means it is in the final. A decided placement is a
 * grey cell instead.
 */
export type DistrictPlayoffMilestone = { readonly kind: "finalist" } | { readonly kind: "winner" };

/** One rendered cell: a grey final integer, a blue open distribution, or an honest unavailable. */
export type DistrictLedgerCell =
  | {
      readonly id: string;
      readonly cell: DistrictCellKind;
      readonly kind: "final";
      readonly earned: number;
  /**
   * A bracket settled value above zero that is not TBA's number yet. Prints
   * `up to N`, since TBA prorates a robot that sat out. Display only, and never
   * written as `false`, so unflagged cells carry no key.
   */
      readonly upTo?: true;
    }
  | {
      readonly id: string;
      readonly cell: DistrictCellKind;
      readonly kind: "open";
      readonly summary: PointCellSummary;
      readonly distribution: DistrictPointDistribution;
      /** The axis ceiling this cell's histogram is drawn on — always `maxEventPoints`-derived, never a literal. */
      readonly ceiling: number;
      /** Present only on a Playoffs cell whose bracket has already ruled out its lower finishes — see `DistrictPlayoffMilestone`. */
      readonly playoffMilestone?: DistrictPlayoffMilestone;
  /** On Alliance selection and Playoffs cells, each with its own denominator. Check `cell.cell` first. */
      readonly selection?: DistrictSelectionRouteView;
  /**
   * The team is on no alliance after selection. Still an open cell with the
   * whole ceiling, since a backup call can still pay. Never written as `false`.
   */
      readonly notPicked?: true;
  /**
   * A Champ DCMP cell whose division value was moved up by finals points already
   * earned. No named outcome covers it, so it draws a histogram and prints the
   * median form. Never written as `false`.
   */
      readonly shiftedByFinals?: true;
  /** A still alive team's secured minimum, when above 0. */
      readonly securedAtLeast?: number;
    }
  | {
      readonly id: string;
      readonly cell: DistrictCellKind;
      readonly kind: "unavailable";
  /**
   * The data or run for this event is still loading, so the cell says pending.
   * Not a new `kind`, so computations keyed on `unavailable` are unchanged.
   * Never written as `false`.
   */
      readonly pending?: true;
    };

/** One district-tier event row for one team. */
export interface DistrictLedgerEventRow {
  readonly eventKey: string;
  readonly eventName: string;
  readonly week: number | null;
  readonly stage: DistrictEventStage;
  readonly cells: readonly DistrictLedgerCell[];
  readonly eventTotal: DistrictLedgerCell;
  /** TBA's per component row, if published. A rewind subtracts these from the district total. */
  readonly earned: DistrictEventPoints | undefined;
  /** This event's per-tier ceiling for a wholly unstarted row, as `remainingEvents.maxPoints` published it. `undefined` for an event the team has already played. */
  readonly remainingMaxPoints: number | undefined;
  /** Set when the bracket has decided this team's placement while the Playoffs stage is open. */
  readonly settledElim?: SettledPlayoffs;
  /** The secured minimum, only when above 0. */
  readonly securedElim?: number;
}

/** A knocked out team's settled Playoffs category. */
export interface SettledPlayoffs {
  /** What the cell prints. */
  readonly points: number;
  /**
   * `points` is TBA's own final `elim`. Otherwise it is the placement table
   * value, which TBA can prorate down.
   */
  readonly exact: boolean;
  /**
   * The most the placement can still pay (0 when exact), read by the lock math.
   * For second place it follows the manual's wording (section 11.1.3), though TBA
   * has never paid a losing finalist above base. A high ceiling only delays a lock.
   */
  readonly ceiling: number;
}

/** One team: district tier rows, grand total and projection. */
export interface DistrictLedgerTeam {
  readonly teamKey: string;
  readonly teamNumber: number;
  readonly nickname: string;
  readonly rows: readonly DistrictLedgerEventRow[];
  /** District tier event count, 0 to 4 or so; never assume two. */
  readonly rowCount: number;
  /** The artifact's own `pointTotal` minus every dcmp-tier event total: the district-tier earned number at the end of the artifact. */
  readonly earnedDistrictTotal: number;
  /** The earned number at the position: what the Team cell prints and the sort's first tie break. */
  readonly earnedAtPosition: number;
  readonly grandTotal: DistrictLedgerCell;
  /** The continuous median of the predicted grand total, or the earned district-tier total for a team with no open category. */
  readonly projection: number;
  readonly hasOpenCategory: boolean;
  /** 1-based index in the sorted order — the position number the Team cell prints and the status projection consumes. */
  readonly position: number;
  /** TBA's own rookie bonus (10 in a first season, 5 in a second, else 0), already inside `pointTotal` and the grand total; carried so the Team cell and the drawer can print it. */
  readonly rookieBonus: number;
}

/** One event's share of a team's grand total, for the drawer. `open` is absent where settled. */
export interface DistrictEventContribution {
  readonly eventKey: string;
  readonly eventName: string;
  readonly earned: number | undefined;
  readonly open: PointPercentiles | undefined;
}

/** Per event contributions, derived from the rows so they match the table. */
export function districtEventContributions(team: DistrictLedgerTeam): readonly DistrictEventContribution[] {
  return team.rows.map((row) => ({
    eventKey: row.eventKey,
    eventName: row.eventName,
    earned: row.earned?.total,
    open:
      row.eventTotal.kind === "open"
        ? pointPercentiles(row.eventTotal.distribution.counts, row.eventTotal.distribution.denominator)
        : undefined,
  }));
}

/** Every gap the assembly could not close. An absorbed gap becomes a plausible wrong distribution. */
export interface DistrictLedgerGaps {
  /** Events in progress (or reopened) whose event artifact could not be fetched. */
  readonly missingEventArtifacts: readonly string[];
  /** Events whose qualification rows carried no usable pmf pair, so those matches are excluded from the run. */
  readonly eventsWithExcludedMatches: readonly string[];
  /** Teams with no `awardProfile`. */
  readonly teamsWithoutAwardProfile: readonly string[];
  /** Events whose `fieldSize` fell back to the roster length because the event artifact publishes none. */
  readonly eventsWithFallbackFieldSize: readonly string[];
  /** Events whose published alliance list was not yet final, so it was dropped and the draft simulated rather than priced from a partial bracket — see `alliancesAreFinal`. */
  readonly eventsWithPartialAllianceList: readonly string[];
  /** Events carrying a played elimination row whose two sides could not both be resolved to one alliance, so that match was left out of the bracket conditioning — see `playedBracketMatchesFor`. */
  readonly eventsWithUnresolvedElimMatches: readonly string[];
  /** Events with an Alliance selection distribution but no route counts (baked events). */
  readonly eventsWithUnknownSelectionRoutes: readonly string[];
  /** Events the Worker could not price at all, with the error class that refused. */
  readonly unavailableEvents: readonly { readonly eventKey: string; readonly name: string }[];
  /** Teams whose row build refused; see `buildTeam`. */
  readonly teamsWithUnavailableGrandTotal: readonly string[];
}

// District tier event collection.

/** One event at ONE tier a team is entered in, from `eventPoints` and `remainingEvents` unioned by event key. */
export interface DistrictTierEventEntry {
  readonly eventKey: string;
  readonly eventName: string;
  readonly week: number | null;
  readonly state: DistrictEventState | undefined;
  readonly earned: DistrictEventPoints | undefined;
  readonly remainingMaxPoints: number | undefined;
}

/** A team's events at one tier in week order, null week last, then by name. */
export function tierEvents(team: DistrictTeam, tier: DistrictTier): DistrictTierEventEntry[] {
  const byKey = new Map<string, DistrictTierEventEntry>();
  for (const row of team.eventPoints) {
    if (row.tier !== tier) continue;
    byKey.set(row.eventKey, { eventKey: row.eventKey, eventName: row.eventName, week: row.week, state: row.state, earned: row, remainingMaxPoints: undefined });
  }
  for (const row of team.remainingEvents) {
    if (row.tier !== tier) continue;
    const existing = byKey.get(row.eventKey);
    if (existing === undefined) {
      byKey.set(row.eventKey, {
        eventKey: row.eventKey,
        eventName: row.eventName,
        week: row.week,
        state: row.state,
        earned: undefined,
        remainingMaxPoints: row.maxPoints,
      });
    } else {
      byKey.set(row.eventKey, {
        ...existing,
        state: existing.state ?? row.state,
        remainingMaxPoints: existing.remainingMaxPoints ?? row.maxPoints,
      });
    }
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.week !== b.week) {
      if (a.week === null) return 1;
      if (b.week === null) return -1;
      return a.week - b.week;
    }
    return a.eventName.localeCompare(b.eventName);
  });
}

/** District tier events only. DCMP rows belong to Champ Locks. */
export function districtTierEvents(team: DistrictTeam): DistrictTierEventEntry[] {
  return tierEvents(team, "district");
}

/** Events started and not finished at now: the ones fetched and simulated. */
export function inProgressDistrictEventKeys(artifact: DistrictArtifact): string[] {
  const keys = new Set<string>();
  for (const team of artifact.teams) {
    for (const entry of districtTierEvents(team)) {
      const stage = deriveStageFromState(entry.state);
      if (stage.started && !stage.finished) keys.add(entry.eventKey);
    }
  }
  return [...keys].sort();
}

/** `deriveLiveStage` for every event at these tiers. The first entry seen wins. */
export function liveStageByEvent(artifact: DistrictArtifact, tiers: readonly DistrictTier[]): Map<string, DistrictStageFinality> {
  const presence = categoryPointsPresenceByEvent(artifact.teams, artifact.year);
  const map = new Map<string, DistrictStageFinality>();
  for (const tier of tiers) {
    for (const team of artifact.teams) {
      for (const entry of tierEvents(team, tier)) {
        if (map.has(entry.eventKey)) continue;
        map.set(entry.eventKey, deriveLiveStage(entry.state, presence.get(entry.eventKey)).final);
      }
    }
  }
  return map;
}

/** Every district-tier event key in the artifact, in a stable order — the superset the timeline and the baked fetch both narrow from. */
export function allDistrictTierEventKeys(artifact: DistrictArtifact): string[] {
  const keys = new Set<string>();
  for (const team of artifact.teams) for (const entry of districtTierEvents(team)) keys.add(entry.eventKey);
  return [...keys].sort();
}

// The per event simulation input.

/** What `buildDistrictEventSimulationInput` returns: the input itself, or the reason it could not be built. */
export type DistrictEventInputResult =
  | {
      readonly ok: true;
      readonly input: DistrictLedgerEventInput;
      readonly fieldSizeFellBack: boolean;
      readonly excludedMatchCount: number;
      /** The event artifact published an alliance list that is not yet final, so it was dropped and the draft is simulated — see `alliancesAreFinal`. */
      readonly allianceListIsPartial: boolean;
      /** Played elimination rows whose two sides could not both be resolved to one alliance, so the whole match was left out of the conditioning. */
      readonly unresolvedElimMatchKeys: readonly string[];
  /** Backups on the field that no pick list names. Only for bracket facts, never in `input`. */
      readonly fieldBackups: readonly FieldBackup[];
    }
  | { readonly ok: false; readonly reason: "no-qual-rows" };

/**
 * Maps the wire award buckets onto the measured keys. Absent prior counts stay
 * absent; defaulting to 0 would mark the team undecorated.
 */
export function awardProfileFor(team: DistrictTeam): DistrictAwardProfile | undefined {
  const profile = team.awardProfile;
  if (profile === undefined) return undefined;
  const bucket = profile.bucket === "none" ? "none" : profile.bucket === "oneOrTwo" ? "one-or-two" : "three-or-more";
  return {
    bucket,
    rookieState: profile.rookie ? "rookie" : "veteran",
    ...(profile.priorJudgedAwards === undefined ? {} : { priorJudgedAwards: profile.priorJudgedAwards }),
    ...(profile.priorImpactWins === undefined ? {} : { priorImpactWins: profile.priorImpactWins }),
  };
}

/**
 * A team with no published profile counts as having no decorations, so one guest
 * team cannot blank a whole event. The lock math still treats it as a rookie,
 * the wider and safer side.
 */
export { ZERO_AWARD_PROFILE };

/** `awardProfileFor`, with the zero profile standing in for a team that has none or is not on the district artifact at all. */
export function awardProfileOrZero(team: DistrictTeam | undefined): DistrictAwardProfile {
  return (team === undefined ? undefined : awardProfileFor(team)) ?? ZERO_AWARD_PROFILE;
}

/**
 * The baseline once every qualification row is played, where there is no start
 * key for `buildSimulationInputs`. `rp` is published at 2 decimals, so
 * `round(rp * denominator)` recovers the integer total.
 */
function finishedQualBaselines(artifact: EventArtifact): SimTeamBaseline[] {
  // `simulatedTeams`, so a playoff only demo robot does not widen `fieldSize`.
  return simulatedTeams(artifact).map((team) => {
    if (team.rp === undefined) return { teamKey: team.teamKey, earnedRpSum: 0, matchesPlayed: 0 };
    const denominator = team.record === undefined ? 0 : team.record.wins + team.record.losses + team.record.ties;
    if (denominator <= 0) return { teamKey: team.teamKey, earnedRpSum: 0, matchesPlayed: 0 };
    return { teamKey: team.teamKey, earnedRpSum: Math.round(team.rp * denominator), matchesPlayed: denominator };
  });
}

/** TBA's picks as supplied alliances; validated downstream. */
function suppliedAlliances(artifact: EventArtifact): readonly SuppliedAlliance[] | undefined {
  const alliances = artifact.alliances;
  if (alliances === undefined || alliances.length === 0) return undefined;
  return alliances.map((alliance) => ({ allianceNumber: alliance.allianceNumber, picks: [...alliance.picks] }));
}

/** What `playedBracketMatchesFor` reads, structurally, so scripts can build one without an artifact. */
export interface BracketSourceEvent {
  readonly alliances?: readonly { readonly allianceNumber: number; readonly picks: readonly string[] }[];
  readonly matches: readonly {
    readonly matchKey: string;
    readonly compLevel: string;
    readonly setNumber: number;
    readonly matchNumber: number;
    readonly redTeams: readonly string[];
    readonly blueTeams: readonly string[];
    readonly actualWinner?: "red" | "blue" | "tie";
  }[];
}

/** A team on a played playoff side that no pick list names. */
export interface FieldBackup {
  readonly teamKey: string;
  readonly allianceNumber: number;
}

/** What `playedBracketMatchesFor` resolved, and what it could not — a disclosed gap rather than a silent drop. */
export interface PlayedBracketMatchesResult {
  readonly matches: readonly PlayedBracketMatch[];
  /** The match keys whose two sides could not both be resolved to exactly one alliance. */
  readonly unresolvedMatchKeys: readonly string[];
  /** Present only when there is a backup. */
  readonly fieldBackups?: readonly FieldBackup[];
}

/**
 * Played elimination rows as alliance numbered decisions: the one place color
 * becomes an alliance number.
 *
 * A side resolves when all its listed teams are on one alliance, which tolerates
 * a backup robot; otherwise the match is disclosed, since a wrong mapping
 * rewrites every later placement. Unlisted teams are returned in
 * `fieldBackups`. A row with no winner is skipped (a tie's replay decides).
 * `onlyMatchKeys` limits a rewound stop to rows at or before its cut.
 */
export function playedBracketMatchesFor(artifact: BracketSourceEvent, onlyMatchKeys?: ReadonlySet<string>): PlayedBracketMatchesResult {
  const alliances = artifact.alliances;
  if (alliances === undefined || alliances.length === 0) return { matches: [], unresolvedMatchKeys: [] };

  const allianceByTeam = new Map<string, number>();
  for (const alliance of alliances) {
    for (const pick of alliance.picks) allianceByTeam.set(pick, alliance.allianceNumber);
  }
  const allianceOfSide = (teamKeys: readonly string[]): number | undefined => {
    const numbers = new Set<number>();
    for (const teamKey of teamKeys) {
      const allianceNumber = allianceByTeam.get(teamKey);
      if (allianceNumber !== undefined) numbers.add(allianceNumber);
    }
    return numbers.size === 1 ? [...numbers][0] : undefined;
  };

  const matches: PlayedBracketMatch[] = [];
  const unresolvedMatchKeys: string[] = [];
  const fieldBackups: FieldBackup[] = [];
  const seenBackups = new Set<string>();
  const noteBackups = (teamKeys: readonly string[], allianceNumber: number): void => {
    for (const teamKey of teamKeys) {
      if (allianceByTeam.has(teamKey)) continue;
      const id = `${teamKey}@${String(allianceNumber)}`;
      if (seenBackups.has(id)) continue;
      seenBackups.add(id);
      fieldBackups.push({ teamKey, allianceNumber });
    }
  };
  for (const match of artifact.matches) {
    if (match.compLevel === "qm") continue;
    if (onlyMatchKeys !== undefined && !onlyMatchKeys.has(match.matchKey)) continue;
    const red = allianceOfSide(match.redTeams);
    const blue = allianceOfSide(match.blueTeams);
    if (red === undefined || blue === undefined || red === blue) {
      unresolvedMatchKeys.push(match.matchKey);
      continue;
    }
    // A row with a result was played, a tie included: every robot on it was on the field.
    if (match.actualWinner !== undefined) {
      noteBackups(match.redTeams, red);
      noteBackups(match.blueTeams, blue);
    }
    const winningAllianceNumber = match.actualWinner === "red" ? red : match.actualWinner === "blue" ? blue : undefined;
    if (winningAllianceNumber === undefined) continue;
    matches.push({
      compLevel: match.compLevel,
      setNumber: match.setNumber,
      matchNumber: match.matchNumber,
      winningAllianceNumber,
    });
  }
  return fieldBackups.length === 0 ? { matches, unresolvedMatchKeys } : { matches, unresolvedMatchKeys, fieldBackups };
}

/** Bracket size before alliances are announced. District events since 2023 all use eight. */
const DEFAULT_DISTRICT_ALLIANCE_COUNT = 8;

/** Picks a finished alliance has at least (a fourth is a backup). */
const DISTRICT_FINAL_ALLIANCE_PICKS = 3;

/**
 * Whether selection is finished. The list appears while it is still growing, and
 * a partial list passed as `allianceCount` would price playoffs from the
 * divisioned DCMP pmf. `validateSuppliedAlliances` does not catch that. A list
 * that is not final is dropped and disclosed.
 */
function alliancesAreFinal(alliances: readonly SuppliedAlliance[], expectedCount: number): boolean {
  if (alliances.length !== expectedCount) return false;
  return alliances.every((alliance) => alliance.picks.length >= DISTRICT_FINAL_ALLIANCE_PICKS);
}

/** Each listed pick's secured minimum at the position. Empty where nothing may be credited. */
export function securedElimByTeamFor(event: BracketSourceEvent, season: number, tier: DistrictTier, onlyMatchKeys?: ReadonlySet<string>): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  const alliances = event.alliances;
  if (alliances === undefined || alliances.length !== DEFAULT_DISTRICT_ALLIANCE_COUNT) return out;
  if (!alliances.every((alliance) => alliance.picks.length >= DISTRICT_FINAL_ALLIANCE_PICKS)) return out;
  const allianceByTeam = new Map<string, number>();
  for (const alliance of alliances) {
    for (const pick of alliance.picks) {
      // A team two lists name: the rows cannot say which alliance it played for.
      if (allianceByTeam.has(pick)) return out;
      allianceByTeam.set(pick, alliance.allianceNumber);
    }
  }
  const allianceOfSide = (teamKeys: readonly string[]): number | undefined => {
    const numbers = new Set<number>();
    for (const teamKey of teamKeys) {
      const allianceNumber = allianceByTeam.get(teamKey);
      if (allianceNumber !== undefined) numbers.add(allianceNumber);
    }
    return numbers.size === 1 ? [...numbers][0] : undefined;
  };
  const rows: PlayoffWinRow[] = [];
  for (const match of event.matches) {
    if (match.compLevel === "qm") continue;
    if (onlyMatchKeys !== undefined && !onlyMatchKeys.has(match.matchKey)) continue;
    // Only a decisive row pays: a tie and an unplayed row pay nobody.
    if (match.actualWinner !== "red" && match.actualWinner !== "blue") continue;
    const red = allianceOfSide(match.redTeams);
    const blue = allianceOfSide(match.blueTeams);
    // A decisive row this tab cannot map: a missing win would overstate a share, so nothing is credited here.
    if (red === undefined || blue === undefined || red === blue) return out;
    rows.push({
      compLevel: match.compLevel,
      setNumber: match.setNumber,
      matchNumber: match.matchNumber,
      winningAllianceNumber: match.actualWinner === "red" ? red : blue,
      winningTeams: [...(match.actualWinner === "red" ? match.redTeams : match.blueTeams)],
    });
  }
  if (rows.length === 0) return out;
  for (const [teamKey, points] of securedPlayoffPoints(season, tier, alliances.length, rows)) {
    // Listed picks only: a backup no list names keeps its whole open cell, as its Playoffs cell says.
    if (points > 0 && allianceByTeam.has(teamKey)) out.set(teamKey, points);
  }
  return out;
}

/** `{ securedElimByTeam }` for a distributions entry, or `{}` where no team has a credit. */
export function securedElimEntry(event: BracketSourceEvent, season: number, tier: DistrictTier, onlyMatchKeys?: ReadonlySet<string>): { readonly securedElimByTeam?: ReadonlyMap<string, number> } {
  const securedElimByTeam = securedElimByTeamFor(event, season, tier, onlyMatchKeys);
  return securedElimByTeam.size === 0 ? {} : { securedElimByTeam };
}

/**
 * The one rule for how an open Playoffs category enters the lock bounds. Exact
 * settled: the floor is the larger of TBA's number and the secured minimum.
 * Otherwise the minimum is the floor and the rest of the most is the ceiling.
 */
export function openPlayoffBounds(row: { readonly settledElim?: SettledPlayoffs | undefined; readonly securedElim?: number | undefined }, wholeCeiling: number): { readonly floor: number; readonly ceiling: number } {
  const settled = row.settledElim;
  if (settled !== undefined && settled.exact) return { floor: Math.max(settled.points, row.securedElim ?? 0), ceiling: 0 };
  const most = settled === undefined ? wholeCeiling : settled.ceiling;
  const secured = Math.max(0, Math.min(row.securedElim ?? 0, most));
  return { floor: secured, ceiling: most - secured };
}

/**
 * What a final Playoffs category counts beyond TBA's posted number. Above 0 only
 * while that number is older than the played rows.
 */
export function securedBeyondPosted(row: { readonly earned?: { readonly elim: number } | undefined; readonly securedElim?: number | undefined }): number {
  return Math.max(0, (row.securedElim ?? 0) - (row.earned?.elim ?? 0));
}

/** What the lock math counts for one row. Display only, to keep printed totals at or above it. */
export function rowCountedPoints(row: Pick<DistrictLedgerEventRow, "stage" | "earned" | "settledElim" | "securedElim">): number {
  let counted = 0;
  if (row.earned !== undefined) {
    for (const category of DISTRICT_CATEGORIES) if (row.stage.final[category]) counted += row.earned[category];
  }
  return counted + (row.stage.final.elim ? securedBeyondPosted(row) : openPlayoffBounds(row, Infinity).floor);
}

export interface BuildDistrictEventInputOptions {
  readonly eventKey: string;
  readonly season: number;
  readonly eventArtifact: EventArtifact;
  readonly districtArtifact: DistrictArtifact;
  /** What has happened on the field. Decides alliances, their count and the bracket. */
  readonly stage: DistrictStageFinality;
  /**
   * Which of TBA's numbers are final. Gates known playoff and award points, so a
   * stale number is never read as the result. Absent reads `stage`.
   */
  readonly pointsFinal?: DistrictStageFinality;
  /** The first unplayed qualification row, or `null` when qualification is done. */
  readonly startMatchKey: string | null;
  /**
   * Condition the bracket on every played elimination match. True only at the
   * live position: a rewound stop must not see later results, and `stage` cannot
   * tell the two apart.
   */
  readonly conditionOnPlayedElims?: boolean;
  /** A rewound stop's played playoff rows at or before its cut. */
  readonly asOfPlayedElimMatchKeys?: readonly string[];
  /** Point tier, default `"district"`. The Champ tab passes `"dcmp"`. */
  readonly tier?: DistrictTier;
  /**
   * A rewound stop's baselines. When present `startMatchKey` is not read, and the
   * Web Worker fills in the remaining matches and ratings.
   */
  readonly asOfBaselines?: readonly SimTeamBaseline[];
  /** Built by the caller at the same position. Without it, an event with unposted awards reads unavailable. */
  readonly awardSlate?: AwardSlateInput;
}

/**
 * One event's `simulateDistrictEvent` input. Known stage members are supplied
 * only for stages closed at this position, so a rewind reopens them.
 */
export function buildDistrictEventSimulationInput(options: BuildDistrictEventInputOptions): DistrictEventInputResult {
  const { eventKey, season, eventArtifact, districtArtifact, stage, startMatchKey, tier = "district" } = options;
  const qualRows = buildQualRows(eventArtifact);

  let baselines: readonly SimTeamBaseline[];
  let remainingMatches: DistrictLedgerEventInput["remainingMatches"];
  let excludedMatchCount = 0;

  if (options.asOfBaselines !== undefined) {
    if (options.asOfBaselines.length === 0) return { ok: false, reason: "no-qual-rows" };
    baselines = options.asOfBaselines;
    remainingMatches = [];
  } else if (startMatchKey === null) {
    if (qualRows.length === 0 && eventArtifact.teams.length === 0) return { ok: false, reason: "no-qual-rows" };
    baselines = finishedQualBaselines(eventArtifact);
    remainingMatches = [];
  } else {
    const assembled = buildSimulationInputs(eventArtifact, startMatchKey);
    if (assembled === null) return { ok: false, reason: "no-qual-rows" };
    baselines = assembled.baselines;
    remainingMatches = assembled.remainingMatches;
    excludedMatchCount = assembled.excludedMatchKeys.length;
  }

  const rosterKeys = baselines.map((baseline) => baseline.teamKey);
  const metricsByTeam: Record<string, EventArtifact["teams"][number]["metrics"] | undefined> = {};
  for (const team of eventArtifact.teams) metricsByTeam[team.teamKey] = team.metrics;
  const ratings = new Map<string, AllianceMemberRating>(
    options.asOfBaselines !== undefined
      ? []
      : allianceRatingsFromMetrics(rosterKeys, metricsByTeam).map((rating) => [rating.teamKey, rating] as const)
  );

  const awardProfiles = new Map<string, DistrictAwardProfile>();
  const districtTeamByKey = new Map(districtArtifact.teams.map((team) => [team.teamKey, team] as const));
  // Every roster team gets a profile; see `ZERO_AWARD_PROFILE`.
  for (const teamKey of rosterKeys) awardProfiles.set(teamKey, awardProfileOrZero(districtTeamByKey.get(teamKey)));

  // Award only teams: registered, schedule posted, but on no qualification row.
  // They earn no match points and only their award is drawn.
  const awardOnlyTeams: string[] = [];
  if (qualRows.length > 0) {
    const scheduled = new Set<string>(rosterKeys);
    for (const row of qualRows) {
      for (const teamKey of row.redTeams) scheduled.add(teamKey);
      for (const teamKey of row.blueTeams) scheduled.add(teamKey);
    }
    for (const team of districtArtifact.teams) {
      if (scheduled.has(team.teamKey)) continue;
      if (!tierEvents(team, tier).some((entry) => entry.eventKey === eventKey)) continue;
      awardOnlyTeams.push(team.teamKey);
    }
    awardOnlyTeams.sort();
    for (const teamKey of awardOnlyTeams) awardProfiles.set(teamKey, awardProfileOrZero(districtTeamByKey.get(teamKey)));
  }

  // The event artifact has no field size, so use the roster length and disclose it.
  const fieldSize = rosterKeys.length;

  const published = suppliedAlliances(eventArtifact);
  // A dcmp event is checked against its own published list length.
  const expectedAllianceCount = tier === "district" ? DEFAULT_DISTRICT_ALLIANCE_COUNT : (published?.length ?? DEFAULT_DISTRICT_ALLIANCE_COUNT);
  // A published list that is not yet FINAL is dropped rather than handed on as
  // a two- or four-alliance bracket — see `alliancesAreFinal`.
  const allianceListIsPartial = stage.alliance && published !== undefined && !alliancesAreFinal(published, expectedAllianceCount);
  const alliances = allianceListIsPartial ? undefined : published;
  const allianceCount = stage.alliance && alliances !== undefined ? alliances.length : DEFAULT_DISTRICT_ALLIANCE_COUNT;

  // TBA's numbers follow the number reading, not the field's `stage`.
  const points = options.pointsFinal ?? stage;
  const knownElimPoints = points.elim ? earnedPointsMap(districtArtifact, eventKey, "elim") : undefined;
  const knownAwardPoints = points.award ? earnedPointsMap(districtArtifact, eventKey, "award") : undefined;

  // A partly played bracket: live reads every played row, a rewound stop only
  // rows before its cut. "Open" is the number's reading, so until points are
  // final the rows are the source.
  const bracketUnderWay = stage.alliance && !points.elim && alliances !== undefined;
  const playedElims: PlayedBracketMatchesResult = !bracketUnderWay
    ? { matches: [], unresolvedMatchKeys: [] }
    : options.conditionOnPlayedElims === true
      ? playedBracketMatchesFor(eventArtifact)
      : options.asOfPlayedElimMatchKeys !== undefined
        ? playedBracketMatchesFor(eventArtifact, new Set(options.asOfPlayedElimMatchKeys))
        : { matches: [], unresolvedMatchKeys: [] };

  // Weighted pick draft, set at every stage (ignored with `knownAlliances`).
  const pickPositionPmf = pickPositionPmfForSeason(season);

  const input: DistrictLedgerEventInput = {
    eventKey,
    season,
    tier,
    fieldSize,
    allianceCount,
    remainingMatches,
    baselines,
    ratings,
    awardProfiles,
    ...(stage.alliance && alliances !== undefined ? { knownAlliances: alliances } : {}),
    ...(knownElimPoints !== undefined ? { knownElimPoints } : {}),
    ...(knownAwardPoints !== undefined ? { knownAwardPoints } : {}),
    ...(playedElims.matches.length > 0 ? { playedElimMatches: playedElims.matches } : {}),
    ...(awardOnlyTeams.length > 0 ? { awardOnlyTeams } : {}),
    ...(options.awardSlate === undefined
      ? {}
      : {
          awardSlate:
            options.awardSlate.role === "district"
              ? { ...options.awardSlate, eligibility: districtEligibilityForField(options.awardSlate.eligibility, [...rosterKeys, ...awardOnlyTeams].map((teamKey) => ({ teamKey }))) }
              : options.awardSlate,
        }),
    ...(pickPositionPmf !== undefined ? { pickPositionPmf } : {}),
    // Per run totals for the district advancement run.
    ...(tier === "district" ? { recordEventTotalByRun: true as const } : {}),
  };

  return {
    ok: true,
    input,
    fieldSizeFellBack: true,
    excludedMatchCount,
    allianceListIsPartial,
    unresolvedElimMatchKeys: playedElims.unresolvedMatchKeys,
    fieldBackups: playedElims.fieldBackups ?? [],
  };
}

/** `teamKey` to earned points for one event and category. */
function earnedPointsMap(artifact: DistrictArtifact, eventKey: string, category: DistrictCategory): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const team of artifact.teams) {
    const row = team.eventPoints.find((entry) => entry.eventKey === eventKey);
    if (row !== undefined) out.set(team.teamKey, row[category]);
  }
  return out;
}

// Distribution sources.

/** Every distribution the tab has for one event, whether simulated or baked, keyed by team then category. */
export interface DistrictEventDistributions {
  readonly eventKey: string;
  readonly byTeam: ReadonlyMap<string, Readonly<Record<DistrictCellKind, DistrictPointDistribution | undefined>>>;
  /** Bracket progress per team. Absent for a baked event. */
  readonly playoffMilestoneByTeam?: ReadonlyMap<string, AllianceBracketMilestone>;
  /** Selection routes per team. Absent for a baked event. */
  readonly selectionRoutesByTeam?: ReadonlyMap<string, DistrictSelectionRoutes>;
  /** Every draw drew the same draft (alliances supplied). */
  readonly draftFixed?: boolean;
  /** From the core's `captainFacts`, unchanged. */
  readonly captainFacts?: DistrictCaptainFacts;
  /** DCMP only, built from the run's input, and only where complete. */
  readonly dcmpBracket?: DcmpBracketFacts;
  /** Registered teams priced from awards alone. Never set for a baked event. */
  readonly awardOnlyTeams?: ReadonlySet<string>;
  /** Secured minimums, only above 0. */
  readonly securedElimByTeam?: ReadonlyMap<string, number>;
  /** Every team's event total per run, for the advancement run. Never published. */
  readonly eventTotalByRun?: DistrictEventTotalByRun;
}

/** A District Championship's bracket facts at a position. */
export interface DcmpBracketFacts {
  readonly eventKey: string;
  readonly alliances: readonly SuppliedAlliance[];
  readonly playedMatches: readonly PlayedBracketMatch[];
}

/** The eight alliance bracket's alliance count: the joint proof reads a complete list of exactly these. */
const DCMP_BRACKET_ALLIANCE_COUNT = 8;

export interface DcmpBracketFactsOptions {
  readonly eventKey: string;
  readonly season: number;
  readonly tier: DistrictTier;
  /** The event's stage at the position, or `undefined` where the tab has none. */
  readonly stage: DistrictStageFinality | undefined;
  /** The published alliances the run was handed (`input.knownAlliances`). */
  readonly alliances: readonly SuppliedAlliance[] | undefined;
  /** The played playoff rows the run was handed (`input.playedElimMatches`). */
  readonly playedMatches: readonly PlayedBracketMatch[];
  /** Played rows that could not be resolved to one alliance per side. Any at all refuses the facts. */
  readonly unresolvedMatchCount: number;
  /** A single championship (absent), a division, or the finals among division winners. */
  readonly role?: DcmpBracketRole;
  /** The finals' alliance count (2 or 4) for the `finals` role. */
  readonly expectedAllianceCount?: number;
  /** Unlisted backups seen in the same rows as `playedMatches`. */
  readonly fieldBackups?: readonly FieldBackup[] | undefined;
}

/** A dcmp event's role in its championship. */
export type DcmpBracketRole = "championship" | "division" | "finals";

/**
 * Bracket facts for the Champ Locks joint proof, only with Qualification and
 * Alliance selection final, Awards open, a finished list and every row resolved.
 *
 * An unlisted backup joins its alliance's picks, so it is not read as an
 * unpicked rival with no playoff points, and its alliance stays alive (the safe
 * side). The facts are refused if the field contradicts the pick lists. The
 * run's input never sees field backups.
 */
export function dcmpBracketFactsFor(options: DcmpBracketFactsOptions): DcmpBracketFacts | undefined {
  const { eventKey, season, tier, stage, alliances, playedMatches, unresolvedMatchCount } = options;
  const role = options.role ?? "championship";
  if (tier !== "dcmp") return undefined;
  if (!BRACKET_REGISTERED_SEASONS.includes(season)) return undefined;
  if (stage === undefined || !stage.alliance) return undefined;
  if (role !== "finals" && !stage.qual) return undefined;
  if (role === "championship" && stage.award) return undefined;
  const expected = role === "finals" ? options.expectedAllianceCount : DCMP_BRACKET_ALLIANCE_COUNT;
  if (expected === undefined || (role === "finals" && expected !== 2 && expected !== 4)) return undefined;
  if (alliances === undefined || !alliancesAreFinal(alliances, expected)) return undefined;
  const numbers = alliances.map((alliance) => alliance.allianceNumber).sort((a, b) => a - b);
  if (numbers.some((allianceNumber, index) => allianceNumber !== index + 1)) return undefined;
  if (unresolvedMatchCount !== 0) return undefined;
  const withBackups = alliancesWithFieldBackups(alliances, options.fieldBackups ?? []);
  if (withBackups === undefined) return undefined;
  return {
    eventKey,
    alliances: withBackups,
    playedMatches: [...playedMatches],
  };
}

/** Alliances with each backup appended, or `undefined` on a contradiction. */
function alliancesWithFieldBackups(alliances: readonly SuppliedAlliance[], fieldBackups: readonly FieldBackup[]): SuppliedAlliance[] | undefined {
  const out = alliances.map((alliance) => ({ allianceNumber: alliance.allianceNumber, picks: [...alliance.picks] }));
  if (fieldBackups.length === 0) return out;
  const listedOn = new Map<string, number>();
  for (const alliance of out) for (const pick of alliance.picks) if (!listedOn.has(pick)) listedOn.set(pick, alliance.allianceNumber);
  const gained = new Set<number>();
  const backupOn = new Map<string, number>();
  for (const backup of fieldBackups) {
    const alliance = out.find((entry) => entry.allianceNumber === backup.allianceNumber);
    if (alliance === undefined) return undefined;
    const listed = listedOn.get(backup.teamKey);
    if (listed !== undefined) {
      // Another alliance lists it: the field and the lists disagree.
      if (listed !== backup.allianceNumber) return undefined;
      // Its own alliance already lists it: a listed pick, nothing to add.
      continue;
    }
    const earlier = backupOn.get(backup.teamKey);
    if (earlier !== undefined) {
      if (earlier !== backup.allianceNumber) return undefined;
      continue;
    }
    if (gained.has(backup.allianceNumber)) return undefined;
    if (alliance.picks.length + 1 > MAX_WINNING_ALLIANCE_SIZE) return undefined;
    alliance.picks.push(backup.teamKey);
    gained.add(backup.allianceNumber);
    backupOn.set(backup.teamKey, backup.allianceNumber);
  }
  return out;
}

export interface DcmpBracketFactsAtPositionOptions {
  readonly eventKey: string;
  readonly season: number;
  readonly role: DcmpBracketRole;
  readonly expectedAllianceCount?: number;
  /** The event's stage at the position. */
  readonly stage: DistrictStageFinality | undefined;
  /** The event artifact, for its published alliances and its played rows. */
  readonly eventArtifact: BracketSourceEvent;
  /** The run's request for this event at the position, when it has one. */
  readonly request?: {
    readonly knownAlliances?: readonly SuppliedAlliance[];
    readonly playedElimMatches?: readonly PlayedBracketMatch[];
    readonly unresolvedMatchCount: number;
    /** The field observed backups of the request's own played rows (`DistrictEventInputResult.fieldBackups`). */
    readonly fieldBackups?: readonly FieldBackup[] | undefined;
  };
}

/**
 * The bracket facts at a position. Played rows are the request's while Playoffs
 * are open and every artifact row once final, so never more than were played at
 * the position.
 */
export function dcmpBracketFactsAtPosition(options: DcmpBracketFactsAtPositionOptions): DcmpBracketFacts | undefined {
  const { stage, eventArtifact, request } = options;
  if (stage === undefined) return undefined;
  let playedMatches: readonly PlayedBracketMatch[] = [];
  let unresolvedMatchCount = 0;
  let fieldBackups: readonly FieldBackup[] | undefined;
  if (stage.elim) {
    const played = playedBracketMatchesFor(eventArtifact);
    playedMatches = played.matches;
    unresolvedMatchCount = played.unresolvedMatchKeys.length;
    fieldBackups = played.fieldBackups;
  } else if (request !== undefined) {
    playedMatches = request.playedElimMatches ?? [];
    unresolvedMatchCount = request.unresolvedMatchCount;
    fieldBackups = request.fieldBackups;
  }
  const fromArtifact =
    stage.alliance && eventArtifact.alliances !== undefined && eventArtifact.alliances.length > 0
      ? eventArtifact.alliances.map((alliance) => ({ allianceNumber: alliance.allianceNumber, picks: [...alliance.picks] }))
      : undefined;
  return dcmpBracketFactsFor({
    eventKey: options.eventKey,
    season: options.season,
    tier: "dcmp",
    stage,
    alliances: request?.knownAlliances ?? fromArtifact,
    playedMatches,
    unresolvedMatchCount,
    fieldBackups,
    role: options.role,
    ...(options.expectedAllianceCount === undefined ? {} : { expectedAllianceCount: options.expectedAllianceCount }),
  });
}

/** Each listed pick's milestone, mapped as `ledgerSimulation.ts` does. Unroutable lists give an empty map. */
export function dcmpBracketMilestonesByTeam(
  alliances: readonly SuppliedAlliance[],
  playedMatches: readonly PlayedBracketMatch[]
): ReadonlyMap<string, AllianceBracketMilestone> {
  const out = new Map<string, AllianceBracketMilestone>();
  let milestones: ReadonlyMap<number, AllianceBracketMilestone>;
  try {
    milestones = allianceBracketMilestones(routePlayedBracket(bracketDecisionsFromPlayedMatches(playedMatches)));
  } catch (error) {
    if (error instanceof InvalidBracketDecisionError) return out;
    throw error;
  }
  for (const alliance of alliances) {
    const milestone = milestones.get(alliance.allianceNumber);
    if (milestone === undefined) continue;
    for (const pick of alliance.picks) out.set(pick, milestone);
  }
  return out;
}

function emptyCellRecord(): Record<DistrictCellKind, DistrictPointDistribution | undefined> {
  return { qual: undefined, alliance: undefined, elim: undefined, award: undefined, eventTotal: undefined, grandTotal: undefined };
}

/** One simulated result reshaped into per team records. */
export function distributionsFromResult(result: DistrictLedgerResult): DistrictEventDistributions {
  const byTeam = new Map<string, Record<DistrictCellKind, DistrictPointDistribution | undefined>>();
  const put = (teamKey: string, cell: DistrictCellKind, counts: ArrayLike<number>): void => {
    let record = byTeam.get(teamKey);
    if (record === undefined) {
      record = emptyCellRecord();
      byTeam.set(teamKey, record);
    }
    record[cell] = { counts, denominator: result.draws };
  };
  for (const [teamKey, counts] of result.qualPoints) put(teamKey, "qual", counts);
  for (const [teamKey, counts] of result.selectionPoints) put(teamKey, "alliance", counts);
  for (const [teamKey, counts] of result.elimPoints) put(teamKey, "elim", counts);
  for (const [teamKey, counts] of result.awardPoints) put(teamKey, "award", counts);
  for (const [teamKey, counts] of result.eventTotal) put(teamKey, "eventTotal", counts);
  return {
    eventKey: result.eventKey,
    byTeam,
    playoffMilestoneByTeam: result.playoffMilestones,
    selectionRoutesByTeam: result.selectionRoutes,
    // A fixed ranking is a fixed draft only when picks were not drawn.
    draftFixed: result.rankingFixed && result.randomDraft !== true,
    ...(result.captainFacts !== undefined ? { captainFacts: result.captainFacts } : {}),
    ...(result.awardOnlyTeams !== undefined && result.awardOnlyTeams.length > 0
      ? { awardOnlyTeams: new Set(result.awardOnlyTeams) }
      : {}),
    ...(result.eventTotalByRun !== undefined ? { eventTotalByRun: result.eventTotalByRun } : {}),
  };
}

/** One baked sidecar's rows, or an in browser bake's, as the same record. */
export function distributionsFromPreSim(artifact: {
  readonly eventKey: string;
  readonly roster: readonly string[];
  readonly rows: readonly DistrictPreSimArtifact["rows"][number][];
  /** Only on an in session bake, never a published sidecar. */
  readonly eventTotalByRun?: DistrictEventTotalByRun;
}): DistrictEventDistributions {
  const byTeam = new Map<string, Record<DistrictCellKind, DistrictPointDistribution | undefined>>();
  for (const row of artifact.rows) {
    const teamKey = artifact.roster[row.t];
    if (teamKey === undefined) continue;
    const record = emptyCellRecord();
    record.qual = decodeDistrictPointPmf(row.qual);
    record.alliance = decodeDistrictPointPmf(row.alliance);
    record.elim = decodeDistrictPointPmf(row.elim);
    record.award = decodeDistrictPointPmf(row.award);
    record.eventTotal = decodeDistrictPointPmf(row.total);
    byTeam.set(teamKey, record);
  }
  return {
    eventKey: artifact.eventKey,
    byTeam,
    ...(artifact.eventTotalByRun !== undefined ? { eventTotalByRun: artifact.eventTotalByRun } : {}),
  };
}

// Cell construction.

export function districtCellId(eventKey: string, cell: DistrictCellKind): string {
  return `${eventKey}:${cell}`;
}

/** The grand total drawer's cell id. */
export const GRAND_TOTAL_CELL_ID = "grand";

function summaryFor(cell: DistrictCellKind, distribution: DistrictPointDistribution): PointCellSummary {
  if (MEDIAN_FORM_CELLS.has(cell)) {
    return { form: "median", percentiles: pointPercentiles(distribution.counts, distribution.denominator) };
  }
  return pointCellSummary(distribution.counts, distribution.denominator);
}

/** One open cell, the one place the form rule applies. Exported so the champ tab matches. */
export function openDistrictLedgerCell(
  id: string,
  cell: DistrictCellKind,
  distribution: DistrictPointDistribution,
  ceiling: number
): DistrictLedgerCell {
  return { id, cell, kind: "open", summary: summaryFor(cell, distribution), distribution, ceiling };
}

const openCell = openDistrictLedgerCell;

/** The finishes ruled out by bracket progress; `undefined` when none are, or when the placement is decided. */
function playoffMilestoneFor(milestone: AllianceBracketMilestone | undefined): DistrictPlayoffMilestone | undefined {
  if (milestone === undefined || milestone.kind === "alive" || milestone.kind === "decided") return undefined;
  // A top four finish is secured for `topFour`; a place in the final for `finals`.
  return milestone.kind === "finals" ? { kind: "winner" } : { kind: "finalist" };
}

export interface SettledPlayoffPointsOptions {
  readonly season: number;
  readonly tier: DistrictTier;
  /** The event's stage at the POSITION. */
  readonly final: DistrictStageFinality;
  /** Whether the event's playoffs are final at NOW, from its own state block. */
  readonly elimFinalAtNow: boolean;
  /** The artifact's own per-component row for this (team, event), when TBA has published one. */
  readonly earned: Pick<DistrictEventPoints, "elim"> | undefined;
  /** How far this team's alliance has got in the event's bracket at the position, as the run reported it. */
  readonly milestone: AllianceBracketMilestone | undefined;
}

/**
 * The playoff points of a team whose placement is decided, else `undefined`.
 * An unpicked team is not settled at zero: it can still be called as a backup.
 * `exact` when TBA's final `elim` is in; otherwise `points` is the table value
 * and `ceiling` is the most the placement can pay.
 */
export function settledPlayoffPoints(options: SettledPlayoffPointsOptions): SettledPlayoffs | undefined {
  const { season, tier, final, elimFinalAtNow, earned, milestone } = options;
  if (final.elim) return undefined;
  if (milestone?.kind !== "decided") return undefined;
  if (elimFinalAtNow && earned !== undefined) return { points: earned.elim, exact: true, ceiling: 0 };
  return {
    points: playoffPoints(season, tier, milestone.placement),
    exact: false,
    ceiling: maxPlayoffPointsByPlacement(season, tier, milestone.placement),
  };
}

/**
 * Whether a team is on no alliance: draft fixed (alliances supplied), selection
 * over on the field and `notSelectedDraws` covering every draw. A fixed ranking
 * alone is not enough, since picks are drawn. The cell stays open for a backup
 * call.
 */
export function teamNotPickedAtPosition(
  routes: DistrictSelectionRoutes | undefined,
  draftFixed: boolean | undefined,
  selectionFinal: boolean
): boolean {
  if (!selectionFinal || draftFixed !== true || routes === undefined) return false;
  if (routes.notSelectedDraws <= 0) return false;
  return routes.bySlot.every((observation) => observation.draws === 0);
}

/**
 * How a settled Playoffs category enters the lock bounds (the caller has already
 * taken `elim` out of the floor). Exact joins the floor. Otherwise only the
 * ceiling, at `settled.ceiling`: TBA can prorate down, so the printed value is
 * no guarantee.
 */
export function settledElimBounds(settled: SettledPlayoffs): { readonly floor: number; readonly ceiling: number } {
  return settled.exact ? { floor: settled.points, ceiling: 0 } : { floor: 0, ceiling: settled.ceiling };
}

// The row builder.

export interface BuildDistrictLedgerRowsOptions {
  readonly artifact: DistrictArtifact;
  /** Distributions per event, simulated or baked. Absent renders unavailable. */
  readonly distributions: ReadonlyMap<string, DistrictEventDistributions>;
  /** Which numbers are final per event. Absent uses `deriveLiveStage`. */
  readonly stageByEvent?: ReadonlyMap<string, DistrictStageFinality>;
  /** What has happened on the field. Read only for the not picked note. */
  readonly fieldStageByEvent?: ReadonlyMap<string, DistrictStageFinality>;
  /** Events the Worker refused. */
  readonly unavailableEvents?: readonly { readonly eventKey: string; readonly name: string }[];
  readonly gaps?: Partial<DistrictLedgerGaps>;
  /** Tier to build rows for, default `"district"`: events, ceilings and Playoffs pricing. */
  readonly tier?: DistrictTier;
  /**
   * True while data or a run is still loading; pass the same expression that
   * holds the Status column at Pending.
   */
  readonly distributionsPending?: boolean;
}

export interface DistrictLedgerRowsResult {
  readonly teams: readonly DistrictLedgerTeam[];
  readonly gaps: DistrictLedgerGaps;
}

/**
 * Every team's rows at one position, sorted by median grand total, then earned
 * total, then team number. The data cannot say more about ties, so no other key
 * is added.
 */
export function buildDistrictLedgerRows(options: BuildDistrictLedgerRowsOptions): DistrictLedgerRowsResult {
  const { artifact, distributions, stageByEvent, unavailableEvents = [], tier = "district" } = options;
  const season = artifact.year;
  // What the artifact's rows prove per event.
  const presenceByEvent = categoryPointsPresenceByEvent(artifact.teams, season);
  const ceilings = maxEventPoints(season, tier);
  const categoryCeiling: Readonly<Record<DistrictCategory, number>> = {
    qual: ceilings.qual,
    alliance: ceilings.alliance,
    elim: ceilings.elim,
    award: ceilings.award,
  };
  const eventTotalCeiling = ceilings.qual + ceilings.alliance + ceilings.elim + ceilings.award;
  const unavailableByKey = new Map(unavailableEvents.map((entry) => [entry.eventKey, entry.name] as const));
  // A refused event is never pending.
  const pendingEvent = (eventKey: string): boolean => options.distributionsPending === true && !unavailableByKey.has(eventKey);

  const teamsWithoutAwardProfile = new Set(options.gaps?.teamsWithoutAwardProfile ?? []);
  const teamsWithUnavailableGrandTotal = new Set(options.gaps?.teamsWithUnavailableGrandTotal ?? []);
  // Collected here, from the distributions actually read.
  const eventsWithUnknownSelectionRoutes = new Set(options.gaps?.eventsWithUnknownSelectionRoutes ?? []);

  const built: DistrictLedgerTeam[] = [];

  /**
   * One team's entry, separate so a refusal for one team costs only its grand
   * total. `maxEventPoints` is left outside: a season refusal covers the whole
   * table and goes to the error boundary.
   */
  const buildTeam = (team: DistrictTeam): DistrictLedgerTeam => {
    const entries = tierEvents(team, tier);
    const rows: DistrictLedgerEventRow[] = [];
    const eventTotalDistributions: DistrictPointDistribution[] = [];
    let everyEventTotalKnown = true;
    let everyMissingEventTotalPending = true;
    let hasOpenCategory = false;
    let earnedDistrictTotal = 0;
    let earnedAtPosition = 0;

    for (const entry of entries) {
      // The number reading: final only once points are in.
      const derived = deriveLiveStage(entry.state, presenceByEvent.get(entry.eventKey));
      const overridden = stageByEvent?.get(entry.eventKey);
      const final: DistrictStageFinality = overridden ?? derived.final;
      const stage: DistrictEventStage = {
        final,
        stateKnown: derived.stateKnown,
        started: derived.started,
        finished: final.qual && final.alliance && final.elim && final.award,
      };
      const record = distributions.get(entry.eventKey)?.byTeam.get(team.teamKey);
      // Registered but on no qualification row: priced from awards alone.
      const awardOnly = distributions.get(entry.eventKey)?.awardOnlyTeams?.has(team.teamKey) === true;
      // A knocked out team's Playoffs cell is settled.
      const settledElim = settledPlayoffPoints({
        season,
        tier,
        final,
        elimFinalAtNow: derived.final.elim,
        earned: entry.earned,
        milestone: distributions.get(entry.eventKey)?.playoffMilestoneByTeam?.get(team.teamKey),
      });
      const eventPending = pendingEvent(entry.eventKey);
      // Secured minimum, never for an award only team.
      const securedRaw = awardOnly ? undefined : distributions.get(entry.eventKey)?.securedElimByTeam?.get(team.teamKey);
      const securedElim = securedRaw !== undefined && securedRaw > 0 ? securedRaw : undefined;
      if (entry.earned !== undefined) earnedDistrictTotal += entry.earned.total;
      earnedAtPosition += earnedAtStage(entry.earned, final, stageByEvent !== undefined);
      if (!awardOnly) {
      // The header counts what the lock math counts, never the same points twice:
      // only the floor beyond what the figure above already holds.
        if (final.elim) earnedAtPosition += securedBeyondPosted({ earned: entry.earned, securedElim });
        else {
          const held = openPlayoffBounds({ settledElim, securedElim }, categoryCeiling.elim).floor;
          const posted = stageByEvent === undefined && entry.earned !== undefined ? entry.earned.elim : 0;
          earnedAtPosition += Math.max(0, held - posted);
        }
      }

      const cells: DistrictLedgerCell[] = DISTRICT_CATEGORIES.map((category) => {
        const id = districtCellId(entry.eventKey, category);
        if (awardOnly && category !== "award") {
          // An award only team earns nothing in the match categories. Still not
          // an open category, so lock math is unaffected.
          return { id, cell: category, kind: "final", earned: entry.earned === undefined ? 0 : entry.earned[category] };
        }
        if (category === "elim" && settledElim !== undefined) {
          // Settled by the bracket: grey. Above zero but not TBA's number yet
          // prints "up to N".
          const upTo = !settledElim.exact && settledElim.points > 0;
          return upTo ? { id, cell: category, kind: "final", earned: settledElim.points, upTo: true } : { id, cell: category, kind: "final", earned: settledElim.points };
        }
        if (final[category]) {
          // Grey numbers are TBA's own, never derived: the simulation's tiebreak
          // is not TBA's official one.
          if (entry.earned === undefined) return { id, cell: category, kind: "unavailable" };
          return { id, cell: category, kind: "final", earned: entry.earned[category] };
        }
        hasOpenCategory = true;
        const distribution = record?.[category];
        if (distribution === undefined) {
          return eventPending ? { id, cell: category, kind: "unavailable", pending: true } : { id, cell: category, kind: "unavailable" };
        }
        const cell = openCell(id, category, distribution, categoryCeiling[category]);
        if (category === "alliance" && cell.kind === "open") {
        // A baked event has no routes; it is disclosed.
          const selection = selectionRouteViewFor(distributions.get(entry.eventKey), team.teamKey, distribution.denominator);
          if (selection === undefined) {
            eventsWithUnknownSelectionRoutes.add(entry.eventKey);
            return cell;
          }
          return { ...cell, selection };
        }
        if (category !== "elim" || cell.kind !== "open") return cell;
        // The same view, to tell not picked from fifth to eighth.
        const playoffSelection = selectionRouteViewFor(distributions.get(entry.eventKey), team.teamKey, distribution.denominator);
        const playoffCell = playoffSelection === undefined ? cell : { ...cell, selection: playoffSelection };
        // Whether selection is over comes from the field, not the number
        // reading: alliances are picked before their points reach the rows.
        const eventRuns = distributions.get(entry.eventKey);
        const selectionOverOnTheField = (
          options.fieldStageByEvent?.get(entry.eventKey) ??
          stageByEvent?.get(entry.eventKey) ??
          deriveStageFromState(entry.state).final
        ).alliance;
        if (teamNotPickedAtPosition(eventRuns?.selectionRoutesByTeam?.get(team.teamKey), eventRuns?.draftFixed, selectionOverOnTheField)) {
          return { ...playoffCell, notPicked: true };
        }
        const milestone = playoffMilestoneFor(distributions.get(entry.eventKey)?.playoffMilestoneByTeam?.get(team.teamKey));
        const withMilestone = milestone === undefined ? playoffCell : { ...playoffCell, playoffMilestone: milestone };
        return securedElim === undefined ? withMilestone : { ...withMilestone, securedAtLeast: securedElim };
      });

      const totalId = districtCellId(entry.eventKey, "eventTotal");
      let eventTotal: DistrictLedgerCell;
      // An award only row is finished once its award is.
      if (stage.finished || (awardOnly && final.award)) {
        // Prefer TBA's published total.
        eventTotal =
          entry.earned === undefined
            ? { id: totalId, cell: "eventTotal", kind: "unavailable" }
            : { id: totalId, cell: "eventTotal", kind: "final", earned: entry.earned.total };
      } else {
        const distribution = record?.eventTotal;
        eventTotal =
          distribution === undefined
            ? eventPending
              ? { id: totalId, cell: "eventTotal", kind: "unavailable", pending: true }
              : { id: totalId, cell: "eventTotal", kind: "unavailable" }
            : openCell(totalId, "eventTotal", distribution, eventTotalCeiling);
      }

      if (eventTotal.kind === "final") eventTotalDistributions.push(pointMassDistribution(eventTotal.earned));
      else if (eventTotal.kind === "open") eventTotalDistributions.push(eventTotal.distribution);
      else {
        everyEventTotalKnown = false;
      // Pending only when every missing total is still loading.
        if (eventTotal.pending !== true) everyMissingEventTotalPending = false;
      }

      rows.push({
        eventKey: entry.eventKey,
        eventName: entry.eventName,
        week: entry.week,
        stage,
        cells,
        eventTotal,
        earned: entry.earned,
        remainingMaxPoints: entry.remainingMaxPoints,
        ...(settledElim === undefined ? {} : { settledElim }),
        ...(securedElim === undefined ? {} : { securedElim }),
      });
    }

    const grandCeiling = eventTotalCeiling * Math.max(entries.length, 1) + Math.max(0, Math.round(team.rookieBonus + team.adjustments));
    let grandTotal: DistrictLedgerCell;
    let projection: number;
    if (!everyEventTotalKnown) {
      grandTotal = everyMissingEventTotalPending
        ? { id: GRAND_TOTAL_CELL_ID, cell: "grandTotal", kind: "unavailable", pending: true }
        : { id: GRAND_TOTAL_CELL_ID, cell: "grandTotal", kind: "unavailable" };
      projection = earnedAtPosition + team.rookieBonus + team.adjustments;
    } else {
    // `NegativeDistrictShiftError` propagates; clamping would invent a value.
      const counts = convolveDistrictGrandTotal(
        eventTotalDistributions,
        Math.round(team.rookieBonus),
        Math.round(team.adjustments)
      );
      const distribution: DistrictPointDistribution = { counts, denominator: 1 };
      if (hasOpenCategory) {
        grandTotal = openCell(GRAND_TOTAL_CELL_ID, "grandTotal", distribution, grandCeiling);
      // The median.
        projection = pointQuantile(counts, 0.5, 1);
      } else {
      // A finished team has no prediction.
        const earned = earnedDistrictTotal + team.rookieBonus + team.adjustments;
        grandTotal = { id: GRAND_TOTAL_CELL_ID, cell: "grandTotal", kind: "final", earned: earned };
        projection = earned;
      }
    }

    return {
      teamKey: team.teamKey,
      teamNumber: team.teamNumber ?? safeTeamNumber(team.teamKey),
      nickname: team.nickname ?? `Team ${String(team.teamNumber ?? safeTeamNumber(team.teamKey))}`,
      rows,
      rowCount: rows.length,
      earnedDistrictTotal,
      earnedAtPosition,
      grandTotal,
      projection,
      hasOpenCategory,
      position: 0,
      rookieBonus: Math.max(0, Math.round(team.rookieBonus)),
    };
  };

  for (const team of artifact.teams) {
    if (team.awardProfile === undefined) teamsWithoutAwardProfile.add(team.teamKey);
    try {
      built.push(buildTeam(team));
    } catch {
      // Degrade per team and name it in the gaps.
      teamsWithUnavailableGrandTotal.add(team.teamKey);
      built.push(degradedLedgerTeam(team, tier, stageByEvent, presenceByEvent));
    }
  }

  built.sort((a, b) => {
    if (a.projection !== b.projection) return b.projection - a.projection;
    if (a.earnedAtPosition !== b.earnedAtPosition) return b.earnedAtPosition - a.earnedAtPosition;
    return a.teamNumber - b.teamNumber;
  });

  const teams = built.map((team, index) => ({ ...team, position: index + 1 }));

  return {
    teams,
    gaps: {
      missingEventArtifacts: [...(options.gaps?.missingEventArtifacts ?? [])].sort(),
      eventsWithExcludedMatches: [...(options.gaps?.eventsWithExcludedMatches ?? [])].sort(),
      teamsWithoutAwardProfile: [...teamsWithoutAwardProfile].sort(),
      eventsWithFallbackFieldSize: [...(options.gaps?.eventsWithFallbackFieldSize ?? [])].sort(),
      eventsWithPartialAllianceList: [...(options.gaps?.eventsWithPartialAllianceList ?? [])].sort(),
      eventsWithUnresolvedElimMatches: [...(options.gaps?.eventsWithUnresolvedElimMatches ?? [])].sort(),
      eventsWithUnknownSelectionRoutes: [...eventsWithUnknownSelectionRoutes].sort(),
      teamsWithUnavailableGrandTotal: [...teamsWithUnavailableGrandTotal].sort(),
      unavailableEvents: [...unavailableByKey.entries()].map(([eventKey, name]) => ({ eventKey, name })).sort((a, b) => a.eventKey.localeCompare(b.eventKey)),
    },
  };
}

/**
 * One event's earned points at the position. Rewound, a reopened event counts
 * only the categories final there.
 */
function earnedAtStage(earned: DistrictEventPoints | undefined, final: DistrictStageFinality, rewound: boolean): number {
  if (earned === undefined) return 0;
  if (!rewound || DISTRICT_CATEGORIES.every((category) => final[category])) return earned.total;
  let sum = 0;
  for (const category of DISTRICT_CATEGORIES) if (final[category]) sum += earned[category];
  return sum;
}

/**
 * Fallback row model for a team whose build refused. Arithmetic only, so it
 * cannot throw; it keeps the rows and loses the predicted numbers.
 */
function degradedLedgerTeam(
  team: DistrictTeam,
  tier: DistrictTier,
  stageByEvent: ReadonlyMap<string, DistrictStageFinality> | undefined,
  presenceByEvent: ReadonlyMap<string, CategoryPointsPresence>
): DistrictLedgerTeam {
  const entries = tierEvents(team, tier);
  let earnedDistrictTotal = 0;
  let earnedAtPosition = 0;
  const rows: DistrictLedgerEventRow[] = entries.map((entry) => {
    if (entry.earned !== undefined) earnedDistrictTotal += entry.earned.total;
    // The number reading, as above.
    const derived = deriveLiveStage(entry.state, presenceByEvent.get(entry.eventKey));
    earnedAtPosition += earnedAtStage(entry.earned, stageByEvent?.get(entry.eventKey) ?? derived.final, stageByEvent !== undefined);
    return {
      eventKey: entry.eventKey,
      eventName: entry.eventName,
      week: entry.week,
      stage: { ...derived, finished: derived.finished },
      cells: DISTRICT_CATEGORIES.map((category) => ({ id: districtCellId(entry.eventKey, category), cell: category, kind: "unavailable" as const })),
      eventTotal: { id: districtCellId(entry.eventKey, "eventTotal"), cell: "eventTotal" as const, kind: "unavailable" as const },
      earned: entry.earned,
      remainingMaxPoints: entry.remainingMaxPoints,
    };
  });
  const teamNumber = team.teamNumber ?? safeTeamNumber(team.teamKey);
  return {
    teamKey: team.teamKey,
    teamNumber,
    nickname: team.nickname ?? `Team ${String(teamNumber)}`,
    rows,
    rowCount: rows.length,
    earnedDistrictTotal,
    earnedAtPosition,
    grandTotal: { id: GRAND_TOTAL_CELL_ID, cell: "grandTotal", kind: "unavailable" },
    projection: earnedAtPosition + team.rookieBonus + team.adjustments,
    hasOpenCategory: false,
    position: 0,
    rookieBonus: Math.max(0, Math.round(team.rookieBonus)),
  };
}

function safeTeamNumber(teamKey: string): number {
  try {
    return teamNumberFromKey(teamKey);
  } catch {
    return 0;
  }
}

/** Prefix search on team number. An empty query keeps everyone. */
export function filterDistrictLedgerTeams(teams: readonly DistrictLedgerTeam[], query: string): DistrictLedgerTeam[] {
  const trimmed = query.trim();
  if (trimmed.length === 0) return [...teams];
  return teams.filter((team) => String(team.teamNumber).startsWith(trimmed));
}
