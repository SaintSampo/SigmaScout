/**
 * Late score breakdown backfill. TBA can post a score before its `score_breakdown`, and the tick
 * folds a match once, so such a row kept `null` ranking points. On every 200 this finds published
 * played rows with a gap, normalizes only those matches and fills them in. Algorithm state is not
 * re-folded. It only fills `null` or absent fields, never changes a number, and a throw costs the
 * backfill alone. The I/O is in `scheduled.ts`.
 */
import { isPlayed, normalizeMatch } from "../../../packages/ingest/normalize.js";
import type { TbaMatch } from "../../../packages/ingest/schemas.js";
import { actualBonusFlagsForMatch, type ActualBonusFlags } from "../../../packages/harness/publishedRows.js";
import { RP_RULE_MODULES } from "../../../packages/core/rankingPoints/rules.js";
import { isBonusRpCompLevel } from "../../../packages/core/rankingPoints/constants.js";
import type { CompLevel } from "../../../packages/core/algorithms/types.js";

/** The fields the backfill reads or writes on a published played row. */
export interface BreakdownPatchableRow {
  readonly matchKey: string;
  readonly compLevel: CompLevel;
  readonly redTeams: readonly string[];
  readonly blueTeams: readonly string[];
  readonly actualWinner?: unknown;
  readonly actualRedRp?: number | null;
  readonly actualBlueRp?: number | null;
  readonly actualRedBonusRp?: readonly boolean[] | null;
  readonly actualBlueBonusRp?: readonly boolean[] | null;
}

/** What one raw match can now supply to a row published without it. */
export interface LateBreakdownFacts {
  readonly actualRedRp: number | null;
  readonly actualBlueRp: number | null;
  /** `undefined`: the field does not belong on this row. `null`: still not derivable. */
  readonly actualBonusFlags: ActualBonusFlags | null | undefined;
}

/** A played row has a gap when a fact TBA may still supply is `null` or absent. */
export function rowHasBreakdownGap(row: BreakdownPatchableRow): boolean {
  if (row.actualWinner === undefined) return false;
  if (row.actualRedRp == null || row.actualBlueRp == null) return true;
  return isBonusRpCompLevel(row.compLevel) && (row.actualRedBonusRp == null || row.actualBlueBonusRp == null);
}

/**
 * Facts for the keys whose raw match is played and has a breakdown. An `eventType` of `-1` makes the
 * bonus flags `null`, never a guess.
 */
export function lateBreakdownFactsFor(
  rawMatches: readonly TbaMatch[],
  matchKeys: Iterable<string>,
  season: number,
  eventType: number,
  eventStartDateIso: string
): Map<string, LateBreakdownFacts> {
  const rawByKey = new Map(rawMatches.map((m) => [m.key, m]));
  const ruleModule = RP_RULE_MODULES[season];
  const facts = new Map<string, LateBreakdownFacts>();
  for (const matchKey of matchKeys) {
    const raw = rawByKey.get(matchKey);
    if (raw === undefined || !isPlayed(raw) || raw.score_breakdown == null) continue;
    const normalized = normalizeMatch(raw, eventStartDateIso);
    facts.set(matchKey, {
      actualRedRp: normalized.redRpEarned,
      actualBlueRp: normalized.blueRpEarned,
      actualBonusFlags: actualBonusFlagsForMatch(
        { compLevel: normalized.compLevel, eventType, hasScoreBreakdown: normalized.hasScoreBreakdown, scoreBreakdownRaw: normalized.scoreBreakdownRaw },
        ruleModule
      ),
    });
  }
  return facts;
}

export interface LateBreakdownPatch<Row extends BreakdownPatchableRow> {
  /** The same array reference when nothing changed. */
  readonly rows: readonly Row[];
  /** Changed rows' keys, in row order. */
  readonly patchedKeys: readonly string[];
}

/**
 * Fills `null` or absent actuals from `facts`. Never touches a set value. Bonus arrays are written
 * only on competition levels that have bonuses.
 */
export function patchRowsWithLateBreakdowns<Row extends BreakdownPatchableRow>(
  rows: readonly Row[],
  facts: ReadonlyMap<string, LateBreakdownFacts>
): LateBreakdownPatch<Row> {
  let out: Row[] | undefined;
  const patchedKeys: string[] = [];
  rows.forEach((row, index) => {
    if (!rowHasBreakdownGap(row)) return;
    const fact = facts.get(row.matchKey);
    if (fact === undefined) return;
    const next: Record<string, unknown> = {};
    if (row.actualRedRp == null && typeof fact.actualRedRp === "number") next["actualRedRp"] = fact.actualRedRp;
    if (row.actualBlueRp == null && typeof fact.actualBlueRp === "number") next["actualBlueRp"] = fact.actualBlueRp;
    if (isBonusRpCompLevel(row.compLevel) && fact.actualBonusFlags != null && (row.actualRedBonusRp == null || row.actualBlueBonusRp == null)) {
      if (row.actualRedBonusRp == null) next["actualRedBonusRp"] = [...fact.actualBonusFlags.red];
      if (row.actualBlueBonusRp == null) next["actualBlueBonusRp"] = [...fact.actualBonusFlags.blue];
    }
    if (Object.keys(next).length === 0) return;
    if (out === undefined) out = [...rows];
    out[index] = { ...row, ...next } as Row;
    patchedKeys.push(row.matchKey);
  });
  return out === undefined ? { rows, patchedKeys } : { rows: out, patchedKeys };
}
