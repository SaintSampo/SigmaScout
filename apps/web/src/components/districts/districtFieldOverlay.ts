/**
 * Who is in the District Championship field, shown over the verdicts on the Live
 * view only. Before the championship starts, and at any rewound moment, the raw
 * verdicts stand. Once it has started and its field is proven, a team in the
 * field reads Locked, a team that earned a place and is absent reads Declined,
 * and every other team reads Locked out.
 *
 * The field must be proven (`core/districts/dcmpFieldProof.ts`) first. TBA can
 * post one division or championship before the others, and applying the field
 * then would show teams as Declined until their rows land, taking back a Locked.
 *
 * This is a layer over the verdicts, not part of them. Locked and Locked out in
 * the raw model are guarantees from points and capacity. The field is only a fact
 * about who turned up. So the chance run, the cutoff and Champ Locks read the raw
 * model, and `verdict` and `lockedBy` here stay raw.
 */
import { dcmpFieldProof } from "../../../../../packages/core/districts/dcmpFieldProof.js";
import type { DistrictArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { deriveStageFromState, districtTierEvents, liveStageByEvent, tierEvents, type DistrictStageFinality } from "./districtLedgerRows.js";
import type { DistrictLedgerStatusKey, DistrictLedgerStatusModel, DistrictLedgerStatusResult } from "./districtLedgerStatus.js";

type DistrictTeam = DistrictArtifact["teams"][number];

/** The chip keys in chip order: the raw model's, plus Declined. */
export const DISTRICT_LEDGER_SHOWN_STATUS_KEYS = ["prequalified", "locked", "declined", "inRange", "outOfRange", "lockedOut"] as const;

export type DistrictLedgerShownStatusKey = (typeof DISTRICT_LEDGER_SHOWN_STATUS_KEYS)[number];

/** Every state a team can be SHOWN in, including the one that carries no chip. */
export type DistrictLedgerShownState = DistrictLedgerShownStatusKey | "capacityUnknown";

/** The chip counts as shown. `declined` is optional so a raw counts object fits as is; it is set only under the overlay. */
export type DistrictLedgerShownCounts = Readonly<Record<DistrictLedgerStatusKey, number>> & { readonly declined?: number };

/** One team's shown result. `verdict` and `lockedBy` are still the raw guarantee. */
export interface DistrictLedgerShownResult extends Omit<DistrictLedgerStatusResult, "status"> {
  readonly status: DistrictLedgerShownState;
}

/** The model the District tab's chips, filters and Status cells read. */
export interface DistrictLedgerShownModel extends Omit<DistrictLedgerStatusModel, "byTeam" | "counts"> {
  readonly byTeam: ReadonlyMap<string, DistrictLedgerShownResult>;
  readonly counts: DistrictLedgerShownCounts;
  /** True when the field decided what is shown. False means `byTeam` and `counts` are the raw model's own objects. */
  readonly fieldOverlay: boolean;
}

export interface ChampionshipFieldOverlayOptions {
  /** Whether the tab is at Live. Absent reads as false, so the overlay is opt in. */
  readonly atLive?: boolean;
  /** Calendar year for the field proof. Defaults to the clock; tests pass it. */
  readonly nowYear?: number;
}

/**
 * Whether some team's dcmp tier entry reads started. An entry with no state block
 * does not count: points alone cannot say who is in the field.
 */
export function championshipHasStarted(artifact: DistrictArtifact): boolean {
  for (const team of artifact.teams) {
    for (const entry of tierEvents(team, "dcmp")) {
      if (deriveStageFromState(entry.state).started) return true;
    }
  }
  return false;
}

/**
 * Whether one team is playing the District Championship. Per dcmp tier
 * `eventPoints` row:
 * - qualification, alliance or playoff points above zero: playing;
 * - award points only: not playing (an award only invitee);
 * - all zero while the qualification number is not final: points not yet
 *   reported (a live event can post the row before any points);
 * - all zero once it is final: not playing.
 * With no row, or with points not yet reported, a `remainingEvents` entry means
 * playing unless the team did not earn a place and holds an `awardOnly` award
 * from one of its district events. The strongest row wins.
 *
 * "Final" must be the number reading (`liveStage`), not the event state: the
 * match feed can run ahead of the district rankings, leaving every row zero.
 * `earnedPlace` is a raw verdict of `locked` or `lockedAward`.
 */
export function isPlayingChampionship(team: DistrictTeam, earnedPlace: boolean, liveStage?: ReadonlyMap<string, { readonly qual: boolean }>): boolean {
  let reported = false;
  let pointsNotYetReported = false;
  for (const entry of team.eventPoints) {
    if (entry.tier !== "dcmp") continue;
    if (entry.qual + entry.alliance + entry.elim > 0) return true;
    const qualFinal = liveStage === undefined ? deriveStageFromState(entry.state).final.qual : (liveStage.get(entry.eventKey)?.qual ?? false);
    if (entry.award === 0 && !qualFinal) pointsNotYetReported = true;
    else reported = true;
  }

  if (!pointsNotYetReported) {
    if (reported) return false;
    if (!team.remainingEvents.some((entry) => entry.tier === "dcmp")) return false;
  }
  if (earnedPlace) return true;

  const districtTierEventKeys = new Set(districtTierEvents(team).map((entry) => entry.eventKey));
  const awardOnlyInvitee = team.qualifyingAwards.some((award) => award.awardOnly && districtTierEventKeys.has(award.eventKey));
  return !awardOnlyInvitee;
}

/** Whether the championship field is proven at Now (`dcmpFieldProof`). */
function championshipFieldProven(artifact: DistrictArtifact, liveStage: ReadonlyMap<string, DistrictStageFinality>, nowYear: number): boolean {
  const startedKeys = new Set<string>();
  for (const team of artifact.teams) {
    for (const entry of tierEvents(team, "dcmp")) if (deriveStageFromState(entry.state).started) startedKeys.add(entry.eventKey);
  }
  const awardsFinalKeys = new Set<string>();
  for (const [eventKey, final] of liveStage) if (final.award) awardsFinalKeys.add(eventKey);
  return dcmpFieldProof({ teams: artifact.teams, dcmpSlots: artifact.dcmpSlots, season: artifact.year, nowYear, startedKeys, awardsFinalKeys }).proven;
}

/**
 * The Locked count under the field view at Live, for the tab strip, which has
 * only the artifact. Uses the published verdicts. `undefined` when the overlay
 * would not apply.
 */
export function championshipFieldLockedCount(artifact: DistrictArtifact, nowYear: number = new Date().getUTCFullYear()): number | undefined {
  if (artifact.dcmpSlots === null || !championshipHasStarted(artifact)) return undefined;
  const liveStage = liveStageByEvent(artifact, ["dcmp"]);
  if (!championshipFieldProven(artifact, liveStage, nowYear)) return undefined;
  let locked = 0;
  for (const team of artifact.teams) {
    const verdict = team.districtLock.status;
    if (verdict === "prequalified") continue;
    if (isPlayingChampionship(team, verdict === "locked" || verdict === "lockedAward", liveStage)) locked += 1;
  }
  return locked;
}

/**
 * The overlay over the raw model. It applies only when `atLive` is true,
 * `dcmpSlots` is published, the championship has started and its field is proven.
 * Otherwise it returns the raw `byTeam` and `counts` objects. Under it no team
 * reads In range or Out of range, and a tied team or award only attendee who is
 * not playing reads Locked out.
 */
export function applyChampionshipFieldOverlay(
  statuses: DistrictLedgerStatusModel,
  artifact: DistrictArtifact,
  options: ChampionshipFieldOverlayOptions = {}
): DistrictLedgerShownModel {
  const started = options.atLive === true && artifact.dcmpSlots !== null && championshipHasStarted(artifact);
  if (!started) return { ...statuses, fieldOverlay: false };

  const liveStage = liveStageByEvent(artifact, ["dcmp"]);
  if (!championshipFieldProven(artifact, liveStage, options.nowYear ?? new Date().getUTCFullYear())) return { ...statuses, fieldOverlay: false };

  const sourceByKey = new Map(artifact.teams.map((team) => [team.teamKey, team] as const));
  const byTeam = new Map<string, DistrictLedgerShownResult>();
  const counts = { prequalified: 0, locked: 0, declined: 0, inRange: 0, outOfRange: 0, lockedOut: 0 };

  for (const [teamKey, raw] of statuses.byTeam) {
    if (raw.status === "prequalified") {
      counts.prequalified += 1;
      byTeam.set(teamKey, raw);
      continue;
    }
    const earnedPlace = raw.verdict === "locked" || raw.verdict === "lockedAward";
    const source = sourceByKey.get(teamKey);
    const playing = source !== undefined && isPlayingChampionship(source, earnedPlace, liveStage);
    if (playing) {
      counts.locked += 1;
      byTeam.set(teamKey, { ...raw, status: "locked", byAward: raw.verdict === "lockedAward" });
    } else if (earnedPlace) {
      counts.declined += 1;
      byTeam.set(teamKey, { ...raw, status: "declined", byAward: false });
    } else {
      counts.lockedOut += 1;
      byTeam.set(teamKey, { ...raw, status: "lockedOut", byAward: false });
    }
  }

  return { ...statuses, byTeam, counts, fieldOverlay: true };
}
