import { describe, expect, it } from "vitest";
import { assertSafeToPublish, gitReasons, liveEventReasons, PUBLISH_HORIZON_MS, PublishRefusedError, windowsBlockingPublish, type GitRunner } from "./publishGuard.js";
import type { LiveWindowEntry } from "../wire/manifestSchemas.js";

const NOW = Date.parse("2027-03-06T15:00:00.000Z");
const HOUR = 3_600_000;
const window = (eventKey: string, startMs: number, endMs: number, inferred = false): LiveWindowEntry => ({ eventKey, season: 2027, startMs, endMs, inferred });

const cleanGit: GitRunner = (args) => (args[0] === "status" ? "" : "  origin/main\n");
const manifestFetch = (windows: LiveWindowEntry[]): typeof fetch =>
  (async () => new Response(JSON.stringify({ schemaVersion: 1, generation: "g", computedAt: "2027-03-06T00:00:00.000Z", windows }))) as unknown as typeof fetch;

describe("windowsBlockingPublish", () => {
  it("blocks on a window open now, a probe window, and one that opens inside the horizon", () => {
    const open = window("2027open", NOW - HOUR, NOW + HOUR);
    const probe = window("2027probe", NOW - HOUR, NOW + 48 * HOUR, true);
    const soon = window("2027soon", NOW + PUBLISH_HORIZON_MS - 1, NOW + 72 * HOUR);
    expect(windowsBlockingPublish([soon, open, probe], NOW).map((w) => w.eventKey)).toEqual(["2027open", "2027probe", "2027soon"]);
  });

  it("does not block on a closed window or one that opens at the horizon or later", () => {
    const closed = window("2027closed", NOW - 48 * HOUR, NOW);
    const later = window("2027later", NOW + PUBLISH_HORIZON_MS, NOW + 72 * HOUR);
    expect(windowsBlockingPublish([closed, later], NOW)).toEqual([]);
    expect(liveEventReasons([closed, later], NOW)).toEqual([]);
  });
});

describe("gitReasons", () => {
  it("passes a clean tree on a pushed commit", () => {
    expect(gitReasons(cleanGit)).toEqual([]);
  });

  it("names uncommitted changes and an unpushed commit", () => {
    const reasons = gitReasons((args) => (args[0] === "status" ? " M packages/core/algorithms/spr.ts\n" : ""));
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toContain("packages/core/algorithms/spr.ts");
    expect(reasons[1]).toContain("not on any remote branch");
  });
});

describe("assertSafeToPublish", () => {
  it("passes with nothing live and a clean pushed tree", async () => {
    await expect(assertSafeToPublish({ nowMs: NOW, fetchImpl: manifestFetch([]), git: cleanGit })).resolves.toBeUndefined();
  });

  it("refuses while an event is live, and the flag lets it through", async () => {
    const fetchImpl = manifestFetch([window("2027casj", NOW - HOUR, NOW + HOUR)]);
    await expect(assertSafeToPublish({ nowMs: NOW, fetchImpl, git: cleanGit })).rejects.toThrow(/2027casj \(open now/);
    await expect(assertSafeToPublish({ nowMs: NOW, fetchImpl, git: cleanGit, allowLiveEvent: true })).resolves.toBeUndefined();
  });

  it("refuses when the live windows file cannot be read", async () => {
    const failing = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await expect(assertSafeToPublish({ nowMs: NOW, fetchImpl: failing, git: cleanGit })).rejects.toThrow(PublishRefusedError);
  });

  it("gives every reason at once", async () => {
    const dirty: GitRunner = (args) => (args[0] === "status" ? " M a.ts\n" : "");
    const error = await assertSafeToPublish({ nowMs: NOW, fetchImpl: manifestFetch([window("2027casj", NOW - HOUR, NOW + HOUR)]), git: dirty }).catch((e: unknown) => e as Error);
    expect((error as Error).message.split("\n")).toHaveLength(4);
  });
});
