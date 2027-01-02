/**
 * What must hold before a publish uploads anything.
 *
 * A republish overwrites the pages and the state the Worker is folding into, so it must not
 * overlap a live event: a result folded mid publish is lost until the next full publish. And
 * published numbers must trace to a commit someone else can check out, so the tree is clean
 * and the commit is on the remote.
 */
import { execFileSync } from "node:child_process";
import { LiveWindowsManifestSchema, type LiveWindowEntry } from "../wire/manifestSchemas.js";

const LIVE_WINDOWS_URL = "https://data.sigmascout.org/v1/manifest/live-windows.json";

/** A full publish takes about 3 hours and the seed follows it. A window opening inside this is as bad as one open now. */
export const PUBLISH_HORIZON_MS = 6 * 60 * 60 * 1000;

export class PublishRefusedError extends Error {
  constructor(reasons: readonly string[]) {
    super(`refusing to publish:\n${reasons.map((reason) => `  - ${reason}`).join("\n")}`);
    this.name = "PublishRefusedError";
  }
}

/** The windows open at `nowMs` or opening within the horizon, soonest first. */
export function windowsBlockingPublish(windows: readonly LiveWindowEntry[], nowMs: number, horizonMs: number = PUBLISH_HORIZON_MS): LiveWindowEntry[] {
  return windows.filter((window) => window.startMs < nowMs + horizonMs && nowMs < window.endMs).sort((a, b) => a.startMs - b.startMs);
}

function describeWindow(window: LiveWindowEntry, nowMs: number): string {
  const when = window.startMs <= nowMs ? "open now" : `opens ${new Date(window.startMs).toISOString()}`;
  return `${window.eventKey} (${when}, closes ${new Date(window.endMs).toISOString()})`;
}

export function liveEventReasons(windows: readonly LiveWindowEntry[], nowMs: number): string[] {
  const blocking = windowsBlockingPublish(windows, nowMs);
  if (blocking.length === 0) return [];
  const shown = blocking.slice(0, 5).map((window) => describeWindow(window, nowMs));
  const more = blocking.length > shown.length ? ` and ${blocking.length - shown.length} more` : "";
  return [`an event is live or starts within ${PUBLISH_HORIZON_MS / 3_600_000} hours: ${shown.join(", ")}${more}. Wait, or pass --allow-live-event.`];
}

/** Runs one git command and returns its output. */
export type GitRunner = (args: readonly string[]) => string;

const runGit: GitRunner = (args) => execFileSync("git", [...args], { encoding: "utf8" });

/** Untracked files do not count: they are not part of any commit either way. */
export function gitReasons(git: GitRunner = runGit): string[] {
  const reasons: string[] = [];
  const changed = git(["status", "--porcelain", "--untracked-files=no"]).split("\n").filter((line) => line.trim() !== "");
  if (changed.length > 0) {
    reasons.push(`the working tree has ${changed.length} uncommitted change${changed.length === 1 ? "" : "s"} (${changed.slice(0, 3).map((line) => line.slice(3)).join(", ")}${changed.length > 3 ? ", ..." : ""}). Commit them, or pass --allow-unpushed.`);
  }
  if (git(["branch", "--remotes", "--contains", "HEAD"]).trim() === "") {
    reasons.push("HEAD is not on any remote branch. Push it, or pass --allow-unpushed.");
  }
  return reasons;
}

export interface PublishGuardOptions {
  readonly allowLiveEvent?: boolean;
  readonly allowUnpushed?: boolean;
  readonly nowMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly git?: GitRunner;
}

/**
 * Throws `PublishRefusedError` naming every reason at once. A live windows file that cannot be
 * read is a reason too: not knowing is not the same as nothing being live.
 */
export async function assertSafeToPublish(options: PublishGuardOptions = {}): Promise<void> {
  const reasons: string[] = [];
  if (options.allowLiveEvent !== true) {
    try {
      const response = await (options.fetchImpl ?? fetch)(LIVE_WINDOWS_URL, { cache: "no-store" });
      if (!response.ok) throw new Error(`status ${response.status}`);
      const manifest = LiveWindowsManifestSchema.parse(await response.json());
      reasons.push(...liveEventReasons(manifest.windows, options.nowMs ?? Date.now()));
    } catch (error) {
      reasons.push(`could not read the live windows file (${(error as Error).message}), so a live event cannot be ruled out. Retry, or pass --allow-live-event.`);
    }
  }
  if (options.allowUnpushed !== true) reasons.push(...gitReasons(options.git));
  if (reasons.length > 0) throw new PublishRefusedError(reasons);
}
