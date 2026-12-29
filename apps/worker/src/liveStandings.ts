/**
 * Standings counted from played qualification rows, standing in until TBA's first rankings response.
 * `mergeEventArtifact` never counts over TBA's own (`hasOfficialStandings`), and a republish
 * overwrites these.
 *
 * `actualRedRp` and `actualBlueRp` are TBA's total ranking points for the alliance, win points and
 * bonuses included. Add nothing on top. Never compare counted appearances with TBA's record totals:
 * surrogate appearances make the count higher.
 *
 * Worker safe: no `zod` at runtime, no writer, no corpus.
 */
import type { EventStandingsMarker } from "../../../packages/harness/pageArtifacts.js";
import { ROUNDING_RULE, roundTo } from "../../../packages/harness/rounding.js";

/** A counted qualification record. */
export interface CountedRecord {
  readonly wins: number;
  readonly losses: number;
  readonly ties: number;
}

/** One team's counted standing. `rp` and `rank` only when ranked. */
export interface CountedStandingsRow {
  readonly record: CountedRecord;
  readonly rp?: number;
  readonly rank?: number;
}

/** `ranked` is false if any played row lacks a ranking point value. `rows` is keyed by team key. */
export interface CountedStandings {
  readonly ranked: boolean;
  readonly rows: ReadonlyMap<string, CountedStandingsRow>;
}

/** The fields read off a played row. */
export interface StandingsMatchRow {
  readonly compLevel: string;
  readonly redTeams: readonly string[];
  readonly blueTeams: readonly string[];
  readonly actualWinner?: "red" | "blue" | "tie";
  /** The alliance's total ranking points. */
  readonly actualRedRp?: number | null;
  readonly actualBlueRp?: number | null;
}

/** The fields read off a standings row. */
export interface StandingsTeamRow {
  readonly teamKey: string;
  readonly teamNumber?: number;
  readonly rank?: number;
}

export interface DeriveEventStandingsInput {
  readonly matches: readonly StandingsMatchRow[];
  readonly teams: readonly StandingsTeamRow[];
}

const TEAM_NUMBER_PATTERN = /^frc(\d+)$/;

/** Guarded, not throwing: keys like `frc5199B` are real at offseason events. */
function guardedTeamNumberFromKey(teamKey: string): number | undefined {
  const match = TEAM_NUMBER_PATTERN.exec(teamKey);
  return match === null ? undefined : Number.parseInt(match[1]!, 10);
}

/** The row's `teamNumber`, else parsed from the key. */
function resolveTeamNumber(teamKey: string, teamNumberByKey: ReadonlyMap<string, number | undefined>): number | undefined {
  const fromRow = teamNumberByKey.get(teamKey);
  if (fromRow !== undefined) return fromRow;
  return guardedTeamNumberFromKey(teamKey);
}

/**
 * Tiebreak after the average: team number ascending, unnumbered last. This can differ from TBA,
 * whose tiebreakers need breakdown fields. Surrogates and disqualifications are not marked on a row
 * either, so both count here where TBA excludes them.
 */
function compareTeamNumberTiebreak(aKey: string, bKey: string, teamNumberByKey: ReadonlyMap<string, number | undefined>): number {
  const aNumber = resolveTeamNumber(aKey, teamNumberByKey);
  const bNumber = resolveTeamNumber(bKey, teamNumberByKey);
  if (aNumber !== undefined && bNumber !== undefined) return aNumber - bNumber;
  if (aNumber !== undefined) return -1;
  if (bNumber !== undefined) return 1;
  return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
}

interface Tally {
  wins: number;
  losses: number;
  ties: number;
  /** Total ranking points, read only when ranked. */
  rpTotal: number;
}

function creditAppearance(tally: Tally, outcome: "win" | "loss" | "tie", rpEarned: number): void {
  if (outcome === "win") tally.wins += 1;
  else if (outcome === "tie") tally.ties += 1;
  else tally.losses += 1;
  tally.rpTotal += rpEarned;
}

function allianceOutcome(actualWinner: StandingsMatchRow["actualWinner"], side: "red" | "blue"): "win" | "loss" | "tie" {
  if (actualWinner === "tie") return "tie";
  return actualWinner === side ? "win" : "loss";
}

/**
 * Counts each team's record and, when the data allows, ranking point average and rank. `undefined`
 * with no played qualification row. A missing ranking point value is never treated as zero: one gap
 * makes the whole event records only. The pool is every team in `teams` or in a played row.
 */
export function deriveEventStandings(input: DeriveEventStandingsInput): CountedStandings | undefined {
  const qualRows = input.matches.filter((row) => row.compLevel === "qm");
  if (qualRows.length === 0) return undefined;

  let ranked = true;

  const tallies = new Map<string, Tally>();
  function tallyFor(teamKey: string): Tally {
    let tally = tallies.get(teamKey);
    if (tally === undefined) {
      tally = { wins: 0, losses: 0, ties: 0, rpTotal: 0 };
      tallies.set(teamKey, tally);
    }
    return tally;
  }

  for (const row of qualRows) {
    // No surrogate or disqualification field (see the tiebreak).
    if (typeof row.actualRedRp !== "number" || typeof row.actualBlueRp !== "number") ranked = false;

    const redOutcome = allianceOutcome(row.actualWinner, "red");
    const blueOutcome = allianceOutcome(row.actualWinner, "blue");
    // The zero is never credited: these are read only when ranked.
    const redRp = typeof row.actualRedRp === "number" ? row.actualRedRp : 0;
    const blueRp = typeof row.actualBlueRp === "number" ? row.actualBlueRp : 0;

    for (const teamKey of row.redTeams) creditAppearance(tallyFor(teamKey), redOutcome, redRp);
    for (const teamKey of row.blueTeams) creditAppearance(tallyFor(teamKey), blueOutcome, blueRp);
  }

  // Include teams with no appearance.
  for (const team of input.teams) tallyFor(team.teamKey);

  const rows = new Map<string, CountedStandingsRow>();

  if (!ranked) {
    for (const [teamKey, tally] of tallies) {
      rows.set(teamKey, { record: { wins: tally.wins, losses: tally.losses, ties: tally.ties } });
    }
    return { ranked: false, rows };
  }

  const teamNumberByKey = new Map<string, number | undefined>();
  for (const team of input.teams) teamNumberByKey.set(team.teamKey, team.teamNumber);

  const entries = [...tallies.entries()].map(([teamKey, tally]) => {
    const appearances = tally.wins + tally.losses + tally.ties;
    // Sort on the unrounded average.
    const average = appearances > 0 ? tally.rpTotal / appearances : 0;
    return { teamKey, tally, average };
  });

  entries.sort((a, b) => {
    if (a.average !== b.average) return b.average - a.average;
    return compareTeamNumberTiebreak(a.teamKey, b.teamKey, teamNumberByKey);
  });

  entries.forEach((entry, index) => {
    rows.set(entry.teamKey, {
      record: { wins: entry.tally.wins, losses: entry.tally.losses, ties: entry.tally.ties },
      rp: roundTo(entry.average, ROUNDING_RULE.rankingPoints),
      rank: index + 1,
    });
  });

  return { ranked: true, rows };
}

/**
 * Applies counted standings and the `standings` marker. Returns the same `teams` reference and no
 * marker when there is nothing to apply, or when a records only count would sit beside an already
 * published rank. Row order never changes.
 */
export function withCountedStandings<T extends StandingsTeamRow>(params: {
  readonly matches: readonly StandingsMatchRow[];
  readonly teams: readonly T[];
}): { readonly teams: readonly T[]; readonly standings?: EventStandingsMarker } {
  const derived = deriveEventStandings(params);
  if (derived === undefined) return { teams: params.teams };

  const alreadyPublishedRank = params.teams.some((team) => team.rank !== undefined);
  if (!derived.ranked && alreadyPublishedRank) return { teams: params.teams };

  const teams = params.teams.map((team) => {
    const row = derived.rows.get(team.teamKey);
    if (row === undefined) return team;
    return derived.ranked ? { ...team, record: row.record, rp: row.rp, rank: row.rank } : { ...team, record: row.record };
  });
  return { teams, standings: { source: "tick-counted", ranked: derived.ranked } };
}
