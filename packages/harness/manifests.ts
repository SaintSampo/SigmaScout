/**
 * Offline builders for the live windows and algorithms manifests the Worker reads. The Worker
 * must never import this file (corpus and offline algorithm imports); the shared schemas live
 * in `manifestSchemas.ts` and are re exported here.
 */
import { opr } from "../core/algorithms/opr.js";
import { epa } from "../core/algorithms/epa.js";
import { spr } from "../core/algorithms/spr.js";
import type { AlgorithmModule } from "../core/algorithms/types.js";
import type { Corpus } from "../ingest/db.js";
import { isRosterOnlySeason } from "../wire/rosterOnlySeason.js";
import {
  AlgorithmManifestEntrySchema,
  AlgorithmsManifestSchema,
  DISTRICT_AWARDS_WATCH_MS,
  isLiveAt,
  LIVE_WINDOW_PAD_MS,
  LiveWindowEntrySchema,
  LiveWindowsManifestSchema,
  MANIFEST_SCHEMA_VERSION,
  MissingManifestVersionSeparatorError,
  PROBE_WINDOW_LEAD_MS,
  PROBE_WINDOW_SPAN_MS,
  probeWindowFor,
  PUBLISHED_ALGORITHM_IDS,
  splitManifestVersion,
  type AlgorithmManifestEntry,
  type AlgorithmsManifest,
  type LiveWindowEntry,
  type LiveWindowsManifest,
} from "../wire/manifestSchemas.js";

export {
  AlgorithmManifestEntrySchema,
  AlgorithmsManifestSchema,
  DISTRICT_AWARDS_WATCH_MS,
  isLiveAt,
  LIVE_WINDOW_PAD_MS,
  LiveWindowEntrySchema,
  LiveWindowsManifestSchema,
  MANIFEST_SCHEMA_VERSION,
  MissingManifestVersionSeparatorError,
  PUBLISHED_ALGORITHM_IDS,
};
export type { AlgorithmManifestEntry, AlgorithmsManifest, LiveWindowEntry, LiveWindowsManifest };

interface EventWindowRow {
  event_key: string;
  year: number;
  start_date: string;
  min_sort_time: number | null;
  max_sort_time: number | null;
  match_count: number;
  /** TBA's year prefixed district key from `districts`, or `null`. */
  district_key: string | null;
}

export { PROBE_WINDOW_LEAD_MS, PROBE_WINDOW_SPAN_MS, probeWindowFor };

export interface BuildLiveWindowsManifestOptions {
  /** Seasons whose events appear in the manifest. */
  readonly seasons: readonly number[];
  /** Overrides `LIVE_WINDOW_PAD_MS` for testing/tuning. */
  readonly padMs?: number;
  /** A short opaque string identifying the publish run that produced this manifest. */
  readonly generation: string;
  /** ISO timestamp of when this manifest was computed. */
  readonly computedAt: string;
  /** Clock for the retention filter. Defaults to `computedAt`, so there is no hidden `Date.now()`. */
  readonly nowMs?: number;
}

/**
 * Event windows from the events' own match times, padded by `LIVE_WINDOW_PAD_MS`.
 *
 * An event with no matches gets a probe window from `start_date`, marked `inferred: true`,
 * because offseason schedules can appear only after the last publish. The Worker must never
 * treat a probe entry as foldable on the window alone: it makes one cheap TBA request
 * (`runProbes`). Treating blind windows as live once took the Worker down
 * (`docs/records/worker-tick-exceeds-cpu-budget.md`). An unparseable `start_date` gets no
 * entry, since one non finite bound makes the Worker refuse the whole manifest.
 *
 * Closed windows are dropped. A district event's window is kept `DISTRICT_AWARDS_WATCH_MS`
 * longer, because awards land after the last match and this manifest is the only way the
 * Worker learns the event exists. A kept closed window is never live.
 *
 * Roster only seasons get no window: the Worker has no RP rules for them and must not promote
 * them to live folding until a rebaseline seeds the season.
 */
export function buildLiveWindowsManifest(db: Corpus, options: BuildLiveWindowsManifestOptions): LiveWindowsManifest {
  const { generation, computedAt } = options;
  const seasons = options.seasons.filter((season) => !isRosterOnlySeason(season));
  const padMs = options.padMs ?? LIVE_WINDOW_PAD_MS;
  const nowMs = options.nowMs ?? Date.parse(computedAt);
  if (!Number.isFinite(nowMs)) {
    throw new Error(`buildLiveWindowsManifest: computedAt "${computedAt}" is not a parseable timestamp and no explicit nowMs was supplied — the retention filter has no clock to prune against`);
  }

  const windows: LiveWindowEntry[] = [];

  if (seasons.length > 0) {
    const placeholders = seasons.map(() => "?").join(",");
    const rows = db
      .prepare(
        // `events.district_key` is the bare abbreviation, so JOIN `districts`, never concatenate.
        // COUNT(DISTINCT) because `match_count` decides probe or measured, and a count over join
        // rows could turn a zero match event into a fake measured window.
        `SELECT e.event_key AS event_key, e.year AS year, e.start_date AS start_date,
                MIN(m.sort_time) AS min_sort_time, MAX(m.sort_time) AS max_sort_time,
                COUNT(DISTINCT m.match_key) AS match_count,
                d.district_key AS district_key
         FROM events e
         LEFT JOIN matches m ON m.event_key = e.event_key
         LEFT JOIN districts d ON d.abbreviation = e.district_key AND d.year = e.year
         WHERE e.year IN (${placeholders})
         GROUP BY e.event_key
         ORDER BY e.event_key ASC`
      )
      .all(...seasons) as EventWindowRow[];

    for (const row of rows) {
      // District windows are retained longer, so test them against an earlier clock.
      const retentionNowMs = row.district_key !== null ? nowMs - DISTRICT_AWARDS_WATCH_MS : nowMs;

      // No matches in the corpus: probe window.
      if (row.match_count === 0 || row.min_sort_time === null || row.max_sort_time === null) {
        // `probeWindowFor` returns the same window whatever the clock; the clock only decides
        // whether to keep it.
        const probe = probeWindowFor(row.start_date, retentionNowMs);
        if (probe === undefined) continue;

        windows.push({
          eventKey: row.event_key,
          season: row.year,
          startMs: probe.startMs,
          endMs: probe.endMs,
          inferred: true,
          districtKey: row.district_key,
        });
        continue;
      }

      const endMs = row.max_sort_time + padMs;
      // Closed, and past any district watch.
      if (endMs <= retentionNowMs) continue;

      windows.push({
        eventKey: row.event_key,
        season: row.year,
        startMs: row.min_sort_time - padMs,
        endMs,
        inferred: false,
        districtKey: row.district_key,
      });
    }
  }

  return LiveWindowsManifestSchema.parse({
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    generation,
    computedAt,
    windows,
  });
}

/** The one registry, keyed by wire id. Each key must equal its module's `id`. */
export const PUBLISHED_ALGORITHM_MODULES: Record<string, AlgorithmModule<any>> = { opr, epa, spr };

export interface BuildAlgorithmsManifestOptions {
  /** A short opaque string identifying the publish run that produced this manifest. */
  readonly generation: string;
  /** ISO timestamp of when this manifest was computed. */
  readonly computedAt: string;
  /** The season this run's D1 seed ends in. Omitted by a run that writes no seed. */
  readonly stateSeason?: number;
}

/** Ids and versions come from the modules, so manifest and artifact keys cannot disagree. */
export function buildAlgorithmsManifest(options: BuildAlgorithmsManifestOptions): AlgorithmsManifest {
  const { generation, computedAt, stateSeason } = options;

  // Derived from PUBLISHED_ALGORITHM_IDS. Throws on an unregistered id rather than emit a short
  // manifest, which would hide the algorithm from the browser.
  const modules = PUBLISHED_ALGORITHM_MODULES;

  const algorithms: AlgorithmManifestEntry[] = PUBLISHED_ALGORITHM_IDS.map((id) => {
    const mod = modules[id];
    if (!mod) {
      throw new Error(
        `buildAlgorithmsManifest: no module registered for published id "${id}" (known: ${Object.keys(modules).join(", ")})`,
      );
    }
    const split = splitManifestVersion(mod.id, mod.version);
    return { id: mod.id, version: mod.version, codeVersion: split.codeVersion, paramSetName: split.paramSetName };
  });

  return AlgorithmsManifestSchema.parse({
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    generation,
    computedAt,
    algorithms,
    ...(stateSeason !== undefined ? { stateSeason } : {}),
  });
}
