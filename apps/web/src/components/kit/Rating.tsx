import { formatRatingNumber } from "@/lib/formatRating";
import { cn } from "@/lib/utils";

/**
 * A rating with its ±, in whole numbers. `hero` is the one big number at the
 * top of a team page; `inline` sits in running text and rows; `cell` is a
 * table score, at body weight with a smaller ±. Tier colour is the caller's to
 * add around it.
 */
export function Rating({ value, sigma, size = "inline", className }: { value: number; sigma?: number; size?: "inline" | "cell" | "hero"; className?: string }) {
  return (
    <span className={cn("whitespace-nowrap tabular-nums", size === "hero" ? "text-role-hero" : size === "cell" ? "text-role-body" : "text-role-body font-semibold", className)}>
      {formatRatingNumber(value)}
      {/* A real space, not a margin, so copied text and screen readers get "235 ± 61". */}
      {sigma !== undefined && " "}
      {sigma !== undefined && (
        <span className={cn("font-normal text-[var(--color-text-muted)]", size === "hero" ? "text-role-heading" : size === "cell" ? "text-role-caption" : "")}>± {formatRatingNumber(sigma)}</span>
      )}
    </span>
  );
}
