/**
 * Leaf module for the RP rule tree. Nothing here imports `rules.ts`, which keeps
 * the graph acyclic. Threshold variables carry a `unit` so a season module cannot
 * silently read a points roll up where the manual means a raw count.
 */

import type { CompLevel } from "../algorithms/types.js";

/**
 * The distribution family for a threshold variable. `"negative-binomial"` is not
 * closed under scaled addition, so it cannot be used in a multi term or divided
 * clause. `"lattice"` can be used anywhere. All production declarations use
 * `"lattice"` (evidence in `data/baselines/rp-bonus-arms-2026-09.json`); the
 * other two are kept for measurement.
 */
export type MarginalFamily = "negative-binomial" | "gaussian" | "lattice";

/**
 * A rule fact from the game manual, never from data: every value is
 * `min + k * step` and at most `max`.
 */
export interface RpLatticeSupport {
  readonly step: number;
  readonly min?: number;
  readonly max?: number;
}

/** One named scalar a season's RP rules threshold on. */
export interface RpThresholdVariable {
  readonly name: string;
  readonly unit: "count" | "points";
  /** Required, so a new season cannot compile without naming one. */
  readonly marginalFamily: MarginalFamily;
  /** Cite the rule in one line beside every declaration. */
  readonly lattice: RpLatticeSupport;
}

/** The event tiers bonus thresholds can scale by. */
export type EventTier = "base" | "districtChampionship" | "championship";

/**
 * TBA `event_type` to `EventTier` (see TBA's `consts/event_type.py`). Offseason
 * (99) is base on purpose, so it is priced and folded like a regional. Its
 * breakdowns are self reported: an unparseable one contributes nothing. RP
 * scorecards stay official only through `isOfficialEventType`, not this table.
 */
export const EVENT_TYPE_TIERS: Readonly<Record<number, EventTier>> = {
  0: "base",
  1: "base",
  99: "base",
  100: "base",
  2: "districtChampionship",
  5: "districtChampionship",
  3: "championship",
  4: "championship",
};

/** Throws for an unmapped type rather than defaulting to `base`, which would mispredict silently. */
export function eventTierFor(eventType: number): EventTier {
  const tier = EVENT_TYPE_TIERS[eventType];
  if (tier === undefined) {
    throw new Error(
      `eventTierFor: unmapped TBA event_type ${eventType} (registered: ${Object.keys(EVENT_TYPE_TIERS).join(", ")}) — only the registered types carry ranking points`
    );
  }
  return tier;
}

/** True when `eventTierFor` would not throw. */
export function isRpEligibleEventType(eventType: number): boolean {
  return EVENT_TYPE_TIERS[eventType] !== undefined;
}

/** A season whose threshold does not tier states the same number three times. */
export type RpTieredThreshold = Readonly<Record<EventTier, number>>;

/** A plain `number` is for a fixed constant such as `AUTO_LINE_ROBOTS_REQUIRED`. */
export type RpPredicateThreshold = RpTieredThreshold | number;

export function resolveRpThreshold(threshold: RpPredicateThreshold, tier: EventTier): number {
  return typeof threshold === "number" ? threshold : threshold[tier];
}

/**
 * A variable and a divisor, never a multiplier: `x / 5` and `x * 0.2` can differ
 * right at a threshold. Term order matters too (float addition).
 */
export interface RpLinearTerm {
  readonly variable: string;
  readonly divisor?: number;
}

/** Sum `terms` left to right, then compare. */
export interface RpThresholdClause {
  readonly terms: readonly RpLinearTerm[];
  readonly direction: "gte" | "lte";
  readonly threshold: RpPredicateThreshold;
}

/**
 * Records that a bonus also depends on a signal we do not track. Metadata only:
 * `evaluateBonusPredicates` must never read it, because the choice is already
 * in the declared threshold.
 */
export interface RpUntrackedGate {
  readonly signal: string;
  readonly branch: "conservative" | "numeric-proxy";
  readonly errorDirection: "understates" | "overstates";
  readonly note: string;
}

/** One bonus's condition as data. */
export type BonusPredicate =
  | {
      readonly kind: "singleThreshold";
      readonly name: string;
      readonly variable: string;
      readonly direction: "gte" | "lte";
      readonly threshold: RpPredicateThreshold;
      readonly untrackedGate?: RpUntrackedGate;
    }
  | {
      readonly kind: "linearCombination";
      readonly name: string;
      readonly terms: readonly RpLinearTerm[];
      readonly direction: "gte" | "lte";
      readonly threshold: RpPredicateThreshold;
      readonly untrackedGate?: RpUntrackedGate;
    }
  | {
      readonly kind: "conjunctionDistinct";
      readonly name: string;
      readonly clauses: readonly RpThresholdClause[];
      readonly untrackedGate?: RpUntrackedGate;
    }
  | {
      readonly kind: "nestedSameVariable";
      readonly name: string;
      readonly variable: string;
      readonly direction: "gte" | "lte";
      readonly threshold: RpPredicateThreshold;
      /** Siblings on the same `variable`, which must not be treated as independent. */
      readonly nestedWith: readonly string[];
    }
  | {
      readonly kind: "countOfIndicators";
      readonly name: string;
      readonly indicators: readonly RpThresholdClause[];
      readonly required: RpPredicateThreshold;
      readonly untrackedGate?: RpUntrackedGate;
    }
  | {
      readonly kind: "dataDependentMixture";
      readonly name: string;
      readonly selector: RpThresholdClause;
      readonly whenSelectorTrue: RpThresholdClause;
      readonly whenSelectorFalse: RpThresholdClause;
    }
  | {
      readonly kind: "constant";
      readonly name: string;
      readonly value: boolean;
      readonly reason: string;
    };

function evaluateClause(clause: RpThresholdClause, values: Readonly<Record<string, number>>, tier: EventTier): boolean {
  let sum = 0;
  for (const term of clause.terms) {
    sum += (values[term.variable] ?? 0) / (term.divisor ?? 1);
  }
  const threshold = resolveRpThreshold(clause.threshold, tier);
  return clause.direction === "gte" ? sum >= threshold : sum <= threshold;
}

/**
 * The evaluator behind every season's `predictThresholds`. An unmapped event type
 * throws before any comparison.
 */
export function evaluateBonusPredicates(
  predicates: readonly BonusPredicate[],
  values: Readonly<Record<string, number>>,
  eventType: number
): RpThresholdPrediction {
  const tier = eventTierFor(eventType);
  const bonusFlags: Record<string, boolean> = Object.create(null) as Record<string, boolean>;

  for (const predicate of predicates) {
    let achieved: boolean;
    switch (predicate.kind) {
      case "singleThreshold":
      case "nestedSameVariable": {
        const value = values[predicate.variable] ?? 0;
        const threshold = resolveRpThreshold(predicate.threshold, tier);
        achieved = predicate.direction === "gte" ? value >= threshold : value <= threshold;
        break;
      }
      case "linearCombination": {
        achieved = evaluateClause({ terms: predicate.terms, direction: predicate.direction, threshold: predicate.threshold }, values, tier);
        break;
      }
      case "conjunctionDistinct": {
        achieved = predicate.clauses.every((clause) => evaluateClause(clause, values, tier));
        break;
      }
      case "countOfIndicators": {
        const satisfied = predicate.indicators.filter((clause) => evaluateClause(clause, values, tier)).length;
        const required = resolveRpThreshold(predicate.required, tier);
        achieved = satisfied >= required;
        break;
      }
      case "dataDependentMixture": {
        const selected = evaluateClause(predicate.selector, values, tier);
        achieved = evaluateClause(selected ? predicate.whenSelectorTrue : predicate.whenSelectorFalse, values, tier);
        break;
      }
      case "constant": {
        achieved = predicate.value;
        break;
      }
      default: {
        const exhaustive: never = predicate;
        throw new Error(`evaluateBonusPredicates: unhandled predicate kind ${JSON.stringify(exhaustive)}`);
      }
    }
    bonusFlags[predicate.name] = achieved;
  }

  const totalRp = Object.values(bonusFlags).filter(Boolean).length;
  return { bonusFlags, totalRp };
}

/**
 * `parse`'s result for one alliance. `bonusFlags` are recomputed from raw fields
 * and `recordedBonusFlags` are TBA's own, so they can be compared. `totalRp` is
 * bonus RP only; the caller adds `winRp` or `tieRp` from the outcome.
 */
export interface RpParsedResult {
  readonly thresholdVariables: Record<string, number>;
  readonly bonusFlags: Record<string, boolean>;
  readonly recordedBonusFlags: Record<string, boolean>;
  readonly winRp: number;
  readonly tieRp: number;
  readonly totalRp: number;
}

/** `predictThresholds`'s result. */
export interface RpThresholdPrediction {
  readonly bonusFlags: Record<string, boolean>;
  readonly totalRp: number;
}

/** The per season interface. `maxRp` is `winRp + bonusNames.length`. */
export interface RpRuleModule {
  readonly season: number;
  readonly thresholdVariables: readonly RpThresholdVariable[];
  readonly bonusNames: readonly string[];
  /** Derive `bonusNames` from this array so they cannot drift. */
  readonly bonusPredicates: readonly BonusPredicate[];
  readonly maxRp: number;
  readonly winRp: number;
  readonly tieRp: number;
  parse(rawBreakdownJson: unknown, side: "red" | "blue", eventType: number): RpParsedResult;
  /**
   * Evaluates every bonus from threshold values only. A bonus gated on an
   * untracked signal takes its less likely branch (see its `untrackedGate`).
   */
  predictThresholds(values: Readonly<Record<string, number>>, eventType: number): RpThresholdPrediction;
  /** Raw TBA fields no achievement computation reads. */
  readonly diagnosticKeys?: readonly string[];
}

/** A value past the Zod boundary can still be non finite, so check before it reaches the fold. */
export function assertFiniteThresholdVariables(vars: Record<string, number>, context: string): void {
  for (const [name, value] of Object.entries(vars)) {
    if (!Number.isFinite(value)) {
      throw new Error(`non-finite value ${value} for RP threshold variable "${name}" (${context}) — refusing to fold into algorithm state`);
    }
  }
}

/** RP is qualification only. */
export const ELIMINATION_RP_TOTAL = 0;

/** Bonus RP is awarded in qualification matches only. Every gate uses this, so playoff matches never show bonus dots. */
export function isBonusRpCompLevel(compLevel: CompLevel): boolean {
  return compLevel === "qm";
}
