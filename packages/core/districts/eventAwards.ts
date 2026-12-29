/**
 * The one rule for "this event's awards are posted", and the one builder of a
 * qualifying award record. Pure. The Worker's merge and the offline publisher
 * both use it.
 *
 * The flag (`state.awardsPosted`) releases the slots held for consuming awards,
 * so turning it true early can take a Locked back. A true flag also closes every
 * category of the event (`categoryCorroboration.ts`).
 *
 * `"live"` (the Worker) needs all of:
 *  - a judged award (not Winner or Finalist): those two alone say nothing about
 *    the judges;
 *  - award points: without them TBA is still filling the event in;
 *  - playoff points: award points may land first, and closing Playoffs with
 *    none on any row takes locks back when they arrive;
 *  - a settled list, since TBA lists awards in batches. 60 minutes when every
 *    consuming award the event gives is listed, else 12 hours (some events give
 *    none of one, and waiting forever would hold the reservation forever).
 * Every absent fact reads as waiting, the side that can never revoke a Locked.
 *
 * `"hindsight"` (the offline publisher) needs a judged award or award points.
 * It is never asked during an event: the publisher skips a live district.
 *
 * ASSUMED, NOT VERIFIED: TBA computes an event's point categories together.
 *
 * Limits, each a flag true before an award that then takes a held place:
 *  - a further recipient of an already listed type, listed over an hour later;
 *  - an expected award listed after the list sat unchanged for 12 hours.
 * The award is still recorded when the list changes.
 */
import { AWARD_TYPE_WINNER, awardDisplayName, consumingAwardTypesForTier, isAwardOnly, isQualificationRelevantAward, type AwardTier } from "./qualification.js";

/** TBA's enumerated award_type for a Finalist. With Winner (1) it is decided on the field, not by the judges. */
export const AWARD_TYPE_FINALIST = 2;

/** True for every award type the judges hand out: anything other than Winner (1) and Finalist (2). */
export function isJudgedAwardType(awardType: number): boolean {
  return awardType !== AWARD_TYPE_WINNER && awardType !== AWARD_TYPE_FINALIST;
}

/** True when the list of award types holds at least one judged award. An empty list is false. */
export function judgedAwardListed(awardTypes: Iterable<number>): boolean {
  for (const awardType of awardTypes) if (isJudgedAwardType(awardType)) return true;
  return false;
}

/** True when some team's row at `eventKey` carries award points above zero. */
export function awardPointsPresentAt(
  teams: readonly { readonly eventPoints: readonly { readonly eventKey: string; readonly award: number }[] }[],
  eventKey: string
): boolean {
  for (const team of teams) {
    for (const row of team.eventPoints) if (row.eventKey === eventKey && row.award > 0) return true;
  }
  return false;
}

/** True when some team's row at `eventKey` carries playoff points above zero. */
export function playoffPointsPresentAt(
  teams: readonly { readonly eventPoints: readonly { readonly eventKey: string; readonly elim: number }[] }[],
  eventKey: string
): boolean {
  for (const team of teams) {
    for (const row of team.eventPoints) if (row.eventKey === eventKey && row.elim > 0) return true;
  }
  return false;
}

/** How long an awards list must stand unchanged before the live rule reads it as settled. */
export const AWARDS_SETTLE_MS = 60 * 60 * 1000;

/**
 * The longer wait for a list LACKING a consuming award its event gives, after
 * which the event is read as having given none. Applies to any expected award.
 */
export const AWARDS_SETTLE_WITHOUT_IMPACT_MS = 12 * 60 * 60 * 1000;

/**
 * What kind of event an awards list belongs to, for the awards it is expected
 * to hold: a district tier event, a District Championship that is not a
 * division (a single championship, or a divisioned one's finals event), or a
 * division.
 */
export type AwardsEventKind = "district" | "championship" | "division";

const NO_AWARD_TYPES: ReadonlySet<number> = new Set<number>();

/**
 * The consuming award types an event of `kind` gives, from the one table
 * (`consumingAwardTypesForTier`): Impact at a district tier event, Impact,
 * Winner, Engineering Inspiration and Rookie All Star at a championship, and
 * none at a division.
 */
export function expectedConsumingAwardTypes(kind: AwardsEventKind): ReadonlySet<number> {
  if (kind === "division") return NO_AWARD_TYPES;
  return consumingAwardTypesForTier(kind === "championship" ? "dcmp" : "district");
}

/** True when the list of award types holds EVERY consuming award an event of `kind` gives. Always true for a division. */
export function expectedAwardsListed(kind: AwardsEventKind, awardTypes: Iterable<number>): boolean {
  const listed = new Set(awardTypes);
  for (const expected of expectedConsumingAwardTypes(kind)) if (!listed.has(expected)) return false;
  return true;
}

/**
 * Whether the list in hand has stood unchanged for `thresholdMs`. True only
 * when its ETag equals the stored one and the stored change time is at least
 * that old. Every unknown (no ETag, bad or future time) reads as not settled.
 */
export function awardsListSettled(
  storedEtag: string | null | undefined,
  lastChangedAt: string | null | undefined,
  listEtag: string | null,
  nowMs: number,
  thresholdMs: number = AWARDS_SETTLE_MS
): boolean {
  if (listEtag === null || storedEtag === null || storedEtag === undefined || storedEtag !== listEtag) return false;
  if (lastChangedAt === null || lastChangedAt === undefined) return false;
  const changedAtMs = Date.parse(lastChangedAt);
  if (!Number.isFinite(changedAtMs)) return false;
  return nowMs - changedAtMs >= thresholdMs;
}

/** The facts the rule reads about one event. See the module header. */
export interface AwardsPostedFacts {
  readonly judgedAwardListed: boolean;
  readonly awardPointsPresent: boolean;
  /** The optional facts are read at the live vantage only; absent reads as not met. */
  readonly playoffPointsPresent?: boolean;
  /** The list has stood unchanged for `AWARDS_SETTLE_MS`. */
  readonly listSettled?: boolean;
  /** The list holds every consuming award an event of its kind gives. */
  readonly expectedAwardsListed?: boolean;
  /** The list has stood unchanged for `AWARDS_SETTLE_WITHOUT_IMPACT_MS`. */
  readonly listSettledLong?: boolean;
}

/** Who is asking: the Worker during the event, or the publisher after it. */
export type AwardsPostedVantage = "live" | "hindsight";

/**
 * Whether an event's awards read as posted (see the module header). A flag
 * already published true stays true: that is the caller's rule.
 */
export function awardsPostedRule(facts: AwardsPostedFacts, vantage: AwardsPostedVantage): boolean {
  if (vantage === "hindsight") return facts.judgedAwardListed || facts.awardPointsPresent;
  if (!facts.judgedAwardListed || !facts.awardPointsPresent || facts.playoffPointsPresent !== true) return false;
  return facts.expectedAwardsListed === true ? facts.listSettled === true : facts.listSettledLong === true;
}

/** One `qualifyingAwards` entry of a district artifact team row, field for field. */
export interface QualifyingAwardRecord {
  readonly eventKey: string;
  readonly awardType: number;
  readonly label: string;
  readonly awardOnly: boolean;
}

/**
 * The record one award contributes to a recipient's `qualifyingAwards`, or
 * `null` when not qualification relevant at that tier. Relevance is tested
 * first because `awardDisplayName` throws for an undeclared type.
 */
export function qualifyingAwardRecord(input: {
  readonly eventKey: string;
  readonly awardType: number;
  readonly tier: AwardTier;
  readonly season: number;
}): QualifyingAwardRecord | null {
  if (!isQualificationRelevantAward(input.awardType, input.tier)) return null;
  return {
    eventKey: input.eventKey,
    awardType: input.awardType,
    label: awardDisplayName(input.awardType, input.season),
    awardOnly: isAwardOnly(input.awardType, input.tier),
  };
}
