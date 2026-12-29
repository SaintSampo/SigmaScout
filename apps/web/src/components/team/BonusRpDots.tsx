import { cn } from "@/lib/utils";
import { bonusDotLabel, bonusDotTier, bonusRpForSeason, type BonusDotState, type BonusRpState } from "@/lib/bonusRp";

export interface BonusRpDotsProps {
  season: number;
  side: "red" | "blue";
  /** Actual dots: one state per bonus in `BONUS_NAMES` order; missing is `unknown`. */
  states?: readonly BonusRpState[];
  /** Predicted dots: one probability per bonus, same order; missing or not finite is `unknown`. */
  probabilities?: readonly number[];
  kind: "predicted" | "actual";
  matchKey: string;
  /**
   * Pass `isBonusRpCompLevel(match.compLevel)`. Published playoff rows can carry
   * bonus arrays, so `false` forces every dot to `unknown`. Required so a call
   * site cannot forget it.
   */
  applicable: boolean;
}

/**
 * One dot per bonus ranking point, with the bonus's initial. Predicted dots use
 * three tiers, not a continuous fill, so they read at 14px.
 */
export function BonusRpDots({ season, side, states, probabilities, kind, matchKey, applicable }: BonusRpDotsProps) {
  const bonuses = bonusRpForSeason(season);
  if (bonuses.length === 0) return null;

  return (
    <span data-testid={`bonus-rp-${kind}-${matchKey}-${side}`} className="flex items-center gap-[2px]" role="group" aria-label={`${kind === "predicted" ? "Predicted" : "Actual"} bonus ranking points, ${side} alliance`}>
      {bonuses.map((bonus, index) => {
        const probability = kind === "predicted" ? probabilities?.[index] : undefined;
        const tier = applicable && kind === "predicted" ? bonusDotTier(probability) : undefined;
        const state: BonusDotState = !applicable ? "unknown" : kind === "predicted" ? (tier === undefined ? "unknown" : "predicted") : (states?.[index] ?? "unknown");
        const label = applicable
          ? bonusDotLabel(bonus.label, state, kind, tier === undefined ? undefined : probability)
          : `${bonus.label}: not awarded outside qualification matches`;

        return (
          <span
            key={bonus.key}
            data-testid={`bonus-dot-${bonus.key}`}
            data-state={state}
            data-tier={tier}
            title={label}
            aria-label={label}
            className={cn("bonus-dot", `bonus-dot--${side}`, state === "predicted" ? ["bonus-dot--predicted", `bonus-dot--tier-${tier}`] : `bonus-dot--${state}`)}
          >
            {bonus.letter}
          </span>
        );
      })}
    </span>
  );
}
