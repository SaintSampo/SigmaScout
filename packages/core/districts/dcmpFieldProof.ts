/**
 * Whether a District Championship's field is proven complete at the live
 * position. Pure. The Champ Locks tab, the District Locks Live overlay and the
 * published verdict pass call the same rule.
 *
 * A team must never read Locked and later not. A district artifact learns a
 * championship key only from team rows, so a division or second championship
 * TBA has not posted is invisible, and its teams would read out of the field.
 * History is not affected: rewound stops read final rows.
 *
 * The field fixing keys are every dcmp key except a divisioned championship's
 * finals key. The field is proven when all of these hold:
 *
 *   (a) every field fixing key has started;
 *   (b) every field fixing key has a posted `eventPoints` row (a registration
 *       is not a posting);
 *   (c) one of:
 *       capacity    posted teams are at least `dcmpSlots` minus half the
 *                   largest posted key's team count;
 *       finals      a finals key has a posted row;
 *       seasonOver  the season is past and every field fixing key reads Awards
 *                   final (needed for 2020, which gave awards without playing).
 *
 * The tolerance allows an under filled field while still catching a missing
 * event. It uses the LARGEST key so the count asked for never rises as rows are
 * added, which would take a lock back. `seasonOver` must not apply to a live
 * season: one division can be wholly final while others are on no row.
 *
 * While unproven after a start (`unprovenAfterStart`):
 *  - a team with no championship row reads `open`, never `out`, and carries one
 *    hypothetical championship ceiling plus a finals
 *    (`hypotheticalFinalsCeiling`);
 *  - the joint proof refuses (`fieldNotProven`);
 *  - more whole championships are held back (`unseenChampionshipsHeld`);
 *  - a division team's finals Playoffs ceiling is the whole dcmp one;
 *  - the District Locks overlay does not apply, and awards do not read final.
 *
 * ASSUMED, NOT VERIFIED: TBA posts all of one event's rows together.
 *
 * Limits:
 *  - A field that never fills two thirds of capacity stays unproven until the
 *    year ends. That only delays a lock.
 *  - A team below the district line carries no hypothetical championship. It
 *    normally attends in a declined place whose earner does carry one, so the
 *    threat count is not understated. A field above its published capacity
 *    breaks that argument. Giving every team one would flip hundreds of teams
 *    between out and open.
 *  - An unseen event smaller than half the largest posted one passes capacity.
 *  - A new key appearing after the field read proven unproves it until it starts.
 *  - `nowYear` comes from the caller, so a tab left open past New Year keeps
 *    the season over line off, which is the safe side.
 */
import type { DistrictTier } from "./pointModel.js";

/**
 * Every dcmp key except a finals key, the one that start fixes the field. K is
 * a finals key when another key is K plus one digit: finals are played among
 * division winners and admit nobody. Keys only, not `championshipShape`, so a
 * shape the joint proof refuses still gets this rule.
 */
export function fieldFixingDcmpKeys(dcmpEventKeys: readonly string[]): string[] {
  return dcmpEventKeys.filter((key) => !dcmpEventKeys.some((other) => other.length === key.length + 1 && other.startsWith(key) && /\d$/.test(other)));
}

/** One row of a team, as far as the proof reads it. */
export interface DcmpFieldProofRow {
  readonly eventKey: string;
  readonly tier: DistrictTier;
}

/** One team, as far as the proof reads it: structural, so an artifact's teams and a merge's working teams both fit. */
export interface DcmpFieldProofTeam {
  readonly eventPoints: readonly DcmpFieldProofRow[];
  readonly remainingEvents: readonly DcmpFieldProofRow[];
}

export interface DcmpFieldProofInput {
  readonly teams: readonly DcmpFieldProofTeam[];
  /** The district's published District Championship capacity, or `null` where it publishes none. */
  readonly dcmpSlots: number | null;
  /** The artifact's season. */
  readonly season: number;
  /** The calendar year at the time of the call, for the season over line. Never the rewound position's. */
  readonly nowYear: number;
  /** The dcmp keys that have STARTED, by the state's own word (the field reading). */
  readonly startedKeys: ReadonlySet<string>;
  /** The dcmp keys whose Awards read final (the number reading of `categoryCorroboration.ts`). */
  readonly awardsFinalKeys: ReadonlySet<string>;
}

export interface DcmpFieldProof {
  /** Lines (a), (b) and (c) all hold. */
  readonly proven: boolean;
  /** Line (a): at least one field fixing key, and every one has started. */
  readonly started: boolean;
  /** Line (b): at least one field fixing key, and every one carries a posted row. */
  readonly posted: boolean;
  /** Which line of (c) proved the field, in the order they are checked, or `null`. */
  readonly completeBy: "capacity" | "finals" | "seasonOver" | null;
  /** Some field fixing key has started and the field is not proven: the one state the readers act on. */
  readonly unprovenAfterStart: boolean;
  /** Every dcmp key on the teams' rows, sorted. */
  readonly dcmpEventKeys: readonly string[];
  readonly fieldFixingKeys: readonly string[];
  /** Teams with a posted row at a field fixing key, each counted once. */
  readonly postedTeams: number;
  /** The team count of the largest posted field fixing key, 0 where none is posted. */
  readonly largestPostedKeyTeams: number;
  /** Half, rounded down, of `largestPostedKeyTeams`: what the capacity line forgives. */
  readonly tolerance: number;
}

/** What the rows alone say: the keys, and who is posted where. */
interface FieldRowCensus {
  readonly dcmpEventKeys: string[];
  readonly fieldFixingKeys: string[];
  readonly postedByKey: ReadonlyMap<string, number>;
  readonly postedTeams: number;
  readonly largestPostedKeyTeams: number;
}

function fieldRowCensus(teams: readonly DcmpFieldProofTeam[]): FieldRowCensus {
  const keys = new Set<string>();
  const postedByKey = new Map<string, number>();
  for (const team of teams) {
    const seen = new Set<string>();
    for (const row of team.eventPoints) {
      if (row.tier !== "dcmp") continue;
      keys.add(row.eventKey);
      if (seen.has(row.eventKey)) continue;
      seen.add(row.eventKey);
      postedByKey.set(row.eventKey, (postedByKey.get(row.eventKey) ?? 0) + 1);
    }
    for (const row of team.remainingEvents) if (row.tier === "dcmp") keys.add(row.eventKey);
  }
  const dcmpEventKeys = [...keys].sort();
  const fieldFixingKeys = fieldFixingDcmpKeys(dcmpEventKeys);
  const fieldFixing = new Set(fieldFixingKeys);
  let postedTeams = 0;
  for (const team of teams) if (team.eventPoints.some((row) => row.tier === "dcmp" && fieldFixing.has(row.eventKey))) postedTeams += 1;
  let largestPostedKeyTeams = 0;
  for (const key of fieldFixingKeys) largestPostedKeyTeams = Math.max(largestPostedKeyTeams, postedByKey.get(key) ?? 0);
  return { dcmpEventKeys, fieldFixingKeys, postedByKey, postedTeams, largestPostedKeyTeams };
}

/**
 * The proof, from the rows, started keys and awards final keys (header). A lone
 * parent key with no digit sibling is field fixing, so it proves nothing by the
 * `finals` line.
 */
export function dcmpFieldProof(input: DcmpFieldProofInput): DcmpFieldProof {
  const census = fieldRowCensus(input.teams);
  const { dcmpEventKeys, fieldFixingKeys, postedByKey, postedTeams, largestPostedKeyTeams } = census;
  const fieldFixing = new Set(fieldFixingKeys);
  const started = fieldFixingKeys.length > 0 && fieldFixingKeys.every((key) => input.startedKeys.has(key));
  const posted = fieldFixingKeys.length > 0 && fieldFixingKeys.every((key) => (postedByKey.get(key) ?? 0) > 0);
  const tolerance = Math.floor(largestPostedKeyTeams / 2);

  let completeBy: DcmpFieldProof["completeBy"] = null;
  if (started && posted) {
    if (input.dcmpSlots !== null && postedTeams >= input.dcmpSlots - tolerance) completeBy = "capacity";
    else if (dcmpEventKeys.some((key) => !fieldFixing.has(key) && (postedByKey.get(key) ?? 0) > 0)) completeBy = "finals";
    else if (input.season < input.nowYear && fieldFixingKeys.every((key) => input.awardsFinalKeys.has(key))) completeBy = "seasonOver";
  }
  const proven = completeBy !== null;
  const unprovenAfterStart = !proven && fieldFixingKeys.some((key) => input.startedKeys.has(key));
  return { proven, started, posted, completeBy, unprovenAfterStart, dcmpEventKeys, fieldFixingKeys, postedTeams, largestPostedKeyTeams, tolerance };
}

/**
 * True for a stateless dcmp row while the championship is still ahead. The live
 * Worker writes a championship's first rows with no state block; reading them
 * as hindsight drops every ceiling for one tick and takes locks back.
 * Exported so a test can mock it off.
 */
export function statelessChampionshipRowReadsOpen(tier: DistrictTier, championshipStillAhead: boolean): boolean {
  return tier === "dcmp" && championshipStillAhead;
}

/**
 * What a team with no championship row carries for a finals while the field is
 * unproven: the whole dcmp Playoffs ceiling. It may be in an unposted division,
 * and its ceiling must not RISE when its rows land. Over states it for a second
 * championship with no finals, which only delays a lock. Zero once proven.
 */
export function hypotheticalFinalsCeiling(fieldProven: boolean, dcmpPlayoffsCeiling: number): number {
  return fieldProven ? 0 : dcmpPlayoffsCeiling;
}

/**
 * Whole championships held back beside the known ones while the field is
 * unproven. The artifact cannot tell unseen divisions from an unseen
 * championship, each with its own winners and awards, so the count is capacity
 * over the largest posted key, rounded up, minus the known field fixing keys
 * (1 with no capacity or no posted key).
 *
 * At least one while the capacity line fails, none extra once it holds: holding
 * one more then would make the total RISE when rows land and take locks back.
 * It over holds for unseen divisions of one championship, which only delays a
 * lock.
 */
export function unseenChampionshipsHeld(teams: readonly DcmpFieldProofTeam[], dcmpSlots: number | null): number {
  const census = fieldRowCensus(teams);
  if (dcmpSlots === null || census.largestPostedKeyTeams <= 0) return 1;
  const unseen = Math.ceil(dcmpSlots / census.largestPostedKeyTeams) - census.fieldFixingKeys.length;
  const capacityMet = census.postedTeams >= dcmpSlots - Math.floor(census.largestPostedKeyTeams / 2);
  return Math.max(capacityMet ? 0 : 1, unseen);
}
