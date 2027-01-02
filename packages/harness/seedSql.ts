/**
 * Writes the D1 seed `.sql` files. Node only, split from `stateSnapshot.ts` so the row format stays
 * browser safe. Never re-export this from `stateSnapshot.ts`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { StateRow } from "../wire/stateSnapshot.js";
import { isReservedEventCursorKey, stateBaselineEventKey } from "../wire/stateBaseline.js";

/** `state_json` is arbitrary JSON text, so every string field is escaped. */
function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''");
}

const INSERT_COLUMNS = "(algorithm_id, algorithm_version, scope_kind, scope_key, state_json, generation, computed_at)";

function sqlRowTuple(row: StateRow): string {
  return (
    `('${escapeSqlString(row.algorithmId)}', '${escapeSqlString(row.algorithmVersion)}', ` +
    `'${escapeSqlString(row.scopeKind)}', '${escapeSqlString(row.scopeKey)}', ` +
    `'${escapeSqlString(row.stateJson)}', '${escapeSqlString(row.generation)}', '${escapeSqlString(row.computedAt)}')`
  );
}

/**
 * D1 caps a statement at 100,000 bytes and `wrangler d1 execute --file` fails the whole import past
 * it. 90,000 leaves headroom for the `INSERT` prefix.
 */
export const DEFAULT_MAX_STATEMENT_LENGTH = 90_000;

const D1_STATEMENT_LIMIT = 100_000;
/** Cap on value tuples per `INSERT`. */
const DEFAULT_MAX_ROWS_PER_INSERT = 500;

/**
 * One row's tuple exceeds `maxStatementLength`, which batching cannot fix. Per key data is sitting in
 * an aggregate row and belongs in team rows.
 */
export class SeedRowTooLargeError extends Error {
  constructor(
    readonly algorithmId: string,
    readonly scopeKind: string,
    readonly scopeKey: string,
    readonly tupleLength: number,
    readonly maxStatementLength: number
  ) {
    super(
      `emitSeedSql: algorithm "${algorithmId}" row (scopeKind="${scopeKind}", scopeKey="${scopeKey}") is ${tupleLength} bytes as a single ` +
        `INSERT tuple, over the ${maxStatementLength}-byte per-statement budget (D1's hard limit is ${D1_STATEMENT_LIMIT}). ` +
        `A single row cannot be split across statements, so this cannot be fixed by batching — it means per-key data is being ` +
        `stored in a row meant for aggregates. Move it into scopeKind:"team" rows.`
    );
    this.name = "SeedRowTooLargeError";
  }
}

export interface EmitSeedSqlOptions {
  /** Its rows are deleted first: a rebaseline overwrites rather than merges. */
  readonly algorithmId: string;
  readonly out: string;
  readonly maxRowsPerInsert?: number;
  readonly maxStatementLength?: number;
}

/**
 * Writes a per algorithm `DELETE`, then batched `INSERT`s. One final file write, so an interrupted
 * emit leaves no half file.
 */
export function emitSeedSql(rows: readonly StateRow[], options: EmitSeedSqlOptions): void {
  const { algorithmId, out } = options;
  const maxRowsPerInsert = options.maxRowsPerInsert ?? DEFAULT_MAX_ROWS_PER_INSERT;
  const maxStatementLength = options.maxStatementLength ?? DEFAULT_MAX_STATEMENT_LENGTH;

  const statements: string[] = [`DELETE FROM algorithm_state WHERE algorithm_id = '${escapeSqlString(algorithmId)}';`];

  let currentTuples: string[] = [];
  let currentLength = 0;

  const flush = (): void => {
    if (currentTuples.length === 0) return;
    statements.push(`INSERT INTO algorithm_state ${INSERT_COLUMNS} VALUES ${currentTuples.join(",")};`);
    currentTuples = [];
    currentLength = 0;
  };

  for (const row of rows) {
    const tuple = sqlRowTuple(row);
    // Fail before batching: a tuple over the budget on its own can never fit.
    if (tuple.length + 1 > maxStatementLength) {
      throw new SeedRowTooLargeError(algorithmId, row.scopeKind, row.scopeKey, tuple.length, maxStatementLength);
    }
    const wouldExceedLength = currentTuples.length > 0 && currentLength + tuple.length + 1 > maxStatementLength;
    const wouldExceedCount = currentTuples.length >= maxRowsPerInsert;
    if (wouldExceedLength || wouldExceedCount) flush();
    currentTuples.push(tuple);
    currentLength += tuple.length + 1;
  }
  flush();

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${statements.join("\n")}\n`, "utf8");
}

// The fourth seed file: event cursor rows and state baseline markers. Applied last.

export interface CursorSeedEntry {
  readonly eventKey: string;
  /** Last match key folded for this event, or `null` for a probe only window with no matches. */
  readonly lastFoldedMatchKey: string | null;
}

export interface EmitCursorSeedSqlOptions {
  /** Written onto every marker row and used by its `WHERE EXISTS` guard. */
  readonly generation: string;
  /** Timestamp for every cursor and marker row. */
  readonly computedAt: string;
  /** Algorithms this run emitted a state file for; each gets a marker row. */
  readonly algorithmIds: readonly string[];
  readonly cursors: readonly CursorSeedEntry[];
  readonly out: string;
}

/** A cursor event key collided with a reserved `event_cursor` key (see `stateBaseline.ts`). */
export class ReservedEventCursorKeyError extends Error {
  constructor(readonly eventKey: string) {
    super(
      `emitCursorSeedSql: cursor event key "${eventKey}" collides with a reserved event_cursor key ` +
        `(the tick-meta sentinel or the state-baseline marker prefix, see packages/wire/stateBaseline.ts) — ` +
        `refusing to emit a row that would clobber scheduler bookkeeping.`
    );
    this.name = "ReservedEventCursorKeyError";
  }
}

/**
 * Writes the fourth seed file: one upsert per cursor, with `tba_etag` reset so the next tick polls
 * TBA from scratch, then a guarded state baseline marker per algorithm. A marker only lands when that
 * algorithm's state rows at `generation` exist, so applying this file early leaves folding refused
 * until it is re-applied.
 *
 * Throws `ReservedEventCursorKeyError` before writing anything.
 */
export function emitCursorSeedSql(options: EmitCursorSeedSqlOptions): void {
  const { generation, computedAt, algorithmIds, cursors, out } = options;

  for (const cursor of cursors) {
    if (isReservedEventCursorKey(cursor.eventKey)) throw new ReservedEventCursorKeyError(cursor.eventKey);
  }

  const lines: string[] = [
    "-- Generated by packages/harness/publish.ts (emitCursorSeedSql).",
    "-- APPLY THIS FILE LAST, after every seed-<id>.sql in this run.",
    "--",
    "-- The cursor rows below and the permission to fold (the state-baseline marker",
    "-- rows that follow them) land together in this one file on purpose: applying",
    "-- cursors before state would let the very next tick fold against the PREVIOUS",
    "-- generation's state using the NEW cursors -- silently reproducing the exact",
    "-- mid-event re-baseline incident this file exists to prevent.",
    "--",
    "-- Applying this file before the seed-<id>.sql files leaves the cursor rows in",
    "-- place but the marker rows absent (each guarded by a WHERE EXISTS against",
    "-- algorithm_state): the tick keeps refusing to fold, and re-running this file",
    "-- after the state seeds lands the markers and clears the refusal.",
    "",
  ];

  for (const cursor of cursors) {
    const lastFolded = cursor.lastFoldedMatchKey === null ? "NULL" : `'${escapeSqlString(cursor.lastFoldedMatchKey)}'`;
    lines.push(
      `INSERT INTO event_cursor (event_key, tba_etag, last_folded_match_key, last_polled_at, last_advanced_at) ` +
        `VALUES ('${escapeSqlString(cursor.eventKey)}', NULL, ${lastFolded}, '${escapeSqlString(computedAt)}', '${escapeSqlString(computedAt)}') ` +
        `ON CONFLICT(event_key) DO UPDATE SET tba_etag = excluded.tba_etag, last_folded_match_key = excluded.last_folded_match_key, ` +
        `last_polled_at = excluded.last_polled_at, last_advanced_at = excluded.last_advanced_at;`
    );
  }

  for (const algorithmId of algorithmIds) {
    const markerKey = stateBaselineEventKey(algorithmId);
    lines.push(
      `INSERT INTO event_cursor (event_key, tba_etag, last_folded_match_key, last_polled_at, last_advanced_at) ` +
        `SELECT '${escapeSqlString(markerKey)}', NULL, '${escapeSqlString(generation)}', '${escapeSqlString(computedAt)}', '${escapeSqlString(computedAt)}' ` +
        `WHERE EXISTS (SELECT 1 FROM algorithm_state WHERE algorithm_id = '${escapeSqlString(algorithmId)}' AND generation = '${escapeSqlString(generation)}') ` +
        `ON CONFLICT(event_key) DO UPDATE SET tba_etag = excluded.tba_etag, last_folded_match_key = excluded.last_folded_match_key, ` +
        `last_polled_at = excluded.last_polled_at, last_advanced_at = excluded.last_advanced_at;`
    );
  }

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${lines.join("\n")}\n`, "utf8");
}

/** `writeSeedCommandsFile`'s inputs. */
export interface WriteSeedCommandsFileOptions {
  /** The D1 database name in `apps/worker/wrangler.toml`. */
  readonly databaseName: string;
  /** In apply order; the cursors file must be last. */
  readonly seedFiles: readonly string[];
  readonly out: string;
}

/**
 * Writes `SEED-COMMANDS.txt`, the ordered `wrangler d1 execute` lines for one run. `--env-file` lets
 * wrangler read the credential, so nothing from `.env` is read here. It lives in this module so every
 * seed file write sits behind the module `publish.test.ts` mocks.
 */
export function writeSeedCommandsFile(options: WriteSeedCommandsFileOptions): void {
  const { databaseName, seedFiles, out } = options;
  const lines: string[] = [
    "# Applying these files out of order suspends folding rather than corrupting state.",
    '# See docs/worker-operations.md\'s "Rebaseline / republish" section.',
    ...seedFiles.map((file) => `npx wrangler d1 execute ${databaseName} --remote --env-file .env --file ${file}`),
  ];
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${lines.join("\n")}\n`, "utf8");
}
