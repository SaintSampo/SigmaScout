/**
 * Types and constants shared by the season maps and `index.ts`. Season files import from here,
 * never from `index.ts`: that cycle breaks under a real Node ESM loader such as `tsx`.
 */
import { z } from "zod";

/** One alliance's component values by name. All finite: `parse` must throw otherwise. */
export type ParsedComponents = Record<string, number>;

/**
 * One season's component names and parser. `parse` gets the whole raw object, because
 * `foulsCommitted` is read from the other alliance.
 */
export interface SeasonComponentMap {
  readonly components: readonly string[];
  parse(rawBreakdownJson: unknown, side: "red" | "blue"): ParsedComponents;
  /** Raw TBA count fields this season carries but never emits as a component. */
  readonly diagnosticKeys?: readonly string[];
}

/** Points this alliance's fouls gave the opponent, read from the opponent's `foulPoints`. */
export const FOULS_COMMITTED_COMPONENT = "foulsCommitted";

/** TBA's `adjustPoints`, a manual scorekeeper correction. */
export const ADJUST_COMPONENT = "adjust";

/**
 * TBA leaves `adjustPoints` out at some offseason events. Absent means no correction, so it is 0.
 * A present but unreadable value still fails: `default` applies to `undefined` only.
 *
 * Never default any other field. A missing scoring field is a missing observation, and 0 would
 * claim the alliance scored nothing. A test enforces that season files have no other `.default(`.
 */
export const ADJUST_POINTS_SCHEMA = z.number().finite().default(0);

/**
 * Throws on a non-finite value, so NaN or Infinity never enters team state. Needed even after Zod:
 * the fallback split in `fallback.ts` bypasses parsing.
 */
export function assertFiniteComponents(observed: ParsedComponents, context: string): void {
  for (const [name, value] of Object.entries(observed)) {
    if (!Number.isFinite(value)) {
      throw new Error(`non-finite value ${value} for component "${name}" (${context}) — refusing to fold into algorithm state`);
    }
  }
}
