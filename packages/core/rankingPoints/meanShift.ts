/**
 * A league wide, per season correction to each threshold variable's mean. A
 * recency weighted belief lags real scoring, which under predicts bonus odds;
 * this measures that lag (observed minus unshifted predicted) and adds it back.
 *
 * Call `observeMatch` before `RpMomentsAccumulator.fold`, or a match informs its
 * own shift. Only fully warm rosters count or shift, because a cold team's zero
 * mean would book a huge fake deficit.
 */

import type { CompLevel } from "../algorithms/types.js";
import type { RpRuleModule } from "./constants.js";
import { isBonusRpCompLevel, isRpEligibleEventType } from "./constants.js";
import type { AllianceRpMoments } from "./moments.js";
import type { RpMomentsAccumulator } from "./empiricalMoments.js";

/** Observations needed before a variable's shift applies, so early noise cannot swing predictions. Not fitted. */
export const RP_MEAN_SHIFT_WARMUP_OBSERVATIONS = 200;

/** One variable's running residual total. */
export interface RpMeanShiftVariableState {
  readonly count: number;
  readonly sum: number;
}

/** One season's shift state. It rides the D1 league row. */
export interface RpMeanShiftState {
  readonly season: number;
  readonly variables: Readonly<Record<string, RpMeanShiftVariableState>>;
}

/** The match fields `observeMatch` reads. */
export interface RpMeanShiftMatch {
  readonly compLevel: CompLevel;
  readonly eventType: number;
  readonly hasScoreBreakdown: boolean;
  readonly scoreBreakdownRaw: string | null;
  readonly redTeams: readonly string[];
  readonly blueTeams: readonly string[];
}

/** True when every team has history of every variable. An empty roster is not warm. */
export function rosterIsFullyWarm(beliefs: Pick<RpMomentsAccumulator, "hasHistory">, roster: readonly string[]): boolean {
  return roster.length > 0 && roster.every((teamKey) => beliefs.hasHistory(teamKey));
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** The walk forward mean shift for one season. */
export class RpMeanShiftAccumulator {
  readonly #ruleModule: RpRuleModule;
  readonly #names: readonly string[];
  readonly #count: number[];
  readonly #sum: number[];

  constructor(ruleModule: RpRuleModule) {
    this.#ruleModule = ruleModule;
    this.#names = ruleModule.thresholdVariables.map((v) => v.name);
    this.#count = this.#names.map(() => 0);
    this.#sum = this.#names.map(() => 0);
  }

  /** Books this match's residuals. */
  observeMatch(beliefs: RpMomentsAccumulator, match: RpMeanShiftMatch): void {
    if (!isBonusRpCompLevel(match.compLevel)) return;
    if (!isRpEligibleEventType(match.eventType)) return;
    if (!match.hasScoreBreakdown || match.scoreBreakdownRaw === null) return;

    let red: Readonly<Record<string, number>>;
    let blue: Readonly<Record<string, number>>;
    try {
      const raw: unknown = JSON.parse(match.scoreBreakdownRaw);
      red = this.#ruleModule.parse(raw, "red", match.eventType).thresholdVariables;
      blue = this.#ruleModule.parse(raw, "blue", match.eventType).thresholdVariables;
    } catch {
      return;
    }

    for (const [roster, observed] of [
      [match.redTeams, red],
      [match.blueTeams, blue],
    ] as const) {
      if (!rosterIsFullyWarm(beliefs, roster)) continue;
      // Score moments do not affect the means; zeros are placeholders.
      const predicted = beliefs.momentsFor(roster, 0, 0);
      for (let i = 0; i < this.#names.length; i++) {
        const value = observed[this.#names[i]!];
        const mean = predicted.meanVector[i];
        if (!isFiniteNumber(value) || !isFiniteNumber(mean)) continue;
        this.#count[i]! += 1;
        this.#sum[i]! += value - mean;
      }
    }
  }

  /** Shifts warmed up means. Returns `moments` itself when nothing shifts. */
  apply(moments: AllianceRpMoments, fullyWarm: boolean): AllianceRpMoments {
    if (!fullyWarm) return moments;
    let shifted: number[] | undefined;
    for (let v = 0; v < moments.variableNames.length; v++) {
      const i = this.#names.indexOf(moments.variableNames[v]!);
      if (i < 0) continue;
      const count = this.#count[i]!;
      if (count < RP_MEAN_SHIFT_WARMUP_OBSERVATIONS) continue;
      shifted ??= [...moments.meanVector];
      shifted[v] = moments.meanVector[v]! + this.#sum[i]! / count;
    }
    if (shifted === undefined) return moments;
    return { ...moments, meanVector: shifted };
  }

  /** Includes variables never observed. */
  toState(): RpMeanShiftState {
    const variables: Record<string, RpMeanShiftVariableState> = {};
    for (let i = 0; i < this.#names.length; i++) {
      variables[this.#names[i]!] = { count: this.#count[i]!, sum: this.#sum[i]! };
    }
    return { season: this.#ruleModule.season, variables };
  }

  /**
   * The resume path. Starts fresh for another season's state (lag must not carry
   * over) or any malformed entry (all or nothing).
   */
  static fromState(ruleModule: RpRuleModule, state: RpMeanShiftState | undefined): RpMeanShiftAccumulator {
    const accumulator = new RpMeanShiftAccumulator(ruleModule);
    if (state === undefined || state === null || typeof state !== "object") return accumulator;
    if (state.season !== ruleModule.season) return accumulator;
    const variables = state.variables as unknown;
    if (variables === null || typeof variables !== "object") return accumulator;

    const count = accumulator.#names.map(() => 0);
    const sum = accumulator.#names.map(() => 0);
    for (const [name, entry] of Object.entries(variables as Record<string, unknown>)) {
      if (entry === null || typeof entry !== "object") return accumulator;
      const { count: c, sum: s } = entry as Partial<RpMeanShiftVariableState>;
      if (!isCount(c) || !isFiniteNumber(s)) return accumulator;
      const i = accumulator.#names.indexOf(name);
      if (i < 0) continue;
      count[i] = c;
      sum[i] = s;
    }
    for (let i = 0; i < count.length; i++) {
      accumulator.#count[i] = count[i]!;
      accumulator.#sum[i] = sum[i]!;
    }
    return accumulator;
  }
}
