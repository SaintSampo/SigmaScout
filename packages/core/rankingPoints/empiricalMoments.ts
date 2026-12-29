/**
 * Per team beliefs over a season's RP threshold variables, learned from observed
 * results alone. FRC records no per robot values, so a team's share is the even
 * split `value / rosterSize`. Variables are treated as independent of each other
 * and of the score, which pulls bonus odds toward the extremes.
 *
 * The cold team prior (`rpColdPrior`) prices a team with no history from the
 * season's league summary, and a one observation team takes the league
 * variance. `SigmaScoutLayer` turns it on; this class needs the explicit opt in.
 * Acceptance bar: `docs/models/rp-cold-prior-prereg.md`.
 */

import type { AllianceRpMoments } from "./moments.js";
import type { RpRuleModule } from "./constants.js";

/** An observation six matches old counts half. Measured walk forward; flat from about 4 to 12. */
export const RP_MOMENTS_HALF_LIFE_MATCHES = 6;

const DECAY = 0.5 ** (1 / RP_MOMENTS_HALF_LIFE_MATCHES);

/** One team's running belief about one variable, persisted to D1. */
export interface RpVariableBelief {
  weight: number;
  weightSquares: number;
  mean: number;
  m2: number;
}

/** One team's beliefs, keyed by variable name. */
export type RpTeamBeliefs = Readonly<Record<string, RpVariableBelief>>;

type VariableBelief = RpVariableBelief;

function emptyBelief(): VariableBelief {
  return { weight: 0, weightSquares: 0, mean: 0, m2: 0 };
}

/** One team's beliefs as deep copies. */
function copyBeliefs(byVariable: ReadonlyMap<string, VariableBelief>): Record<string, RpVariableBelief> {
  const record: Record<string, RpVariableBelief> = {};
  for (const [name, belief] of byVariable) record[name] = { ...belief };
  return record;
}

/** West's weighted update, decaying prior weights first. Numerically stable. */
function fold(belief: VariableBelief, x: number): void {
  const decayedWeight = DECAY * belief.weight;
  const decayedM2 = DECAY * belief.m2;
  const weight = decayedWeight + 1;
  const delta = x - belief.mean;
  const mean = belief.mean + delta / weight;
  belief.weight = weight;
  belief.weightSquares = DECAY * DECAY * belief.weightSquares + 1;
  belief.mean = mean;
  belief.m2 = decayedM2 + delta * (x - mean);
}

/** Variance about the team's mean, or `undefined` below an effective sample of one (never a fake zero). */
function varianceOf(belief: VariableBelief): number | undefined {
  if (belief.weight <= 0) return undefined;
  const denominator = belief.weight - belief.weightSquares / belief.weight;
  if (denominator <= 0) return undefined;
  return Math.max(0, belief.m2 / denominator);
}

/** Every switch is inert when absent. */
export interface RpMomentsAccumulatorOptions {
  /** The cold team prior described in the module header. */
  readonly rpColdPrior?: boolean;
}

/** Unweighted running summary of one variable over every finite alliance value. */
interface PopulationSummary {
  n: number;
  mean: number;
  m2: number;
}

/** One variable's league summary as stored on the D1 league row. */
export interface RpPopulationVariableState {
  readonly n: number;
  readonly mean: number;
  readonly m2: number;
}

/** One season's league summary. Season tagged: another season's never resumes. */
export interface RpPopulationState {
  readonly season: number;
  readonly variables: Readonly<Record<string, RpPopulationVariableState>>;
}

/** A valid entry: integer count, finite mean, finite non negative sum of squares. */
function isPopulationEntry(entry: unknown): entry is RpPopulationVariableState {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
  const { n, mean, m2 } = entry as { n?: unknown; mean?: unknown; m2?: unknown };
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return false;
  if (typeof mean !== "number" || !Number.isFinite(mean)) return false;
  if (typeof m2 !== "number" || !Number.isFinite(m2) || m2 < 0) return false;
  return true;
}

/**
 * Walk forward per team beliefs for one season. Read a match's moments before
 * folding it in (predict before update).
 */
export class RpMomentsAccumulator {
  readonly #ruleModule: RpRuleModule;
  readonly #byTeam = new Map<string, Map<string, VariableBelief>>();
  readonly #rpColdPrior: boolean;
  /** Stays empty with the prior off. */
  readonly #population = new Map<string, PopulationSummary>();

  constructor(ruleModule: RpRuleModule, options?: RpMomentsAccumulatorOptions) {
    this.#ruleModule = ruleModule;
    this.#rpColdPrior = options?.rpColdPrior === true;
  }

  /** Whether the cold team prior is on. */
  get rpColdPrior(): boolean {
    return this.#rpColdPrior;
  }

  /** Variable names in rule module order. */
  get variableNames(): readonly string[] {
    return this.#ruleModule.thresholdVariables.map((v) => v.name);
  }

  /** One alliance's moments from history so far. Score moments come from the algorithm. */
  momentsFor(roster: readonly string[], scoreMean: number, scoreVariance: number): AllianceRpMoments {
    const names = this.variableNames;
    const meanVector: number[] = [];
    const variances: number[] = [];

    for (const name of names) {
      const population = this.#rpColdPrior ? this.#population.get(name) : undefined;
      // Stored per team as `v / r²` so the scaling below gives back `v`. Needs n >= 2.
      const coldVarianceTerm =
        population !== undefined && population.n >= 2 && roster.length > 0
          ? Math.max(0, population.m2 / (population.n - 1)) / (roster.length * roster.length)
          : undefined;
      let mean = 0;
      let varianceSum = 0;
      let contributing = 0;
      for (const teamKey of roster) {
        const belief = this.#byTeam.get(teamKey)?.get(name);
        if (belief === undefined) {
          // Cold team: the league's mean share and variance.
          if (population !== undefined && population.n >= 1) {
            mean += population.mean / roster.length;
            if (coldVarianceTerm !== undefined) {
              varianceSum += coldVarianceTerm;
              contributing++;
            }
          }
          continue;
        }
        mean += belief.mean;
        // Thin team: no variance of its own yet, so the league's.
        varianceSum += varianceOf(belief) ?? coldVarianceTerm ?? 0;
        contributing++;
      }
      meanVector.push(mean);
      // A belief folded from even splits has variance `v / r²`, so scale by `r²` and
      // average over contributing teams. The mean needs no correction.
      variances.push(contributing > 0 ? (varianceSum * roster.length * roster.length) / contributing : 0);
    }

    // Diagonal on purpose (see the module header).
    const varianceBlock = names.map((_, i) => names.map((__, j) => (i === j ? (variances[i] as number) : 0)));

    return {
      variableNames: names,
      meanVector,
      varianceBlock,
      scoreMean,
      scoreVariance,
      scoreCrossCovariance: names.map(() => 0),
    };
  }

  /**
   * Folds one alliance's values into each team as an even split. A non finite
   * value is skipped: coercing it would corrupt later predictions.
   */
  fold(roster: readonly string[], observedThresholdVariables: Readonly<Record<string, number>>): void {
    if (roster.length === 0) return;
    for (const name of this.variableNames) {
      const allianceValue = observedThresholdVariables[name];
      if (allianceValue === undefined || !Number.isFinite(allianceValue)) continue;
      if (this.#rpColdPrior) {
        // The league summary counts once per variable per alliance.
        let population = this.#population.get(name);
        if (population === undefined) {
          population = { n: 0, mean: 0, m2: 0 };
          this.#population.set(name, population);
        }
        population.n += 1;
        const delta = allianceValue - population.mean;
        population.mean += delta / population.n;
        population.m2 += delta * (allianceValue - population.mean);
      }
      const share = allianceValue / roster.length;
      for (const teamKey of roster) {
        let byVariable = this.#byTeam.get(teamKey);
        if (byVariable === undefined) {
          byVariable = new Map();
          this.#byTeam.set(teamKey, byVariable);
        }
        let belief = byVariable.get(name);
        if (belief === undefined) {
          belief = emptyBelief();
          byVariable.set(name, belief);
        }
        fold(belief, share);
      }
    }
  }

  /**
   * Raw running state for the D1 seed. Anything less and the live pmf silently
   * diverges from the offline one. Deep copies.
   */
  beliefsByTeam(): ReadonlyMap<string, RpTeamBeliefs> {
    const out = new Map<string, RpTeamBeliefs>();
    for (const [teamKey, byVariable] of this.#byTeam) out.set(teamKey, copyBeliefs(byVariable));
    return out;
  }

  /** One team's raw state as a deep copy. Never creates a belief. */
  beliefsFor(teamKey: string): RpTeamBeliefs | undefined {
    const byVariable = this.#byTeam.get(teamKey);
    return byVariable === undefined ? undefined : copyBeliefs(byVariable);
  }

  /**
   * A deep copy holding only `teamKeys`' beliefs plus the league summary. It
   * answers exactly as this one does now, and later folds never reach it.
   */
  snapshotFor(teamKeys: Iterable<string>): RpMomentsAccumulator {
    const copy = new RpMomentsAccumulator(this.#ruleModule, this.#rpColdPrior ? { rpColdPrior: true } : undefined);
    for (const teamKey of teamKeys) {
      const byVariable = this.#byTeam.get(teamKey);
      if (byVariable === undefined || copy.#byTeam.has(teamKey)) continue;
      copy.#byTeam.set(teamKey, new Map(Object.entries(copyBeliefs(byVariable))));
    }
    for (const [name, population] of this.#population) copy.#population.set(name, { ...population });
    return copy;
  }

  /** The league summary to persist, or `undefined` with the prior off. */
  populationState(): RpPopulationState | undefined {
    if (!this.#rpColdPrior) return undefined;
    const variables: Record<string, RpPopulationVariableState> = {};
    for (const name of this.variableNames) {
      const population = this.#population.get(name);
      variables[name] = { n: population?.n ?? 0, mean: population?.mean ?? 0, m2: population?.m2 ?? 0 };
    }
    return { season: this.#ruleModule.season, variables };
  }

  /**
   * Rebuilds from `beliefsByTeam()` output (the Worker's resume path). Keeps
   * only declared variable names. Passing `coldPrior` turns the prior on; a
   * missing, other season or malformed summary resumes an empty one.
   */
  static fromBeliefs(
    ruleModule: RpRuleModule,
    beliefs: ReadonlyMap<string, RpTeamBeliefs>,
    coldPrior?: { readonly population: RpPopulationState | undefined }
  ): RpMomentsAccumulator {
    const accumulator = new RpMomentsAccumulator(ruleModule, coldPrior !== undefined ? { rpColdPrior: true } : undefined);
    const known = new Set(ruleModule.thresholdVariables.map((v) => v.name));
    for (const [teamKey, record] of beliefs) {
      const byVariable = new Map<string, VariableBelief>();
      for (const [name, belief] of Object.entries(record)) {
        if (!known.has(name)) continue;
        byVariable.set(name, { ...belief });
      }
      if (byVariable.size > 0) accumulator.#byTeam.set(teamKey, byVariable);
    }
    if (coldPrior !== undefined) accumulator.#restorePopulation(coldPrior.population, known);
    return accumulator;
  }

  /** All or nothing: any defect leaves the summary empty. */
  #restorePopulation(population: RpPopulationState | undefined, known: ReadonlySet<string>): void {
    const raw = population as unknown;
    if (raw === null || typeof raw !== "object") return;
    const { season, variables } = raw as { season?: unknown; variables?: unknown };
    if (season !== this.#ruleModule.season) return;
    if (variables === null || typeof variables !== "object" || Array.isArray(variables)) return;
    const restored = new Map<string, PopulationSummary>();
    for (const [name, entry] of Object.entries(variables as Record<string, unknown>)) {
      if (!isPopulationEntry(entry)) return;
      if (!known.has(name)) continue;
      restored.set(name, { n: entry.n, mean: entry.mean, m2: entry.m2 });
    }
    for (const [name, summary] of restored) this.#population.set(name, summary);
  }

  /** True once the team has an observation of every variable. */
  hasHistory(teamKey: string): boolean {
    const byVariable = this.#byTeam.get(teamKey);
    if (byVariable === undefined) return false;
    return this.variableNames.every((name) => (byVariable.get(name)?.weight ?? 0) > 0);
  }
}
