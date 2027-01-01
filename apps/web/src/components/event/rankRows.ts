import { continuousQuantile } from "../../lib/simQuantile.js";
import { SIM_GEOMETRY } from "../../lib/simAxis.js";
import { teamNumberFromKey } from "../../../../../packages/client/teamKey.js";
import type { SimResult } from "../../../../../packages/core/algorithms/simulation/rankSimulation.js";
import type { EventArtifact } from "../../../../../packages/harness/pageArtifacts.js";

/**
 * Builds rank distribution rows from a `SimResult` and the event roster. No
 * React import, so a Node script can run this same builder.
 *
 * The median tick and the printed integer come from one call to the estimator
 * that makes the band edges. The printed integer can sit up to half a rank
 * from the tick: an even split between two ranks has a median halfway.
 */

type EventTeam = EventArtifact["teams"][number];

/** One simulated team's row in the rank distribution table. */
export interface RankDistributionRow {
  teamKey: string;
  teamNumber: number;
  nickname: string | undefined;
  /** Per rank draw count, index `rank - 1`. */
  histogram: Int32Array;
  draws: number;
  /** From `rankHistograms.size`, not `teams.length`, which can differ. */
  teamCount: number;
  medianRank: number;
  medianDisplay: number;
  p10: number;
  p90: number;
  /** This row's own largest single rank count, used to scale its histogram. */
  maxBinCount: number;
}

/**
 * A histogram whose length differs from the team count, or whose entries do
 * not sum to `draws`. A plot would hide that corruption, so fail loudly.
 */
export class MalformedRankHistogramError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MalformedRankHistogramError";
  }
}

/**
 * Rounds half up and clamps into `[1, teamCount]`. The clamp matters: the
 * estimator can reach `teamCount + 0.5`.
 */
export function medianDisplayRank(medianRank: number, teamCount: number): number {
  const upperBound = Math.max(teamCount, 1);
  const roundedHalfUp = Math.floor(medianRank + 0.5);
  return Math.min(Math.max(roundedHalfUp, 1), upperBound);
}

/**
 * Bar height in pixels, at least 1 for any reached rank so it never reads as
 * impossible. Scaled to this row's own peak, so heights do not compare across
 * rows.
 */
export function histBarHeight(count: number, maxBinCount: number): number {
  if (count <= 0) return 0;
  if (!(maxBinCount > 0)) return SIM_GEOMETRY.HIST_BAR_MAX_H;
  const scaled = (count / maxBinCount) * SIM_GEOMETRY.HIST_BAR_MAX_H;
  return Math.min(SIM_GEOMETRY.HIST_BAR_MAX_H, Math.max(1, scaled));
}

export const RANK_BAND_LABEL_PREFIX = "10th–90th: ";

/** A percentile range, never a plus or minus: that glyph means one standard deviation. */
export function rankBandLabel(p10: number, p90: number): string {
  return `${RANK_BAND_LABEL_PREFIX}${p10.toFixed(1)}–${p90.toFixed(1)}`;
}

/**
 * One row per simulated team, sorted by the continuous median (not the printed
 * integer). Ties break by team key and claim nothing about which team is
 * better. Do not add other sort keys.
 */
export function buildRankDistributionRows(result: SimResult, teams: readonly EventTeam[]): RankDistributionRow[] {
  const teamCount = result.rankHistograms.size;
  const rosterByKey = new Map<string, EventTeam>(teams.map((team) => [team.teamKey, team]));

  const rows: RankDistributionRow[] = [];

  for (const [teamKey, histogram] of result.rankHistograms) {
    if (histogram.length !== teamCount) {
      throw new MalformedRankHistogramError(
        `buildRankDistributionRows: team "${teamKey}"'s histogram has length ${histogram.length}, expected ${teamCount} (result.rankHistograms.size)`
      );
    }

    let sum = 0;
    let maxBinCount = 0;
    for (let i = 0; i < histogram.length; i++) {
      const value = histogram[i]!;
      sum += value;
      if (value > maxBinCount) maxBinCount = value;
    }
    if (sum !== result.draws) {
      throw new MalformedRankHistogramError(
        `buildRankDistributionRows: team "${teamKey}"'s histogram sums to ${sum}, expected ${result.draws} (result.draws)`
      );
    }

    const medianRank = continuousQuantile(histogram, 0.5, result.draws);
    const p10 = continuousQuantile(histogram, 0.1, result.draws);
    const p90 = continuousQuantile(histogram, 0.9, result.draws);

    const rosterEntry = rosterByKey.get(teamKey);
    let teamNumber: number;
    if (rosterEntry?.teamNumber !== undefined) {
      teamNumber = rosterEntry.teamNumber;
    } else {
      try {
        teamNumber = teamNumberFromKey(teamKey);
      } catch {
        // Unreachable: every team key here is `frc{number}`.
        teamNumber = 0;
      }
    }

    rows.push({
      teamKey,
      teamNumber,
      nickname: rosterEntry?.nickname,
      histogram,
      draws: result.draws,
      teamCount,
      medianRank,
      medianDisplay: medianDisplayRank(medianRank, teamCount),
      p10,
      p90,
      maxBinCount,
    });
  }

  rows.sort((a, b) => {
    if (a.medianRank !== b.medianRank) return a.medianRank - b.medianRank;
    return a.teamKey < b.teamKey ? -1 : a.teamKey > b.teamKey ? 1 : 0;
  });

  return rows;
}
