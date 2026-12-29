/** The metric history row schema. Imports only `zod`, so the browser can use it. */
import { z } from "zod";

export const MetricValueSchema = z.object({
  value: z.number(),
  /** The algorithm's own confidence. Never displayed: the site's `±` comes from `SIGMA_METRIC_KEY`. */
  spread: z.number().optional(),
  /**
   * Rank of this value against the season's current pool (not the pool at this row). Published only
   * for `HISTORY_PERCENTILE_METRIC_KEYS`; absent draws no tier box. Bounded so a defect fails at
   * build time instead of silently dropping the box.
   */
  percentile: z.number().min(0).max(100).optional(),
});

export const MetricHistoryRowSchema = z.object({
  matchKey: z.string().min(1),
  season: z.number().int(),
  eventKey: z.string().min(1),
  algorithmId: z.string().min(1),
  teamKey: z.string().min(1),
  /** This team's position in the season's chronological match stream — the same total order `buildSeasonStream` produces, not a per-team match count. */
  matchIndex: z.number().int().nonnegative(),
  /**
   * Component name to the team's metric after this match. SPR also carries a `sigma` entry (value
   * only) for the Metric History chart's ± band; nothing else reads it.
   */
  metrics: z.record(z.string(), MetricValueSchema),
});

export type MetricHistoryRow = z.infer<typeof MetricHistoryRowSchema>;
