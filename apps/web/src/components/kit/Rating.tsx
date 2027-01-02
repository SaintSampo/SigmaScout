import { formatRatingNumber } from "@/lib/formatRating";
import { cn } from "@/lib/utils";

/**
 * A rating with its ±, in whole numbers. `hero` is the one big number at the
 * top of a team page; `inline` sits in running text and rows. Tier colour is
 * the caller's to add around it.
 */
export function Rating({ value, sigma, size = "inline", className }: { value: number; sigma?: number; size?: "inline" | "hero"; className?: string }) {
  return (
    <span className={cn("whitespace-nowrap tabular-nums", size === "hero" ? "text-role-hero" : "text-role-body font-semibold", className)}>
      {formatRatingNumber(value)}
      {sigma !== undefined && (
        <span className={cn("font-normal text-[var(--color-text-muted)]", size === "hero" ? "text-role-heading ml-2" : "ml-1")}>± {formatRatingNumber(sigma)}</span>
      )}
    </span>
  );
}
