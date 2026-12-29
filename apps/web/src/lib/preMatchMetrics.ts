/**
 * Team metrics as they stood just before a match.
 *
 * Each `metricHistory` row holds the values AFTER its match, so the pre-match
 * state is the row before it. Using the match's own row would show what the
 * team learned from the result. Never fall back to season values: they are from
 * a different moment.
 */
import type { TeamSeasonArtifact } from "../../../../packages/harness/pageArtifacts.js";

type MetricHistoryRows = TeamSeasonArtifact["metricHistory"];
type MetricHistoryRowMetrics = MetricHistoryRows[number]["metrics"];

/** `latest-played` is for an unplayed match. The two get different wording on screen. */
export type PreMatchBasis = "before-this-match" | "latest-played";

export interface PreMatchMetrics {
  metrics: MetricHistoryRowMetrics;
  basis: PreMatchBasis;
  /** The match of the history row `metrics` was read from. */
  asOfMatchKey: string;
}

export interface PreMatchMetricsOptions {
  /** A named field, so call sites cannot pass a bare boolean by mistake. */
  played: boolean;
}

/** Undefined when no pre-match state exists, such as a team's first match of the season. */
export function preMatchMetrics(
  metricHistory: MetricHistoryRows,
  matchKey: string,
  { played }: PreMatchMetricsOptions,
): PreMatchMetrics | undefined {
  if (played) {
    const index = metricHistory.findIndex((row) => row.matchKey === matchKey);
    if (index <= 0) return undefined;
    const priorRow = metricHistory[index - 1]!;
    return { metrics: priorRow.metrics, basis: "before-this-match", asOfMatchKey: priorRow.matchKey };
  }

  if (metricHistory.length === 0) return undefined;
  const lastRow = metricHistory[metricHistory.length - 1]!;
  return { metrics: lastRow.metrics, basis: "latest-played", asOfMatchKey: lastRow.matchKey };
}
