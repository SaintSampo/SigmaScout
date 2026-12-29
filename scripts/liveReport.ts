/**
 * `pnpm live:report <eventKey>`: what the live tick saw for one event and how
 * late the site was, from the Worker's ingest log in D1 (or `--from-json`).
 *
 * The D1 calls use wrangler `--command` with no env file: that works on the
 * logged in wrangler session and fails with the `.env` token.
 *
 * `buildLiveReport` and `formatLiveReport` are pure.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { EVENT_KEY_PATTERN } from "../packages/core/districts/keys.js";
import type { IngestLogKind, IngestLogRow } from "../apps/worker/src/ingestLog.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const D1_DATABASE = "sigmascout-state";

/** A quiet stretch between `matches` observations longer than this, in an active phase, is a gap. */
const OBSERVATION_GAP_SECONDS = 15 * 60;

/** Phases where matches are being played. */
const ACTIVE_PHASES: ReadonlySet<string> = new Set(["quals-in-progress", "playoffs-in-progress"]);

const KINDS: readonly IngestLogKind[] = ["endpoint", "match", "phase", "failure"];

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A D1 row (snake_case) or report row (camelCase) as an `IngestLogRow`, or `undefined`. */
function normalizeRow(raw: unknown): IngestLogRow | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const pick = (snake: string, camel: string): unknown => (r[snake] !== undefined ? r[snake] : r[camel]);
  const kind = pick("kind", "kind");
  const eventKey = pick("event_key", "eventKey");
  const subject = pick("subject", "subject");
  const observedAt = pick("observed_at", "observedAt");
  if (typeof kind !== "string" || !KINDS.includes(kind as IngestLogKind)) return undefined;
  if (typeof eventKey !== "string" || typeof subject !== "string" || typeof observedAt !== "string") return undefined;
  return {
    eventKey,
    tickAt: textOrNull(pick("tick_at", "tickAt")) ?? observedAt,
    kind: kind as IngestLogKind,
    subject,
    phase: textOrNull(pick("phase", "phase")),
    tbaLastModified: textOrNull(pick("tba_last_modified", "tbaLastModified")),
    tbaActualTime: numberOrNull(pick("tba_actual_time", "tbaActualTime")),
    tbaPostResultTime: numberOrNull(pick("tba_post_result_time", "tbaPostResultTime")),
    observedAt,
    foldedAt: textOrNull(pick("folded_at", "foldedAt")),
    publishedAt: textOrNull(pick("published_at", "publishedAt")),
    detail: textOrNull(pick("detail", "detail")),
  };
}

/**
 * Parses wrangler `--json` stdout, which may have banner text before the array.
 * A plain array of rows is accepted too, for `--from-json`.
 */
export function parseWranglerRows(stdout: string): IngestLogRow[] {
  const start = stdout.indexOf("[");
  if (start < 0) throw new Error("no JSON array in the wrangler output");
  const parsed: unknown = JSON.parse(stdout.slice(start));
  if (!Array.isArray(parsed)) throw new Error("the wrangler output is not a JSON array");
  const first: unknown = parsed[0];
  const results: unknown[] =
    typeof first === "object" && first !== null && Array.isArray((first as { results?: unknown }).results) ? (first as { results: unknown[] }).results : parsed;
  return results.map(normalizeRow).filter((row): row is IngestLogRow => row !== undefined);
}

/** One row, in log order. */
export interface TimelineEntry {
  readonly at: string;
  readonly kind: IngestLogKind;
  readonly subject: string;
  readonly phase: string | null;
}

/** The intervals of one folded match, in seconds. Null when an input is null. */
export interface MatchLatency {
  readonly matchKey: string;
  readonly postToSeenSeconds: number | null;
  readonly seenToFoldedSeconds: number | null;
  readonly foldedToPublishedSeconds: number | null;
  readonly postToPublishedSeconds: number | null;
}

/** The median of an even count is the mean of the two middle values. */
export interface LatencyStats {
  readonly count: number;
  readonly medianSeconds: number | null;
  readonly worstSeconds: number | null;
}

export interface PhaseLatency {
  readonly phase: string;
  readonly stats: LatencyStats;
}

export interface EndpointLag {
  readonly endpoint: string;
  /** How many changed bodies the log recorded for this endpoint. */
  readonly changes: number;
  /** TBA's `Last-Modified` to our observed time, for rows that have one. */
  readonly lag: LatencyStats;
}

export interface ObservationGap {
  readonly fromAt: string;
  readonly toAt: string;
  readonly seconds: number;
  /** The phase of the earlier observation. */
  readonly phase: string;
}

export interface FailureEntry {
  readonly at: string;
  readonly stage: string;
  readonly message: string;
}

export interface PhaseSpan {
  readonly phase: string;
  readonly enteredAt: string;
  /** Until the next phase row, or the last row in the log. */
  readonly seconds: number | null;
}

export interface LiveReport {
  readonly timeline: readonly TimelineEntry[];
  readonly matches: readonly MatchLatency[];
  readonly summary: {
    /** Over matches with TBA's `post_result_time` and a published time. */
    readonly overall: LatencyStats;
    readonly byPhase: readonly PhaseLatency[];
    /** Matches with no `post_result_time`. Never in the post to published figures. */
    readonly noPostTime: {
      readonly count: number;
      /** `actual_time` to published: a different measure, from when the match was played. */
      readonly playedToPublished: LatencyStats;
    };
    /** Times that did not parse and were skipped. */
    readonly unparseable: number;
  };
  readonly endpoints: readonly EndpointLag[];
  readonly gaps: {
    /** Match rows that were folded but never stamped published. */
    readonly foldedButUnpublished: readonly string[];
    /** Matches the last `matches` observation showed played that no match row recorded. */
    readonly neverFolded: number;
    readonly observationGaps: readonly ObservationGap[];
  };
  readonly failures: readonly FailureEntry[];
  readonly phases: readonly PhaseSpan[];
}

function ms(iso: string | null): number | null {
  if (iso === null) return null;
  const value = Date.parse(iso);
  return Number.isNaN(value) ? null : value;
}

function secondsBetween(fromMs: number | null, toMs: number | null): number | null {
  return fromMs === null || toMs === null ? null : Math.round((toMs - fromMs) / 1000);
}

export function latencyStats(values: readonly number[]): LatencyStats {
  if (values.length === 0) return { count: 0, medianSeconds: null, worstSeconds: null };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return { count: sorted.length, medianSeconds: median, worstSeconds: sorted[sorted.length - 1]! };
}

/** The `played` count a `matches` endpoint row's detail carries, or null when absent or unreadable. */
function playedCountOf(detail: string | null): number | null {
  if (detail === null) return null;
  try {
    const parsed: unknown = JSON.parse(detail);
    if (typeof parsed === "object" && parsed !== null) return numberOrNull((parsed as Record<string, unknown>).played);
  } catch {
    // an unreadable detail simply carries no count
  }
  return null;
}

export function buildLiveReport(rows: readonly IngestLogRow[]): LiveReport {
  // Count unparseable times once here. The statistics treat them as absent.
  let unparseable = 0;
  for (const row of rows) {
    for (const value of [row.observedAt, row.foldedAt, row.publishedAt, row.tbaLastModified]) {
      if (value !== null && ms(value) === null) unparseable++;
    }
  }
  const timeMs = ms;

  const timeline: TimelineEntry[] = rows.map((row) => ({ at: row.observedAt, kind: row.kind, subject: row.subject, phase: row.phase }));

  const matchRows = rows.filter((row) => row.kind === "match");
  const matches: MatchLatency[] = [];
  const overallValues: number[] = [];
  const byPhaseValues = new Map<string, number[]>();
  const playedToPublishedValues: number[] = [];
  let noPostCount = 0;
  const foldedButUnpublished: string[] = [];

  for (const row of matchRows) {
    const postMs = row.tbaPostResultTime === null ? null : row.tbaPostResultTime * 1000;
    const seenMs = timeMs(row.observedAt);
    const foldedMs = timeMs(row.foldedAt);
    const publishedMs = timeMs(row.publishedAt);
    matches.push({
      matchKey: row.subject,
      postToSeenSeconds: secondsBetween(postMs, seenMs),
      seenToFoldedSeconds: secondsBetween(seenMs, foldedMs),
      foldedToPublishedSeconds: secondsBetween(foldedMs, publishedMs),
      postToPublishedSeconds: secondsBetween(postMs, publishedMs),
    });

    if (row.publishedAt === null) foldedButUnpublished.push(row.subject);

    if (postMs === null) {
      noPostCount++;
      const playedToPublished = secondsBetween(row.tbaActualTime === null ? null : row.tbaActualTime * 1000, publishedMs);
      if (playedToPublished !== null) playedToPublishedValues.push(playedToPublished);
      continue;
    }
    const postToPublished = secondsBetween(postMs, publishedMs);
    if (postToPublished === null) continue;
    overallValues.push(postToPublished);
    const phase = row.phase ?? "unknown";
    byPhaseValues.set(phase, [...(byPhaseValues.get(phase) ?? []), postToPublished]);
  }

  const byPhase: PhaseLatency[] = [...byPhaseValues].map(([phase, values]) => ({ phase, stats: latencyStats(values) }));

  // Endpoint lag per endpoint, in first seen order.
  const endpointRows = rows.filter((row) => row.kind === "endpoint");
  const endpointOrder: string[] = [];
  for (const row of endpointRows) if (!endpointOrder.includes(row.subject)) endpointOrder.push(row.subject);
  const endpoints: EndpointLag[] = endpointOrder.map((endpoint) => {
    const own = endpointRows.filter((row) => row.subject === endpoint);
    const lags: number[] = [];
    for (const row of own) {
      if (row.tbaLastModified === null) continue;
      const lag = secondsBetween(timeMs(row.tbaLastModified), timeMs(row.observedAt));
      if (lag !== null) lags.push(lag);
    }
    return { endpoint, changes: own.length, lag: latencyStats(lags) };
  });

  const matchesObservations = endpointRows.filter((row) => row.subject === "matches");
  const lastPlayed = matchesObservations.length === 0 ? null : playedCountOf(matchesObservations[matchesObservations.length - 1]!.detail);
  const distinctMatches = new Set(matchRows.map((row) => row.subject)).size;
  const neverFolded = lastPlayed === null ? 0 : Math.max(0, lastPlayed - distinctMatches);

  const observationGaps: ObservationGap[] = [];
  for (let i = 1; i < matchesObservations.length; i++) {
    const earlier = matchesObservations[i - 1]!;
    const later = matchesObservations[i]!;
    const seconds = secondsBetween(timeMs(earlier.observedAt), timeMs(later.observedAt));
    if (seconds !== null && seconds > OBSERVATION_GAP_SECONDS && earlier.phase !== null && ACTIVE_PHASES.has(earlier.phase)) {
      observationGaps.push({ fromAt: earlier.observedAt, toAt: later.observedAt, seconds, phase: earlier.phase });
    }
  }

  const failures: FailureEntry[] = rows.filter((row) => row.kind === "failure").map((row) => ({ at: row.observedAt, stage: row.subject, message: row.detail ?? "" }));

  const phaseRows = rows.filter((row) => row.kind === "phase");
  let lastObservedMs: number | null = null;
  for (const row of rows) {
    const value = ms(row.observedAt);
    if (value !== null && (lastObservedMs === null || value > lastObservedMs)) lastObservedMs = value;
  }
  const phases: PhaseSpan[] = phaseRows.map((row, i) => {
    const next = phaseRows[i + 1];
    const endMs = next === undefined ? lastObservedMs : timeMs(next.observedAt);
    return { phase: row.subject, enteredAt: row.observedAt, seconds: secondsBetween(timeMs(row.observedAt), endMs) };
  });

  return {
    timeline,
    matches,
    summary: {
      overall: latencyStats(overallValues),
      byPhase,
      noPostTime: { count: noPostCount, playedToPublished: latencyStats(playedToPublishedValues) },
      unparseable,
    },
    endpoints,
    gaps: { foldedButUnpublished, neverFolded, observationGaps },
    failures,
    phases,
  };
}

function hms(iso: string): string {
  const value = Date.parse(iso);
  return Number.isNaN(value) ? iso : new Date(value).toISOString().slice(11, 19);
}

function whole(value: number | null): string {
  return value === null ? "-" : String(Math.round(value));
}

function statsText(stats: LatencyStats): string {
  return `n=${String(stats.count).padEnd(4)}median=${whole(stats.medianSeconds).padEnd(6)}worst=${whole(stats.worstSeconds)}`;
}

function cell(value: number | null): string {
  return whole(value).padStart(10);
}

export function formatLiveReport(report: LiveReport): string {
  if (report.timeline.length === 0) return "No ingest log rows exist for that event.";
  const lines: string[] = ["Timeline (UTC)"];
  for (const entry of report.timeline) lines.push(`  ${hms(entry.at)}  ${entry.kind.padEnd(8)}  ${entry.subject}${entry.phase === null ? "" : `  [${entry.phase}]`}`);

  lines.push("", "Matches (seconds)", `  ${"match".padEnd(22)}${"post>seen".padStart(10)}${"seen>fold".padStart(10)}${"fold>pub".padStart(10)}${"post>pub".padStart(10)}`);
  for (const m of report.matches) lines.push(`  ${m.matchKey.padEnd(22)}${cell(m.postToSeenSeconds)}${cell(m.seenToFoldedSeconds)}${cell(m.foldedToPublishedSeconds)}${cell(m.postToPublishedSeconds)}`);

  lines.push("", "Post to published (seconds)", `  ${"overall".padEnd(22)}${statsText(report.summary.overall)}`);
  for (const phase of report.summary.byPhase) lines.push(`  ${phase.phase.padEnd(22)}${statsText(phase.stats)}`);
  lines.push(`  ${"no TBA post time".padEnd(22)}n=${report.summary.noPostTime.count}   (played to published instead: ${statsText(report.summary.noPostTime.playedToPublished)})`);
  if (report.summary.unparseable > 0) lines.push(`  ${report.summary.unparseable} time value(s) did not parse and were skipped`);

  lines.push("", "TBA endpoints (Last-Modified to observed, seconds)");
  for (const endpoint of report.endpoints) lines.push(`  ${endpoint.endpoint.padEnd(22)}changes=${String(endpoint.changes).padEnd(5)}${statsText(endpoint.lag)}`);

  lines.push("", "Gaps");
  lines.push(`  folded but unpublished: ${report.gaps.foldedButUnpublished.length === 0 ? "none" : report.gaps.foldedButUnpublished.join(", ")}`);
  lines.push(`  played on TBA but never folded: ${report.gaps.neverFolded}`);
  if (report.gaps.observationGaps.length === 0) lines.push("  observation gaps over 15 minutes: none");
  for (const gap of report.gaps.observationGaps) lines.push(`  no matches observation for ${gap.seconds} s (${hms(gap.fromAt)} to ${hms(gap.toAt)}, ${gap.phase})`);

  lines.push("", "Failures");
  if (report.failures.length === 0) lines.push("  none");
  for (const failure of report.failures) lines.push(`  ${hms(failure.at)}  ${failure.stage.padEnd(16)}${failure.message}`);

  lines.push("", "Phases");
  for (const phase of report.phases) lines.push(`  ${hms(phase.enteredAt)}  ${phase.phase.padEnd(22)}${phase.seconds === null ? "-" : `${phase.seconds} s`}`);
  return lines.join("\n");
}

/** `eventKey` is validated before it reaches the SQL text. */
export function buildSelectCommand(eventKey: string): string {
  if (!EVENT_KEY_PATTERN.test(eventKey)) throw new Error(`"${eventKey}" is not an event key`);
  const sql = `SELECT event_key, tick_at, kind, subject, phase, tba_last_modified, tba_actual_time, tba_post_result_time, observed_at, folded_at, published_at, detail FROM ingest_log WHERE event_key = '${eventKey}' ORDER BY id`;
  return `npx wrangler d1 execute ${D1_DATABASE} --remote --json --command "${sql}"`;
}

/** A real YYYY-MM-DD date: the pattern alone would pass 2026-13-45. */
function isStrictDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** `date` is validated before it reaches the SQL text. A date sorts before every ISO time on that day. */
export function buildPruneCommand(date: string): string {
  if (!isStrictDate(date)) throw new Error(`"${date}" is not a YYYY-MM-DD date`);
  return `npx wrangler d1 execute ${D1_DATABASE} --remote --command "DELETE FROM ingest_log WHERE observed_at < '${date}'"`;
}

const USAGE = "usage: pnpm live:report <eventKey> [--from-json <path>] [--json]\n       pnpm live:report --prune-before <YYYY-MM-DD>";

/** Injected so tests never touch wrangler or the filesystem. */
export interface CliIo {
  exec(command: string, cwd: string): { status: number | null; stdout: string };
  readFile(path: string): string;
  log(line: string): void;
  error(line: string): void;
}

/** Runs the CLI against `argv` (without node and the script) and returns the exit code. */
export function runCli(argv: readonly string[], io: CliIo): number {
  let values: { "from-json"?: string | undefined; json?: boolean | undefined; "prune-before"?: string | undefined };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: { "from-json": { type: "string" }, json: { type: "boolean" }, "prune-before": { type: "string" } },
      allowPositionals: true,
    }));
  } catch {
    io.error(USAGE);
    return 1;
  }
  const workerDir = resolve(REPO_ROOT, "apps/worker");

  if (values["prune-before"] !== undefined) {
    if (positionals.length > 0 || values["from-json"] !== undefined || values.json === true) {
      io.error(USAGE);
      return 1;
    }
    const date = values["prune-before"];
    if (!isStrictDate(date)) {
      io.error(`"${date}" is not a YYYY-MM-DD date`);
      return 1;
    }
    const result = io.exec(buildPruneCommand(date), workerDir);
    if (result.status !== 0) {
      io.error("wrangler could not prune the ingest log (is the wrangler session logged in?)");
      return 1;
    }
    io.log(`Pruned ingest log rows observed before ${date}.`);
    return 0;
  }

  const eventKey = positionals[0];
  if (eventKey === undefined || positionals.length !== 1) {
    io.error(USAGE);
    return 1;
  }
  if (!EVENT_KEY_PATTERN.test(eventKey)) {
    io.error(`"${eventKey}" is not an event key`);
    return 1;
  }

  let rows: IngestLogRow[];
  try {
    if (values["from-json"] !== undefined) {
      rows = parseWranglerRows(io.readFile(values["from-json"])).filter((row) => row.eventKey === eventKey);
    } else {
      const result = io.exec(buildSelectCommand(eventKey), workerDir);
      if (result.status !== 0) {
        io.error("wrangler could not read the ingest log (is the wrangler session logged in, and has migration 0003 been applied?)");
        return 1;
      }
      rows = parseWranglerRows(result.stdout);
    }
  } catch (error) {
    io.error(`could not read ingest log rows: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const report = buildLiveReport(rows);
  io.log(values.json === true ? JSON.stringify(report, null, 2) : formatLiveReport(report));
  return 0;
}

const nodeIo: CliIo = {
  exec(command, cwd) {
    const result = spawnSync(command, { cwd, shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { status: result.status, stdout: result.stdout ?? "" };
  },
  readFile: (path) => readFileSync(path, "utf8"),
  log: (line) => console.log(line),
  error: (line) => console.error(line),
};

const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) process.exit(runCli(process.argv.slice(2), nodeIo));
