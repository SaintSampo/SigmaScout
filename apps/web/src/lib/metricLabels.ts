/**
 * Display labels for metric keys. Derived, not a hand map, because component
 * keys change each season: "hubShift2" becomes "Hub Shift 2".
 */
import { METRIC_GROUPS } from "./metricGroups.js";
import { TOTAL_KEY } from "./metricKeys.js";

const GROUP_LABEL_BY_KEY: ReadonlyMap<string, string> = new Map(METRIC_GROUPS.map((group) => [group.metricKey, group.label]));

export function metricDisplayLabel(key: string): string {
  if (key === TOTAL_KEY) return "Total";
  const groupLabel = GROUP_LABEL_BY_KEY.get(key);
  if (groupLabel !== undefined) return groupLabel;
  const spaced = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Za-z])(\d)/g, "$1 $2");
  return spaced
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
