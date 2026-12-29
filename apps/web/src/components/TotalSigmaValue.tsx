import { cn } from "@/lib/utils";
import { formatRatingNumber } from "@/lib/formatRating";
import type { Tier } from "@/lib/tiers";
import { MetricValue, type DisplayMetric } from "./MetricValue";
import { usesSigmaScore } from "../../../../packages/harness/sigmaScore.js";

/**
 * Total and Sigma Score joined in one split pill, each half in its own tier
 * colour. With no Sigma it renders exactly what `MetricValue` renders.
 * `neutral` is for a three team band, which has no percentile.
 *
 * `total.spread` is never read: the ± here is always Sigma. No `aria-label` on
 * the spans, since a plain span drops it and the visible text already reads well.
 */
export interface TotalSigmaValueSigma {
  value: number;
  tier?: Tier;
  neutral?: boolean;
}

export function TotalSigmaValue({
  total,
  totalTier,
  sigma,
  className,
  whole = false,
}: {
  total?: DisplayMetric;
  totalTier?: Tier;
  sigma?: TotalSigmaValueSigma;
  className?: string;
  /** Print whole numbers, as `MetricValue`'s own `whole` does. */
  whole?: boolean;
}) {
  if (total === undefined) {
    // A Sigma never renders without its Total.
    return <MetricValue className={className} />;
  }

  if (sigma === undefined) {
    return <MetricValue metric={total} tier={totalTier} className={className} whole={whole} />;
  }

  const sigmaModifier = sigma.neutral === true ? "metric-pill__sigma--neutral" : sigma.tier !== undefined ? `metric-tier--${sigma.tier}` : undefined;

  return (
    <span className={cn("numeric-cell whitespace-nowrap metric-pill", className)} data-testid="total-sigma-pill">
      <span className={cn("metric-pill__total", totalTier !== undefined && `metric-tier--${totalTier}`)}>
        <span className="text-role-body">{whole ? formatRatingNumber(total.value) : total.value.toFixed(2)}</span>
      </span>
      <span className={cn("metric-pill__sigma", sigmaModifier)}>
        <span className="text-role-body">
          <span className="metric-pill__pm">±</span>
          {whole ? formatRatingNumber(sigma.value) : sigma.value.toFixed(2)}
        </span>
      </span>
    </span>
  );
}

/** Fits the widest pill ("425.67 ±92.00", about 130px) plus cell padding and a small buffer. */
export const TOTAL_SIGMA_COLUMN_WIDTH_PX = 154;

/** "Total ± Sigma" for a Sigma-enabled algorithm, "Total" otherwise. */
export function totalColumnHeader(algorithmId: string): string {
  return usesSigmaScore(algorithmId) ? "Total ± Sigma" : "Total";
}

/** {@link TOTAL_SIGMA_COLUMN_WIDTH_PX} for a Sigma-enabled algorithm, `otherwiseWidth` otherwise. */
export function totalColumnWidth(algorithmId: string, otherwiseWidth: number): number {
  return usesSigmaScore(algorithmId) ? TOTAL_SIGMA_COLUMN_WIDTH_PX : otherwiseWidth;
}
