import {
  COMPONENT_GROUP_IDS,
  COMPONENT_GROUP_METRIC_KEYS,
  componentGroupsForSeason,
  componentsInGroup,
  type ComponentGroupId,
} from "../../../../packages/core/algorithms/breakdown/index.js";

/**
 * The team page's Auto, Teleop and Endgame tiles.
 *
 * A group's spread needs covariance terms that are not published, so the client
 * can never compute it. The grouping lives only in
 * `packages/core/algorithms/breakdown/groups.ts`. Do not assume the three
 * groups sum to `total`: that depends on the algorithm.
 */
export type { ComponentGroupId };

export interface MetricGroup {
  readonly id: ComponentGroupId;
  /** The published metric key carrying this group's value, spread and percentile. */
  readonly metricKey: string;
  readonly label: string;
}

const LABELS: Readonly<Record<ComponentGroupId, string>> = {
  auto: "Auto",
  teleop: "Teleop",
  endgame: "Endgame",
};

export const METRIC_GROUPS: readonly MetricGroup[] = COMPONENT_GROUP_IDS.map((id) => ({
  id,
  metricKey: COMPONENT_GROUP_METRIC_KEYS[id],
  label: LABELS[id],
}));

/**
 * Value only. The other fields are typed so callers of a union with a published
 * metric can read them; they are never set.
 */
export interface DerivedGroupMetric {
  readonly value: number;
  readonly spread?: undefined;
  readonly percentile?: undefined;
  readonly tier?: undefined;
}

/**
 * Fills in missing group entries for an older cached artifact by summing the
 * components present. A published entry always wins. No tier is derived: the
 * client has no season-wide pool to rank against. A group with no components
 * gets no entry rather than a made-up 0.
 */
export function withDerivedGroupMetrics<M extends { readonly value: number }>(
  metrics: Readonly<Record<string, M>>,
  season: number,
): Record<string, M | DerivedGroupMetric> {
  if (componentGroupsForSeason(season) === undefined) return metrics;

  const derived: Record<string, DerivedGroupMetric> = {};
  for (const groupId of COMPONENT_GROUP_IDS) {
    const presentValues: number[] = [];
    for (const componentKey of componentsInGroup(season, groupId)) {
      const entry = metrics[componentKey];
      if (entry !== undefined) presentValues.push(entry.value);
    }
    if (presentValues.length === 0) continue;
    derived[COMPONENT_GROUP_METRIC_KEYS[groupId]] = {
      value: presentValues.reduce((sum, value) => sum + value, 0),
    };
  }
  // Spread `metrics` last so a published entry wins.
  return { ...derived, ...metrics };
}
