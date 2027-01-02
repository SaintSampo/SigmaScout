import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drainFailures, logFailure } from "../src/failureLog.js";
import { ALERT_REPEAT_MS, BLOCKED_FOR_MS, dueProblems, raiseAlerts, tickProblems, WEBHOOK_MARK_KEY, WEBHOOK_SILENCE_MS, type TickOutcome } from "../src/alerts.js";
import type { Env } from "../src/env.js";
import type { TickResult } from "../src/scheduled.js";

const NOW = Date.parse("2027-03-06T15:00:00.000Z");
const MINUTE = 60_000;
const URL = "https://hooks.example.test/alert";

const quiet = { stateGenerationMismatch: false, eventsSkippedInFlight: 0, eventsFailed: 0 } as unknown as TickResult;
const ok = (extra: Partial<TickResult> = {}): TickOutcome => ({ ok: true, result: { ...quiet, ...extra } });

interface Mark {
  since_ms: number;
  last_seen_ms: number;
  last_sent_ms: number | null;
}

/** Just the statements `alerts.ts` runs, over a map. */
function fakeDb(marks: Map<string, Mark>, matchesFolded = 0) {
  let calls = 0;
  const prepare = (sql: string) => {
    let bound: unknown[] = [];
    const statement = {
      bind: (...values: unknown[]) => ((bound = values), statement),
      first: async () => {
        calls++;
        if (sql.includes("ingest_log")) return { n: matchesFolded };
        const mark = marks.get(bound[0] as string);
        return mark === undefined ? null : { last_seen_ms: mark.last_seen_ms };
      },
      all: async () => {
        calls++;
        return { results: (bound as string[]).flatMap((key) => (marks.has(key) ? [{ key, ...marks.get(key)! }] : [])) };
      },
      apply: () => {
        const [key, since, seen, sent] = bound as [string, number, number, number | null];
        marks.set(key, { since_ms: since, last_seen_ms: seen, last_sent_ms: sent ?? marks.get(key)?.last_sent_ms ?? null });
      },
    };
    return statement;
  };
  const db = {
    prepare,
    batch: async (statements: { apply: () => void }[]) => {
      calls++;
      for (const statement of statements) statement.apply();
    },
  };
  return { db, calls: () => calls };
}

function setup(marks = new Map<string, Mark>(), matchesFolded = 0, url: string | null = URL) {
  const { db, calls } = fakeDb(marks, matchesFolded);
  const fetchImpl = vi.fn(async () => new Response("ok"));
  const env = { DB: db, ALERT_WEBHOOK_URL: url ?? undefined, TBA_WEBHOOK_SECRET: "set" } as unknown as Env;
  const texts = (): string[] => fetchImpl.mock.calls.map((call) => (JSON.parse((call as unknown as [string, { body: string }])[1].body) as { text: string }).text);
  return { env, marks, fetchImpl: fetchImpl as unknown as typeof fetch, sends: () => fetchImpl.mock.calls.length, texts, calls };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  drainFailures();
});
afterEach(() => vi.restoreAllMocks());

describe("logFailure", () => {
  it("logs the same line as before and keeps a count for the alert pass", () => {
    logFailure("phase-b-failed", { eventKey: "2027casj", error: "boom" });
    logFailure("phase-b-failed", { eventKey: "2027casf", error: "boom" });
    logFailure("event-failed", { eventKey: "2027casj" }, "error");
    expect(vi.mocked(console.warn).mock.calls[0]).toEqual(['{"msg":"phase-b-failed","eventKey":"2027casj","error":"boom"}']);
    expect(vi.mocked(console.error)).toHaveBeenCalledTimes(1);
    const drained = drainFailures();
    expect(drained.get("phase-b-failed")?.count).toBe(2);
    expect(drainFailures().size).toBe(0);
  });
});

describe("tickProblems", () => {
  it("finds nothing on a quiet tick", () => {
    expect(tickProblems(ok(), new Map())).toEqual([]);
  });

  it("names a thrown tick and each failure at once, and the blocked states only after a wait", () => {
    expect(tickProblems({ ok: false, error: "D1 down" }, new Map())[0]).toMatchObject({ key: "tick-failed" });
    const problems = tickProblems(ok({ stateGenerationMismatch: true, eventsSkippedInFlight: 2, eventsFailed: 1 }), new Map([["roster-failed", { count: 3, sample: "{}" }]]));
    expect(problems.map((problem) => [problem.key, problem.afterMs])).toEqual([
      ["failed:roster-failed", undefined],
      ["blocked:seed", BLOCKED_FOR_MS],
      ["blocked:in-flight", BLOCKED_FOR_MS],
      ["blocked:events-failing", BLOCKED_FOR_MS],
    ]);
  });
});

describe("dueProblems", () => {
  const blocked = { key: "blocked:seed", text: "x", afterMs: BLOCKED_FOR_MS };

  it("holds a blocked state until it has lasted, and restarts the wait after a gap", () => {
    const seenLastMinute = (since: number) => new Map([["blocked:seed", { key: "blocked:seed", since_ms: since, last_seen_ms: NOW - MINUTE, last_sent_ms: null }]]);
    expect(dueProblems([blocked], new Map(), NOW).due).toEqual([]);
    expect(dueProblems([blocked], seenLastMinute(NOW - 14 * MINUTE), NOW).due).toEqual([]);
    expect(dueProblems([blocked], seenLastMinute(NOW - 15 * MINUTE), NOW).due).toEqual([blocked]);
    // Last seen an hour ago: this is a new occurrence.
    const stale = new Map([["blocked:seed", { key: "blocked:seed", since_ms: NOW - 120 * MINUTE, last_seen_ms: NOW - 60 * MINUTE, last_sent_ms: null }]]);
    expect(dueProblems([blocked], stale, NOW)).toMatchObject({ due: [] });
    expect(dueProblems([blocked], stale, NOW).sinceByKey.get("blocked:seed")).toBe(NOW);
  });

  it("does not repeat an alert inside the repeat window", () => {
    const failed = { key: "tick-failed", text: "x" };
    const sentAt = (at: number) => new Map([["tick-failed", { key: "tick-failed", since_ms: at, last_seen_ms: NOW - MINUTE, last_sent_ms: at }]]);
    expect(dueProblems([failed], sentAt(NOW - ALERT_REPEAT_MS + MINUTE), NOW).due).toEqual([]);
    expect(dueProblems([failed], sentAt(NOW - ALERT_REPEAT_MS), NOW).due).toEqual([failed]);
  });
});

describe("raiseAlerts", () => {
  it("costs nothing on a quiet tick", async () => {
    const s = setup();
    await raiseAlerts(s.env, ok(), { nowMs: NOW, fetchImpl: s.fetchImpl });
    expect(s.calls()).toBe(0);
    expect(s.sends()).toBe(0);
  });

  it("posts a thrown tick once, then stays quiet for an hour of failing ticks", async () => {
    const s = setup();
    for (let minute = 0; minute < 60; minute++) await raiseAlerts(s.env, { ok: false, error: "D1 down" }, { nowMs: NOW + minute * MINUTE, fetchImpl: s.fetchImpl });
    expect(s.sends()).toBe(1);
    expect(s.texts()[0]).toContain("The tick threw: D1 down");
    await raiseAlerts(s.env, { ok: false, error: "D1 down" }, { nowMs: NOW + 60 * MINUTE, fetchImpl: s.fetchImpl });
    expect(s.sends()).toBe(2);
  });

  it("posts a logged failure with its count", async () => {
    const s = setup();
    logFailure("district-refresh-failed", { districtKey: "2027fim", error: "timeout" });
    await raiseAlerts(s.env, ok(), { nowMs: NOW, fetchImpl: s.fetchImpl });
    expect(s.texts()[0]).toContain("district-refresh-failed x1");
  });

  it("posts a seed mismatch only once it has lasted 15 minutes", async () => {
    const s = setup();
    for (let minute = 0; minute < 15; minute++) await raiseAlerts(s.env, ok({ stateGenerationMismatch: true }), { nowMs: NOW + minute * MINUTE, fetchImpl: s.fetchImpl });
    expect(s.sends()).toBe(0);
    await raiseAlerts(s.env, ok({ stateGenerationMismatch: true }), { nowMs: NOW + 15 * MINUTE, fetchImpl: s.fetchImpl });
    expect(s.sends()).toBe(1);
  });

  it("logs the alert and sends nothing when the secret is unset, and asks again next tick", async () => {
    const s = setup(new Map(), 0, null);
    await raiseAlerts(s.env, { ok: false, error: "x" }, { nowMs: NOW, fetchImpl: s.fetchImpl });
    expect(s.sends()).toBe(0);
    expect(vi.mocked(console.error).mock.calls.some((call) => String(call[0]).includes('"msg":"alert"'))).toBe(true);
    expect(s.marks.get("tick-failed")?.last_sent_ms).toBeNull();
  });

  it("on the hour, posts when matches folded and no webhook arrived in six hours", async () => {
    const silent = setup(new Map(), 12);
    await raiseAlerts(silent.env, ok(), { nowMs: NOW, fetchImpl: silent.fetchImpl, hourly: true });
    expect(silent.texts()[0]).toContain("no TBA webhook arrived");

    const recent = setup(new Map([[WEBHOOK_MARK_KEY, { since_ms: 0, last_seen_ms: NOW - WEBHOOK_SILENCE_MS + MINUTE, last_sent_ms: null }]]), 12);
    await raiseAlerts(recent.env, ok(), { nowMs: NOW, fetchImpl: recent.fetchImpl, hourly: true });
    expect(recent.sends()).toBe(0);

    const noMatches = setup(new Map(), 0);
    await raiseAlerts(noMatches.env, ok(), { nowMs: NOW, fetchImpl: noMatches.fetchImpl, hourly: true });
    expect(noMatches.sends()).toBe(0);
  });

  it("never throws, even when D1 does", async () => {
    const env = { DB: { prepare: () => { throw new Error("D1 down"); } }, ALERT_WEBHOOK_URL: URL } as unknown as Env;
    await expect(raiseAlerts(env, { ok: false, error: "x" }, { nowMs: NOW })).resolves.toBeUndefined();
  });
});
