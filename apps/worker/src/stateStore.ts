/**
 * D1 reads and writes of algorithm state and the per event cron cursor. Column
 * names and keys must match `apps/worker/migrations`.
 *
 * A D1 `batch()` is one transaction: if any statement fails, none apply.
 * Never add a second deserializer here; use `stateSnapshot.ts`.
 */
import type { StateRow, StateRowScopeKind } from "../../../packages/harness/stateSnapshot.js";

export type { StateRow, StateRowScopeKind } from "../../../packages/harness/stateSnapshot.js";

/** SQLite's bound parameter limit on scope keys per read, summed over selections. Use `readScopedStateChunked` past it. */
export const MAX_SCOPE_KEYS_PER_READ = 100;

interface AlgorithmStateRow {
  readonly scope_kind: string;
  readonly scope_key: string;
  readonly algorithm_version: string;
  readonly state_json: string;
  readonly generation: string;
  readonly computed_at: string;
}

const ALGORITHM_STATE_SELECT_COLUMNS = "scope_kind, scope_key, algorithm_version, state_json, generation, computed_at";

/** Name every scope kind in one request; a second read costs a second subrequest. */
export interface ScopeSelection {
  readonly scopeKind: StateRowScopeKind;
  readonly scopeKeys: readonly string[];
}

/**
 * Rows matching any selection, plus the algorithm's league row, in one
 * statement. An algorithm with no rows returns `[]`, never throws.
 */
export async function readScopedState(db: D1Database, algorithmId: string, selections: readonly ScopeSelection[]): Promise<StateRow[]> {
  const totalKeys = selections.reduce((sum, s) => sum + s.scopeKeys.length, 0);
  if (totalKeys > MAX_SCOPE_KEYS_PER_READ) {
    throw new Error(
      `readScopedState: ${totalKeys} scope keys across ${selections.length} selection(s) exceeds MAX_SCOPE_KEYS_PER_READ ` +
        `(${MAX_SCOPE_KEYS_PER_READ}) — a single tick should never touch this many; this is a named error rather than an ` +
        `opaque driver failure`
    );
  }

  const nonEmptySelections = selections.filter((s) => s.scopeKeys.length > 0);
  const groups = nonEmptySelections.map((s) => `(scope_kind = ? AND scope_key IN (${s.scopeKeys.map(() => "?").join(",")}))`);
  const whereTail = groups.length > 0 ? `(${groups.join(" OR ")}) OR scope_kind = 'league'` : `scope_kind = 'league'`;
  // Keep the parentheses around `whereTail`. AND binds tighter than OR, so
  // without them the league row is not limited to this algorithm, and a new
  // algorithm could load another's league row. Tested in `readScopedStateSql.test.ts`.
  const sql = `SELECT ${ALGORITHM_STATE_SELECT_COLUMNS} FROM algorithm_state WHERE algorithm_id = ? AND (${whereTail})`;
  const bindArgs: (string | number)[] = [algorithmId];
  for (const selection of nonEmptySelections) {
    bindArgs.push(selection.scopeKind, ...selection.scopeKeys);
  }

  const { results } = await db
    .prepare(sql)
    .bind(...bindArgs)
    .all<AlgorithmStateRow>();

  return results.map((row) => ({
    algorithmId,
    algorithmVersion: row.algorithm_version,
    scopeKind: row.scope_kind as StateRowScopeKind,
    scopeKey: row.scope_key,
    stateJson: row.state_json,
    generation: row.generation,
    computedAt: row.computed_at,
  }));
}

/** `readScopedState` for any number of keys. Rows are deduplicated because every chunk returns the league row. */
export async function readScopedStateChunked(db: D1Database, algorithmId: string, selections: readonly ScopeSelection[]): Promise<StateRow[]> {
  const pairs = selections.flatMap((s) => s.scopeKeys.map((scopeKey) => ({ scopeKind: s.scopeKind, scopeKey })));
  if (pairs.length <= MAX_SCOPE_KEYS_PER_READ) return readScopedState(db, algorithmId, selections);

  const byIdentity = new Map<string, StateRow>();
  for (let i = 0; i < pairs.length; i += MAX_SCOPE_KEYS_PER_READ) {
    const grouped = new Map<StateRowScopeKind, string[]>();
    for (const pair of pairs.slice(i, i + MAX_SCOPE_KEYS_PER_READ)) {
      const keys = grouped.get(pair.scopeKind) ?? [];
      keys.push(pair.scopeKey);
      grouped.set(pair.scopeKind, keys);
    }
    const rows = await readScopedState(
      db,
      algorithmId,
      [...grouped].map(([scopeKind, scopeKeys]) => ({ scopeKind, scopeKeys }))
    );
    for (const row of rows) {
      const identity = `${row.scopeKind}::${row.scopeKey}`;
      if (!byIdentity.has(identity)) byIdentity.set(identity, row);
    }
  }
  return [...byIdentity.values()];
}

/** How many statements (and so how many subrequests) `readScopedStateChunked` will spend on `selections`. */
export function scopedStateReadStatements(selections: readonly ScopeSelection[]): number {
  const totalKeys = selections.reduce((sum, s) => sum + s.scopeKeys.length, 0);
  return Math.max(1, Math.ceil(totalKeys / MAX_SCOPE_KEYS_PER_READ));
}

const ALGORITHM_STATE_UPSERT_SQL = `INSERT INTO algorithm_state (algorithm_id, algorithm_version, scope_kind, scope_key, state_json, generation, computed_at)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(algorithm_id, scope_kind, scope_key) DO UPDATE SET
  algorithm_version = excluded.algorithm_version,
  state_json = excluded.state_json,
  generation = excluded.generation,
  computed_at = excluded.computed_at`;

/**
 * Writes all rows in one transaction. Filter through `selectChangedRows` first,
 * so re-advancing an event over the same matches writes nothing.
 */
export async function writeScopedState(db: D1Database, rows: readonly StateRow[]): Promise<void> {
  if (rows.length === 0) return;
  const statements = rows.map((row) =>
    db
      .prepare(ALGORITHM_STATE_UPSERT_SQL)
      .bind(row.algorithmId, row.algorithmVersion, row.scopeKind, row.scopeKey, row.stateJson, row.generation, row.computedAt)
  );
  await db.batch(statements);
}

function rowIdentity(row: Pick<StateRow, "algorithmId" | "scopeKind" | "scopeKey">): string {
  return `${row.algorithmId}::${row.scopeKind}::${row.scopeKey}`;
}

/**
 * Drops rows whose `stateJson` is unchanged, so repeating a fold is a true no-op
 * at the write layer. Depends on the serializer being key sorted and stable.
 */
export function selectChangedRows(priorRows: readonly StateRow[], candidateRows: readonly StateRow[]): StateRow[] {
  const priorStateJsonByIdentity = new Map(priorRows.map((row) => [rowIdentity(row), row.stateJson]));
  return candidateRows.filter((row) => priorStateJsonByIdentity.get(rowIdentity(row)) !== row.stateJson);
}

export interface EventCursor {
  readonly eventKey: string;
  readonly tbaEtag: string | null;
  readonly lastFoldedMatchKey: string | null;
  readonly lastPolledAt: string | null;
  readonly lastAdvancedAt: string | null;
  /** Required, not optional, so no write path silently blanks the column. */
  readonly rosterEtag: string | null;
}

interface EventCursorRow {
  readonly event_key: string;
  readonly tba_etag: string | null;
  readonly last_folded_match_key: string | null;
  readonly last_polled_at: string | null;
  readonly last_advanced_at: string | null;
  readonly roster_etag: string | null;
}

/** `undefined` for an event never polled. */
export async function readEventCursor(db: D1Database, eventKey: string): Promise<EventCursor | undefined> {
  const row = await db
    .prepare(`SELECT event_key, tba_etag, last_folded_match_key, last_polled_at, last_advanced_at, roster_etag FROM event_cursor WHERE event_key = ?`)
    .bind(eventKey)
    .first<EventCursorRow>();
  if (row === null) return undefined;
  return {
    eventKey: row.event_key,
    tbaEtag: row.tba_etag,
    lastFoldedMatchKey: row.last_folded_match_key,
    lastPolledAt: row.last_polled_at,
    lastAdvancedAt: row.last_advanced_at,
    rosterEtag: row.roster_etag ?? null,
  };
}

/** Many cursors in one subrequest. */
export async function readEventCursors(db: D1Database, eventKeys: readonly string[]): Promise<Map<string, EventCursor>> {
  const result = new Map<string, EventCursor>();
  if (eventKeys.length === 0) return result;

  const placeholders = eventKeys.map(() => "?").join(",");
  const { results } = await db
    .prepare(`SELECT event_key, tba_etag, last_folded_match_key, last_polled_at, last_advanced_at, roster_etag FROM event_cursor WHERE event_key IN (${placeholders})`)
    .bind(...eventKeys)
    .all<EventCursorRow>();

  for (const row of results) {
    result.set(row.event_key, {
      eventKey: row.event_key,
      tbaEtag: row.tba_etag,
      lastFoldedMatchKey: row.last_folded_match_key,
      lastPolledAt: row.last_polled_at,
      lastAdvancedAt: row.last_advanced_at,
      rosterEtag: row.roster_etag ?? null,
    });
  }
  return result;
}

/** UPSERTs every column, `roster_etag` included, so a read then write cannot blank it. */
export async function writeEventCursor(db: D1Database, cursor: EventCursor): Promise<void> {
  await db
    .prepare(
      `INSERT INTO event_cursor (event_key, tba_etag, last_folded_match_key, last_polled_at, last_advanced_at, roster_etag)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(event_key) DO UPDATE SET
         tba_etag = excluded.tba_etag,
         last_folded_match_key = excluded.last_folded_match_key,
         last_polled_at = excluded.last_polled_at,
         last_advanced_at = excluded.last_advanced_at,
         roster_etag = excluded.roster_etag`
    )
    .bind(cursor.eventKey, cursor.tbaEtag, cursor.lastFoldedMatchKey, cursor.lastPolledAt, cursor.lastAdvancedAt, cursor.rosterEtag)
    .run();
}

/**
 * Writes only `roster_etag` and `last_polled_at`. Do not use `writeEventCursor`
 * for this: the roster pass holds an old cursor, and writing it back could roll
 * `last_folded_match_key` back and fold matches twice.
 */
export async function writeEventRosterEtag(db: D1Database, eventKey: string, rosterEtag: string | null, nowIso: string): Promise<void> {
  const updateResult = await db
    .prepare(`UPDATE event_cursor SET roster_etag = ?, last_polled_at = ? WHERE event_key = ?`)
    .bind(rosterEtag, nowIso, eventKey)
    .run();
  if (((updateResult as { meta?: { changes?: number } })?.meta?.changes ?? 0) > 0) return;

  await db
    .prepare(
      `INSERT INTO event_cursor (event_key, tba_etag, last_folded_match_key, last_polled_at, last_advanced_at, roster_etag)
       SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM event_cursor WHERE event_key = ?)`
    )
    .bind(eventKey, null, null, nowIso, null, rosterEtag, eventKey)
    .run();
}

/**
 * Whether a match is at or before the cursor in the event's own order (never by
 * time, which can tie). Throws for a `matchKey` not in the list.
 */
export function hasAlreadyFolded(
  cursor: Pick<EventCursor, "lastFoldedMatchKey">,
  matchKey: string,
  orderedMatchKeys: readonly string[]
): boolean {
  // A null cursor returns before the presence check; callers rely on not throwing.
  if (cursor.lastFoldedMatchKey === null) return false;

  const matchIndex = orderedMatchKeys.indexOf(matchKey);
  if (matchIndex === -1) {
    throw new Error(`hasAlreadyFolded: matchKey "${matchKey}" is not present in the event's own ordered match list`);
  }

  return matchIndex <= foldedCutoffIndex(cursor, orderedMatchKeys);
}

/**
 * The cursor's index in this tick's order. `-1` when nothing is folded, or when
 * the anchor is missing from the list: this tick's list wins over old bookkeeping.
 */
export function foldedCutoffIndex(cursor: Pick<EventCursor, "lastFoldedMatchKey">, orderedMatchKeys: readonly string[]): number {
  if (cursor.lastFoldedMatchKey === null) return -1;
  return orderedMatchKeys.indexOf(cursor.lastFoldedMatchKey);
}
