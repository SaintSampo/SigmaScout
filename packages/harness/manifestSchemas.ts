/**
 * The Worker-importable half of `packages/harness/manifests.ts` — the two
 * manifests' Zod schemas, `isLiveAt`, and the published-algorithm-id
 * constants, with NO Node-only imports at all (no `node:fs`, no `node:path`,
 * no `./cli.js`, no corpus). Extracted for the exact reason
 * `packages/core/algorithms/leakProof.ts`'s own header already documents
 * for the identical situation: `manifests.ts` imports
 * `readFileSync`/`join` from `node:fs`/`node:path` directly (used by
 * `buildAlgorithmsManifest`) — since ES module imports are FILE-scoped,
 * not export-scoped, importing even a single schema from `manifests.ts`
 * would drag that entire transitive graph into the Worker's bundle.
 * `apps/worker/src/liveWindows.ts` needs exactly these schemas: the
 * Worker validates the fetched manifests against these same schemas and
 * uses `isLiveAt` rather than writing its own inequality — this file is
 * what makes that safe. `manifests.ts` re-exports every symbol below
 * unchanged, so every existing call site (`publish.ts`, `manifests.test.ts`)
 * keeps working without modification.
 *
 * This module must stay importable unchanged by the Worker — same
 * constraint `packages/core/algorithms/types.ts`'s own header states.
 */
import { z } from "zod";

export { PUBLISHED_ALGORITHM_IDS, type PublishedAlgorithmId } from "./publishedAlgorithms.js";

/** Shared literal for both manifests — bumped whenever either shape changes in a way the Worker must know about. Independent of `pageArtifacts.ts`'s `PAGE_ARTIFACT_SCHEMA_VERSION` (different consumer, different evolution schedule). */
export const MANIFEST_SCHEMA_VERSION = 1;

// ---------------------------------------------------------------------------
// The live-windows manifest
// ---------------------------------------------------------------------------

/** One hour of pad on each side of an event's own observed match timestamps. */
export const LIVE_WINDOW_PAD_MS = 60 * 60 * 1000;

/**
 * How long a DISTRICT event stays of interest after its window closes: 24
 * hours (quick task 261009-tx6). An event's awards, and the award points that
 * go with them, reach TBA after its last match, often after the one hour pad
 * has run out.
 *
 * ONE CONSTANT, TWO READERS, AND THAT IS THE CONTRACT. The offline builder
 * (`./manifests.ts`'s `buildLiveWindowsManifest`) KEEPS a closed district
 * window in the manifest this long, and the Worker's district pass
 * (`apps/worker/src/districtRefresh.ts`) WATCHES it this long. Both sides
 * read this value and both use the same half open bound: a window is kept,
 * and watched, while `now < endMs + DISTRICT_AWARDS_WATCH_MS`. If the two
 * ever differed, a manifest rebuilt inside the watch would end it early, or
 * the manifest would carry windows nothing reads.
 *
 * A kept closed window is never LIVE (`isLiveAt` is unchanged), so nothing
 * folds, probes or promotes on it. Only the district pass reads it.
 */
export const DISTRICT_AWARDS_WATCH_MS = 24 * 60 * 60 * 1000;

export const LiveWindowEntrySchema = z.object({
  eventKey: z.string().min(1),
  season: z.number().int(),
  /** Integer epoch milliseconds — a numeric half-open interval, not a date string, so `isLiveAt` is an integer comparison, never a parse. */
  startMs: z.number().int(),
  endMs: z.number().int(),
  /**
   * True when this window was derived from `start_date` alone (the event has
   * no matches in the corpus yet) rather than from real observed match
   * timestamps. THE CONTRACT BOTH SIDES READ (quick task 260920-lny): `true`
   * means PROBE-ONLY — a reader must prove matches actually exist (one
   * cheap, conditional check) before entering the full live/fold path for
   * this entry. The offline builder (`manifests.ts`'s `buildLiveWindowsManifest`)
   * never marks a MEASURED window `true`; the Worker
   * (`apps/worker/src/scheduled.ts`'s `runProbes`) never folds a `true` entry
   * on the strength of the window alone.
   */
  inferred: z.boolean(),
  /**
   * TBA's YEAR-PREFIXED district key (e.g. `"2026pnw"`) for an event that
   * belongs to a district, `null` for one that does not. This is how the
   * Worker derives DISTRICT liveness from member-event liveness with no
   * corpus and no second R2 read (10-RESEARCH Open Questions 2 and 3): a
   * district is live exactly when one of its member events' windows is.
   *
   * THE CONTRACT BOTH SIDES READ, stated the way `inferred`'s own contract is
   * stated above. The offline builder (`manifests.ts`'s
   * `buildLiveWindowsManifest`) always writes an explicit `null` for a
   * non-district event, so on a manifest this builder produced, `null` means
   * "not a district event". An ABSENT key means the manifest predates phase
   * 10 entirely, and a reader must treat that exactly as `null` — no district
   * is live, which is the correct answer for a manifest that carries no
   * district information.
   *
   * The value is JOINED from the corpus `districts` table, never concatenated
   * from `events.district_key`'s bare abbreviation, so a manifest can never
   * name a district key that has no row and therefore no published artifact.
   *
   * `MANIFEST_SCHEMA_VERSION` is deliberately NOT bumped, and this OVERRIDES
   * 10-RESEARCH Open Question 2's recommendation to bump it. 10-09 deploys
   * the Worker BEFORE the republish, so a bumped literal would make the newly
   * deployed Worker reject the manifest sitting in R2 for the entire window
   * between deploy and republish — killing live folding for every event, not
   * just districts. `AlgorithmManifestEntrySchema.paramsSeason` below is this
   * file's own established precedent for an additive optional manifest field
   * at an unchanged version.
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
 * The live-windows manifest's PREAMBLE only, with `windows` left as an
 * unvalidated array. Exists so the Worker's per-tick read path can prove it is
 * looking at a real, current-schema live-windows manifest *without* paying to
 * Zod-validate every entry in it — see `apps/worker/src/liveWindows.ts`'s
 * `loadLiveEventsAt` for the full rationale and the cost measurement that
 * motivated it. `windows: z.array(z.unknown())` still rejects a manifest whose
 * `windows` is missing or is not an array; it only defers the PER-ENTRY field
 * checks to the caller, which runs them on the entries it actually uses.
 *
 * Keep this in lockstep with `LiveWindowsManifestSchema` above: every preamble
 * field there must appear here identically. `manifests.test.ts` asserts
 * that, so the two cannot drift.
 */
export const LiveWindowsManifestEnvelopeSchema = z.object({
  schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
  generation: z.string().min(1),
  computedAt: z.string().min(1),
  windows: z.array(z.unknown()),
});

export type LiveWindowsManifestEnvelope = z.infer<typeof LiveWindowsManifestEnvelopeSchema>;

/**
 * The single liveness predicate — the offline builder and the Worker
 * share this one definition of "live" rather than each writing their own
 * inequality. Half-open: `[startMs, endMs)`.
 */
export function isLiveAt(window: Pick<LiveWindowEntry, "startMs" | "endMs">, epochMs: number): boolean {
  return window.startMs <= epochMs && epochMs < window.endMs;
}

/** Lead before a zero-match event's `start_date` midnight UTC that its probe window opens — covers a local morning start whose UTC date rolls back one day (e.g. UTC+11 at 08:00 local is 21:00Z the day before). */
export const PROBE_WINDOW_LEAD_MS = 12 * 60 * 60 * 1000;

/** Span of a zero-match event's probe window, measured from `start_date` midnight UTC — matches the historical 4-day constant this file used before and covers a multi-day championship. */
export const PROBE_WINDOW_SPAN_MS = 4 * 24 * 60 * 60 * 1000;

/**
 * The probe window a ZERO-MATCH event gets, or `undefined` when it gets none:
 * an unparseable `start_date`, or a window already closed at `nowMs`.
 *
 * ONE FUNCTION FOR EVERY CALLER, ON PURPOSE.
 * The offline builder and the Worker's calendar both publish this window, and
 * each writes a stub event artifact for exactly the events it returns a window for. The
 * Worker can promote an event to live folding only if it has a window, and a
 * promoted event with no artifact renders with no name and no tier cuts, so
 * the two decisions must never disagree. The caller checks "zero matches".
 */
export function probeWindowFor(startDate: string, nowMs: number): { startMs: number; endMs: number } | undefined {
  const midnightUtcMs = Date.parse(startDate);
  // An unparseable start_date yields no window at all, never a NaN interval.
  if (!Number.isFinite(midnightUtcMs)) return undefined;
  const endMs = midnightUtcMs + PROBE_WINDOW_SPAN_MS;
  // A window already closed when the manifest is built can never be live.
  if (endMs <= nowMs) return undefined;
  return { startMs: midnightUtcMs - PROBE_WINDOW_LEAD_MS, endMs };
}

// ---------------------------------------------------------------------------
// The algorithms manifest
// ---------------------------------------------------------------------------

export const AlgorithmManifestEntrySchema = z.object({
  id: z.string().min(1),
  /** `{codeVersion}+{paramSetName}` version identity. */
  version: z.string().min(1),
  codeVersion: z.string().min(1),
  paramSetName: z.string().min(1),
  /**
   * The season whose tuned parameter set an entry carried. OPTIONAL and
   * never written by any published algorithm today — no published
   * algorithm carries a tuned parameter set. The schema is non-strict, so
   * a legacy `params` key on an already-published manifest is stripped on
   * parse rather than rejected; no `MANIFEST_SCHEMA_VERSION` bump.
   */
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

/** Thrown when an algorithm's `version` string does not carry the `{codeVersion}+{paramSetName}` shape — mirrors `pageArtifacts.ts`'s `MissingVersionSeparatorError` discipline. */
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
