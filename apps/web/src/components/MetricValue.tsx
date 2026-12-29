import { cn } from "@/lib/utils";
import { formatRatingNumber } from "@/lib/formatRating";
import type { Tier } from "@/lib/tiers";

/** The published metric. OPR and EPA carry no spread, which is normal. */
export interface DisplayMetric {
  value: number;
  /** Never read by this component: spread must not reach the screen in any form. */
  spread?: number;
}

/**
 * A metric value to two decimals, or a blank cell when there is none.
 *
 * The artifact is already rounded (`packages/harness/rounding.ts`). `toFixed(2)`
 * only restores trailing zeros. Do not round or rescale here, or the site would
 * disagree with the harness.
 *
 * `tier` only adds styling and never changes a digit. `undefined` (no percentile
 * published) has no wrapper; `"common"` (below the 50th) still gets a ring.
 */
export function MetricValue({
  metric,
  tier,
  className,
  whole = false,
}: {
  metric?: DisplayMetric;
  tier?: Tier;
  className?: string;
  /** Print a whole number. For a rating and its three parts, whose second decimal says nothing next to a ± in the tens. */
  whole?: boolean;
}) {
  if (metric === undefined) {
    // Blank, not a dash. The span stays so the cell keeps its box.
    return <span className={cn("numeric-cell whitespace-nowrap", className)} />;
  }

  const valueText = whole ? formatRatingNumber(metric.value) : metric.value.toFixed(2);
  const boxed = tier !== undefined;

  return (
    <span className={cn("numeric-cell whitespace-nowrap", boxed && "metric-tier", boxed && `metric-tier--${tier}`, className)}>
      <span className="text-role-body">{valueText}</span>
    </span>
  );
}
