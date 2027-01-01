/**
 * The manifests' Zod schemas, `isLiveAt` and published ids. The Worker imports this, so it must
 * have no Node or corpus imports; the offline builders live in `manifests.ts`.
 */
import { z } from "zod";

export { PUBLISHED_ALGORITHM_IDS, type PublishedAlgorithmId } from "./publishedAlgorithms.js";

/** Bump when either shape changes in a way the Worker must know about. */
export const MANIFEST_SCHEMA_VERSION = 1;

/** One hour of pad on each side of an event's own observed match timestamps. */
export const LIVE_WINDOW_PAD_MS = 60 * 60 * 1000;

/**
 * How long a district event stays of interest after its window closes, since awards land late.
 * The manifest builder keeps the window this long and the Worker's district pass watches it
 * this long, both while `now < endMs + this`. Keep them on this one constant.
 */
export const DISTRICT_AWARDS_WATCH_MS = 24 * 60 * 60 * 1000;

export const LiveWindowEntrySchema = z.object({
  eventKey: z.string().min(1),
  season: z.number().int(),
  /** Epoch milliseconds, half open. */
  startMs: z.number().int(),
  endMs: z.number().int(),
  /**
   * True when derived from `start_date` alone. Probe only: the Worker must confirm matches exist
   * before folding it. Measured windows are never `true`.
   */
  inferred: z.boolean(),
  /**
   * TBA's year prefixed district key, or `null`. A district is live when a member event's window
   * is. An absent key reads as `null`. Optional with no version bump on purpose: the Worker
   * deploys before the republish, and a bumped version would reject the manifest in R2 and stop
   * all live folding.
   */
  districtKey: z.string().min(1).nullish(),
});

export type LiveWindowEntry = z.infer<typeof LiveWindowEntrySchema>;

export const LiveWindowsManifestSchema = z.object({
  schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
  generation: z.string().min(1),
  computedAt: z.string().min(1),
  windows: z.array(LiveWindowEntrySchema),
});

export type LiveWindowsManifest = z.infer<typeof LiveWindowsManifestSchema>;

/**
 * The manifest without per entry checks, so the Worker need not validate every entry on each
 * tick. Keep its other fields identical to `LiveWindowsManifestSchema`; a test asserts it.
 */
export const LiveWindowsManifestEnvelopeSchema = z.object({
  schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
  generation: z.string().min(1),
  computedAt: z.string().min(1),
  windows: z.array(z.unknown()),
});

export type LiveWindowsManifestEnvelope = z.infer<typeof LiveWindowsManifestEnvelopeSchema>;

/** The one liveness rule, half open `[startMs, endMs)`, shared by builder and Worker. */
export function isLiveAt(window: Pick<LiveWindowEntry, "startMs" | "endMs">, epochMs: number): boolean {
  return window.startMs <= epochMs && epochMs < window.endMs;
}

/** How long before `start_date` midnight UTC a probe window opens, to cover time zones ahead of UTC. */
export const PROBE_WINDOW_LEAD_MS = 12 * 60 * 60 * 1000;

/** Probe window length from `start_date` midnight UTC, enough for a multi day championship. */
export const PROBE_WINDOW_SPAN_MS = 4 * 24 * 60 * 60 * 1000;

/**
 * The probe window for an event with no matches, or `undefined` if the date is unparseable or
 * the window already closed. The offline builder and the Worker's calendar must both use it:
 * each writes a stub artifact for exactly these events, and a promoted event with no artifact
 * renders blank.
 */
export function probeWindowFor(startDate: string, nowMs: number): { startMs: number; endMs: number } | undefined {
  const midnightUtcMs = Date.parse(startDate);
  // Never a NaN interval.
  if (!Number.isFinite(midnightUtcMs)) return undefined;
  const endMs = midnightUtcMs + PROBE_WINDOW_SPAN_MS;
  if (endMs <= nowMs) return undefined;
  return { startMs: midnightUtcMs - PROBE_WINDOW_LEAD_MS, endMs };
}

export const AlgorithmManifestEntrySchema = z.object({
  id: z.string().min(1),
  /** `{codeVersion}+{paramSetName}` version identity. */
  version: z.string().min(1),
  codeVersion: z.string().min(1),
  paramSetName: z.string().min(1),
  /** Never written today. An old `params` key is stripped on parse. */
  paramsSeason: z.number().int().optional(),
});

export type AlgorithmManifestEntry = z.infer<typeof AlgorithmManifestEntrySchema>;

export const AlgorithmsManifestSchema = z.object({
  schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
  generation: z.string().min(1),
  computedAt: z.string().min(1),
  algorithms: z.array(AlgorithmManifestEntrySchema),
  /** The season the D1 seed of this generation ends in. Absent on manifests written before the field existed: read it through `stateSeasonOf`. */
  stateSeason: z.number().int().optional(),
});

export type AlgorithmsManifest = z.infer<typeof AlgorithmsManifestSchema>;

/** Every manifest written without `stateSeason` was seeded from the end of 2026. */
const STATE_SEASON_WHEN_UNSTATED = 2026;

/**
 * The season the live state in D1 belongs to. The Worker folds an event only
 * when the event's season equals this: a new season's state exists only after
 * the offline run has carried the old season's state across the boundary, and
 * the Worker cannot do that carry itself.
 */
export function stateSeasonOf(manifest: Pick<AlgorithmsManifest, "stateSeason">): number {
  return manifest.stateSeason ?? STATE_SEASON_WHEN_UNSTATED;
}

/** A version without the `{codeVersion}+{paramSetName}` shape. */
export class MissingManifestVersionSeparatorError extends Error {
  constructor(algorithmId: string, version: string) {
    super(
      `algorithm "${algorithmId}"'s version "${version}" does not carry the ` +
        `"{codeVersion}+{paramSetName}" shape (no "+" found)`
    );
    this.name = "MissingManifestVersionSeparatorError";
  }
}

export function splitManifestVersion(algorithmId: string, version: string): { codeVersion: string; paramSetName: string } {
  const separatorIndex = version.indexOf("+");
  if (separatorIndex === -1) {
    throw new MissingManifestVersionSeparatorError(algorithmId, version);
  }
  return {
    codeVersion: version.slice(0, separatorIndex),
    paramSetName: version.slice(separatorIndex + 1),
  };
}
