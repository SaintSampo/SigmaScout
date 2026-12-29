import { cn } from "@/lib/utils";
import { TIER_BANDS } from "@/lib/tiers";

/**
 * What the colours on a rating mean, best first: Top 5%, Top 25%, Top 50%.
 * The plain outline is everything else and gets no entry. The boxes wear the same
 * `.metric-tier--{tier}` classes the numbers do, so the key cannot drift
 * from the table.
 */
export function TierKeyRow() {
  return (
    <div data-testid="tier-key-row" className="flex flex-wrap items-center gap-[var(--spacing-sm)] text-role-label text-[var(--color-text-muted)]">
      <span>Colour shows where a number ranks this season:</span>
      <span className="flex flex-wrap items-center gap-[var(--spacing-xs)]">
        {[...TIER_BANDS]
          .reverse()
          .filter((band) => band.tier !== "common")
          .map((band) => (
            <span key={band.tier} className={cn("metric-tier min-w-0!", `metric-tier--${band.tier}`)}>
              {`Top ${100 - band.min}%`}
            </span>
          ))}
      </span>
    </div>
  );
}
