/**
 * The five statuses at the FIRST Championship tier, at one position. It defines
 * no lock rule of its own: verdicts come from `core/districts/locks.ts`.
 *
 * 1. In range is decided by RANK, not by `>=` a cut line. `>=` would put both
 *    tied teams In range and could overfill the slots.
 *
 * 2. This tier reserves slots (`champReservedSlots.ts`). A DCMP winner or judged
 *    consuming award takes a Championship slot whatever its points, so a rival
 *    below a team's floor can still take its slot. The reservation feeds
 *    `lockSlots` only; `eliminated`, `floorCutLine` and the rank rule ignore it.
 *    No pooled argument is passed.
 *
 * 3. The chips SHOW In range by the simulated line (`applyChampRangeState`), not
 *    by rank, until the DCMP awards post.
 *
 * 4. A team knocked out of the playoffs has its playoff points settled at once
 *    (`settledElim`). TBA's exact number joins the floor. A placement table value
 *    joins only the ceiling, at the placement's MAXIMUM, because TBA prorates a
 *    team that sat out, and a too high ceiling only delays a lock. A team on no
 *    alliance is not settled: it can be called as a backup.
 *
 *    Every DCMP source is folded: a division row and, once paid, a finals row. A
 *    finals source adds no Qualification, Alliance or Awards ceiling. Its awards
 *    are consuming ones, which the reservation already holds a slot for
 *    (`champFieldStagedWalk.test.ts` holds that over every season). Its Playoffs
 *    ceiling applies only to a team with a division source, the same with or
 *    without a finals row (`champFinalsCeilingWithoutRow`). A team whose only
 *    row is the finals row reads the field as a team with no row, or a rewound
 *    stop would read the future. Each award is gated on its OWN event's stage.
 *
 * 5. The joint worst case proof is a second proof of "locked", OR-ed with the
 *    ceiling test. It counts the most rivals that can take a slot from a team in
 *    any way the bracket, backups and awards can still fall. `champJointLock.ts`
 *    owns the argument; this module only reads the facts off the rows.
 *
 *    - Shapes (`championshipShape`): single, divisioned, two championships.
 *      A single one runs from Alliance selection final while Awards are open. A
 *      divisioned one needs every division's alliances, and reads the finals only
 *      once every division has a winner. Two championships lock on the summed
 *      bound.
 *    - It stops only when every key's Awards are final (`jointProofStillRuns`).
 *      Flags turn true one event at a time, so stopping earlier takes back Locks.
 *    - At a live divisioned championship it may run before the finals key is on
 *      any row (`finalsMayBeAbsent`), only while the field is proven by capacity.
 *    - These rules keep a shown Locked from being taken back: a rival with a
 *      posted award at a division with final Awards takes no other judged award;
 *      a listed, unconfirmed pick on a placed alliance is read at its settled
 *      value or another seat, never both; a pick TBA has paid for its alliance's
 *      playoffs is confirmed (`confirmedPicks`).
 *    - The brackets must stay loaded until every championship event finishes
 *      (`champLiveFetchKeys`).
 *    - A backup seen on the field but on no pick list is a listed pick of that
 *      alliance (`dcmpBracketFactsFor`).
 *
 * 6. The winner hold. TBA can post playoff points before it lists the Winner. So
 *    the winning alliance's places are released only once the Playoffs are final
 *    AND a Winner is counted there. It applies only while that championship's
 *    awards flag is not true at Now, so history does not move.
 *
 * 7. While the field is not proven (`fieldProven` false, live only) a rowless
 *    team gets a hypothetical championship with a finals, unseen championships
 *    are reserved whole, and the joint proof refuses. Absent reads true, so a
 *    live caller must pass `rows.fieldProven`.
 *
 * AWARD QUALIFIED here means the DCMP winning alliance once the playoffs are
 * done, or Impact, Engineering Inspiration or Rookie All Star at a DCMP once
 * awards post. A district event Impact win locks nobody at this tier.
 *
 * THE SECURED PLAYOFF MINIMUM. A team still in the bracket is credited with the
 * least TBA's pay rule can still pay it (`securedPlayoffPoints.ts`), read off a
 * source's `securedElim`. In an open Playoffs category it moves from the ceiling
 * to the floor, so no ceiling moves. A final category takes the larger of TBA's
 * number and the minimum, since the number can be older than the played rows.
 * No credit at a finals key. In the joint proof the credit leaves the rival's
 * `extra` by the same amount, so floor plus extra is unchanged and only the
 * team's own floor rises. For a pick with no alliance selection points the
 * credit is withheld from the proof, or it would raise bounds under others. A
 * corrected playoff result can lower a minimum and withdraw a Locked.
 */
import {
  computeLocksWithQualifiers,
  cutLinePointsWithQualifiers,
  pointsRaceSlots,
  type LockResult,
  type LockStatus,
  type LockTeamInput,
  type QualifierSets,
} from "../../../../../packages/core/districts/locks.js";
import { AWARD_TYPE_WINNER, consumingAwardTypesForTier } from "../../../../../packages/core/districts/qualification.js";
import { maxEventPoints } from "../../../../../packages/core/districts/pointModel.js";
import { dcmpAwardCountCeilings, dcmpJudgedAwardCeiling, dcmpJudgedAwardPoints } from "../../../../../packages/core/districts/hypotheticalDcmp.js";
import {
  championshipStemOf,
  dcmpNeverHappening,
  MAX_WINNING_ALLIANCE_SIZE,
  pendingAwardSlots,
  perChampionship,
  reservedChampSlots,
} from "../../../../../packages/core/districts/champReservedSlots.js";
import { InvalidBracketDecisionError, maxFinalsPointsByPlacement, maxPlayoffPointsByPlacement } from "../../../../../packages/core/districts/bracket.js";
import { divisionCountOf, finalsChampionMaximum } from "../../../../../packages/core/districts/categoryCorroboration.js";
import { fieldFixingDcmpKeys, hypotheticalFinalsCeiling, unseenChampionshipsHeld } from "../../../../../packages/core/districts/dcmpFieldProof.js";
import {
  confirmedPicks,
  dcmpBracketState,
  divisionAllianceId,
  divisionedJointFrames,
  jointLockBound,
  jointLockBoundMultiple,
  jointLockedTeams,
  jointLockedTeamsMultiple,
  jointProofStillRuns,
  type DcmpBracketState,
  type DivisionJointState,
  type JointLockAlliance,
  type JointLockInput,
  type JointLockRival,
  type JointLockSeatGroup,
} from "../../../../../packages/core/districts/champJointLock.js";
import { championshipShape, finalsDecisionsFromPlayedMatches, routeFinals } from "../../../../../packages/core/districts/finalsBracket.js";
import type { DistrictArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import {
  DISTRICT_CATEGORIES,
  settledElimBounds,
  openPlayoffBounds,
  securedBeyondPosted,
  tierEvents,
  type DcmpBracketFacts,
  type DistrictCategory,
  type DistrictEventDistributions,
  type DistrictStageFinality,
  type SettledPlayoffs,
} from "./districtLedgerRows.js";
import { DISTRICT_LEDGER_STATUS_KEYS, type DistrictLedgerStatusKey, type DistrictLedgerStatusState } from "./districtLedgerStatus.js";
import { dcmpEventKeysFor, type ChampLedgerTeam } from "./champLedgerRows.js";
import type { ChampNoCallReason, ChampRangeState } from "./champLedgerChances.js";
import { applyLedgerRangeState, type LedgerRangeCall } from "./ledgerRangeState.js";

/** Which kind of award locked a team: `Locked · winner` or `Locked · award`. */
export type ChampAwardKind = "winner" | "award";

export interface ChampLedgerStatusResult {
  readonly teamKey: string;
  readonly status: DistrictLedgerStatusState;
  /** True when an award is why a team is Locked. */
  readonly byAward: boolean;
  /** `"winner"`, `"award"` (judged), or `null` when points decided. */
  readonly awardKind: ChampAwardKind | null;
  readonly verdict: LockStatus;
  readonly lockedBy: LockResult["lockedBy"];
  /** 1-based rank in the points pool, `null` outside it. */
  readonly poolRank: number | null;
}

export interface ChampLedgerStatusModel {
  readonly byTeam: ReadonlyMap<string, ChampLedgerStatusResult>;
  /**
   * The chip counts over the whole district. `locked` includes `lockedAward`, so
   * it differs from `insights.champLockedCount`.
   */
  readonly counts: Readonly<Record<DistrictLedgerStatusKey, number>>;
  /** The raw `locks.ts` census, which `insights` counts. */
  readonly verdictCensus: Readonly<Record<LockStatus, number>>;
  /**
   * The cut line on the floors. Not rendered; a test uses it to show this
   * recompute matches `insights.cmpCutLinePoints`.
   */
  readonly floorCutLine: number | null;
  readonly awardQualified: readonly string[];
  readonly prequalified: readonly string[];
  /** Slots held back for DCMP qualifications still to come. Zero once its awards are final. */
  readonly reservedSlots: number;
  /** `cmpSlots` minus the ranked award qualifiers: the In range boundary. */
  readonly pointsSlots: number;
  /** The joint proof's result. Optional only for hand built models. */
  readonly jointProof?: ChampJointProof;
  /** Every team's floor at the position. Optional only for hand built models. */
  readonly floorByTeam?: ReadonlyMap<string, number>;
  /** Every team's ceiling at the position. */
  readonly ceilingByTeam?: ReadonlyMap<string, number>;
}

/** Why the joint proof did not run at a position, in the order the preconditions are checked. */
export type JointProofSkipReason =
  | "noDistributions"
  | "fieldNotProven"
  | "unsupportedShape"
  | "noBracketFacts"
  | "stageNotEligible"
  | "noCapacity"
  | "neverHappening"
  | "winnerNotPosted"
  | "bracketUnroutable"
  | "noCandidateWinner";

/** The joint proof at one position: its input and the teams it locked, or the first precondition it failed. */
export type ChampJointProof =
  | { readonly applied: true; readonly shape: "single" | "divisioned"; readonly input: JointLockInput; readonly locked: ReadonlySet<string> }
  | { readonly applied: true; readonly shape: "multiple"; readonly championships: readonly JointLockInput[]; readonly locked: ReadonlySet<string> }
  | { readonly applied: false; readonly reason: JointProofSkipReason };

/**
 * What a decided placement that is not exact adds to a team's `extra` in the
 * joint proof. Zero for no settled value, an exact one, or a routed placement
 * (its maximum is already in the ceiling); otherwise the rest of the whole DCMP
 * Playoffs ceiling.
 */
export function jointDecidedPlacementTopUp(settled: SettledPlayoffs | undefined, placement: number | undefined, season: number): number {
  if (settled === undefined || settled.exact) return 0;
  if (placement !== undefined) return 0;
  return Math.max(0, maxEventPoints(season, "dcmp").elim - settled.ceiling);
}

export interface ComputeChampLedgerStatusesOptions {
  readonly artifact: DistrictArtifact;
  /** The rows at this position, in their sorted order. */
  readonly teams: readonly ChampLedgerTeam[];
  /**
   * Teams the district tier has locked out, which get no hypothetical DCMP
   * ceiling. Absent grants every team one: overstating a ceiling only delays a
   * lock, understating it would publish a false guarantee.
   */
  readonly districtLockedOut?: ReadonlySet<string>;
  /** For `dcmpNeverHappening`'s past season clause. Defaults to the clock. */
  readonly nowYear?: number;
  /** Read only for the `dcmpBracket` facts. Absent means the joint proof never runs. */
  readonly distributions?: ReadonlyMap<string, DistrictEventDistributions>;
  /** Decision 7. Absent reads true, so a live caller must pass `rows.fieldProven`. */
  readonly fieldProven?: boolean;
  /**
   * Lets 2 or 4 division keys with no parent read as a divisioned championship.
   * Pass true only live and while the field is proven by capacity.
   */
  readonly finalsMayBeAbsent?: boolean;
}

const EMPTY_CENSUS: Record<LockStatus, number> = {
  locked: 0,
  lockedAward: 0,
  prequalified: 0,
  eliminated: 0,
  contending: 0,
  unknown: 0,
};

const ALL_OPEN_STAGE: DistrictStageFinality = { qual: false, alliance: false, elim: false, award: false };

/**
 * The open ceilings of a finals source of a divisioned championship, or
 * `undefined` for any other key. Only Playoffs, at the finals champion maximum
 * (decision 4). The caller zeroes it for a team with no division source.
 */
function finalsSourceCeiling(eventKey: string, dcmpEventKeys: readonly string[], season: number): Readonly<Record<DistrictCategory, number>> | undefined {
  if (championshipStemOf(eventKey) !== eventKey) return undefined;
  const divisions = divisionCountOf(eventKey, dcmpEventKeys);
  if (divisions < 2) return undefined;
  return { qual: 0, alliance: 0, elim: finalsChampionMaximum(season, divisions), award: 0 };
}

/**
 * The finals Playoffs ceiling of a division team with no finals row yet: TBA
 * writes the row only once it pays. Zero otherwise, so it never fires on single
 * or double championships. While the field is not proven the division count is
 * unknown, so the whole dcmp Playoffs ceiling is held.
 */
export function champFinalsCeilingWithoutRow(
  sourceKeys: readonly string[],
  dcmpEventKeys: readonly string[],
  season: number,
  stageByEvent: ReadonlyMap<string, DistrictStageFinality>,
  fieldProven = true
): number {
  let total = 0;
  const seen = new Set<string>();
  for (const key of sourceKeys) {
    const stem = championshipStemOf(key);
    if (stem === key || seen.has(stem)) continue;
    seen.add(stem);
    const divisions = divisionCountOf(stem, dcmpEventKeys);
    if (divisions < 2 && fieldProven) continue;
    if (sourceKeys.includes(stem)) continue;
    if ((stageByEvent.get(stem) ?? ALL_OPEN_STAGE).elim) continue;
    total += fieldProven ? finalsChampionMaximum(season, divisions) : maxEventPoints(season, "dcmp").elim;
  }
  return total;
}

/**
 * Every team's champ tier status at the position the rows were built at.
 *
 * The floor is `pointTotal` minus reopened points, never a re-sum, which would
 * drop the rookie bonus and adjustments. The ceiling adds each open category's
 * tier maximum; a team out of the field gets no dcmp ceiling.
 *
 * A team with no dcmp row gets one whole hypothetical DCMP unless it already
 * played one or the district tier eliminated it. Teams register only after
 * qualifying, so without this most of a district would read Locked out early.
 *
 * A settled Playoffs category (decision 4) replaces that category's ceiling.
 */
export function computeChampLedgerStatuses(options: ComputeChampLedgerStatusesOptions): ChampLedgerStatusModel {
  const { artifact, teams, districtLockedOut } = options;
  const districtCeilings = maxEventPoints(artifact.year, "district");
  const dcmpCeilings = maxEventPoints(artifact.year, "dcmp");
  const ceilingFor = (tier: "district" | "dcmp"): Readonly<Record<DistrictCategory, number>> => {
    const source = tier === "district" ? districtCeilings : dcmpCeilings;
    return { qual: source.qual, alliance: source.alliance, elim: source.elim, award: source.award };
  };
  const districtCeiling = ceilingFor("district");
  const dcmpCeiling = ceilingFor("dcmp");
  /** One whole DCMP's maximum. */
  const dcmpMaxTotal = dcmpCeiling.qual + dcmpCeiling.alliance + dcmpCeiling.elim + dcmpCeiling.award;

  const sourceByKey = new Map(artifact.teams.map((team) => [team.teamKey, team] as const));
  const dcmpEventKeyList = dcmpEventKeysFor(artifact);
  const dcmpEventKeys = new Set(dcmpEventKeyList);
  /** Dcmp keys a team's own championship is at (not a divisioned finals key). */
  const fieldFixingDcmpKeySet: ReadonlySet<string> = new Set(fieldFixingDcmpKeys(dcmpEventKeyList));
  const consuming = consumingAwardTypesForTier("dcmp");

  // Each dcmp event's stage at this position, over every source. A key on no row reads all open.
  const dcmpStageByEvent = new Map<string, DistrictStageFinality>();
  for (const team of teams) {
    for (const source of team.dcmpRow.sources) {
      if (!dcmpStageByEvent.has(source.eventKey)) dcmpStageByEvent.set(source.eventKey, source.stage.final);
    }
  }

  const lockInputs: LockTeamInput[] = [];
  const orderedKeys: string[] = [];
  const awardQualified = new Set<string>();
  const prequalified = new Set<string>();
  const awardKindByTeam = new Map<string, ChampAwardKind>();
  // For the joint proof: the open ceiling minus the DCMP pieces it models itself,
  // and each team's settled Playoffs value.
  const jointExtraByTeam = new Map<string, number>();
  const dcmpSettledByEvent = new Map<string, Map<string, SettledPlayoffs | undefined>>();
  // Per dcmp key, the secured minimum in each team's floor.
  const dcmpCreditByEvent = new Map<string, Map<string, number>>();
  // Per dcmp key, teams with a secured minimum, for the paid pick rule.
  const dcmpSecuredByEvent = new Map<string, Set<string>>();
  const winnerPostedAt = new Set<string>();

  for (const team of teams) {
    const source = sourceByKey.get(team.teamKey);
    if (source === undefined) continue;
    orderedKeys.push(team.teamKey);

    let floor = source.pointTotal;
    let openCeiling = 0;

    // District row: each open category's ceiling in, its earned points out.
    const earnedByEvent = new Map(source.eventPoints.map((row) => [row.eventKey, row] as const));
    for (const entry of team.districtRow.sources) {
      const earned = earnedByEvent.get(entry.eventKey);
      for (const category of DISTRICT_CATEGORIES) {
        if (entry.stage.final[category]) {
          // A final Playoffs category counts the larger of TBA's number and the secured minimum.
          if (category === "elim") floor += securedBeyondPosted({ earned, securedElim: entry.securedElim });
          continue;
        }
        if (earned !== undefined) floor -= earned[category];
        if (category === "elim") {
          // Open district Playoffs.
          const bounds = openPlayoffBounds(entry, districtCeiling.elim);
          floor += bounds.floor;
          openCeiling += bounds.ceiling;
          continue;
        }
        openCeiling += districtCeiling[category];
      }
    }

    // DCMP row at 3x ceilings. Every source is folded, so a finals row's open
    // points also leave the floor at a rewound stop.
    const dcmpSources = team.dcmpRow.sources;
    let jointModeled = 0;
    if (team.membership !== "out" && dcmpSources.length > 0) {
      for (const dcmpEntry of dcmpSources) {
        const dcmpStage = dcmpEntry.stage.final;
        const finalsCeiling = finalsSourceCeiling(dcmpEntry.eventKey, dcmpEventKeyList, artifact.year);
        // Finals Playoffs are never settled from a bracket.
        const settledElim = finalsCeiling === undefined ? dcmpEntry.settledElim : undefined;
        let settledAtKey = dcmpSettledByEvent.get(dcmpEntry.eventKey);
        if (settledAtKey === undefined) {
          settledAtKey = new Map();
          dcmpSettledByEvent.set(dcmpEntry.eventKey, settledAtKey);
        }
        settledAtKey.set(team.teamKey, settledElim);
        // A finals source with no division source adds no Playoffs ceiling.
        const hasDivisionSourceHere =
          finalsCeiling !== undefined && dcmpSources.some((other) => other.eventKey !== dcmpEntry.eventKey && championshipStemOf(other.eventKey) === dcmpEntry.eventKey);
        const ceiling = finalsCeiling === undefined ? dcmpCeiling : hasDivisionSourceHere ? finalsCeiling : { ...finalsCeiling, elim: 0 };
        const earned = earnedByEvent.get(dcmpEntry.eventKey);
        if (finalsCeiling === undefined && dcmpEntry.securedElim !== undefined) {
          let securedAtKey = dcmpSecuredByEvent.get(dcmpEntry.eventKey);
          if (securedAtKey === undefined) {
            securedAtKey = new Set();
            dcmpSecuredByEvent.set(dcmpEntry.eventKey, securedAtKey);
          }
          securedAtKey.add(team.teamKey);
        }
        for (const category of DISTRICT_CATEGORIES) {
          if (dcmpStage[category]) {
            // The larger of the two, never at a finals key.
            if (category === "elim" && finalsCeiling === undefined) floor += securedBeyondPosted({ earned, securedElim: dcmpEntry.securedElim });
            continue;
          }
          if (earned !== undefined) floor -= earned[category];
          if (category === "elim" && finalsCeiling === undefined) {
            // Settled value, or secured minimum in the floor and the rest in the ceiling.
            const bounds = openPlayoffBounds({ settledElim, securedElim: dcmpEntry.securedElim }, ceiling.elim);
            floor += bounds.floor;
            openCeiling += bounds.ceiling;
            // The proof models an unsettled category whole, so the secured part leaves `extra`.
            if (settledElim === undefined) jointModeled += ceiling.elim;
            if (settledElim?.exact !== true && bounds.floor > 0) {
              let creditAtKey = dcmpCreditByEvent.get(dcmpEntry.eventKey);
              if (creditAtKey === undefined) {
                creditAtKey = new Map();
                dcmpCreditByEvent.set(dcmpEntry.eventKey, creditAtKey);
              }
              creditAtKey.set(team.teamKey, bounds.floor);
            }
            continue;
          }
          openCeiling += ceiling[category];
          // The proof models open DCMP Awards and unsettled Playoffs itself.
          if (category === "award" || category === "elim") jointModeled += ceiling[category];
        }
      }
      // A division team with no finals row may still be paid in the finals.
      const finalsWithoutRow = champFinalsCeilingWithoutRow(
        dcmpSources.map((entry) => entry.eventKey),
        dcmpEventKeyList,
        artifact.year,
        dcmpStageByEvent,
        options.fieldProven !== false
      );
      openCeiling += finalsWithoutRow;
      jointModeled += finalsWithoutRow;
    }
    // No source at a field fixing key: read the field as a team with no row. A
    // finals only row was posted with an award; before that there was none.
    const hasFieldSource = dcmpSources.some((entry) => fieldFixingDcmpKeySet.has(entry.eventKey));
    const fieldRowOpen = team.fieldRowOpen ?? (team.membership !== "out" && dcmpSources.length === 0);
    if (!hasFieldSource && fieldRowOpen) {
      // No championship on the artifact for this team yet, but the season still
      // allows one, so grant one. "Already played" counts field fixing keys only.
      const hasPlayedDcmp = source.eventPoints.some((row) => row.tier === "dcmp" && fieldFixingDcmpKeySet.has(row.eventKey));
      // While unproven it carries a finals too (decision 7).
      if (!hasPlayedDcmp && districtLockedOut?.has(team.teamKey) !== true) {
        openCeiling += dcmpMaxTotal + hypotheticalFinalsCeiling(options.fieldProven !== false, dcmpCeiling.elim);
      }
    }

    lockInputs.push({ teamKey: team.teamKey, pointTotal: floor, maxRemaining: openCeiling });
    jointExtraByTeam.set(team.teamKey, openCeiling - jointModeled);

    // The artifact's curated prequalification.
    if (source.champLock.status === "prequalified") prequalified.add(team.teamKey);

    for (const award of source.qualifyingAwards) {
      // Only awards at a DCMP (any of the district's) count here.
      if (!dcmpEventKeys.has(award.eventKey)) continue;
      if (!consuming.has(award.awardType)) continue;
      // An award the slider has reopened has not been given. Winner waits on
      // Playoffs, judged awards on Awards.
      const awardStage = dcmpStageByEvent.get(award.eventKey) ?? ALL_OPEN_STAGE;
      const gate = award.awardType === AWARD_TYPE_WINNER ? awardStage.elim : awardStage.award;
      if (!gate) continue;
      if (award.awardType === AWARD_TYPE_WINNER) winnerPostedAt.add(award.eventKey);
      awardQualified.add(team.teamKey);
      // `winner` wins the label.
      if (award.awardType === AWARD_TYPE_WINNER) awardKindByTeam.set(team.teamKey, "winner");
      else if (!awardKindByTeam.has(team.teamKey)) awardKindByTeam.set(team.teamKey, "award");
    }
  }

  const qualifiers: QualifierSets = { awardQualified, prequalified };

  // Reservation (decision 2): one per championship, by its stage; with no dcmp
  // row, one whole open championship. Winner hold (decision 6): Playoffs count
  // as final here only if the flag is true at Now or a Winner is counted.
  const awardCeilings = dcmpAwardCountCeilings(artifact.year, artifact.districtKey, artifact.cmpSlots ?? 0).counts;
  const neverHappening = dcmpNeverHappening({
    dcmpStates: artifact.teams.flatMap((team) => tierEvents(team, "dcmp").map((entry) => entry.state)),
    artifactYear: artifact.year,
    nowYear: options.nowYear ?? new Date().getUTCFullYear(),
  });
  // Each championship's awards flag at Now.
  const postedAtNowByEvent = new Map<string, boolean | undefined>();
  for (const team of artifact.teams) {
    for (const entry of tierEvents(team, "dcmp")) {
      if (!postedAtNowByEvent.has(entry.eventKey) || (postedAtNowByEvent.get(entry.eventKey) === undefined && entry.state !== undefined)) {
        postedAtNowByEvent.set(entry.eventKey, entry.state?.awardsPosted);
      }
    }
  }
  const postedAtNowByChampionship = perChampionship(new Map([...postedAtNowByEvent].map(([eventKey, posted]) => [eventKey, posted === true] as const)), false);
  // Championships with a Winner counted, by stem.
  const winnerCountedAt = new Set([...winnerPostedAt].map((eventKey) => championshipStemOf(eventKey)));
  const releasedStageByEvent = new Map<string, DistrictStageFinality>();
  for (const [eventKey, stage] of dcmpStageByEvent) {
    const stem = championshipStemOf(eventKey);
    const winnerPlacesReleased = stage.elim && (postedAtNowByChampionship.get(stem) === true || winnerCountedAt.has(stem));
    releasedStageByEvent.set(eventKey, { ...stage, elim: winnerPlacesReleased });
  }
  let reservedSlots = 0;
  const stageByChampionship = perChampionship(releasedStageByEvent, ALL_OPEN_STAGE);
  for (const stage of stageByChampionship.size === 0 ? [ALL_OPEN_STAGE] : stageByChampionship.values()) {
    reservedSlots += reservedChampSlots({ elimFinal: stage.elim, awardFinal: stage.award, awardCeilings, neverHappening });
  }
  // Decision 7: hold unseen championships whole.
  if (options.fieldProven === false) {
    reservedSlots +=
      unseenChampionshipsHeld(artifact.teams, artifact.dcmpSlots) * reservedChampSlots({ elimFinal: false, awardFinal: false, awardCeilings, neverHappening });
  }
  // Pool order is the ledger's sorted order, narrowed by `pointsRaceSlots`.
  const narrowing = pointsRaceSlots(orderedKeys, artifact.cmpSlots ?? 0, qualifiers, reservedSlots);
  const pointsSlots = artifact.cmpSlots === null ? 0 : narrowing.pointsSlots;

  // Joint proof (decision 5).
  const floorByTeam = new Map(lockInputs.map((input) => [input.teamKey, input.pointTotal] as const));
  const jointProof = jointProofAt({
    artifact,
    fieldProven: options.fieldProven !== false,
    finalsMayBeAbsent: options.finalsMayBeAbsent === true,
    distributions: options.distributions,
    dcmpStageByEvent,
    neverHappening,
    winnerPostedAt,
    narrowing,
    floorByTeam,
    jointExtraByTeam,
    dcmpSettledByEvent,
    dcmpCreditByEvent,
    dcmpSecuredByEvent,
    firstDcmpKeyByTeam: new Map(
      teams.flatMap((team) => (team.dcmpRow.sources[0] === undefined ? [] : [[team.teamKey, team.dcmpRow.sources[0].eventKey] as const]))
    ),
    qualifiers,
    awardCeilings,
  });
  const jointLocked = jointProof.applied ? jointProof.locked : undefined;

  const verdicts = computeLocksWithQualifiers(lockInputs, artifact.cmpSlots, qualifiers, reservedSlots, undefined, jointLocked);
  const floorCutLine = cutLinePointsWithQualifiers(lockInputs, artifact.cmpSlots, qualifiers);
  const poolRankByTeam = new Map(narrowing.poolKeys.map((teamKey, index) => [teamKey, index + 1] as const));

  const byTeam = new Map<string, ChampLedgerStatusResult>();
  const counts: Record<DistrictLedgerStatusKey, number> = { prequalified: 0, locked: 0, inRange: 0, outOfRange: 0, lockedOut: 0 };
  const verdictCensus: Record<LockStatus, number> = { ...EMPTY_CENSUS };

  for (const verdict of verdicts) {
    verdictCensus[verdict.status] += 1;
    const poolRank = poolRankByTeam.get(verdict.teamKey) ?? null;
    let status: DistrictLedgerStatusState;
    let byAward = false;
    if (verdict.status === "prequalified") {
      status = "prequalified";
    } else if (verdict.status === "locked") {
      status = "locked";
    } else if (verdict.status === "lockedAward") {
      status = "locked";
      byAward = true;
    } else if (verdict.status === "eliminated") {
      status = "lockedOut";
    } else if (verdict.status === "unknown" || poolRank === null) {
      status = "capacityUnknown";
    } else {
      status = poolRank <= pointsSlots ? "inRange" : "outOfRange";
    }
    if (status !== "capacityUnknown") counts[status] += 1;
    byTeam.set(verdict.teamKey, {
      teamKey: verdict.teamKey,
      status,
      byAward,
      awardKind: byAward ? (awardKindByTeam.get(verdict.teamKey) ?? "award") : null,
      verdict: verdict.status,
      lockedBy: verdict.lockedBy,
      poolRank,
    });
  }

  return {
    byTeam,
    counts,
    verdictCensus,
    floorCutLine,
    awardQualified: [...awardQualified].sort(),
    prequalified: [...prequalified].sort(),
    reservedSlots,
    pointsSlots,
    jointProof,
    floorByTeam,
    ceilingByTeam: new Map(lockInputs.map((input) => [input.teamKey, input.pointTotal + input.maxRemaining] as const)),
  };
}

interface JointProofAtInput {
  readonly artifact: DistrictArtifact;
  /** Decision 7. */
  readonly fieldProven: boolean;
  /** Decision 5, for the shape alone. */
  readonly finalsMayBeAbsent: boolean;
  readonly distributions: ReadonlyMap<string, DistrictEventDistributions> | undefined;
  readonly dcmpStageByEvent: ReadonlyMap<string, DistrictStageFinality>;
  readonly neverHappening: boolean;
  /** Dcmp keys whose winner award is posted at the position. */
  readonly winnerPostedAt: ReadonlySet<string>;
  readonly narrowing: ReturnType<typeof pointsRaceSlots>;
  readonly floorByTeam: ReadonlyMap<string, number>;
  readonly jointExtraByTeam: ReadonlyMap<string, number>;
  /** Per dcmp key, each team's settled Playoffs value (undefined when unsettled). */
  readonly dcmpSettledByEvent: ReadonlyMap<string, ReadonlyMap<string, SettledPlayoffs | undefined>>;
  /** Per dcmp key, the secured minimum in each team's floor. */
  readonly dcmpCreditByEvent: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** Per dcmp key, teams with a secured minimum, whatever the key's stage. */
  readonly dcmpSecuredByEvent: ReadonlyMap<string, ReadonlySet<string>>;
  /** Each team's first dcmp source key, for the two championship split. */
  readonly firstDcmpKeyByTeam: ReadonlyMap<string, string>;
  readonly qualifiers: QualifierSets;
  readonly awardCeilings: Parameters<typeof pendingAwardSlots>[0];
}

/** The DCMP bracket's alliance numbers. */
const DCMP_ALLIANCE_NUMBERS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];

type JointRefusal = { readonly applied: false; readonly reason: JointProofSkipReason };
const refuse = (reason: JointProofSkipReason): JointRefusal => ({ applied: false, reason });

/**
 * Alliance selection points per team at a key. A pick is confirmed when they are
 * above 0; an unposted value reads 0, which only widens the seats.
 */
function allianceSelectionPointsAt(artifact: DistrictArtifact, eventKey: string): Map<string, number> {
  const points = new Map<string, number>();
  for (const team of artifact.teams) {
    const row = team.eventPoints.find((entry) => entry.eventKey === eventKey);
    if (row !== undefined) points.set(team.teamKey, row.alliance);
  }
  return points;
}

/**
 * Teams with award points at a dcmp key: a lower bound on the awards posted
 * there, so the remaining budget errs large. Once the key's Awards are final each
 * has used its one judged award.
 */
function awardedTeamsAt(artifact: DistrictArtifact, eventKey: string): string[] {
  const teamKeys: string[] = [];
  for (const team of artifact.teams) {
    if (team.eventPoints.some((entry) => entry.eventKey === eventKey && entry.award > 0)) teamKeys.push(team.teamKey);
  }
  return teamKeys;
}

const NOBODY_PAID: ReadonlySet<string> = new Set();

/**
 * Teams TBA has paid playoff points at a dcmp key. Read only once that key's
 * Playoffs are final at the position; earlier the rows are hindsight.
 */
function paidPlayoffsAt(artifact: DistrictArtifact, eventKey: string): Set<string> {
  const paid = new Set<string>();
  for (const team of artifact.teams) {
    if (team.eventPoints.some((entry) => entry.eventKey === eventKey && entry.elim > 0)) paid.add(team.teamKey);
  }
  return paid;
}

/** `paidPlayoffsAt` plus teams with a secured minimum there, which proves the same: they won on the field for that alliance. */
function paidOrSecuredAt(input: JointProofAtInput, eventKey: string): Set<string> {
  const paid = paidPlayoffsAt(input.artifact, eventKey);
  for (const teamKey of input.dcmpSecuredByEvent.get(eventKey) ?? []) paid.add(teamKey);
  return paid;
}

/**
 * Teams named exactly once by a key's alliance lists. A payment confirms only
 * these: confirming closes a seat, so doubt keeps the seat open.
 */
function listedExactlyOnce(alliances: readonly { readonly picks: readonly string[] }[]): Set<string> {
  const times = new Map<string, number>();
  for (const alliance of alliances) for (const pick of alliance.picks) times.set(pick, (times.get(pick) ?? 0) + 1);
  const once = new Set<string>();
  for (const [teamKey, count] of times) if (count === 1) once.add(teamKey);
  return once;
}

/**
 * Teams holding exactly one judged award's points at a key. For a whole
 * championship's remaining judged budget, whose rows also carry consuming award
 * points that must not be counted against it.
 */
function judgedAwardedTeamCountAt(artifact: DistrictArtifact, eventKey: string): number {
  const oneJudgedAward = dcmpJudgedAwardPoints(artifact.year);
  let count = 0;
  for (const team of artifact.teams) {
    if (team.eventPoints.some((entry) => entry.eventKey === eventKey && entry.award === oneJudgedAward)) count += 1;
  }
  return count;
}

/** One eight alliance championship's routing, or the refusal. */
interface ChampionshipRouting {
  readonly routing: DcmpBracketState | undefined;
  readonly aliveAlliances: number[];
  readonly candidateWinners: (number | null)[];
}

/**
 * Routes one eight alliance championship. With Playoffs final it needs a posted
 * or routed winner; otherwise alive alliances are the unplaced ones plus any with
 * a listed pick holding no settled Playoffs value.
 */
function championshipRouting(
  facts: DcmpBracketFacts,
  stage: DistrictStageFinality,
  winnerPosted: boolean,
  settledByTeam: ReadonlyMap<string, SettledPlayoffs | undefined>
): ChampionshipRouting | JointRefusal {
  const routing = dcmpBracketState(facts.playedMatches, DCMP_ALLIANCE_NUMBERS);
  if (stage.elim) {
    if (winnerPosted) return { routing, aliveAlliances: [], candidateWinners: [null] };
    if (routing?.decidedWinner !== undefined) return { routing, aliveAlliances: [], candidateWinners: [routing.decidedWinner] };
    return refuse("winnerNotPosted");
  }
  if (routing === undefined) return refuse("bracketUnroutable");
  const alive = new Set(routing.alive);
  for (const alliance of facts.alliances) {
    const unsettled = alliance.picks.some((pick) => settledByTeam.has(pick) && settledByTeam.get(pick) === undefined);
    if (unsettled) alive.add(alliance.allianceNumber);
  }
  const aliveAlliances = [...alive].sort((a, b) => a - b);
  const candidateWinners = routing.decidedWinner !== undefined ? [routing.decidedWinner] : aliveAlliances;
  if (candidateWinners.length === 0) return refuse("noCandidateWinner");
  return { routing, aliveAlliances, candidateWinners };
}

/**
 * The joint proof's preconditions, in order, then its input per shape. Bracket
 * facts come from the match feed, but the gates, floors and extras read the
 * posted points, so live it refuses until alliance points are in the rows.
 */
function jointProofAt(input: JointProofAtInput): ChampJointProof {
  const { artifact, distributions } = input;
  if (distributions === undefined) return refuse("noDistributions");
  // The keys on the artifact may not be the whole championship yet.
  if (!input.fieldProven) return refuse("fieldNotProven");
  // A finals key on no row has no stage, facts or Winner: finals not started.
  const shape = championshipShape(dcmpEventKeysFor(artifact), input.finalsMayBeAbsent);
  switch (shape.kind) {
    case "single":
      return singleJointProof(input, distributions, shape.key);
    case "multiple":
      return multipleJointProof(input, distributions, shape.keys);
    case "divisioned":
      return divisionedJointProof(input, distributions, shape.finalsKey, shape.divisionKeys);
    default:
      return refuse("unsupportedShape");
  }
}

const NO_LISTED_ONLY_PICKS: ReadonlyMap<string, boolean> = new Map();

/**
 * The pool rivals for one input. `listedOnly` maps listed, unconfirmed picks on a
 * placed alliance to whether it placed first; such a rival with an inexact
 * settled value is marked so the proof does not count two alliances for it.
 */
function poolRivals(
  input: JointProofAtInput,
  teamKeys: readonly string[],
  settledByTeam: (teamKey: string) => SettledPlayoffs | undefined,
  placementOfTeam: ReadonlyMap<string, number>,
  listedOnly: ReadonlyMap<string, boolean> = NO_LISTED_ONLY_PICKS,
  creditWithheld: (teamKey: string) => number = () => 0
): JointLockRival[] {
  return teamKeys.map((teamKey) => {
    const settled = settledByTeam(teamKey);
    // A pick with no alliance points keeps its secured minimum in `extra`.
    const withheld = creditWithheld(teamKey);
    const rival: JointLockRival = {
      teamKey,
      floor: input.floorByTeam.get(teamKey)! - withheld,
      extra: (input.jointExtraByTeam.get(teamKey) ?? 0) + withheld + jointDecidedPlacementTopUp(settled, placementOfTeam.get(teamKey), input.artifact.year),
    };
    const onWinner = listedOnly.get(teamKey);
    if (onWinner === undefined || settled === undefined || settled.exact) return rival;
    const settledCeiling = settledElimBounds(settled).ceiling;
    if (settledCeiling <= 0) return rival;
    return { ...rival, listedOnly: { settled: settledCeiling, onWinner } };
  });
}

/**
 * Listed picks with no alliance selection points on a PLACED alliance.
 * `firstPlacedCounts` false leaves out a division winner, whose pick's only seat
 * is that same alliance, for the finals.
 */
function listedOnlyPicks(
  facts: DcmpBracketFacts,
  routing: DcmpBracketState | undefined,
  points: ReadonlyMap<string, number>,
  firstPlacedCounts: boolean
): Map<string, boolean> {
  const out = new Map<string, boolean>();
  if (routing === undefined) return out;
  for (const alliance of facts.alliances) {
    const placement = routing.placementByAlliance.get(alliance.allianceNumber);
    if (placement === undefined) continue;
    if (placement === 1 && !firstPlacedCounts) continue;
    for (const pick of alliance.picks) if ((points.get(pick) ?? 0) <= 0 && !out.has(pick)) out.set(pick, placement === 1);
  }
  return out;
}

/** Each listed pick's placement; the first alliance listing it wins. */
function placementByPick(facts: DcmpBracketFacts, routing: DcmpBracketState | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const alliance of facts.alliances) {
    const placement = routing?.placementByAlliance.get(alliance.allianceNumber);
    if (placement === undefined) continue;
    for (const pick of alliance.picks) if (!out.has(pick)) out.set(pick, placement);
  }
  return out;
}

/**
 * One eight alliance input, for the single and two championship shapes. Members
 * are CONFIRMED picks (alliance points, or paid once Playoffs are final). Listed
 * pick membership was measured less conservative here.
 */
function eightAllianceInput(
  input: JointProofAtInput,
  eventKey: string,
  facts: DcmpBracketFacts,
  routed: ChampionshipRouting,
  poolKeys: readonly string[],
  slotOnlyRivals: readonly string[]
): JointLockInput {
  const { artifact } = input;
  const settled = input.dcmpSettledByEvent.get(eventKey) ?? new Map<string, SettledPlayoffs | undefined>();
  const points = allianceSelectionPointsAt(artifact, eventKey);
  // Paid pick rule.
  const paid = input.dcmpStageByEvent.get(eventKey)?.elim === true ? paidOrSecuredAt(input, eventKey) : NOBODY_PAID;
  // A payment confirms only a team named exactly once.
  const listedOnce = listedExactlyOnce(facts.alliances);
  const alliances: JointLockAlliance[] = facts.alliances.map((alliance) => {
    const confirmed = confirmedPicks(
      alliance.picks,
      (pick) => (points.get(pick) ?? 0) > 0,
      (pick) => paid.has(pick) && listedOnce.has(pick)
    );
    return { allianceNumber: alliance.allianceNumber, members: confirmed, spareSeats: Math.max(0, MAX_WINNING_ALLIANCE_SIZE - confirmed.length) };
  });
  return {
    // Every placed alliance's unconfirmed listed picks, the winner's included.
    pool: poolRivals(
      input,
      poolKeys,
      (teamKey) => settled.get(teamKey),
      placementByPick(facts, routed.routing),
      listedOnlyPicks(facts, routed.routing, points, true),
      (teamKey) => ((points.get(teamKey) ?? 0) > 0 ? 0 : (input.dcmpCreditByEvent.get(eventKey)?.get(teamKey) ?? 0))
    ),
    slotOnlyRivals,
    pointsSlots: input.narrowing.pointsSlots,
    alliances,
    aliveAlliances: routed.aliveAlliances,
    candidateWinners: routed.candidateWinners,
    placementPoints: [2, 3, 4].map((placement) => maxPlayoffPointsByPlacement(artifact.year, "dcmp", placement)),
    consumingAwards: pendingAwardSlots(input.awardCeilings),
    judgedAwards: dcmpJudgedAwardCeiling(),
    judgedAwardPoints: dcmpJudgedAwardPoints(artifact.year),
    maxAllianceSize: MAX_WINNING_ALLIANCE_SIZE,
  };
}

/** Prequalified teams not yet award qualified. */
function slotOnlyRivalsOf(qualifiers: QualifierSets): string[] {
  return [...qualifiers.prequalified].filter((teamKey) => !qualifiers.awardQualified.has(teamKey)).sort();
}

function singleJointProof(input: JointProofAtInput, distributions: ReadonlyMap<string, DistrictEventDistributions>, dcmpKey: string): ChampJointProof {
  const facts = distributions.get(dcmpKey)?.dcmpBracket;
  if (facts === undefined) return refuse("noBracketFacts");
  const stage = input.dcmpStageByEvent.get(dcmpKey);
  if (stage === undefined || !stage.qual || !stage.alliance || stage.award) return refuse("stageNotEligible");
  if (input.artifact.cmpSlots === null) return refuse("noCapacity");
  if (input.neverHappening) return refuse("neverHappening");
  const routed = championshipRouting(facts, stage, input.winnerPostedAt.has(dcmpKey), input.dcmpSettledByEvent.get(dcmpKey) ?? new Map());
  if ("applied" in routed) return routed;
  const proofInput = eightAllianceInput(input, dcmpKey, facts, routed, input.narrowing.poolKeys, slotOnlyRivalsOf(input.qualifiers));
  return { applied: true, shape: "single", input: proofInput, locked: jointLockedTeams(proofInput) };
}

/**
 * Two championships (2026 California): each gets its own input over the teams
 * whose first dcmp source is that key; a team with none enters every input.
 * `mixedMultipleJointProof` handles one finished and one open.
 */
function multipleJointProof(input: JointProofAtInput, distributions: ReadonlyMap<string, DistrictEventDistributions>, keys: readonly string[]): ChampJointProof {
  const awardsFinalAt = (key: string): boolean => input.dcmpStageByEvent.get(key)?.award === true;
  const stillRuns = (key: string): boolean =>
    jointProofStillRuns(
      awardsFinalAt(key),
      keys.some((other) => other !== key && !awardsFinalAt(other))
    );
  if (keys.some(awardsFinalAt) && keys.every(stillRuns)) return mixedMultipleJointProof(input, distributions, keys);
  const factsByKey = new Map<string, DcmpBracketFacts>();
  for (const key of keys) {
    const facts = distributions.get(key)?.dcmpBracket;
    if (facts === undefined) return refuse("noBracketFacts");
    factsByKey.set(key, facts);
  }
  const stageByKey = new Map<string, DistrictStageFinality>();
  for (const key of keys) {
    const stage = input.dcmpStageByEvent.get(key);
    if (stage === undefined || !stage.qual || !stage.alliance || stage.award) return refuse("stageNotEligible");
    stageByKey.set(key, stage);
  }
  if (input.artifact.cmpSlots === null) return refuse("noCapacity");
  if (input.neverHappening) return refuse("neverHappening");
  const slotOnly = slotOnlyRivalsOf(input.qualifiers);
  const belongs = (teamKey: string, key: string): boolean => {
    const own = input.firstDcmpKeyByTeam.get(teamKey);
    return own === undefined || own === key;
  };
  const championships: JointLockInput[] = [];
  for (const key of keys) {
    const routed = championshipRouting(factsByKey.get(key)!, stageByKey.get(key)!, input.winnerPostedAt.has(key), input.dcmpSettledByEvent.get(key) ?? new Map());
    if ("applied" in routed) return routed;
    championships.push(
      eightAllianceInput(
        input,
        key,
        factsByKey.get(key)!,
        routed,
        input.narrowing.poolKeys.filter((teamKey) => belongs(teamKey, key)),
        slotOnly.filter((teamKey) => belongs(teamKey, key))
      )
    );
  }
  return { applied: true, shape: "multiple", championships, locked: jointLockedTeamsMultiple(championships, input.narrowing.pointsSlots) };
}

/**
 * Two championships, one finished and one not. Refusing here would take back
 * every Locked the proof held while the other is still playing.
 *
 * An open one is read as usual. A finished one needs no bracket facts but needs
 * its Winner counted. Its input has no alliance and no consuming award, and a
 * judged budget of the ceiling minus teams holding exactly one judged award's
 * points (not all awarded teams: consuming awards are on the same rows).
 */
function mixedMultipleJointProof(input: JointProofAtInput, distributions: ReadonlyMap<string, DistrictEventDistributions>, keys: readonly string[]): ChampJointProof {
  const { artifact } = input;
  const openKeys = keys.filter((key) => input.dcmpStageByEvent.get(key)?.award !== true);
  const factsByKey = new Map<string, DcmpBracketFacts>();
  for (const key of openKeys) {
    const facts = distributions.get(key)?.dcmpBracket;
    if (facts === undefined) return refuse("noBracketFacts");
    factsByKey.set(key, facts);
  }
  const stageByKey = new Map<string, DistrictStageFinality>();
  for (const key of openKeys) {
    const stage = input.dcmpStageByEvent.get(key);
    if (stage === undefined || !stage.qual || !stage.alliance) return refuse("stageNotEligible");
    stageByKey.set(key, stage);
  }
  if (artifact.cmpSlots === null) return refuse("noCapacity");
  if (input.neverHappening) return refuse("neverHappening");
  const slotOnly = slotOnlyRivalsOf(input.qualifiers);
  const belongs = (teamKey: string, key: string): boolean => {
    const own = input.firstDcmpKeyByTeam.get(teamKey);
    return own === undefined || own === key;
  };
  const championships: JointLockInput[] = [];
  for (const key of keys) {
    const poolKeys = input.narrowing.poolKeys.filter((teamKey) => belongs(teamKey, key));
    const slotOnlyHere = slotOnly.filter((teamKey) => belongs(teamKey, key));
    const facts = factsByKey.get(key);
    const stage = stageByKey.get(key);
    if (facts !== undefined && stage !== undefined) {
      const routed = championshipRouting(facts, stage, input.winnerPostedAt.has(key), input.dcmpSettledByEvent.get(key) ?? new Map());
      if ("applied" in routed) return routed;
      championships.push(eightAllianceInput(input, key, facts, routed, poolKeys, slotOnlyHere));
      continue;
    }
    // Finished: only unlisted judged awards can still be open.
    if (!input.winnerPostedAt.has(key)) return refuse("winnerNotPosted");
    const awarded = awardedTeamsAt(artifact, key).sort();
    championships.push({
      pool: poolRivals(input, poolKeys, () => undefined, new Map()),
      slotOnlyRivals: slotOnlyHere,
      pointsSlots: input.narrowing.pointsSlots,
      alliances: [],
      aliveAlliances: [],
      candidateWinners: [null],
      placementPoints: [2, 3, 4].map((placement) => maxPlayoffPointsByPlacement(artifact.year, "dcmp", placement)),
      consumingAwards: 0,
      judgedAwards: Math.max(0, dcmpJudgedAwardCeiling() - judgedAwardedTeamCountAt(artifact, key)),
      judgedAwardPoints: dcmpJudgedAwardPoints(artifact.year),
      maxAllianceSize: MAX_WINNING_ALLIANCE_SIZE,
      ...(awarded.length === 0 ? {} : { awardedRivals: awarded }),
    });
  }
  return { applied: true, shape: "multiple", championships, locked: jointLockedTeamsMultiple(championships, input.narrowing.pointsSlots) };
}

/**
 * A divisioned championship. Each division is routed on its own rows; the finals
 * are read only once every division has a winner. An alliance has one backup for
 * the whole championship, an unselected team of its own division, so it carries
 * one seat pool and each division one seat group.
 */
function divisionedJointProof(
  input: JointProofAtInput,
  distributions: ReadonlyMap<string, DistrictEventDistributions>,
  finalsKey: string,
  divisionKeys: readonly string[]
): ChampJointProof {
  const { artifact } = input;
  const divisionCount = divisionKeys.length;
  const factsByKey = new Map<string, DcmpBracketFacts>();
  for (const key of divisionKeys) {
    const facts = distributions.get(key)?.dcmpBracket;
    if (facts === undefined) return refuse("noBracketFacts");
    factsByKey.set(key, facts);
  }
  const stageByKey = new Map<string, DistrictStageFinality>();
  for (const key of divisionKeys) {
    const stage = input.dcmpStageByEvent.get(key);
    if (stage === undefined || !stage.qual || !stage.alliance) return refuse("stageNotEligible");
    stageByKey.set(key, stage);
  }
  const finalsStage = input.dcmpStageByEvent.get(finalsKey) ?? ALL_OPEN_STAGE;
  // Stops only once every key's Awards are final.
  const someDivisionAwardsOpen = divisionKeys.some((key) => !stageByKey.get(key)!.award);
  if (!jointProofStillRuns(finalsStage.award, someDivisionAwardsOpen)) return refuse("stageNotEligible");
  // Judged budget per division: the whole ceiling while Awards are open; once
  // final, the ceiling minus teams with award points. A true flag does not mean
  // every judged award is in, so a final division is not simply 0. Those awarded
  // teams take no further judged award. The finals give none.
  const judgedCeiling = dcmpJudgedAwardCeiling();
  let judgedBudget = 0;
  const awardedRivals = new Set<string>();
  for (const key of divisionKeys) {
    if (!stageByKey.get(key)!.award) {
      judgedBudget += judgedCeiling;
      continue;
    }
    const awardedHere = awardedTeamsAt(artifact, key);
    judgedBudget += Math.max(0, judgedCeiling - awardedHere.length);
    for (const teamKey of awardedHere) awardedRivals.add(teamKey);
  }
  if (artifact.cmpSlots === null) return refuse("noCapacity");
  if (input.neverHappening) return refuse("neverHappening");

  const membersByAlliance = new Map<number, readonly string[]>();
  const spareByAlliance = new Map<number, number>();
  const seatGroups: JointLockSeatGroup[] = [];
  const alliances: JointLockAlliance[] = [];
  const divisions: DivisionJointState[] = [];
  const placementOfTeam = new Map<string, number>();
  const divisionKeyOfTeam = new Map<string, string>();
  // Unconfirmed listed picks on alliances placed below first; a division winner's keeps its settled value.
  const listedOnly = new Map<string, boolean>();
  // Secured minimums withheld from the proof.
  const creditWithheldByTeam = new Map<string, number>();
  // Paid pick rule at the finals.
  const paidAtTheFinals = finalsStage.elim ? paidPlayoffsAt(artifact, finalsKey) : NOBODY_PAID;

  for (const [index, key] of divisionKeys.entries()) {
    const divisionIndex = index + 1;
    const facts = factsByKey.get(key)!;
    const stage = stageByKey.get(key)!;
    const settled = input.dcmpSettledByEvent.get(key) ?? new Map<string, SettledPlayoffs | undefined>();
    for (const teamKey of settled.keys()) divisionKeyOfTeam.set(teamKey, key);
    const routing = dcmpBracketState(facts.playedMatches, DCMP_ALLIANCE_NUMBERS);
    if (routing === undefined) return refuse("bracketUnroutable");
    let alive: number[] = [];
    if (stage.elim) {
      // Final Playoffs need a routed winner.
      if (routing.decidedWinner === undefined) return refuse("bracketUnroutable");
    } else {
      const aliveSet = new Set(routing.alive);
      for (const alliance of facts.alliances) {
        if (alliance.picks.some((pick) => settled.has(pick) && settled.get(pick) === undefined)) aliveSet.add(alliance.allianceNumber);
      }
      alive = [...aliveSet].sort((a, b) => a - b);
    }
    const points = allianceSelectionPointsAt(artifact, key);
    for (const [teamKey, credit] of input.dcmpCreditByEvent.get(key) ?? []) if ((points.get(teamKey) ?? 0) <= 0) creditWithheldByTeam.set(teamKey, credit);
    for (const [teamKey, onWinner] of listedOnlyPicks(facts, routing, points, false)) if (!listedOnly.has(teamKey)) listedOnly.set(teamKey, onWinner);
    const confirmedHere = new Set<string>();
    const listedHere = new Set<string>();
    // Paid pick rule: paid at this division, or for its winner at the finals. An
    // unlisted team of this division paid at the finals is the winner's backup.
    const paidHere = stage.elim ? paidOrSecuredAt(input, key) : NOBODY_PAID;
    const listedByAnAllianceHere = new Set(facts.alliances.flatMap((alliance) => alliance.picks));
    // Confirm only a team named exactly once.
    const listedOnceHere = listedExactlyOnce(facts.alliances);
    // Name a finals backup only where exactly one team fits; else the seat stays open.
    const unlistedPaidAtTheFinals =
      routing.decidedWinner === undefined ? [] : [...settled.keys()].filter((teamKey) => !listedByAnAllianceHere.has(teamKey) && paidAtTheFinals.has(teamKey)).sort();
    const finalsBackups = unlistedPaidAtTheFinals.length === 1 ? unlistedPaidAtTheFinals : [];
    for (const alliance of facts.alliances) {
      const id = divisionAllianceId(divisionIndex, alliance.allianceNumber);
      const wonTheDivision = alliance.allianceNumber === routing.decidedWinner;
      const confirmed = confirmedPicks(
        wonTheDivision ? [...alliance.picks, ...finalsBackups] : alliance.picks,
        (pick) => (points.get(pick) ?? 0) > 0,
        (pick) => (listedOnceHere.has(pick) && (paidHere.has(pick) || (wonTheDivision && paidAtTheFinals.has(pick)))) || (wonTheDivision && finalsBackups.includes(pick))
      );
      for (const pick of confirmed) confirmedHere.add(pick);
      for (const pick of alliance.picks) listedHere.add(pick);
      // A placed alliance keeps confirmed picks; other listed picks are unpicked rivals.
      const placed = routing.placementByAlliance.has(alliance.allianceNumber);
      const members = placed ? confirmed : [...alliance.picks];
      const spare = Math.max(0, MAX_WINNING_ALLIANCE_SIZE - confirmed.length);
      membersByAlliance.set(id, members);
      spareByAlliance.set(id, spare);
      alliances.push({ allianceNumber: id, members, spareSeats: spare });
      const placement = routing.placementByAlliance.get(alliance.allianceNumber);
      if (placement !== undefined) for (const pick of alliance.picks) if (!placementOfTeam.has(pick)) placementOfTeam.set(pick, placement);
    }
    divisions.push({
      alliances: DCMP_ALLIANCE_NUMBERS.map((n) => divisionAllianceId(divisionIndex, n)),
      alive: alive.map((n) => divisionAllianceId(divisionIndex, n)),
      decidedWinner: routing.decidedWinner === undefined ? undefined : divisionAllianceId(divisionIndex, routing.decidedWinner),
    });
    // Seat group: seats and fill ins are open to every team with a row here that
    // no alliance confirmed, plus unconfirmed listed picks. A team with no row is
    // in no list, so the proof offers it every division's seats.
    const eligible = new Set<string>();
    for (const teamKey of settled.keys()) if (!confirmedHere.has(teamKey)) eligible.add(teamKey);
    for (const teamKey of listedHere) if (!confirmedHere.has(teamKey)) eligible.add(teamKey);
    seatGroups.push({ alliances: DCMP_ALLIANCE_NUMBERS.map((n) => divisionAllianceId(divisionIndex, n)), eligible: [...eligible].sort() });
  }

  // Finals: read only once every division has a winner.
  const finalsPlacementByAlliance = new Map<number, number>();
  const finalsFacts = distributions.get(finalsKey)?.dcmpBracket;
  const everyDivisionDecided = divisions.every((division) => division.decidedWinner !== undefined);
  if (finalsFacts !== undefined && !everyDivisionDecided && finalsFacts.playedMatches.length > 0) return refuse("bracketUnroutable");
  if (finalsFacts !== undefined && everyDivisionDecided) {
    if (finalsFacts.alliances.length !== divisionCount) return refuse("unsupportedShape");
    const winnerByFinalsAlliance = new Map<number, number>();
    for (const finalsAlliance of finalsFacts.alliances) {
      const matched = divisions.filter((division) => {
        const listed = alliancesListedPicks(factsByKey, divisionKeys, division.decidedWinner!);
        return finalsAlliance.picks.some((pick) => listed.includes(pick));
      });
      if (matched.length !== 1) return refuse("bracketUnroutable");
      winnerByFinalsAlliance.set(finalsAlliance.allianceNumber, matched[0]!.decidedWinner!);
    }
    if (new Set(winnerByFinalsAlliance.values()).size !== divisionCount) return refuse("bracketUnroutable");
    let routing: ReturnType<typeof routeFinals>;
    try {
      routing = routeFinals(finalsDecisionsFromPlayedMatches(finalsFacts.playedMatches, divisionCount), divisionCount);
    } catch (error) {
      if (error instanceof InvalidBracketDecisionError) return refuse("bracketUnroutable");
      throw error;
    }
    for (const [finalsAlliance, placement] of routing.placementByAlliance) finalsPlacementByAlliance.set(winnerByFinalsAlliance.get(finalsAlliance)!, placement);
  }

  const frames = divisionedJointFrames({
    divisions,
    finalsPlacementByAlliance,
    finalsElimFinal: finalsStage.elim,
    winnerPosted: input.winnerPostedAt.has(finalsKey),
    divisionChampionMax: maxPlayoffPointsByPlacement(artifact.year, "dcmp", 1),
    finalsMaxByPlacement: Array.from({ length: divisionCount }, (_, index) => maxFinalsPointsByPlacement(artifact.year, divisionCount, index + 1)),
    membersByAlliance,
    spareByAlliance,
    maxAllianceSize: MAX_WINNING_ALLIANCE_SIZE,
  });
  if ("refused" in frames) return refuse(frames.refused);

  const settledOf = (teamKey: string): SettledPlayoffs | undefined => {
    const key = divisionKeyOfTeam.get(teamKey);
    return key === undefined ? undefined : input.dcmpSettledByEvent.get(key)?.get(teamKey);
  };
  const proofInput: JointLockInput = {
    pool: poolRivals(input, input.narrowing.poolKeys, settledOf, placementOfTeam, listedOnly, (teamKey) => creditWithheldByTeam.get(teamKey) ?? 0),
    slotOnlyRivals: slotOnlyRivalsOf(input.qualifiers),
    pointsSlots: input.narrowing.pointsSlots,
    alliances,
    aliveAlliances: frames.aliveAlliances,
    candidateWinners: frames.candidateWinners,
    placementPoints: [2, 3, 4].map((placement) => maxPlayoffPointsByPlacement(artifact.year, "dcmp", placement)),
    // Consuming awards are given at the finals, so none remain once its Awards are final.
    consumingAwards: finalsStage.award ? 0 : pendingAwardSlots(input.awardCeilings),
    judgedAwards: judgedBudget,
    judgedAwardPoints: dcmpJudgedAwardPoints(artifact.year),
    maxAllianceSize: MAX_WINNING_ALLIANCE_SIZE,
    frames: frames.frames,
    seatGroups,
    ...(awardedRivals.size === 0 ? {} : { awardedRivals: [...awardedRivals].sort() }),
  };
  return { applied: true, shape: "divisioned", input: proofInput, locked: jointLockedTeams(proofInput) };
}

/** The listed picks of a division alliance id. */
function alliancesListedPicks(factsByKey: ReadonlyMap<string, DcmpBracketFacts>, divisionKeys: readonly string[], id: number): readonly string[] {
  const divisionIndex = Math.floor(id / 10);
  const allianceNumber = id % 10;
  const facts = factsByKey.get(divisionKeys[divisionIndex - 1]!);
  return facts?.alliances.find((alliance) => alliance.allianceNumber === allianceNumber)?.picks ?? [];
}

/** The bound the joint proof gives a team, or `null` if it did not run. */
export function jointProofBound(proof: ChampJointProof, teamKey: string): number | null {
  if (!proof.applied) return null;
  return proof.shape === "multiple" ? jointLockBoundMultiple(proof.championships, teamKey) : jointLockBound(proof.input, teamKey);
}

/** What a contending chip shows while the simulated line is not in hand. */
export type ChampRangeCall = LedgerRangeCall;

/** One team's displayed status. `rangeCall` is set only when the call is withheld. */
export interface ChampDisplayStatusResult extends ChampLedgerStatusResult {
  readonly rangeCall?: ChampRangeCall;
}

/** The statuses the chips render. */
export interface ChampDisplayStatusModel extends ChampLedgerStatusModel {
  readonly byTeam: ReadonlyMap<string, ChampDisplayStatusResult>;
  /** Set while calls are withheld; their filter chips print an em dash. */
  readonly withheld: ChampRangeCall | undefined;
  /** For the `noCall` arm only. */
  readonly noCallReason: ChampNoCallReason | undefined;
}

/**
 * The chips, from the one range state the cutoff view reads. Only contending
 * teams change. While `pending` or `noCall` they are carried as `capacityUnknown`
 * with `rangeCall`, so the rank rule never shows.
 */
export function applyChampRangeState(
  statuses: ChampLedgerStatusModel,
  teams: readonly ChampLedgerTeam[],
  state: ChampRangeState
): ChampDisplayStatusModel {
  return applyLedgerRangeState(statuses, teams, state);
}

/** Re-exported so there is one list of chip keys. */
export { DISTRICT_LEDGER_STATUS_KEYS };
