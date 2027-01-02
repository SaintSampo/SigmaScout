/**
 * Tells a person when the Worker needs one. After each cron tick it posts to `ALERT_WEBHOOK_URL`
 * when the tick threw, a stage logged a failure, folding has been blocked for a while, or
 * matches are arriving with no TBA webhook.
 *
 * It never throws and a quiet tick costs no subrequest. With the secret unset it still logs
 * the `alert` line, so `wrangler tail` shows what would have been sent.
 */
import type { Env } from "./env.js";
import type { TickResult } from "./scheduled.js";

/** One alert per problem per hour at most: a tick that fails every minute must not post 60 times. */
export const ALERT_REPEAT_MS = 60 * 60 * 1000;
/** A blocked state shorter than this is normal: a republish sits between manifest and seed for minutes. */
export const BLOCKED_FOR_MS = 15 * 60 * 1000;
/** A mark not seen for this long is a new occurrence, not the old one continuing. */
const CONTINUITY_MS = 3 * 60 * 1000;
/** Matches folded this recently with no webhook in the same span means TBA's webhooks are not reaching us. */
export const WEBHOOK_SILENCE_MS = 6 * 60 * 60 * 1000;
export const WEBHOOK_MARK_KEY = "webhook-accepted";
const TEXT_MAX = 1500;

const failures = new Map<string, { count: number; sample: string }>();

/**
 * Logs a `*-failed` line and keeps it for the next alert pass. Every swallowed failure goes
 * through here, so none is visible only to someone tailing the log.
 */
export function logFailure(msg: string, fields: Readonly<Record<string, unknown>>, level: "warn" | "error" = "warn"): void {
  const line = JSON.stringify({ msg, ...fields });
  console[level](line);
  const seen = failures.get(msg);
  if (seen === undefined) failures.set(msg, { count: 1, sample: line.slice(0, 300) });
  else seen.count += 1;
}

/** The failures logged since the last call. */
export function drainFailures(): Map<string, { count: number; sample: string }> {
  const drained = new Map(failures);
  failures.clear();
  return drained;
}

export type TickOutcome = { readonly ok: true; readonly result: TickResult } | { readonly ok: false; readonly error: string };

export interface Problem {
  readonly key: string;
  readonly text: string;
  /** Alert only once the problem has lasted this long. Absent alerts at once. */
  readonly afterMs?: number;
  readonly repeatMs?: number;
}

/** What this tick shows is wrong. Pure. */
export function tickProblems(outcome: TickOutcome, logged: ReadonlyMap<string, { count: number; sample: string }>): Problem[] {
  const problems: Problem[] = [];
  if (!outcome.ok) problems.push({ key: "tick-failed", text: `The tick threw: ${outcome.error.slice(0, 300)}` });
  for (const [msg, { count, sample }] of logged) problems.push({ key: `failed:${msg}`, text: `${msg} x${count}. ${sample}` });
  if (outcome.ok) {
    const { result } = outcome;
    if (result.stateGenerationMismatch) {
      problems.push({ key: "blocked:seed", afterMs: BLOCKED_FOR_MS, text: "Folding is stopped: the D1 seed does not match the published generation. Run pnpm rebaseline --from seed." });
    }
    if (result.eventsSkippedInFlight > 0) {
      problems.push({ key: "blocked:in-flight", afterMs: BLOCKED_FOR_MS, text: `${result.eventsSkippedInFlight} live event(s) have been skipped every tick because another tick still holds them.` });
    }
    if (result.eventsFailed > 0) {
      problems.push({ key: "blocked:events-failing", afterMs: BLOCKED_FOR_MS, text: `${result.eventsFailed} live event(s) have failed on every tick and are not advancing.` });
    }
  }
  return problems;
}

interface MarkRow {
  readonly key: string;
  readonly since_ms: number;
  readonly last_seen_ms: number;
  readonly last_sent_ms: number | null;
}

/** Which problems to send now, given what was stored. Pure. */
export function dueProblems(problems: readonly Problem[], marks: ReadonlyMap<string, MarkRow>, nowMs: number): { due: Problem[]; sinceByKey: Map<string, number> } {
  const due: Problem[] = [];
  const sinceByKey = new Map<string, number>();
  for (const problem of problems) {
    const mark = marks.get(problem.key);
    const continuing = mark !== undefined && nowMs - mark.last_seen_ms <= CONTINUITY_MS;
    const since = continuing ? mark.since_ms : nowMs;
    sinceByKey.set(problem.key, since);
    if (nowMs - since < (problem.afterMs ?? 0)) continue;
    if (mark?.last_sent_ms != null && nowMs - mark.last_sent_ms < (problem.repeatMs ?? ALERT_REPEAT_MS)) continue;
    due.push(problem);
  }
  return { due, sinceByKey };
}

/** Records an accepted TBA webhook. Never throws. */
export async function markWebhookAccepted(db: D1Database, nowMs: number): Promise<void> {
  try {
    await db
      .prepare(`INSERT INTO alert_marks (key, since_ms, last_seen_ms) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET last_seen_ms = excluded.last_seen_ms`)
      .bind(WEBHOOK_MARK_KEY, nowMs, nowMs)
      .run();
  } catch (error) {
    console.warn(JSON.stringify({ msg: "alert-mark-write-error", error: String(error).slice(0, 200) }));
  }
}

/** Hourly: matches were folded in the last hours and no webhook arrived in that time. */
async function webhookSilence(env: Env, nowMs: number): Promise<Problem[]> {
  if (env.TBA_WEBHOOK_SECRET === undefined || env.TBA_WEBHOOK_SECRET === "") return [];
  const sinceIso = new Date(nowMs - WEBHOOK_SILENCE_MS).toISOString();
  const folded = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ingest_log WHERE kind = 'match' AND observed_at > ?`).bind(sinceIso).first<{ n: number }>();
  if ((folded?.n ?? 0) === 0) return [];
  const mark = await env.DB.prepare(`SELECT last_seen_ms FROM alert_marks WHERE key = ?`).bind(WEBHOOK_MARK_KEY).first<{ last_seen_ms: number }>();
  if (mark !== null && nowMs - mark.last_seen_ms < WEBHOOK_SILENCE_MS) return [];
  return [{ key: "no-webhooks", repeatMs: 24 * 60 * 60 * 1000, text: `${folded?.n ?? 0} matches folded in the last 6 hours and no TBA webhook arrived. Updates are coming from the one minute poll only. Check the webhook on the TBA account page.` }];
}

/** Discord reads `content`, Slack and most others read `text`. */
function webhookBody(url: string, text: string): string {
  return JSON.stringify(/discord(app)?\.com/.test(url) ? { content: text } : { text });
}

export interface AlertDeps {
  readonly nowMs?: number;
  readonly fetchImpl?: typeof fetch;
  /** True on the cron's minute 0, when the webhook silence check runs. */
  readonly hourly?: boolean;
}

/** The alert pass. Run after the tick has settled. */
export async function raiseAlerts(env: Env, outcome: TickOutcome, deps: AlertDeps = {}): Promise<void> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const problems = tickProblems(outcome, drainFailures());
    if (deps.hourly === true) problems.push(...(await webhookSilence(env, nowMs)));
    if (problems.length === 0) return;

    const keys = problems.map((problem) => problem.key);
    const { results } = await env.DB.prepare(`SELECT key, since_ms, last_seen_ms, last_sent_ms FROM alert_marks WHERE key IN (${keys.map(() => "?").join(",")})`)
      .bind(...keys)
      .all<MarkRow>();
    const { due, sinceByKey } = dueProblems(problems, new Map(results.map((row) => [row.key, row])), nowMs);

    let sent = false;
    if (due.length > 0) {
      const text = `SigmaScout Worker\n${due.map((problem) => `- ${problem.text}`).join("\n")}`.slice(0, TEXT_MAX);
      console.error(JSON.stringify({ msg: "alert", keys: due.map((problem) => problem.key), text }));
      const url = env.ALERT_WEBHOOK_URL;
      if (url !== undefined && url !== "") {
        const response = await (deps.fetchImpl ?? fetch)(url, { method: "POST", headers: { "content-type": "application/json" }, body: webhookBody(url, text) });
        sent = response.ok;
        if (!response.ok) console.warn(JSON.stringify({ msg: "alert-send-error", status: response.status }));
      }
    }

    const dueKeys = new Set(sent ? due.map((problem) => problem.key) : []);
    await env.DB.batch(
      problems.map((problem) =>
        env.DB.prepare(
          `INSERT INTO alert_marks (key, since_ms, last_seen_ms, last_sent_ms) VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET since_ms = excluded.since_ms, last_seen_ms = excluded.last_seen_ms, last_sent_ms = COALESCE(excluded.last_sent_ms, alert_marks.last_sent_ms)`
        ).bind(problem.key, sinceByKey.get(problem.key) ?? nowMs, nowMs, dueKeys.has(problem.key) ? nowMs : null)
      )
    );
  } catch (error) {
    // Not `logFailure`: a broken alert pass must not alert about itself every minute.
    console.warn(JSON.stringify({ msg: "alert-pass-error", error: String(error).slice(0, 200) }));
  }
}
