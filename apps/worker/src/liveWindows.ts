/**
 * Reads the two published manifests (live windows, algorithms) from R2. The two loaders are separate
 * so an idle tick reads only the live windows one.
 */
// Import from `manifestSchemas.js`, never `manifests.js`, which pulls in Node and the corpus.
import { AlgorithmsManifestSchema, LiveWindowEntrySchema, LiveWindowsManifestEnvelopeSchema, LiveWindowsManifestSchema, isLiveAt, type AlgorithmsManifest, type LiveWindowEntry, type LiveWindowsManifest } from "../../../packages/harness/manifestSchemas.js";
import type { Env } from "./env.js";

/** Must match the publisher's upload keys in `publish.ts`. */
export const LIVE_WINDOWS_MANIFEST_KEY = "v1/manifest/live-windows.json";
export const ALGORITHMS_MANIFEST_KEY = "v1/manifest/algorithms.json";

export class ManifestReadError extends Error {
  constructor(name: string, key: string) {
    super(`loadManifests: "${name}" manifest not found at R2 key "${key}" — has the offline publish step run yet?`);
    this.name = "ManifestReadError";
  }
}

export class ManifestValidationError extends Error {
  constructor(name: string, cause: unknown) {
    super(`loadManifests: "${name}" manifest failed schema validation — refusing to use a partially-valid manifest: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "ManifestValidationError";
  }
}

async function readManifestText(env: Env, name: string, key: string): Promise<string> {
  const r2Object = await env.ARTIFACTS.get(key);
  if (r2Object === null) throw new ManifestReadError(name, key);
  return r2Object.text();
}

function parseManifest<T>(name: string, schema: { parse(input: unknown): T }, text: string): T {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ManifestValidationError(name, err);
  }
  try {
    return schema.parse(raw);
  } catch (err) {
    throw new ManifestValidationError(name, err);
  }
}

/** One R2 call. */
export async function loadLiveWindowsManifest(env: Env): Promise<LiveWindowsManifest> {
  const text = await readManifestText(env, "live-windows", LIVE_WINDOWS_MANIFEST_KEY);
  return parseManifest("live-windows", LiveWindowsManifestSchema, text);
}

/** Reads and validates ONLY the algorithms manifest. One R2 call. */
export async function loadAlgorithmsManifest(env: Env): Promise<AlgorithmsManifest> {
  const text = await readManifestText(env, "algorithms", ALGORITHMS_MANIFEST_KEY);
  return parseManifest("algorithms", AlgorithmsManifestSchema, text);
}

export interface Manifests {
  readonly liveWindows: LiveWindowsManifest;
  readonly algorithms: AlgorithmsManifest;
}

/** Both manifests. */
export async function loadManifests(env: Env): Promise<Manifests> {
  const [liveWindows, algorithms] = await Promise.all([loadLiveWindowsManifest(env), loadAlgorithmsManifest(env)]);
  return { liveWindows, algorithms };
}

/** The entries live at `epochMs`, in event key order, by the shared `isLiveAt`. */
export function liveEventsAt(manifest: LiveWindowsManifest, epochMs: number): LiveWindowEntry[] {
  return manifest.windows.filter((window) => isLiveAt(window, epochMs)).sort((a, b) => (a.eventKey < b.eventKey ? -1 : a.eventKey > b.eventKey ? 1 : 0));
}

/** An entry whose liveness cannot be decided. The whole manifest is refused. */
export class LiveWindowShapeError extends ManifestValidationError {
  constructor(index: number, detail: string) {
    super("live-windows", `windows[${index}] ${detail} — liveness cannot be decided for this entry, so the whole manifest is refused rather than silently skipping it`);
    this.name = "LiveWindowShapeError";
  }
}

/**
 * The live entries, validating in full only those that are live.
 *
 * Do not replace this with `liveEventsAt(await loadLiveWindowsManifest(env), epochMs)`. Running zod
 * over every window on every tick blew the CPU budget and caused an outage
 * (docs/records/worker-tick-exceeds-cpu-budget.md). A bad `startMs` or `endMs` still fails the read;
 * other fields of entries that are not live go unchecked.
 */
export async function loadLiveEventsAt(env: Env, epochMs: number): Promise<LiveWindowEntry[]> {
  return (await scanLiveWindows(env, epochMs, 0)).live;
}

/** Live windows, and district windows that ended recently. */
export interface TickWindows {
  /** As from `loadLiveEventsAt`. */
  readonly live: LiveWindowEntry[];
  /** District windows with `endMs <= epochMs < endMs + endedWithinMs`. */
  readonly recentlyEnded: LiveWindowEntry[];
}

/**
 * Both lists from one R2 read, because the district pass watches events after they close. A broken
 * live entry fails the read, but a broken recently ended one is skipped: the watch must never fail a
 * tick with live events. Non district windows are not parsed.
 */
export async function loadTickWindowsAt(env: Env, epochMs: number, endedWithinMs: number): Promise<TickWindows> {
  return scanLiveWindows(env, epochMs, endedWithinMs);
}

/** A horizon of zero selects no recently ended window. */
async function scanLiveWindows(env: Env, epochMs: number, endedWithinMs: number): Promise<TickWindows> {
  const text = await readManifestText(env, "live-windows", LIVE_WINDOWS_MANIFEST_KEY);

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ManifestValidationError("live-windows", err);
  }

  let envelope: { windows: unknown[] };
  try {
    envelope = LiveWindowsManifestEnvelopeSchema.parse(raw);
  } catch (err) {
    throw new ManifestValidationError("live-windows", err);
  }

  const live: LiveWindowEntry[] = [];
  const recentlyEnded: LiveWindowEntry[] = [];
  for (let index = 0; index < envelope.windows.length; index++) {
    const candidate = envelope.windows[index];
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
      throw new LiveWindowShapeError(index, "is not an object");
    }
    const { startMs, endMs } = candidate as { startMs?: unknown; endMs?: unknown };
    if (typeof startMs !== "number" || !Number.isFinite(startMs) || typeof endMs !== "number" || !Number.isFinite(endMs)) {
      throw new LiveWindowShapeError(index, "has a non-finite or non-numeric startMs/endMs");
    }
    // `isLiveAt` is the one definition of live, shared with the builder.
    if (isLiveAt({ startMs, endMs }, epochMs)) {
      try {
        live.push(LiveWindowEntrySchema.parse(candidate));
      } catch (err) {
        throw new ManifestValidationError("live-windows", err);
      }
      continue;
    }
    // Not live: only a district window inside the half open horizon matters.
    if (endMs > epochMs || epochMs >= endMs + endedWithinMs) continue;
    const districtKey = (candidate as { districtKey?: unknown }).districtKey;
    if (typeof districtKey !== "string" || districtKey.length === 0) continue;
    const parsed = LiveWindowEntrySchema.safeParse(candidate);
    // Skipped, never thrown.
    if (parsed.success) recentlyEnded.push(parsed.data);
  }

  const byEventKey = (a: LiveWindowEntry, b: LiveWindowEntry): number => (a.eventKey < b.eventKey ? -1 : a.eventKey > b.eventKey ? 1 : 0);
  return { live: live.sort(byEventKey), recentlyEnded: recentlyEnded.sort(byEventKey) };
}
