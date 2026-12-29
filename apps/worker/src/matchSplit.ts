/**
 * Splits an event's matches on the fold cursor. Only newly folded matches are fully normalized,
 * since `JSON.stringify(score_breakdown)` is expensive and ran on every match every minute.
 *
 * `splitEventMatches` must produce the same output as `splitEventMatchesNormalizeAll`;
 * `test/matchSplit.test.ts` checks it. Order (`compareCorpusMatchOrder`) and the cursor test
 * (`foldedCutoffIndex`) are imported, never copied: the publisher shares them.
 */
import { compareCorpusMatchOrder, matchOrderFacts, normalizeMatch, type CorpusMatch, type MatchOrderFacts } from "../../../packages/ingest/normalize.js";
import type { TbaMatch } from "../../../packages/ingest/schemas.js";
import type { ScheduledMatchFacts } from "./artifactMerge.js";
import { foldedCutoffIndex, hasAlreadyFolded, type EventCursor } from "./stateStore.js";

/** The event's order, what to fold now and what is still to come. */
export interface EventMatchSplit {
  /** Every match in cursor order. */
  readonly orderedMatchKeys: readonly string[];
  /** Played matches after the cursor, fully normalized. */
  readonly newlyFolded: readonly CorpusMatch[];
  /** Every unplayed match, as schedule fields. Never cursor filtered. */
  readonly stillUpcoming: readonly ScheduledMatchFacts[];
}

/** The schedule fields, off the raw TBA match. */
function scheduledFactsFromRaw(facts: MatchOrderFacts, raw: TbaMatch): ScheduledMatchFacts {
  return {
    matchKey: facts.matchKey,
    compLevel: facts.compLevel,
    setNumber: facts.setNumber,
    matchNumber: facts.matchNumber,
    redTeams: raw.alliances.red.team_keys,
    blueTeams: raw.alliances.blue.team_keys,
  };
}

/** The same fields off a normalized row. */
function scheduledFactsFromCorpus(match: CorpusMatch): ScheduledMatchFacts {
  return {
    matchKey: match.matchKey,
    compLevel: match.compLevel,
    setNumber: match.setNumber,
    matchNumber: match.matchNumber,
    redTeams: match.redTeams,
    blueTeams: match.blueTeams,
  };
}

/**
 * The production path: order from cheap facts, then normalize only played matches after the cursor.
 * `played` matches `normalizeMatch(...).winner !== null` (pinned in `normalize.test.ts`).
 */
export function splitEventMatches(
  rawMatches: readonly TbaMatch[],
  eventStartDateIso: string,
  cursor: Pick<EventCursor, "lastFoldedMatchKey">
): EventMatchSplit {
  const entries = rawMatches.map((raw) => ({ facts: matchOrderFacts(raw, eventStartDateIso), raw }));
  entries.sort((a, b) => compareCorpusMatchOrder(a.facts, b.facts));

  const orderedMatchKeys = entries.map((e) => e.facts.matchKey);
  // One anchor lookup per tick.
  const cutoff = foldedCutoffIndex(cursor, orderedMatchKeys);

  const newlyFolded: CorpusMatch[] = [];
  const stillUpcoming: ScheduledMatchFacts[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (!entry.facts.played) {
      // Every unplayed match is republished every tick.
      stillUpcoming.push(scheduledFactsFromRaw(entry.facts, entry.raw));
    } else if (i > cutoff) {
      newlyFolded.push(normalizeMatch(entry.raw, eventStartDateIso));
    }
  }

  return { orderedMatchKeys, newlyFolded, stillUpcoming };
}

/**
 * The reference implementation: normalize everything. No production caller, on purpose. It is what
 * `test/matchSplit.test.ts` checks `splitEventMatches` against, so do not delete it.
 */
export function splitEventMatchesNormalizeAll(
  rawMatches: readonly TbaMatch[],
  eventStartDateIso: string,
  cursor: Pick<EventCursor, "lastFoldedMatchKey">
): EventMatchSplit {
  const normalized = rawMatches.map((m) => normalizeMatch(m, eventStartDateIso));
  const orderedMatches = [...normalized].sort(compareCorpusMatchOrder);
  const orderedMatchKeys = orderedMatches.map((m) => m.matchKey);

  const newlyFolded = orderedMatches.filter((m) => m.winner !== null && !hasAlreadyFolded(cursor, m.matchKey, orderedMatchKeys));
  const stillUpcoming = orderedMatches.filter((m) => m.winner === null).map(scheduledFactsFromCorpus);

  return { orderedMatchKeys, newlyFolded, stillUpcoming };
}
