import { ExplainLink } from "../methodology/ExplainLink.js";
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
 * What the dots mean, once per list. `actual` explains earned and missed dots,
 * `predicted` the three shades shown before a match. Nothing for a season with
 * no bonus points.
 */
export function BonusKey({ season, actual, predicted, className }: { season: number; actual: boolean; predicted: boolean; className?: string }) {
  const bonuses = bonusRpForSeason(season);
  if (bonuses.length === 0 || (!actual && !predicted)) return null;
  const letter = bonuses[0]!.letter;
  const item = (modifier: string, text: string) => (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <span aria-hidden="true" className={`bonus-dot bonus-dot--red ${modifier}`}>
        {letter}
      </span>
      {text}
    </span>
  );
  return (
    <div className={className}>
    <p data-testid="bonus-key" className="text-role-label flex flex-wrap items-center gap-x-[var(--spacing-md)] gap-y-1 text-[var(--color-text-muted)]">
      <span className="whitespace-nowrap">Bonus points:</span>
      {actual && item("bonus-dot--earned", "earned")}
      {actual && item("bonus-dot--missed", "not earned")}
      {predicted && actual && <span className="whitespace-nowrap">Before the match:</span>}
      {predicted && item("bonus-dot--predicted bonus-dot--tier-likely", "likely")}
      {predicted && item("bonus-dot--predicted bonus-dot--tier-tossup", "could go either way")}
      {predicted && item("bonus-dot--predicted bonus-dot--tier-unlikely", "unlikely")}
      <span>{bonuses.map((bonus) => `${bonus.letter} is ${bonus.label}`).join(", ")}.</span>
      <ExplainLink card="bonus-points" />
    </p>
    </div>
  );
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
