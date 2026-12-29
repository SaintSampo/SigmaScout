/**
 * Stops `predict()` from seeing a match result, at runtime, so a cast cannot bypass it. Reading an
 * outcome key throws; listing keys leaves outcome keys out. The listing filter is only legal while
 * `MatchResult` objects are plain and never frozen or sealed.
 *
 * Imports only types, so the Worker can use it without bundling the SQLite layer.
 */
import type { MatchResult, UpcomingMatch } from "./types.js";

/** On `MatchResult` but not `UpcomingMatch`: `predict()` must never see these. */
export const OUTCOME_KEYS = new Set<string>([
  "winner",
  "redScore",
  "blueScore",
  "redRpEarned",
  "blueRpEarned",
  "redDqs",
  "blueDqs",
  "hasScoreBreakdown",
  "scoreBreakdownRaw",
]);

/** Shared by both traps so the message cannot differ. */
export function denyOutcomeKey(target: MatchResult, prop: string): never {
  throw new Error(
    `Outcome leakage: attempted to read "${prop}" on match ${target.matchKey} before predict() completed`
  );
}

export function toLeakProofUpcoming(result: MatchResult): UpcomingMatch {
  return new Proxy(result, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && OUTCOME_KEYS.has(prop)) {
        denyOutcomeKey(target, prop);
      }
      return Reflect.get(target, prop, receiver);
    },
    getOwnPropertyDescriptor(target, prop) {
      if (typeof prop === "string" && OUTCOME_KEYS.has(prop)) {
        denyOutcomeKey(target, prop);
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    // Filter instead of throwing: throwing would break spread, logging and `JSON.stringify`.
    ownKeys(target) {
      return Reflect.ownKeys(target).filter((key) => !(typeof key === "string" && OUTCOME_KEYS.has(key)));
    },
  }) as UpcomingMatch;
}
