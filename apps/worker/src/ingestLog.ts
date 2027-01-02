/**
 * The tick's ingest log: a buffer filled during the tick and written to D1 in one statement, so a
 * quiet tick costs nothing and a busy one costs one subrequest. The rows are bound as one JSON
 * string because D1 allows only 100 bound parameters.
 *
 * The flush never throws: the log must not affect the tick. Rows hold ids, counts, times and
 * truncated messages only, and the API takes no header, artifact, key or env value.
 *
 * Worker safe: no zod at runtime, no Node built in.
 */
import type { D1Database } from "@cloudflare/workers-types";
import type { LivePhaseFacts } from "./eventPhase.js";
import { logFailure } from "./failureLog.js";

/** Rows older than this are pruned when an event completes. */
export const INGEST_LOG_RETENTION_DAYS = 60;

/** The longest error message a failure row (or the flush warning) carries. */
export const INGEST_LOG_ERROR_MESSAGE_MAX = 300;

export type IngestLogKind = "endpoint" | "match" | "phase" | "failure";

/** Mirrors `ingest_log` (`migrations/0003_ingest_log.sql`), minus the id. */
export interface IngestLogRow {
  readonly eventKey: string;
  readonly tickAt: string;
  readonly kind: IngestLogKind;
  readonly subject: string;
  readonly phase: string | null;
  readonly tbaLastModified: string | null;
  readonly tbaActualTime: number | null;
  readonly tbaPostResultTime: number | null;
  readonly observedAt: string;
  readonly foldedAt: string | null;
  readonly publishedAt: string | null;
  readonly detail: string | null;
}

/** One match's times as TBA states them. */
export interface MatchArrivalFacts {
  readonly matchKey: string;
  readonly actualTime: number | null;
  readonly postResultTime: number | null;
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Read off the unparsed TBA array: `post_result_time` is not in the ingest schema, which is not
 * widened just for a log.
 */
export function matchArrivalFacts(rawMatches: readonly unknown[], matchKeys: ReadonlySet<string>): MatchArrivalFacts[] {
  const facts: MatchArrivalFacts[] = [];
  for (const raw of rawMatches) {
    if (typeof raw !== "object" || raw === null) continue;
    const record = raw as Record<string, unknown>;
    const key = record.key;
    if (typeof key !== "string" || !matchKeys.has(key)) continue;
    facts.push({ matchKey: key, actualTime: finiteNumberOrNull(record.actual_time), postResultTime: finiteNumberOrNull(record.post_result_time) });
  }
  return facts;
}

/** An error's message or a value's string form, truncated. */
function truncatedMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, INGEST_LOG_ERROR_MESSAGE_MAX);
}

/** The accepted shapes of a row's `detail`. */
export type IngestLogDetail = Readonly<Record<string, unknown>> | Error | string;

function serializeDetail(detail: IngestLogDetail | undefined): string | null {
  if (detail === undefined) return null;
  if (detail instanceof Error) return truncatedMessage(detail);
  if (typeof detail === "string") return detail.slice(0, INGEST_LOG_ERROR_MESSAGE_MAX);
  return JSON.stringify(detail);
}

type MutableRow = { -readonly [K in keyof IngestLogRow]: IngestLogRow[K] };

export class IngestLogBuffer {
  readonly #tickAt: string;
  readonly #clock: () => number;
  readonly #rows: MutableRow[] = [];
  readonly #phaseByEvent = new Map<string, string>();

  constructor(tickAt: string, clock: () => number = Date.now) {
    this.#tickAt = tickAt;
    this.#clock = clock;
  }

  #nowIso(): string {
    return new Date(this.#clock()).toISOString();
  }

  /** TBA answered `endpoint` with a changed body. */
  endpointChanged(eventKey: string, endpoint: string, facts: { readonly lastModified?: string | undefined; readonly detail?: IngestLogDetail } = {}): void {
    this.#rows.push({
      eventKey,
      tickAt: this.#tickAt,
      kind: "endpoint",
      subject: endpoint,
      phase: null,
      tbaLastModified: facts.lastModified ?? null,
      tbaActualTime: null,
      tbaPostResultTime: null,
      observedAt: this.#nowIso(),
      foldedAt: null,
      publishedAt: null,
      detail: serializeDetail(facts.detail),
    });
  }

  /** One row per newly folded match, observed when the `matches` endpoint row was. */
  matchesFolded(eventKey: string, facts: readonly MatchArrivalFacts[]): void {
    const endpointRow = this.#rows.find((row) => row.eventKey === eventKey && row.kind === "endpoint" && row.subject === "matches");
    const foldedAt = this.#nowIso();
    const observedAt = endpointRow?.observedAt ?? foldedAt;
    for (const fact of facts) {
      this.#rows.push({
        eventKey,
        tickAt: this.#tickAt,
        kind: "match",
        subject: fact.matchKey,
        phase: null,
        tbaLastModified: null,
        tbaActualTime: fact.actualTime,
        tbaPostResultTime: fact.postResultTime,
        observedAt,
        foldedAt,
        publishedAt: null,
        detail: null,
      });
    }
  }

  /** Stamps the published time on this event's unstamped `matches` rows. */
  eventPublished(eventKey: string): void {
    const publishedAt = this.#nowIso();
    for (const row of this.#rows) {
      if (row.eventKey !== eventKey || row.publishedAt !== null) continue;
      if (row.kind === "match" || (row.kind === "endpoint" && row.subject === "matches")) row.publishedAt = publishedAt;
    }
  }

  /** The same stamp for ONE named endpoint's row. */
  endpointPublished(eventKey: string, endpoint: string): void {
    const publishedAt = this.#nowIso();
    for (const row of this.#rows) {
      if (row.eventKey === eventKey && row.kind === "endpoint" && row.subject === endpoint && row.publishedAt === null) row.publishedAt = publishedAt;
    }
  }

  /** The event moved to another phase. */
  phaseChanged(eventKey: string, from: string, to: string): void {
    this.#rows.push({
      eventKey,
      tickAt: this.#tickAt,
      kind: "phase",
      subject: to,
      phase: to,
      tbaLastModified: null,
      tbaActualTime: null,
      tbaPostResultTime: null,
      observedAt: this.#nowIso(),
      foldedAt: null,
      publishedAt: null,
      detail: JSON.stringify({ from }),
    });
  }

  /** The event's phase, applied to its rows when they are read. */
  setPhase(eventKey: string, phase: string): void {
    this.#phaseByEvent.set(eventKey, phase);
  }

  /** A stage the tick swallowed. `error` is cut to the log's message limit. */
  failure(eventKey: string, stage: string, error: unknown): void {
    this.#rows.push({
      eventKey,
      tickAt: this.#tickAt,
      kind: "failure",
      subject: stage,
      phase: null,
      tbaLastModified: null,
      tbaActualTime: null,
      tbaPostResultTime: null,
      observedAt: this.#nowIso(),
      foldedAt: null,
      publishedAt: null,
      detail: truncatedMessage(error),
    });
  }

  /** Every row, with each event's phase applied where the row does not already carry one. */
  rows(): IngestLogRow[] {
    return this.#rows.map((row) => {
      const phase = row.phase ?? this.#phaseByEvent.get(row.eventKey) ?? null;
      return { ...row, phase };
    });
  }
}

/** One bound JSON parameter carries any number of rows. */
export const INGEST_LOG_INSERT_SQL = `INSERT INTO ingest_log (event_key, tick_at, kind, subject, phase, tba_last_modified, tba_actual_time, tba_post_result_time, observed_at, folded_at, published_at, detail)
SELECT json_extract(value, '$.eventKey'), json_extract(value, '$.tickAt'), json_extract(value, '$.kind'), json_extract(value, '$.subject'), json_extract(value, '$.phase'), json_extract(value, '$.tbaLastModified'), json_extract(value, '$.tbaActualTime'), json_extract(value, '$.tbaPostResultTime'), json_extract(value, '$.observedAt'), json_extract(value, '$.foldedAt'), json_extract(value, '$.publishedAt'), json_extract(value, '$.detail')
FROM json_each(?)`;

/** Deletes rows observed before the bound ISO time. */
export const INGEST_LOG_PRUNE_SQL = `DELETE FROM ingest_log WHERE observed_at < ?`;

/** The per tick context the tick threads through its helpers. */
export interface LiveTickContext {
  readonly ingest: IngestLogBuffer;
  /** Event key to the phase facts from each match list this tick fetched. */
  readonly phaseFacts: Map<string, LivePhaseFacts>;
  /** The id the event leases are held under, set by the core once it holds one. */
  leaseTickId?: string;
}

/** Writes the buffer in one statement. Never throws. Returns the rows written. */
export async function flushIngestLog(db: D1Database, buffer: IngestLogBuffer): Promise<number> {
  const rows = buffer.rows();
  if (rows.length === 0) return 0;
  try {
    await db.prepare(INGEST_LOG_INSERT_SQL).bind(JSON.stringify(rows)).run();
    return rows.length;
  } catch (error) {
    logFailure("ingest-log-flush-failed", { rows: rows.length, error: truncatedMessage(error) });
    return 0;
  }
}
