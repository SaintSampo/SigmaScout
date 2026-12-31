/**
 * The one in-memory D1 the Worker tests share: enough of prepare, bind, all,
 * first, run and batch for the SQL `stateStore.ts`, `eventLease.ts` and
 * `ingestLog.ts` issue, routed by matching on the SQL text.
 */
import { PUBLISHED_ALGORITHM_IDS } from "../../../../packages/harness/publishedAlgorithms.js";
import { stateBaselineEventKey } from "../../../../packages/harness/stateBaseline.js";
import { EventLeaseFakeStore, isEventLeaseSql } from "./eventLeaseFake.js";
import { IngestLogFakeStore, isIngestLogSql } from "./ingestLogFake.js";

export interface FakeAlgorithmStateRow {
  algorithm_id: string;
  algorithm_version: string;
  scope_kind: string;
  scope_key: string;
  state_json: string;
  generation: string;
  computed_at: string;
}

export interface FakeEventCursorRow {
  event_key: string;
  tba_etag: string | null;
  last_folded_match_key: string | null;
  last_polled_at: string | null;
  last_advanced_at: string | null;
  roster_etag?: string | null;
}

export type SharedLogEntry = { readonly type: "d1-batch" } | { readonly type: "r2-put"; readonly key: string };

export interface FakeD1Options {
  /**
   * Algorithm ids to seed a state-baseline marker for, at generation "gen-1".
   * A tick suspends folding for an algorithm with no marker, so the default
   * seeds every published id. Pass `[]` for an unseeded database.
   */
  readonly seedMarkers?: readonly string[];
  /** A log shared with a `FakeR2Bucket`, to assert the order of D1 batches and R2 puts. */
  readonly sharedLog?: SharedLogEntry[];
}

type WriteResult = { success: true; meta: { changes: number } };

export class FakePreparedStatement {
  boundArgs: readonly unknown[] = [];
  constructor(
    readonly sql: string,
    private readonly db: FakeD1Database
  ) {}
  bind(...args: unknown[]): FakePreparedStatement {
    const bound = new FakePreparedStatement(this.sql, this.db);
    bound.boundArgs = args;
    return bound;
  }
  async all<T = unknown>(): Promise<{ results: T[] }> {
    this.db.callCount++;
    this.db.allCallCount++;
    return { results: this.db.executeSelect(this.sql, this.boundArgs) as T[] };
  }
  async first<T = unknown>(): Promise<T | null> {
    this.db.callCount++;
    this.db.firstCallCount++;
    const results = this.db.executeSelect(this.sql, this.boundArgs) as T[];
    return results.length > 0 ? results[0]! : null;
  }
  async run(): Promise<WriteResult> {
    this.db.callCount++;
    this.db.runCallCount++;
    return { success: true, meta: { changes: this.db.executeWrite(this.sql, this.boundArgs) } };
  }
}

export class FakeD1Database {
  algorithmState = new Map<string, FakeAlgorithmStateRow>();
  eventCursors = new Map<string, FakeEventCursorRow>();
  readonly ingestLog = new IngestLogFakeStore();
  readonly eventLease = new EventLeaseFakeStore();

  /** Every D1 call: one per statement run and one per batch, lease batches included. */
  callCount = 0;
  /** Batches other than the event lease's own. */
  batchCallCount = 0;
  prepareCallCount = 0;
  allCallCount = 0;
  firstCallCount = 0;
  runCallCount = 0;
  selectCallCount = 0;
  /** In order: "d1-batch" for each batch, and the SQL text of every write. */
  statements: string[] = [];
  /** The keys of every `event_cursor` SELECT, in order. */
  cursorSelects: string[][] = [];

  /** The next batch rejects with this error and applies nothing. */
  rejectNextBatchWith: Error | null = null;
  /** A whole row cursor UPSERT for a key with this prefix rejects. */
  rejectCursorWritesForKeyPrefix: string | null = null;
  /** An `event_cursor` SELECT naming a key with this prefix rejects. */
  rejectCursorReadsForKeyPrefix: string | null = null;

  readonly #sharedLog: SharedLogEntry[];

  constructor(options: FakeD1Options = {}) {
    this.#sharedLog = options.sharedLog ?? [];
    for (const id of options.seedMarkers ?? PUBLISHED_ALGORITHM_IDS) {
      const eventKey = stateBaselineEventKey(id);
      this.eventCursors.set(eventKey, { event_key: eventKey, tba_etag: null, last_folded_match_key: "gen-1", last_polled_at: null, last_advanced_at: null });
    }
  }

  prepare(sql: string): FakePreparedStatement {
    this.prepareCallCount++;
    return new FakePreparedStatement(sql, this);
  }

  async batch(statements: readonly FakePreparedStatement[]): Promise<WriteResult[]> {
    this.callCount++;
    // The lease first: a lease batch must never consume a rejection meant for the fold's state writes.
    if (statements.length > 0 && statements.every((stmt) => isEventLeaseSql(stmt.sql))) {
      return statements.map((stmt) => ({ success: true as const, meta: { changes: this.eventLease.apply(stmt.sql, stmt.boundArgs) } }));
    }
    this.batchCallCount++;
    if (this.rejectNextBatchWith) {
      const err = this.rejectNextBatchWith;
      this.rejectNextBatchWith = null;
      throw err;
    }
    this.statements.push("d1-batch");
    const results = statements.map((stmt) => ({ success: true as const, meta: { changes: this.executeWrite(stmt.sql, stmt.boundArgs) } }));
    this.#sharedLog.push({ type: "d1-batch" });
    return results;
  }

  executeSelect(sql: string, args: readonly unknown[]): unknown[] {
    this.selectCallCount++;
    if (sql.includes("FROM algorithm_state")) {
      const algorithmId = args[0] as string;
      // One query may name several scope kinds. Each `(scope_kind = ? AND scope_key IN (?,?,...))`
      // group carries its own placeholder count, in the order the real query binds its args.
      const groupSizes = [...sql.matchAll(/\(scope_kind = \? AND scope_key IN \(([^)]*)\)\)/g)].map((m) => m[1]!.split(",").filter((s) => s.length > 0).length);
      const rows = [...this.algorithmState.values()].filter((row) => row.algorithm_id === algorithmId);
      if (groupSizes.length === 0) return rows.filter((row) => row.scope_kind === "league");
      let idx = 1;
      const matchers: { scopeKind: string; keySet: Set<string> }[] = [];
      for (const size of groupSizes) {
        const scopeKind = args[idx] as string;
        matchers.push({ scopeKind, keySet: new Set(args.slice(idx + 1, idx + 1 + size) as string[]) });
        idx += 1 + size;
      }
      return rows.filter((row) => row.scope_kind === "league" || matchers.some((m) => m.scopeKind === row.scope_kind && m.keySet.has(row.scope_key)));
    }
    if (sql.includes("FROM event_cursor")) {
      // Every bound argument is an event key: one, or an `IN (...)` list.
      const eventKeys = args as string[];
      this.cursorSelects.push([...eventKeys]);
      const rejectPrefix = this.rejectCursorReadsForKeyPrefix;
      if (rejectPrefix !== null && eventKeys.some((key) => key.startsWith(rejectPrefix))) throw new Error("fake D1 cursor read rejected");
      return eventKeys.map((key) => this.eventCursors.get(key)).filter((row): row is FakeEventCursorRow => row !== undefined);
    }
    throw new Error(`FakeD1Database.executeSelect: unrecognized SQL: ${sql}`);
  }

  executeWrite(sql: string, args: readonly unknown[]): number {
    this.statements.push(sql);
    if (isEventLeaseSql(sql)) return this.eventLease.apply(sql, args);
    if (isIngestLogSql(sql)) return this.ingestLog.apply(sql, args);
    if (sql.includes("INSERT INTO algorithm_state")) {
      const [algorithmId, algorithmVersion, scopeKind, scopeKey, stateJson, generation, computedAt] = args as string[];
      this.algorithmState.set(`${algorithmId}::${scopeKind}::${scopeKey}`, {
        algorithm_id: algorithmId!,
        algorithm_version: algorithmVersion!,
        scope_kind: scopeKind!,
        scope_key: scopeKey!,
        state_json: stateJson!,
        generation: generation!,
        computed_at: computedAt!,
      });
      return 1;
    }
    // The roster UPDATE is checked before the claim below because it also
    // matches `UPDATE event_cursor` + `WHERE event_key`, with a different arity.
    if (sql.includes("SET roster_etag")) {
      const [rosterEtag, lastPolledAt, eventKey] = args as (string | null)[];
      const existing = this.eventCursors.get(eventKey!);
      if (!existing) return 0;
      this.eventCursors.set(eventKey!, { ...existing, roster_etag: rosterEtag ?? null, last_polled_at: lastPolledAt ?? null });
      return 1;
    }
    // The claim's compare and swap: it matches only while the row still holds
    // the last folded match key the caller read. It never names `roster_etag`.
    if (sql.includes("UPDATE event_cursor") && sql.includes("WHERE event_key")) {
      const [tbaEtag, lastFoldedMatchKey, lastPolledAt, lastAdvancedAt, eventKey, expectedPrior] = args as (string | null)[];
      const existing = this.eventCursors.get(eventKey!);
      if (!existing || (existing.last_folded_match_key ?? null) !== (expectedPrior ?? null)) return 0;
      this.eventCursors.set(eventKey!, { ...existing, tba_etag: tbaEtag ?? null, last_folded_match_key: lastFoldedMatchKey ?? null, last_polled_at: lastPolledAt ?? null, last_advanced_at: lastAdvancedAt ?? null });
      return 1;
    }
    if (sql.includes("INSERT INTO event_cursor")) {
      const [eventKey, tbaEtag, lastFoldedMatchKey, lastPolledAt, lastAdvancedAt, rosterEtag] = args as (string | null)[];
      if (sql.includes("WHERE NOT EXISTS")) {
        if (this.eventCursors.has(eventKey!)) return 0;
      } else if (this.rejectCursorWritesForKeyPrefix !== null && eventKey!.startsWith(this.rejectCursorWritesForKeyPrefix)) {
        throw new Error(`fake D1 cursor write rejected for ${eventKey}`);
      }
      this.eventCursors.set(eventKey!, {
        event_key: eventKey!,
        tba_etag: tbaEtag ?? null,
        last_folded_match_key: lastFoldedMatchKey ?? null,
        last_polled_at: lastPolledAt ?? null,
        last_advanced_at: lastAdvancedAt ?? null,
        // Only when the statement binds it, so a row written without a roster etag stays five fields.
        ...(rosterEtag !== undefined ? { roster_etag: rosterEtag } : {}),
      });
      return 1;
    }
    throw new Error(`FakeD1Database.executeWrite: unrecognized SQL: ${sql}`);
  }
}
