import type {
  SimMatchInput,
  SimMatchOutcomeInput,
  SimTeamBaseline,
} from "../../../../packages/core/algorithms/simulation/rankSimulation.js";
import { mergeEventMatches, isQualCompLevel, type EventMatchRow } from "../components/event/eventMatchAxis.js";
import type { EventArtifact } from "../../../../packages/harness/pageArtifacts.js";

/** Turns a parsed event artifact into the inputs of `simulateRanks`. Pure. */

/** Monte Carlo draws per run. */
export const SIMULATION_DRAWS = 1000;

/**
 * Where a team's earned RP baseline came from. The Ranking Score paths and the
 * summed path are different computations, so record which one ran:
 * - `ranking-score-with-record`: TBA's `rp` times the matches in `record`.
 * - `ranking-score-with-appearances`: the same, counting appearances because `record` is absent.
 * - `summed-actual-rp`: the sum of actual RP over played matches before the start.
 * - `no-played-matches`: baseline is 0, whatever `rp` says.
 */
export type BaselineSource =
  | "ranking-score-with-record"
  | "ranking-score-with-appearances"
  | "summed-actual-rp"
  | "no-played-matches";

/** The input to one `simulateRanks` call, plus the gaps the UI must disclose. */
export interface SimulationInputs {
  readonly startMatchKey: string;
  /** See `isRewindStart`. */
  readonly isRewindStart: boolean;
  readonly remainingMatches: readonly SimMatchInput[];
  readonly baselines: readonly SimTeamBaseline[];
  /** Rows left out because they had no usable pmf pair. Sorted. */
  readonly excludedMatchKeys: readonly string[];
  /** Teams whose baseline is missing at least one match's actual RP. Sorted. */
  readonly incompleteBaselineTeamKeys: readonly string[];
  readonly baselineSources: ReadonlyMap<string, BaselineSource>;
}

/** Qualification rows, played and upcoming, in the same order the start match picker shows. */
export function buildQualRows(artifact: EventArtifact): EventMatchRow[] {
  return mergeEventMatches(artifact.matches, artifact.upcoming, isQualCompLevel);
}

/**
 * The teams the simulation ranks: those on a qualification row. `teams[]` also
 * holds teams seen only in playoffs, such as demo robots, which would inflate
 * the field. With no qualification rows yet, `teams[]` is the registered roster.
 */
export function simulatedTeams(artifact: EventArtifact): EventArtifact["teams"] {
  const rows = buildQualRows(artifact);
  if (rows.length === 0) return artifact.teams;
  const onQualRows = new Set<string>();
  for (const row of rows) {
    for (const teamKey of row.redTeams) onQualRows.add(teamKey);
    for (const teamKey of row.blueTeams) onQualRows.add(teamKey);
  }
  return artifact.teams.filter((team) => onQualRows.has(team.teamKey));
}

export function findStartIndex(rows: readonly EventMatchRow[], startMatchKey: string): number {
  return rows.findIndex((row) => row.matchKey === startMatchKey);
}

/**
 * True if any row at or after the start is played. The start row's own flag is
 * not enough: an unplayed row can sort ahead of a played one.
 */
export function isRewindStart(rows: readonly EventMatchRow[], startIndex: number): boolean {
  for (let i = startIndex; i < rows.length; i++) {
    if (rows[i]!.played) return true;
  }
  return false;
}

/** The first unplayed match, or for a finished event the first match (a full rewind). */
export function defaultStartMatchKey(rows: readonly EventMatchRow[]): string | null {
  const firstUnplayed = rows.find((candidate) => !candidate.played);
  if (firstUnplayed) return firstUnplayed.matchKey;
  return rows[0]?.matchKey ?? null;
}

type RawQualRow = EventArtifact["matches"][number] | EventArtifact["upcoming"][number];

/** Raw rows by match key (played wins), for the RP fields `EventMatchRow` lacks. */
function buildRawQualRowIndex(artifact: EventArtifact): Map<string, RawQualRow> {
  const raw = new Map<string, RawQualRow>();
  for (const match of artifact.upcoming) {
    if (!isQualCompLevel(match.compLevel)) continue;
    raw.set(match.matchKey, match);
  }
  for (const match of artifact.matches) {
    if (!isQualCompLevel(match.compLevel)) continue;
    raw.set(match.matchKey, match);
  }
  return raw;
}

/**
 * Keys on `actualWinner`, not the optional `actualRedRp`: a played row in an
 * older artifact has no RP and must not read as upcoming.
 */
function isPlayedRawRow(row: RawQualRow): row is EventArtifact["matches"][number] {
  return "actualWinner" in row;
}

/**
 * Inputs for a run from `startMatchKey`, or null if it is not a qualification
 * row here.
 *
 * TBA's `rp` is a per match average published to 2 decimals; `earnedRpSum` is a
 * total. `rp * matches` is off by at most `0.005 * matches`, so rounding
 * recovers the exact integer for under 100 matches. TBA's average includes
 * surrogate and DQ adjustments that the summed fallback does not reproduce.
 */
export function buildSimulationInputs(artifact: EventArtifact, startMatchKey: string): SimulationInputs | null {
  const rows = buildQualRows(artifact);
  const startIndex = findStartIndex(rows, startMatchKey);
  if (startIndex === -1) return null;

  const rawIndex = buildRawQualRowIndex(artifact);
  const rewind = isRewindStart(rows, startIndex);

  // Every row from the start on that has a pmf pair. Never invent one.
  const remainingMatches: SimMatchInput[] = [];
  const excludedMatchKeys: string[] = [];
  for (let i = startIndex; i < rows.length; i++) {
    const row = rows[i]!;
    const indexed = rawIndex.get(row.matchKey);
    const raw = indexed;
    const redPmf = raw?.redRpPmf;
    const bluePmf = raw?.blueRpPmf;
    if (redPmf !== undefined && redPmf.length > 0 && bluePmf !== undefined && bluePmf.length > 0) {
      // The pmf pair alone is enough. `outcome` is added only when complete, so
      // older artifacts still simulate.
      const outcomePmf = raw?.matchOutcomePmf;
      const redBonusRpPmf = raw?.redBonusRpPmf;
      const blueBonusRpPmf = raw?.blueBonusRpPmf;
      const outcome: SimMatchOutcomeInput | undefined =
        outcomePmf !== undefined &&
        outcomePmf.length > 0 &&
        redBonusRpPmf !== undefined &&
        redBonusRpPmf.length > 0 &&
        blueBonusRpPmf !== undefined &&
        blueBonusRpPmf.length > 0 &&
        artifact.rpOutcomeRp !== undefined
          ? {
              outcomePmf,
              // Order is red win, tie, blue win.
              redOutcomeRp: [artifact.rpOutcomeRp.win, artifact.rpOutcomeRp.tie, 0],
              blueOutcomeRp: [0, artifact.rpOutcomeRp.tie, artifact.rpOutcomeRp.win],
              redBonusRpPmf,
              blueBonusRpPmf,
            }
          : undefined;
      remainingMatches.push({
        redTeamKeys: row.redTeams,
        blueTeamKeys: row.blueTeams,
        redRpPmf: redPmf,
        blueRpPmf: bluePmf,
        ...(outcome !== undefined ? { outcome } : {}),
      });
    } else {
      excludedMatchKeys.push(row.matchKey);
    }
  }

  // Sum actual RP over played rows before the start. `appearances` counts every
  // match; `counted` and `sum` only those with a recorded RP.
  const prefixAppearances = new Map<string, number>();
  const prefixCounted = new Map<string, number>();
  const prefixSum = new Map<string, number>();
  const incompleteTeamKeys = new Set<string>();

  const accumulateAlliance = (teamKeys: readonly string[], actualRp: number | null | undefined): void => {
    for (const teamKey of teamKeys) {
      prefixAppearances.set(teamKey, (prefixAppearances.get(teamKey) ?? 0) + 1);
      if (typeof actualRp === "number") {
        prefixSum.set(teamKey, (prefixSum.get(teamKey) ?? 0) + actualRp);
        prefixCounted.set(teamKey, (prefixCounted.get(teamKey) ?? 0) + 1);
      } else {
        // RP unknown: mark the baseline incomplete rather than quietly count 0.
        incompleteTeamKeys.add(teamKey);
      }
    }
  };

  for (let i = 0; i < startIndex; i++) {
    const row = rows[i]!;
    if (!row.played) continue;
    const raw = rawIndex.get(row.matchKey);
    if (raw === undefined || !isPlayedRawRow(raw)) continue;
    accumulateAlliance(row.redTeams, raw.actualRedRp);
    accumulateAlliance(row.blueTeams, raw.actualBlueRp);
  }

  // Every team in a simulated match or on the roster gets a baseline, so
  // `simulateRanks` cannot throw UnknownTeamKeyError.
  const teamsByKey = new Map(simulatedTeams(artifact).map((team) => [team.teamKey, team]));
  const allTeamKeys = new Set<string>(teamsByKey.keys());
  for (const match of remainingMatches) {
    for (const teamKey of match.redTeamKeys) allTeamKeys.add(teamKey);
    for (const teamKey of match.blueTeamKeys) allTeamKeys.add(teamKey);
  }

  const baselines: SimTeamBaseline[] = [];
  const baselineSources = new Map<string, BaselineSource>();

  for (const teamKey of allTeamKeys) {
    const appearances = prefixAppearances.get(teamKey) ?? 0;

    if (appearances === 0) {
      baselines.push({ teamKey, earnedRpSum: 0, matchesPlayed: 0 });
      baselineSources.set(teamKey, "no-played-matches");
      continue;
    }

    const team = teamsByKey.get(teamKey);

    // End of event Ranking Score means "RP at the start match" only when nothing at
    // or after the start has been played.
    if (!rewind && team?.rp !== undefined) {
      const hasRecord = team.record !== undefined;
      const denominator = hasRecord ? team.record!.wins + team.record!.losses + team.record!.ties : appearances;
      baselines.push({
        teamKey,
        earnedRpSum: Math.round(team.rp * denominator),
        matchesPlayed: denominator,
      });
      baselineSources.set(teamKey, hasRecord ? "ranking-score-with-record" : "ranking-score-with-appearances");
      continue;
    }

    // A rewind, or TBA published no Ranking Score.
    baselines.push({
      teamKey,
      earnedRpSum: prefixSum.get(teamKey) ?? 0,
      matchesPlayed: prefixCounted.get(teamKey) ?? 0,
    });
    baselineSources.set(teamKey, "summed-actual-rp");
  }

  excludedMatchKeys.sort();
  const incompleteBaselineTeamKeys = [...incompleteTeamKeys].sort();

  return {
    startMatchKey,
    isRewindStart: rewind,
    remainingMatches,
    baselines,
    excludedMatchKeys,
    incompleteBaselineTeamKeys,
    baselineSources,
  };
}
